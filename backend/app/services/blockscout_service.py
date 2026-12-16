"""
FidesOrigin Blockscout 服务(重构版)
策略模式:封装外部 API 调用,支持重试、限流、断路器
"""

import asyncio
import ipaddress
import json
from typing import TYPE_CHECKING, Any
from urllib.parse import urljoin, urlparse

import httpx
from tenacity import retry, retry_if_exception, stop_after_attempt, wait_exponential

from app.config import get_settings
from app.core.exceptions import BlockscoutAPIException
from app.core.logging import get_logger

if TYPE_CHECKING:
    from app.services.cache_service import CacheService


# [P1-006 Fix] 断路器开路专用异常,避免 tenacity 无效重试
class CircuitBreakerOpenException(BlockscoutAPIException):
    """断路器已开路,无需重试"""

    def __init__(self, message: str = "Circuit breaker is open - too many consecutive failures") -> None:
        super().__init__(message=message, status_code=503)


# 向后兼容别名:旧代码使用 BlockscoutAPIError
BlockscoutAPIError = BlockscoutAPIException


# [AUDIT FIX 2026-12-10 P2] 响应体超限专用异常。
# status_code 选 413 而非 5xx：`_should_retry_blockscout` 只对 5xx / 429 / 无状态码
# 重试，而「响应体过大」是确定性结果 —— 重试只会把同一份超大 body 再拉一遍，
# 白白放大带宽占用与内存峰值。
class _ResponseTooLarge(BlockscoutAPIException):
    """上游响应体超过 BlockscoutService.MAX_RESPONSE_BYTES，读取已中止"""

    def __init__(self, limit: int) -> None:
        super().__init__(
            message=f"Response body exceeded the {limit}-byte limit; read aborted",
            status_code=413,
        )


# [LOW Fix #25] 不再使用 pickle 进行序列化/反序列化,改用 JSON
# pickle 反序列化存在任意代码执行风险

logger = get_logger(__name__)
settings = get_settings()

# [P2-7 Fix] SSRF 防护 — 允许的 Blockscout URL 白名单（精确主机匹配）
# [AUDIT FIX 2026-12-08 P2] 移除 localhost / 127.0.0.1：回环地址属于内网，
# 一旦 BLOCKSCOUT_BASE_URL 被误设/被篡改，后端就会变成针对 Pod/节点内网的
# SSRF 代理，且 `Authorization: Bearer <API_KEY>` 会随请求一起发出。
_ALLOWED_BLOCKSCOUT_HOSTS = frozenset(
    {
        "blockscout.com",
        "eth.blockscout.com",
        "sepolia.blockscout.com",
        "polygon.blockscout.com",
        "optimism.blockscout.com",
        "arbitrum.blockscout.com",
        "base.blockscout.com",
        "gnosis.blockscout.com",
        "celo.blockscout.com",
        "sokol.blockscout.com",
    }
)


def _is_blocked_ip_host(hostname: str) -> bool:
    """回环 / 私网 / 链路本地 / 保留地址一律拒绝（SSRF 到内网或云元数据）。"""
    try:
        ip = ipaddress.ip_address(hostname)
    except ValueError:
        return False
    return (
        ip.is_loopback
        or ip.is_private
        or ip.is_link_local
        or ip.is_reserved
        or ip.is_unspecified
        or ip.is_multicast
    )


def _validate_blockscout_url(url: str) -> bool:
    """
    [P2-7 Fix] 验证 Blockscout URL 是否在白名单中

    防止 SSRF 攻击，确保只访问合法的 Blockscout 实例。

    [AUDIT FIX 2026-12-08 P2] 原实现按后缀匹配（"*.blockscout.com" 下任意
    子域都放行），白名单里还含 localhost/127.0.0.1。现改为：
      * 精确主机匹配（白名单逐个列出具体主机）；
      * 显式拒绝回环 / 私网 / 链路本地等非公网地址；
      * 裸 IP 主机名不再可能命中白名单。
    """
    try:
        parsed = urlparse(url)
        if parsed.scheme not in ("http", "https"):
            logger.warning("blockscout_invalid_scheme", scheme=parsed.scheme, url=url)
            return False
        hostname = parsed.hostname
        if not hostname:
            return False
        hostname_lower = hostname.lower()
        if _is_blocked_ip_host(hostname_lower):
            logger.warning(
                "blockscout_url_blocked_private_host", hostname=hostname, url=url
            )
            return False
        if hostname_lower not in _ALLOWED_BLOCKSCOUT_HOSTS:
            logger.warning("blockscout_url_not_in_allowlist", hostname=hostname, url=url)
            return False
        return True
    except Exception as e:
        logger.warning("blockscout_url_validation_error", error=str(e), url=url)
        return False


class BlockscoutService:
    """
    Blockscout API 服务

    设计模式:策略模式(封装不同数据源策略)
    特性:
    - 连接池管理(httpx.AsyncClient)
    - 信号量限流(并发控制)
    - 指数退避重试(tenacity)
    - 断路器模式(连续失败时快速失败)
    - [M-4 Fix] 断路器状态持久化到 Redis,支持多实例共享
    """

    CIRCUIT_KEY = "circuit:blockscout"
    CIRCUIT_TTL = 300  # 断路器状态在 Redis 中保留 5 分钟

    #: [AUDIT FIX 2026-12-10 P2] 单次响应体上限（字节）。Blockscout v2 的
    #: 地址 / 交易 / 转账端点响应通常在几十 KB 到几百 KB 量级，8 MiB 留足余量；
    #: 同时保证被篡改或出故障的上游无法用一个超大 body 打爆后端进程内存。
    MAX_RESPONSE_BYTES = 8 * 1024 * 1024

    def __init__(self, cache: "CacheService | None" = None) -> None:
        raw_url = settings.BLOCKSCOUT_BASE_URL.rstrip("/")
        # [P2-7 Fix] SSRF 防护：初始化时校验 base_url
        if raw_url and not _validate_blockscout_url(raw_url):
            raise BlockscoutAPIException(
                f"BLOCKSCOUT_BASE_URL '{raw_url}' is not in the allowed whitelist. "
                f"Allowed hosts: {', '.join(sorted(_ALLOWED_BLOCKSCOUT_HOSTS))}",
                status_code=400,
            )
        self.base_url = raw_url
        self.api_key = settings.BLOCKSCOUT_API_KEY
        self.timeout = settings.BLOCKSCOUT_TIMEOUT
        self._semaphore: asyncio.Semaphore | None = None
        self._client: httpx.AsyncClient | None = None
        self._failure_count = 0
        self._circuit_open = False
        self._half_open_probe_active = False
        self._circuit_threshold = 5  # 连续失败阈值
        self._cache = cache  # [M-4 Fix] 可选的 CacheService 用于持久化断路器状态

    async def connect(self) -> None:
        """建立 HTTP 连接"""
        if self._client is None or self._client.is_closed:
            headers = {
                "Accept": "application/json",
                "User-Agent": f"FidesOrigin/{settings.APP_VERSION}",
            }
            if self.api_key:
                headers["Authorization"] = f"Bearer {self.api_key}"

            self._client = httpx.AsyncClient(
                headers=headers,
                timeout=httpx.Timeout(self.timeout),
                # The initial URL is allowlisted, but redirects are not revalidated
                # by httpx. Refuse them instead of allowing an allowlisted host to
                # redirect requests (and potentially credentials) to an internal host.
                follow_redirects=False,
                limits=httpx.Limits(max_connections=20, max_keepalive_connections=10),
            )
            self._semaphore = asyncio.Semaphore(settings.BLOCKSCOUT_RATE_LIMIT)
            # [P0-001 Fix] 信号量已在 connect() 中同步初始化,避免竞态条件
            logger.info("blockscout_service_connected", base_url=self.base_url)

    def covers_chain(self, chain: str) -> bool:
        """The configured explorer cannot attest to other networks."""
        host = {"ethereum": "eth", "sepolia": "sepolia", "polygon": "polygon",
                "arbitrum": "arbitrum", "base": "base", "optimism": "optimism"}.get(chain)
        return host is not None and urlparse(self.base_url).hostname == f"{host}.blockscout.com"

    async def close(self) -> None:
        """关闭 HTTP 连接"""
        if self._client and not self._client.is_closed:
            await self._client.aclose()
            self._client = None
            logger.info("blockscout_service_disconnected")

    # [M-4 Fix] 断路器状态持久化方法
    async def _load_circuit_state(self) -> None:
        """从 Redis 加载断路器状态"""
        if self._cache is None:
            return
        try:
            state = await self._cache.get_json(self.CIRCUIT_KEY)
            if state:
                self._failure_count = state.get("failure_count", self._failure_count)
                self._circuit_open = state.get("circuit_open", self._circuit_open)
                if self._circuit_open:
                    self._circuit_opened_at = asyncio.get_running_loop().time()
                    logger.info(
                        "blockscout_circuit_state_restored_from_redis",
                        failure_count=self._failure_count,
                    )
        except Exception as e:
            logger.warning("blockscout_circuit_load_failed", error=str(e))

    async def _save_circuit_state(self) -> None:
        """保存断路器状态到 Redis"""
        if self._cache is None:
            return
        try:
            await self._cache.set_json(
                self.CIRCUIT_KEY,
                {"failure_count": self._failure_count, "circuit_open": self._circuit_open},
                expire=self.CIRCUIT_TTL,
            )
        except Exception as e:
            logger.warning("blockscout_circuit_save_failed", error=str(e))

    def _get_semaphore(self) -> asyncio.Semaphore:
        """获取已初始化的信号量(P0-001 修复:信号量已在 connect() 中同步初始化)"""
        if self._semaphore is None:
            # 安全回退:如果 connect() 未被调用,延迟初始化(非竞态安全,但保证可用)
            self._semaphore = asyncio.Semaphore(settings.BLOCKSCOUT_RATE_LIMIT)
        return self._semaphore

    @staticmethod
    async def _read_bounded(response: httpx.Response, limit: int) -> bytearray:
        """流式读取响应体，累计超过 limit 字节立即中止读取。

        [AUDIT FIX 2026-12-10 P2] 先用 Content-Length 预检（超大 body 连传输都
        省掉），再逐块累计兜底 —— Content-Length 可能缺失、被伪造，或在 gzip
        解压后实际字节数远大于声明值，只做预检挡不住这些情况。

        返回 bytearray 而非 bytes：原实现用 list + b"".join()，拼接瞬间同时持有
        两份完整 body（峰值约 2 x limit）。bytearray 增量扩容只持有一份，
        且 json.loads / bytes.decode 都接受 bytearray，无需再拷贝。
        """
        declared = response.headers.get("content-length")
        if declared is not None:
            try:
                declared_len = int(declared)
            except ValueError:
                declared_len = None
            if declared_len is not None and declared_len > limit:
                raise _ResponseTooLarge(limit)

        body = bytearray()
        async for chunk in response.aiter_bytes():
            if len(body) + len(chunk) > limit:
                raise _ResponseTooLarge(limit)
            body += chunk
        return body

    def _check_circuit(self) -> None:
        """检查断路器状态（[AUDIT FIX 2026-09-18 R3-H4] 半开探测：
        原实现断路器打开后永久拒绝直到进程重启。现超过冷却期（CIRCUIT_TTL）
        放行一次试探请求，成功则由 _record_success 关闭断路器）"""
        if self._circuit_open:
            opened_at = getattr(self, "_circuit_opened_at", None)
            if (
                opened_at is None
                or (asyncio.get_running_loop().time() - opened_at) < self.CIRCUIT_TTL
                or self._half_open_probe_active
            ):
                raise CircuitBreakerOpenException()
            self._half_open_probe_active = True
            logger.info("blockscout_circuit_half_open_probe")

    async def _record_success(self) -> None:
        """记录成功,重置失败计数并持久化"""
        if self._failure_count > 0:
            self._failure_count = 0
            if self._circuit_open:
                self._circuit_open = False
                logger.info("blockscout_circuit_closed")
            # [P0-4 Fix] 使用 await 替代 asyncio.create_task() 避免同步上下文中调用竞态
            try:
                await self._save_circuit_state()
            except Exception as e:
                logger.warning("blockscout_circuit_save_failed", error=str(e))

    async def _record_failure(self) -> None:
        """记录失败,检查断路器并持久化"""
        self._failure_count += 1
        if self._failure_count >= self._circuit_threshold:
            self._circuit_open = True
            self._circuit_opened_at = asyncio.get_running_loop().time()
            logger.error(
                "blockscout_circuit_opened",
                failure_count=self._failure_count,
                threshold=self._circuit_threshold,
            )
        # [P0-4 Fix] 使用 await 替代 asyncio.create_task() 避免同步上下文中调用竞态
        try:
            await self._save_circuit_state()
        except Exception as e:
            logger.warning("blockscout_circuit_save_failed", error=str(e))

    async def _request(
        self,
        method: str,
        endpoint: str,
        params: dict[str, Any] | None = None,
        json_data: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        """发送 HTTP 请求（带限流和断路器）"""

        if not getattr(self, "_circuit_state_loaded", False):
            self._circuit_state_loaded = True
            await self._load_circuit_state()
        self._check_circuit()

        # [AUDIT FIX 2026-12-08 P2] 半开探针标记必须在【任何】退出路径上复位。
        # 原实现把 finally 放在 semaphore 块内：connect() 失败或 SSRF 校验
        # 抛错（都发生在 try 之外）时标记不会复位 → _half_open_probe_active
        # 永久为 True，之后所有调用都被 CircuitBreakerOpenException 拒绝，
        # 且开路状态会持久化到 Redis 影响其他实例（熔断器永久锁死）。
        try:
            if self._client is None:
                await self.connect()

            url = urljoin(f"{self.base_url}/", endpoint.lstrip("/"))

            # [P2-7 Fix] SSRF 二次校验：确保拼接后的 URL 仍在白名单中
            if not _validate_blockscout_url(url):
                logger.error("blockscout_url_blocked_by_ssrf_filter", url=url)
                raise BlockscoutAPIException(
                    f"URL '{url}' is not in the allowed Blockscout whitelist",
                    status_code=403,
                )

            async with self._get_semaphore():
                try:
                    # [AUDIT FIX 2026-12-10 P2] 流式 + 有界读取。原实现
                    # `await self._client.request(...)` 会把上游响应体整体读进内存，
                    # 没有任何大小上限 —— 被篡改或出故障的上游只要返回一个超大 body
                    # 就能打爆后端进程内存。改为 client.stream() + 逐块累计，超过
                    # MAX_RESPONSE_BYTES 立即中止读取。
                    if self._client is None:
                        raise BlockscoutAPIException("Blockscout client closed")
                    async with self._client.stream(
                        method=method, url=url, params=params, json=json_data
                    ) as response:
                        status_code = response.status_code
                        body = await self._read_bounded(response, self.MAX_RESPONSE_BYTES)

                    if status_code >= 400:
                        # [AUDIT FIX 2026-12-08 P2] 确定性 4xx 不计入熔断失败：
                        # 原实现把 404/400/422 一并计入，连续 5 个 404 就会让
                        # Blockscout 停用 5 分钟（熔断器把客户端错误当成上游故障）。
                        snippet = body[:200].decode("utf-8", errors="replace")
                        if status_code >= 500:
                            await self._record_failure()
                        logger.error(
                            "blockscout_http_error",
                            status_code=status_code,
                            response=snippet,
                            url=url,
                        )
                        raise BlockscoutAPIException(
                            f"HTTP {status_code}: {snippet}",
                            status_code=status_code,
                        )

                    # [AUDIT FIX 2026-12-10 P2] 成功只在 body 解析成功之后记录。
                    # 原实现先 `_record_success()` 再 `response.json()`：上游返回
                    # 200 + 非法 JSON 时，熔断计数先被清零再 +1，永远在 0/1 之间
                    # 摆动 —— 连续 5 次「200 + 坏 body」也开不了断路器。
                    try:
                        data = json.loads(body)
                    except (json.JSONDecodeError, UnicodeDecodeError) as e:
                        await self._record_failure()
                        logger.error("blockscout_invalid_json", error=str(e), url=url)
                        raise BlockscoutAPIException(
                            f"Invalid JSON response: {str(e)}", status_code=502
                        ) from e

                    if not isinstance(data, dict):
                        await self._record_failure()
                        raise BlockscoutAPIException("Expected a JSON object", status_code=502)
                    await self._record_success()
                    return data
                except _ResponseTooLarge:
                    # 上游主动返回超大响应体属上游故障，计入熔断失败；不重试
                    # （status_code=413 不在 _should_retry_blockscout 的重试集合内）。
                    await self._record_failure()
                    logger.error(
                        "blockscout_response_too_large",
                        limit=self.MAX_RESPONSE_BYTES,
                        url=url,
                    )
                    raise
                except httpx.RequestError as e:
                    await self._record_failure()
                    logger.error("blockscout_request_error", error=str(e), url=url)
                    raise BlockscoutAPIException(f"Request failed: {str(e)}") from e
                except BlockscoutAPIException:
                    # 上面已构造好的 BlockscoutAPIException（4xx/5xx 包装、JSON 解析
                    # 失败）：直接重抛，不再被下面的兜底分支二次包装或重复计入熔断。
                    raise
                except Exception as e:
                    await self._record_failure()
                    logger.error("blockscout_unexpected_error", error=str(e), url=url)
                    raise BlockscoutAPIException(f"Unexpected error: {str(e)}") from e
        finally:
            # Success or failure both finish the single half-open probe.
            self._half_open_probe_active = False

    # ==================== 重试策略 ====================

    @staticmethod
    def _should_retry_blockscout(exc: BaseException) -> bool:
        """[AUDIT FIX 2026-09-24 B8] 排除断路器开路异常与确定性 4xx。

        原谓词对一切 BlockscoutAPIException（含 404/400/422）都重试 3 次：
        确定性客户端错误不可能重试成功，白白消耗 3 次调用 + 指数退避
        （最坏 ~7s 额外延迟）。现仅对 5xx / 429 / 无状态码（网络错误包装）重试。
        """
        if isinstance(exc, CircuitBreakerOpenException):
            return False
        if not isinstance(exc, BlockscoutAPIException):
            return False
        status = exc.status_code
        if status is None:
            return True  # 无状态码（网络错误包装）→ 可重试
        return status >= 500 or status == 429

    # ==================== API 方法 ====================

    @retry(
        stop=stop_after_attempt(3),
        wait=wait_exponential(multiplier=1, min=1, max=10),
        retry=retry_if_exception(_should_retry_blockscout),
        reraise=True,
    )
    async def get_address_info(self, address: str) -> dict[str, Any]:
        """获取地址基本信息"""
        return await self._request("GET", f"/addresses/{address}")

    @retry(
        stop=stop_after_attempt(3),
        wait=wait_exponential(multiplier=1, min=1, max=10),
        retry=retry_if_exception(_should_retry_blockscout),
        reraise=True,
    )
    async def get_address_transactions(
        self,
        address: str,
        limit: int = 50,  # noqa: ARG002 - 保留旧调用契约
        page: int = 1,  # noqa: ARG002 - 保留旧调用契约
    ) -> dict[str, Any]:
        """获取地址交易历史

        [AUDIT FIX 2026-09-24 B7] 实测当前 Blockscout v2（eth / eth-sepolia
        实例）对 ?limit= / ?page= 返回 422 "Unexpected field"——原参数组合
        恒 422 且被 tenacity 重试 3 次。分页现由调用方用响应中的
        next_page_params 游标实现；limit/page 保留在签名中仅为兼容旧调用方，
        不再发送给上游。
        """
        return await self._request("GET", f"/addresses/{address}/transactions")

    @retry(
        stop=stop_after_attempt(3),
        wait=wait_exponential(multiplier=1, min=1, max=10),
        retry=retry_if_exception(_should_retry_blockscout),
        reraise=True,
    )
    async def get_transaction(self, tx_hash: str) -> dict[str, Any]:
        """获取交易详情"""
        return await self._request("GET", f"/transactions/{tx_hash}")

    @retry(
        stop=stop_after_attempt(3),
        wait=wait_exponential(multiplier=1, min=1, max=10),
        retry=retry_if_exception(_should_retry_blockscout),
        reraise=True,
    )
    async def get_address_token_transfers(
        self,
        address: str,
        limit: int = 50,  # noqa: ARG002 - 保留旧调用契约
    ) -> dict[str, Any]:
        """获取地址代币转账记录（[AUDIT FIX 2026-09-24 B7] 同上：不发 limit）"""
        return await self._request("GET", f"/addresses/{address}/token-transfers")

    @retry(
        stop=stop_after_attempt(3),
        wait=wait_exponential(multiplier=1, min=1, max=10),
        retry=retry_if_exception(_should_retry_blockscout),
        reraise=True,
    )
    async def get_address_internal_transactions(
        self,
        address: str,
        limit: int = 50,  # noqa: ARG002 - 保留旧调用契约
    ) -> dict[str, Any]:
        """获取地址内部交易记录（[AUDIT FIX 2026-09-24 B7] 同上：不发 limit）"""
        return await self._request("GET", f"/addresses/{address}/internal-transactions")

    # ==================== 聚合查询 ====================

    async def get_address_stats(self, address: str) -> dict[str, Any]:
        """获取地址统计信息

        [AUDIT FIX 2026-09-24 B7] 原 实现 按旧版 Blockscout schema 读键，实测
        当前 v2（eth / eth-sepolia 实例）已全部漂移，导致本方法要么读到恒定默认值：
          - balance        → 键现为 coin_balance（原键不存在，恒 "0"）
          - transaction_count / token_transfer_count → 移至 /addresses/{hash}/counters
          - first_transaction / last_transaction     → 地址响应已不含这两个键（恒 None）
          - creator_address → 键现为 creator_address_hash
        且原实现还附带一次 get_address_transactions(limit=1) 调用：结果从未被
        使用，且当前 API 对 ?limit= 返回 422（被 tenacity 重试 3 次）——
        每次 age 检查都白白烧掉 3 次请求并制造告警噪音。
        修复：适配当前 schema（coin_balance + counters 端点），first_transaction
        用可靠启发式推导——仅当全部交易都在第一页时取页内最旧时间戳，否则
        置 None（诚实表达"未知"，由调用方按无数据处理）。
        """
        try:
            info = await self.get_address_info(address)

            # 交易计数：当前 schema 在 /addresses/{hash}/counters（值为字符串）
            transaction_count: Any = 0
            token_transfer_count: Any = 0
            try:
                counters = await self._request("GET", f"/addresses/{address}/counters")
                transaction_count = int(counters.get("transactions_count") or 0)
                token_transfer_count = int(counters.get("token_transfers_count") or 0)
            except BlockscoutAPIException as e:
                # 旧版实例无 counters 端点 → 回退旧键（旧 schema 下存在于地址响应中）
                logger.debug("blockscout_counters_unavailable", address=address, error=str(e))
                transaction_count = info.get("transaction_count", 0)
                token_transfer_count = info.get("token_transfer_count", 0)

            # first_transaction：优先旧版键（存在即用）；当前 schema 缺失时
            # 用 tx-list 启发式：全部交易在第一页（counters 数 <= 页内条数）
            # 才能确认页内最旧时间戳为真实首笔，否则 None（未知）。
            first_tx = info.get("first_transaction")
            last_tx = info.get("last_transaction")
            if first_tx is None:
                try:
                    tx_list = await self._request("GET", f"/addresses/{address}/transactions")
                    items = tx_list.get("items") or []
                    total = int(transaction_count) if isinstance(transaction_count, int) else 0
                    if items and (total <= len(items)):
                        # 页内最旧一条即真实首笔（items 按新到旧排序）
                        oldest_ts = items[-1].get("timestamp")
                        if oldest_ts:
                            first_tx = oldest_ts
                    if items and last_tx is None:
                        newest_ts = items[0].get("timestamp")
                        if newest_ts:
                            last_tx = newest_ts
                except BlockscoutAPIException as e:
                    logger.debug("blockscout_tx_list_unavailable", address=address, error=str(e))

            return {
                "address": address,
                "balance": info.get("coin_balance", info.get("balance", "0")),
                "transaction_count": transaction_count,
                "token_transfer_count": token_transfer_count,
                "first_transaction": first_tx,
                "last_transaction": last_tx,
                "is_contract": info.get("is_contract", False),
                "contract_creator": info.get("creator_address_hash", info.get("creator_address")),
            }
        except BlockscoutAPIException:
            raise
        except Exception as e:
            logger.error("blockscout_stats_error", error=str(e), address=address)
            raise BlockscoutAPIException(f"Failed to get stats: {str(e)}") from e

    # ==================== 批量操作 ====================

    async def batch_get_transactions(
        self, tx_hashes: list[str], max_concurrent: int = 5
    ) -> list[dict[str, Any] | None]:
        """批量获取交易详情

        [AUDIT FIX 2026-09-24 B10] 原实现 gather(return_exceptions=True) 后
        `[r for r in results if isinstance(r, dict)]`：
        1. 返回列表与入参 tx_hashes 不对齐——调用方无法得知哪些哈希失败；
        2. fetch_with_limit 未覆盖的意外异常（非 BlockscoutAPIException）
           被 return_exceptions 捕获后静默丢弃，无任何日志。
        修复：按输入顺序对齐返回（失败位为 None），意外异常记日志。
        """
        import asyncio

        semaphore = asyncio.Semaphore(max_concurrent)

        async def fetch_with_limit(tx_hash: str) -> dict[str, Any] | None:
            async with semaphore:
                try:
                    return await self.get_transaction(tx_hash)
                except BlockscoutAPIException as e:
                    logger.warning("blockscout_batch_tx_failed", tx_hash=tx_hash, error=str(e))
                    return None
                except Exception as e:
                    # 意外异常不可静默——记录后按失败处理
                    logger.error(
                        "blockscout_batch_tx_unexpected_error", tx_hash=tx_hash, error=str(e)
                    )
                    return None

        tasks = [fetch_with_limit(tx_hash) for tx_hash in tx_hashes]
        results = await asyncio.gather(*tasks, return_exceptions=True)

        aligned: list[dict[str, Any] | None] = []
        for tx_hash, r in zip(tx_hashes, results, strict=False):
            if isinstance(r, BaseException):
                # gather 层面捕获到的异常（理论上 fetch_with_limit 已全覆盖，
                # 防御性兜底）：记日志并对齐为 None
                logger.error("blockscout_batch_task_crashed", tx_hash=tx_hash, error=str(r))
                aligned.append(None)
            else:
                aligned.append(r)
        return aligned


# ==================== 向后兼容:全局单例管理 ====================

_blockscout_service_instance: BlockscoutService | None = None


def get_blockscout_client() -> BlockscoutService:
    """获取 Blockscout 服务单例(向后兼容旧代码)"""
    global _blockscout_service_instance
    if _blockscout_service_instance is None:
        _blockscout_service_instance = BlockscoutService()
    return _blockscout_service_instance


async def init_blockscout() -> None:
    """初始化 Blockscout 服务"""
    global _blockscout_service_instance
    _blockscout_service_instance = BlockscoutService()
    await _blockscout_service_instance.connect()
    logger.info("blockscout_service_initialized")


async def close_blockscout() -> None:
    """关闭 Blockscout 服务"""
    global _blockscout_service_instance
    if _blockscout_service_instance:
        await _blockscout_service_instance.close()
        _blockscout_service_instance = None
        logger.info("blockscout_service_closed")
