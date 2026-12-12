# 审查单元 11 收口：backend 服务层与仓储层

- 原报告：`findings/11-backend-services-repositories.md`
- 范围：`backend/app/services/**`、`backend/app/repositories/**`、`backend/app/models.py`、`backend/app/schemas.py`、`backend/alembic/versions/**`
- 排除：`apps/web`（只读证据来源）、`packages/ui`
- 本轮日期：2026-12-10
- 快照：`C:\Users\wesleyyang\Documents\MiniMax\FidesOrigin\.audit-backup-20261207`（本机无 git，快照是唯一回滚手段）

## 0. 结论摘要

15 条 P2/P3 逐条对**当前代码**核实并处置后：

| 判定 | 条数 | 条目 |
|---|---|---|
| 完全消除 | 9 | #1 #4 #6 #7 #8 #9 #10 #11 #12 |
| 已消除但仍有残余子项 | 4 | #2 #3 #5 #14 |
| 部分修复 | 1 | #13 |
| 仍存在（阻塞于用户决策） | 1 | #15 |

本轮新增并修复 2 条报告未记录的缺陷：**N49**（Blockscout 熔断计数可被 200 + 坏 JSON 永久归零）、**N50**（`update_subscription` 可无限重置 WebSocket 速率窗口）。

本轮实际改动 5 个文件，全部为本地代码，未做任何链上写操作、未安装依赖、未删除任何文件。

## 1. 基线核验

### 1.1 报告自身条目计数

按 `^### \[P[0-9]` 标题行实测：

```
1 P0 + 3 P1 + 9 P2 + 6 P3 = 19 条
```

其中 P2/P3 共 **15 条**，与全局计数 `11(15)` 一致。

### 1.2 快照哈希比对（修复前）

用 `.verify/scratch/verify-f08-hashes.cjs` 比对 15 个 in-scope 文件：**11/15 与快照不同**。

| 文件 | 修复前 size | 修复前 hash | 与快照 |
|---|---|---|---|
| `app/services/risk_engine.py` | 21,963 B | `b430033981c0` | 相同 |
| `app/services/alert_service.py` | 5,178 B | - | 相同 |
| `app/services/__init__.py` | 672 B | - | 相同 |
| `app/repositories/__init__.py` | 335 B | - | 相同 |
| 其余 11 个文件 | - | - | 不同 |

**报告的「基线声明」因此不适用于当前代码**：11 个文件在报告撰写后已有带 `[Audit 2026-12-07 #08 P2/P3]` / `[AUDIT FIX 2026-12-08 ...]` 标记的修复落地。本轮按当前代码重新定性，不采信报告的 FIXED/STILL-PRESENT 结论。

### 1.3 迁移链

```
000 -> 001 -> 002 -> 003 -> 004 -> 005 -> 006 -> 007 -> 008   (head = 008)
```

`009` 尚不存在。**N40（是否补 `009` 建 `api_keys` / `audit_logs`）与本单元 #15（TOCTOU 需 partial unique index）争用同一个 `009` 编号** —— 见 §6。

### 1.4 pytest 基线（修复前）

```
222 passed, 3 skipped, 1 warning in 171.44s
PYTEST_EXIT=0    PYTEST_PORT=49648
```

### 1.5 改动前文件哈希与行尾

| 文件 | 改动前 bytes | LF | CRLF | LONE_CR | BOM | ENDS_NL | 改动前 hash |
|---|---|---|---|---|---|---|---|
| `app/services/blockscout_service.py` | 24,960 | 563 | 0 | 0 | false | true | `f0bb2e429fae` |
| `app/services/websocket_manager.py` | 11,491 | 296 | 0 | 0 | false | true | `58315a6a5333` |
| `app/controllers/monitor.py` | 15,076 | 359 | 0 | 0 | false | true | `161c8a5f4f59` |
| `app/repositories/rule_repository.py` | 9,629 | 271 | 0 | 0 | false | true | `158c7871eaba` |
| `app/services/risk_engine.py` | 21,963 | 582 | 0 | 0 | false | true | `b430033981c0` |

5 个文件全部纯 LF / 无 BOM / 无孤立 CR / 以换行结尾。

## 2. 15 条 P2/P3 逐条定性

| # | 报告行 | 标题（缩写） | 修复前判定 | 本轮处置 | 修复后判定 |
|---|---|---|---|---|---|
| 1 | `:122` | 断路器半开探针标记可能永久锁死 | FIXED | 无 | FIXED |
| 2 | `:155` | 确定性 4xx 计入熔断失败 | FIXED（残余） | 无 | FIXED + 残余 1 项 |
| 3 | `:175` | SSRF 白名单含回环 + 后缀匹配 | FIXED（残余） | 无 | FIXED + 残余 1 项 |
| 4 | `:201` | Blockscout 响应体无大小上限 | **STILL PRESENT** | **F1** | **FIXED** |
| 5 | `:217` | 生产引擎规则集无界 | FIXED（残余） | **F3** | FIXED + 残余 1 项 |
| 6 | `:241` | `create_or_update` 回滚整个请求级事务 | FIXED | 无 | FIXED |
| 7 | `:258` | 缓存先于数据库写入 | FIXED | 无 | FIXED |
| 8 | `:280` | 30 msg/min 限速吞掉初始快照 | **STILL PRESENT** | **F2** | **FIXED** |
| 9 | `:310` | `get_new_since` 返回无界结果集 | FIXED | 无 | FIXED |
| 10 | `:335` | `broadcast_to_address` 比较未校验 `risk_score` | FIXED | 无 | FIXED |
| 11 | `:353` | `is_sanctioned` 抛未处理异常中断整次计算 | FIXED | 无 | FIXED |
| 12 | `:312` | 未知 tier 抛 `ValueError` 导致 3 次重试 + DLQ | FIXED | 无 | FIXED |
| 13 | `:394` | `risk_engine.py` 死代码 / 遮蔽 `AlertService` / 底部导入 | **STILL PRESENT** | **F4** | **PARTIAL** |
| 14 | `:417` | `address_repository.search` 在无索引列上计数与排序 | FIXED（残余） | 无 | FIXED + 残余 1 项 |
| 15 | `:438` | 举报去重 check-then-act（TOCTOU）无数据库约束 | **STILL PRESENT** | 不修 | **STILL PRESENT** |

### 2.1 修复前判定的关键依据

**#1 FIXED** —— `blockscout_service.py` 的 `try:` 现在包住 `connect()` + SSRF 校验 + semaphore 块，外层 `finally: self._half_open_probe_active = False`。

**#2 FIXED（残余：429 不再计入）** —— `if status_code >= 500: await self._record_failure()`；报告建议 `>=500 or ==429`，当前 429 只重试不计入熔断。

**#3 FIXED（残余：仍允许 `http`）** —— `localhost` / `127.0.0.1` 已从白名单移除，改为精确主机匹配（10 个具体主机），并新增 `_is_blocked_ip_host`（拒绝 loopback / private / link-local / reserved / unspecified / multicast）。探针实测该函数对 `127.0.0.1` 返回 True，且 `BlockscoutService.__init__` 会因 `BLOCKSCOUT_BASE_URL 'http://127.0.0.1:<port>' is not in the allowed whitelist` 抛错 —— 这本身是 SSRF 修复生效的证据。

**#5 FIXED（残余：`create` 无条数上限）** —— `rule_repository.py:53` `MAX_ACTIVE_RULES = 50` + `.limit(...)`。

**#6 FIXED** —— `address_repository.py:140` `async with self.db.begin_nested():`（SAVEPOINT）；`rule_repository.py` 的 `create` / `update` 同。

**#7 FIXED** —— `risk_engine_service.py` 的 `create_or_update` 在 `set_json` 之前完成数据库写入。

**#9 FIXED** —— `transaction_repository.py:30-31` `DEFAULT_NEW_SINCE_LIMIT = 1000` / `MAX_NEW_SINCE_LIMIT = 10000` + `.limit(effective_limit)`。

**#10 FIXED** —— `websocket_manager.py` `float(raw_risk_score)` + `except (TypeError, ValueError)` 返回 0 并告警 + `math.isfinite` 检查。

**#11 FIXED** —— `SanctionedListStrategy.evaluate` 用 `try/except Exception` 包住 `chain_registry_service.is_sanctioned(...)`，降级 `onchain = None` 回退 DB 标签；`chain_registry_service` 改为共享客户端 + 全局信号量 + 请求级 deadline + 熔断器。

**#12 FIXED** —— `risk_sync_service.py` `try: RiskLevel(str(tier).upper()) except (ValueError, AttributeError): level = _level_from_score(score)` + `risk_sync_unknown_tier_degraded` 告警。

**#14 FIXED（残余：count 查询仍无界）** —— 新迁移 `backend/alembic/versions/007_address_risks_risk_indexes.py` 创建 `ix_address_risks_risk_score`；`backend/app/models.py:203` 同步声明 `Index("ix_address_risks_risk_score", "risk_score")`。

### 2.2 P0 交叉确认（不在 15 条范围内）

`backend/app/models.py:289` `value = Column(Numeric(78, 18), nullable=False)` —— 原 `Numeric(36,18)` 已改，**P0 已消除**。

## 3. 本轮改动

### F1 —— Blockscout 响应体有界读取（对应 #4，P2）

**修复前**（`blockscout_service.py`，`_request` 内）：

```python
response = await self._client.request(
    method=method, url=url, params=params, json=json_data
)
response.raise_for_status()
await self._record_success()
return response.json()
```

`self._client.request(...)` 会把上游响应体**整体读进内存**，全文无 `max_response_size` / `aiter_bytes` / `stream`。探针 v1 实测 `MAX_RESPONSE_BYTES` 属性为 `null`，12 MiB 的 `/big` 响应被完整读取后才在 JSON 解析阶段失败。

**修复后**：

1. 新增 `import json`。
2. 新增模块级异常 `_ResponseTooLarge(BlockscoutAPIException)`，`status_code=413`。选 413 而非 5xx 是因为 `_should_retry_blockscout` 只对 `status >= 500 or status == 429`（及无状态码）重试，而「响应体过大」是确定性结果 —— 重试只会把同一份超大 body 再拉一遍，白白放大带宽与内存峰值。
3. 新增类常量 `MAX_RESPONSE_BYTES = 8 * 1024 * 1024`（8 MiB）。实测 Blockscout v2 的地址 / 交易 / 转账端点响应在 737 B 到 533,272 B 量级（§4.10），8 MiB 对这 3 个**已实测**端点留足余量；`/internal-transactions` 未取得尺寸，该端点的余量**未证实**。
4. 新增静态方法 `_read_bounded(response, limit)`：`Content-Length` 预检 + `aiter_bytes()` 逐块累计，超限立即 `raise _ResponseTooLarge(limit)`。**只做预检不够** —— `Content-Length` 可能缺失、被伪造，或在 gzip 解压后实际字节数远大于声明值。返回 `bytearray` 而非 `bytes`：首版用 `list[bytes]` + `b"".join()`，拼接瞬间同时持有两份完整 body（峰值约 2 x limit）；`bytearray` 增量扩容只持有一份，且 `json.loads` / `bytes.decode` 都接受 `bytearray`，无需再拷贝。首版签名带 `url` 参数但从未使用，触发 ruff `ARG004`（`pyproject.toml` 选中了 `ARG`），已删除（见 §4.7）。
5. `_request` 内改为 `async with self._client.stream(...) as response:`，读取 `status_code` 与有界 body，退出 `async with` 后再处理。
6. 4xx / 5xx 分支改为读 `status_code` 与 `body[:200].decode("utf-8", errors="replace")`，**不再使用 `raise_for_status()` / `response.text` / `response.json()`**（stream 模式下未读响应访问 `.text` 会抛 `ResponseNotRead`）。
7. 异常处理顺序改为 `except _ResponseTooLarge` -> `except httpx.RequestError` -> `except BlockscoutAPIException: raise` -> `except Exception`。顺序错了会导致自己抛的 `BlockscoutAPIException` 被兜底分支二次包装并重复计入熔断。

### F2 —— WebSocket 初始快照不再被限速吞掉（对应 #8，P2）

**修复前**：`websocket_manager.py:37` `MAX_MESSAGES_PER_MINUTE = 30`；`send_message` 对**所有**出站帧应用 `_check_message_rate`；`monitor.py` 建连后发 1 条 `connected` + 每个订阅地址 1 条 `initial_risk`（上限 `_MAX_SUBSCRIPTION_ADDRESSES = 100`）且**不检查返回值**；无 `subscription_truncated` 帧。订阅超过 29 个地址时，初始快照被静默丢弃 —— 表现为「订阅成功但收不到任何风险数据」。

**修复后**：

1. `send_message` 新增 **keyword-only** 参数 `*, bypass_rate_limit: bool = False`。必须 keyword-only —— `tests/test_api_pending.py:48/56` 与 `tests/test_loop_regressions.py:279` 都用位置参数传 `client_id` / `message`。
2. `monitor.py` 对 `connected` 帧与 `initial_risk` 快照帧传 `bypass_rate_limit=True`（静态 AST 核验：恰好 2 处）。这些帧由服务端生成、条数已被订阅上限约束，限速对它们没有防护意义。
3. 快照循环改为 `for index, address in enumerate(address_list)`，检查 `send_message` 返回值；返回 False 时（`send_message` 内部已 `disconnect()`）打 `websocket_initial_snapshot_aborted` 告警并 `break` —— 原实现不检查返回值，会对剩余地址继续做无用的数据库查询。
4. **未新增 `subscription_truncated` 帧**：绕过限速后，速率限制已不可能丢弃快照帧；`send_message` 返回 False 的唯一剩余路径是连接已断（发送超时或异常），此时客户端已不可达，发通知帧是死代码。本轮在审计死代码（#13），不新增死代码。

### F3 —— 规则集截断必须告警（对应 #5 残余，P2）

**修复前**：`get_active_rules` 用 `.limit(self.MAX_ACTIVE_RULES)` 静默截断，管理员无法得知自己的低优先级规则没参与评分。

**修复后**：改为 `.limit(self.MAX_ACTIVE_RULES + 1)` 多取 1 条用于判定，`len(rules) > MAX_ACTIVE_RULES` 时截回 50 并打 `active_rules_truncated` 告警。

**为什么不能只看 `len(rules) >= MAX_ACTIVE_RULES`** —— 那分不清「恰好有 50 条」和「还有更多被截掉」，前者会天天误报。

**返回的规则集与修复前完全一致**（仍是按 priority 排序的前 50 条），`risk_engine_service.py:509` 的调用方行为不变。

### F4 —— `risk_engine.py` 导入上提 + 弃用横幅（对应 #13，P3，部分修复）

**修复前**（`:582`，文件最后一行）：

```python
# 辅助函数
# [HIGH Fix #10] 删除自定义 cast() 函数，使用 sqlalchemy 内置 cast
# 文件顶部已导入 cast，以下导入确保正确引用
from sqlalchemy import Numeric, cast as sa_cast  # noqa: E402
```

顶部注释「文件顶部已导入 cast」**与事实不符** —— 顶部只有 `from sqlalchemy import select, func`。而 `:316` 的 `_check_large_transfers` 确实依赖 `sa_cast`：

```python
sa_cast(Transaction.value, Numeric) >= threshold_wei
```

**修复后**：

1. 顶部导入改为 `from sqlalchemy import Numeric, cast as sa_cast, func, select`（符合 `pyproject.toml` 的 `[tool.ruff.lint.isort]` 默认 `order-by-type` 排序：常量 / 类在前，函数在后）。
2. 删除底部导入，替换为说明性注释。
3. 模块 docstring 增加 `.. deprecated::` 横幅，写明：生产引擎是 `app.services.risk_engine_service`；`RiskEngine` 无任何生产调用方（`app/` 下对 `risk_engine` 的引用全部是注释，唯一真实导入方是 `tests/test_risk_engine.py`）；列出 3 项已知问题；明确「请勿在新代码中引用，也不要在此处修业务逻辑」。

**未做的部分**（见 §6）：不删除该模块（本机安全策略禁止删除命令）；不改 `_get_active_rules` 的链过滤（死代码上的大改动，且 `test_risk_engine.py` 可能断言现状）；不处理 `AlertService` 遮蔽。

### N49 —— 成功记录早于 JSON 解析，熔断计数可被永久归零（本轮新发现，已修）

**修复前**：`await self._record_success()` 在 `return response.json()` **之前**。上游返回 `200 + 非法 JSON` 时，`_record_success()` 先把 `_failure_count` 清零，随后的 `json.JSONDecodeError` 被 `except Exception` 捕获再 `+1` —— 计数永远在 0/1 之间摆动，**连续 5 次「200 + 坏 body」也开不了断路器**（阈值 `_circuit_threshold = 5`）。

**探针 v1 实测**：`/badjson` 的 `failure_before = 2` -> `failure_after = 1`（计数被清零而非递增）。

**修复后**：`_record_success()` 移到 `json.loads(body)` 成功之后；解析失败走独立的 `except (json.JSONDecodeError, UnicodeDecodeError)` 分支，`_record_failure()` 后抛 `BlockscoutAPIException(status_code=502)`。

**探针 v2 实测**：`/badjson` 的 `failure_before = 2` -> `failure_after = 3`。

### N50 —— `update_subscription` 可无限重置 WebSocket 速率窗口（本轮新发现，已修）

**修复前**：`monitor.py` 的 `update_subscription` 分支执行 `manager.disconnect(client_id)` 后立刻 `manager.connect(websocket, client_id, new_subscription)`。`disconnect()` 删除 `_client_message_counts[client_id]`，`connect()` 重新置为 `[]` —— 客户端只要交替发送 `update_subscription` 就能无限重置 30 条/分钟窗口，限速形同虚设。

**修复后**：

1. `disconnect` 新增 keyword-only 参数 `*, keep_rate_limit: bool = False`（默认 False = 既有行为不变）；为 True 时保留速率窗口。
2. `connect()` 把 `self._client_message_counts[client_id] = []` 改为 `setdefault(client_id, [])`。
3. `monitor.py` 的 `update_subscription` 分支改用 `manager.disconnect(client_id, keep_rate_limit=True)`（静态 AST 核验：恰好 1 处）。

真正断开（`disconnect()` 默认路径）仍会清空窗口，不产生计数器泄漏。

## 4. 验证

### 4.1 全量 pytest（最终）

```
254 passed, 3 skipped, 1 warning in 171.03s (0:02:51)
PYTEST_EXIT=0    PYTEST_PORT=51386
```

修复前基线 `222 passed, 3 skipped`；本轮新增 32 条回归测试（§4.9），
`222 + 32 = 254` —— **逐项吻合，零回归**。

**被取代的上一轮**（测试文件尚为 30 条时）：`252 passed, 3 skipped, 1 warning in 171.86s`
/ `PYTEST_EXIT=0` / `PYTEST_PORT=65439`。该轮之后只补了 2 条绝对字节数用例（§4.8 第 2 轮），
未改动任何产品代码。

中间态（仅 F1-F4 / N49 / N50、尚未加回归测试）也跑过一次：
`222 passed, 3 skipped, 1 warning in 171.22s` / `PYTEST_PORT=57379`，
与修复前基线（`222 passed, 3 skipped, 1 warning in 171.44s`）逐项一致。

### 4.2 静态契约校验（`.verify/scratch/check-f11-static.py`）

| 检查项 | 结果 |
|---|---|
| 5 个文件 `py_compile` | 全部 OK |
| `BlockscoutService` 无重复方法名（`test_p2p3_fixes.py:217-239`） | true（19 个方法，重复列表为空） |
| `get_address_info` 仍在方法列表中 | true |
| `_record_success` / `_record_failure` 是 coroutine function（`test_p2p3_fixes.py:286-292`） | true / true |
| `MAX_RESPONSE_BYTES` | 8388608 |
| `_ResponseTooLarge` 是 `BlockscoutAPIException` 子类 | true |
| `send_message` 参数列表 | `["self", "client_id", "message", "bypass_rate_limit"]` |
| `bypass_rate_limit` 是 KEYWORD_ONLY / 默认值 | true / false |
| `keep_rate_limit` 是 KEYWORD_ONLY / 默认值 | true / false |
| legacy `RiskEngine` / `AlertService` / `sa_cast` / `Numeric` 仍可导入 | true / true / true / true |
| legacy 底部导入语句已移除 | true |

### 4.3 探针 v2 —— Blockscout 有界读取与熔断记账（`.verify/scratch/probe-f11-blockscout-v2.py`）

本地 `ThreadingHTTPServer`，探针专用覆盖 `bs._ALLOWED_BLOCKSCOUT_HOSTS = frozenset({'127.0.0.1'})` 与 `bs._is_blocked_ip_host = lambda hostname: False`（生产代码对 `127.0.0.1` 返回 True，这本身是 SSRF 修复生效的证据）。直接调 `svc._request(...)`（绕过 `@retry`），记录 `_failure_count` 前后值。

| 路径 | 载荷 | failure 前 -> 后 | 结果 | 服务端实写字节 |
|---|---|---|---|---|
| `/small` | 32 B 合法 JSON | 0 -> 0 | ok，keys `["items","ok"]` | 32 |
| `/big` | 12 MiB，带 `Content-Length` | 0 -> 1 | `_ResponseTooLarge`，status 413 | null（预检即中止，body 未读） |
| `/chunked-big` | 12 MiB，chunked 无 `Content-Length` | 1 -> 2 | `_ResponseTooLarge`，status 413 | null |
| `/gzip-big` | 12 MiB 解压后，线上仅 ~54 KB | 2 -> 3 | `_ResponseTooLarge`，status 413 | 54,929（逐块累计在解压后超限） |
| `/at-limit` | 恰好 8,388,608 B 合法 JSON | 3 -> 0 | ok，`a_len = 8388600` | 8,388,608 |
| `/over-by-one` | 8,388,609 B | 0 -> 1 | `_ResponseTooLarge`，status 413 | null |
| `/notfound` | 404 | 1 -> 1 | `BlockscoutAPIException` 404，**不计入熔断** | 23 |
| `/servererror` | 500 | 1 -> 2 | `BlockscoutAPIException` 500，计入熔断 | 18 |
| `/badjson` | 200 + 非法 JSON | 2 -> **3** | `BlockscoutAPIException` 502 | 15 |
| SSRF `http://evil.example.com/api` | - | - | blocked，`BlockscoutAPIException` | - |

要点：

- **边界是闭区间** —— 恰好 8,388,608 B 放行，8,388,609 B 拒绝（判定条件 `total > limit`）。
- **`/gzip-big` 证明只做 `Content-Length` 预检不够** —— 线上只有 ~54 KB，预检通过，解压后逐块累计才超限。
- **`/badjson` 由 `2 -> 1`（修复前）变为 `2 -> 3`（修复后）** —— N49 已修。
- **`/at-limit` 成功后计数 3 -> 0** —— `_record_success()` 仍在正常路径上重置计数。
- 4xx 仍不计入熔断（`test_p2p3_fixes.py` 与 #2 的既有行为保持）。

### 4.4 探针 —— WebSocket 初始快照与速率窗口（`.verify/scratch/probe-f11-ws.py`）

| 场景 | 结果 |
|---|---|
| F2：1 条 `connected` + 100 条 `initial_risk`，全部 `bypass_rate_limit=True` | 全部送达，线上 101 帧，速率窗口占用 **0** |
| 对照基线：同样 100 条，**不**绕过 | 仅 30 条送达（`MAX_MESSAGES_PER_MINUTE = 30`）—— 复现 #8 原始缺陷 |
| N50：打满 30 条后 `disconnect(keep_rate_limit=True)` + `connect()` | 窗口 30 -> 30；再发 10 条 **0 条**送达（修复前会全部放行） |
| 对照：打满 30 条后真正 `disconnect()` + `connect()` | 窗口清空，再发 5 条 **5 条**送达 —— 真断开仍重置 |
| 静态 AST：`monitor.py` 中 `bypass_rate_limit=True` / `keep_rate_limit=True` 调用数 | 2 / 1（与预期一致） |

### 4.5 探针 —— 规则截断告警（`.verify/scratch/probe-f11-rules.py`）

用 stub `AsyncSession` 模拟不同活跃规则数，拦截模块 `logger.warning`（structlog，不能用 stdlib handler 捕获）：

| 库中活跃规则数 | 返回条数 | 期望 | 是否告警 | SQL LIMIT |
|---|---|---|---|---|
| 0 | 0 | 0 | 否 | 51 |
| 1 | 1 | 1 | 否 | 51 |
| 49 | 49 | 49 | 否 | 51 |
| 50 | 50 | 50 | **否**（恰好 50 条不算截断） | 51 |
| 51 | 50 | 50 | **是** `active_rules_truncated` | 51 |
| 120 | 50 | 50 | **是** `active_rules_truncated` | 51 |

告警载荷：`limit=50` + `hint="more than MAX_ACTIVE_RULES active rules exist; lower-priority rules are skipped by risk evaluation"`。

### 4.6 行尾与编码（修复后）

| 文件 | bytes | LF | CRLF | LONE_CR | BOM | ENDS_NL | hash |
|---|---|---|---|---|---|---|---|
| `app/services/blockscout_service.py` | 29,490 | 648 | 0 | 0 | false | true | `87dd75960c4d` |
| `app/services/websocket_manager.py` | 13,137 | 323 | 0 | 0 | false | true | `a6a7da9c2a81` |
| `app/controllers/monitor.py` | 16,108 | 377 | 0 | 0 | false | true | `b63959adbfa1` |
| `app/repositories/rule_repository.py` | 10,423 | 285 | 0 | 0 | false | true | `ff2c6af5c4b0` |
| `app/services/risk_engine.py` | 23,353 | 603 | 0 | 0 | false | true | `09d2cdddc930` |
| `tests/test_audit2026_f11_services.py`（新增） | 18,744 | 517 | 0 | 0 | false | true | `d2e88b15bd4f` |

全部纯 LF / 无 BOM / 无孤立 CR / 以换行结尾，与改动前约定一致。

### 4.7 ruff lint（本轮引入 0 条）

用 `uv tool run ruff@0.14.0 check`（**不写入 venv**）对 5 个改动文件跑 lint，并与**快照基线**逐条对比：

| 文件 | 快照基线 | 修复后 | 差异 |
|---|---|---|---|
| `app/services/blockscout_service.py` | 0 | 0 | 0 |
| `app/services/websocket_manager.py` | 0 | 0 | 0 |
| `app/controllers/monitor.py` | 0 | 0 | 0 |
| `app/repositories/rule_repository.py` | 51 | 52 | +1 |
| `app/services/risk_engine.py` | 108 | 107 | -1 |
| **合计** | **159** | **159** | **0** |

规则码分布（快照 -> 修复后）：`UP035` 5->5 / `W293` 86->86 / `UP045` 21->22 / `UP006` 24->24 / `E712` 3->3 / `I001` 2->1 / `W291` 7->7 / `ARG002` 1->1 / `UP017` 10->10。

**`risk_engine.py` 的 -1** 是 F4 删掉底部 import 后消失的 `I001`。

**`rule_repository.py` 的 +1 是 `UP045`，与本轮无关** —— 实测当前文件有 15 处 `Optional`、快照 14 处，多出的那一处是 `safe_audit_principal(value: Optional[str])`（当前第 27 行），属**本会话之前**落地的 `[AUDIT FIX 2026-12-08 P1]`（API Key 净化）。本轮 F3 未新增任何类型注解。

**本轮唯一引入过的 lint 错误是 `ARG004`**：首版 `_read_bounded(response, limit, url)` 的 `url` 从未被使用（`pyproject.toml` 的 `[tool.ruff.lint]` 选中了 `ARG`）。已通过删除该参数消除，之后三个原本干净的文件（`blockscout_service.py` / `websocket_manager.py` / `monitor.py`）保持 **ruff 零错误**。

### 4.8 变异验证（确认测试真的能抓住缺陷）

共做 **3 轮**变异，每轮把部分修复临时回退后重跑新增回归测试，再还原并校验哈希。

**第 1 轮 —— 回退 N49 + N50（4 处 edit）**

```
3 failed, 27 passed
FAILED test_success_not_recorded_before_json_parse        assert 1 == 5
FAILED test_update_subscription_preserves_rate_window     assert 0 == 30
FAILED test_monitor_update_subscription_keeps_rate_limit  assert 0 == 1
```

**第 2 轮 —— 回退 F1 常量 + F2 守卫 + F3 整体（3 处 edit）**

把 `MAX_RESPONSE_BYTES` 改成 `1 << 30`、`send_message` 的 `if not bypass_rate_limit and not self._check_message_rate(...)` 改回 `if not self._check_message_rate(...)`、`get_active_rules` 改回 `.limit(self.MAX_ACTIVE_RULES)` 并删掉告警：

```
8 failed, 22 passed
FAILED test_max_response_bytes_is_eight_mib
FAILED test_initial_snapshot_bypasses_rate_limit
FAILED test_get_active_rules_no_warning_at_or_below_limit[0/1/49/50]   assert 50 == 51
FAILED test_get_active_rules_warns_on_truncation[51/120]               assert [] == [active_rules_truncated]
```

**第 2 轮暴露的测试弱点（已修）** —— `MAX_RESPONSE_BYTES` 改成 1 GiB 时，`test_read_bounded_rejects_streamed_body_over_limit` 与 `test_request_raises_and_counts_failure_on_oversized_body` **照常通过** —— 它们的 body 尺寸取自同一个常量 `LIMIT = BlockscoutService.MAX_RESPONSE_BYTES`，常量调大后 body 也跟着变大，断言自洽。唯一失败的 `test_max_response_bytes_is_eight_mib` 只是**同义反复**地断言常量值，不构成行为守卫。

因此补了 2 条**绝对字节数**用例（`test_request_rejects_body_over_eight_mib_absolute` / `test_request_accepts_body_under_eight_mib_absolute`，body 固定 12 MiB / 4 MiB，不引用常量）。

**第 3 轮 —— 只把 `MAX_RESPONSE_BYTES` 改成 `1 << 30`，验证新守卫有效**

```
2 failed, 30 passed
FAILED test_max_response_bytes_is_eight_mib               assert 1073741824 == 8388608
FAILED test_request_rejects_body_over_eight_mib_absolute   期望 _ResponseTooLarge，实得 502
```

新的绝对尺寸用例**确实失败** —— 它拿到的是 `BlockscoutAPIException: Invalid JSON response`（12 MiB 的 `x` 被完整读入并送进 `json.loads`），而不是 `_ResponseTooLarge`。

**还原校验** —— 3 轮全部还原后哈希与变异前逐字节一致：`blockscout_service.py` `87dd75960c4d`、`websocket_manager.py` `a6a7da9c2a81`、`monitor.py` `b63959adbfa1`、`rule_repository.py` `ff2c6af5c4b0`。

**结论：新增测试不是「跟着实现写」的绿灯 —— F1 / F2 / F3 / N49 / N50 五处修复全部有对应守卫，缺陷回归时会失败。**

### 4.9 新增回归测试

`backend/tests/test_audit2026_f11_services.py`（18,744 B / 517 LF / 纯 LF / 无 BOM / hash `d2e88b15bd4f`），**32 条用例全通过**（单独运行 `32 passed, 1 warning in 0.51s` / `PYTEST_EXIT=0` / `PYTEST_PORT=53875`，本轮复测；首测为 0.54s）。环境：Python 3.12.14 / SQLAlchemy 2.0.27 / httpx 0.27.0。覆盖：

- **F1** —— `_read_bounded` 的 `Content-Length` 预检 / 闭区间边界 / chunked 逐块累计 / 非整数 `Content-Length`；`_ResponseTooLarge` 是 `BlockscoutAPIException` 子类且 413 不可重试；超限计入熔断失败；SSRF 仍被拦截；**2 条绝对字节数用例**（12 MiB 必拒 / 4 MiB 必收）钉住 8 MiB 上限本身，不随常量变化而自洽（见 §4.8 第 2 轮）。
- **N49** —— `200 + 非法 JSON` 让 `_failure_count` 4 -> 5 并打开断路器；成功路径仍重置计数；4xx 不计入 / 5xx 计入；stream 模式下错误响应片段仍可读（不触发 `ResponseNotRead`）。
- **F2 / N50** —— 100 地址初始快照全送达（101 帧、窗口占用 0）；不绕过时仍恰好 30 条；两个新参数均为 keyword-only；`keep_rate_limit` 保留窗口 / 真断开清空窗口。
- **F3** —— 0 / 1 / 49 / 50 条不告警、51 / 120 条告警，SQL `LIMIT` 为 51。
- **F4** —— `risk_engine.py` 模块底部无 import；`RiskEngine` / `AlertService` / `sa_cast` / `Numeric` 仍可导入且 `sa_cast is sqlalchemy.cast`；含 `.. deprecated::` 横幅。
- **monitor.py 接线** —— `bypass_rate_limit=True` 恰好 2 处、`keep_rate_limit=True` 恰好 1 处。

HTTP 层用 `httpx.MockTransport` 驱动，不发起真实网络请求。

**已消除的脆弱依赖** —— 首版 `_StubSession` 用 `statement._limit_clause.value`（SQLAlchemy 私有属性）读取 LIMIT 值，版本升级可能改名导致 6 条用例同时失败。现改为公开 API `statement.compile().params`，并在 docstring 钉住 SQLAlchemy 2.0.27。

### 4.10 真实 Blockscout v2 响应体尺寸实测（验证 8 MiB 上限）

经 `http://127.0.0.1:7897` 代理对 `https://eth.blockscout.com/api/v2` 发起真实 GET，选取高活跃地址 `0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045`：

| 端点 | HTTP | Content-Length |
|---|---|---|
| `/addresses/{addr}` | 200 | 737 B |
| `/addresses/{addr}/transactions` | 200 | 522,185 B |
| `/addresses/{addr}/token-transfers` | 200 | 533,272 B |
| `/addresses/{addr}/internal-transactions` | - | 60 s 超时（上游延迟，未取得尺寸） |

观测到的最大响应体 **533,272 B ≈ 0.51 MiB**，比 `MAX_RESPONSE_BYTES = 8 MiB` 低 **15.7 倍**。本代码实际调用 4 个端点，**其中 3 个已实测**（`/addresses` / `/transactions` / `/token-transfers`），均远低于上限；第 4 个 `/internal-transactions` 未取得尺寸，因此「8 MiB 对全部 4 个端点留足余量」**未被证实**。

**未覆盖**：本次请求未带 `Accept-Encoding: gzip`（服务端返回 `ENCODING=` 为空），gzip 膨胀路径只在本地探针（`/gzip-big`）验证过；`internal-transactions` 未取得实测尺寸。

## 5. 本轮新发现汇总

| 编号 | 严重度 | 位置 | 描述 | 状态 |
|---|---|---|---|---|
| N49 | P2 | `blockscout_service.py` `_request` | `_record_success()` 早于 `response.json()`，200 + 坏 JSON 让熔断计数在 0/1 摆动，永不达阈值 | **已修** |
| N50 | P2 | `monitor.py` `update_subscription` + `websocket_manager.py` | `disconnect()` + `connect()` 清空速率窗口，客户端可无限重置 30 条/分钟限速 | **已修** |

两条都是探针在验证既有修复时顺带暴露的，原报告未记录。

N50 的修复只覆盖「同一连接内 `update_subscription`」这一条路径；**断开重连仍会重置速率窗口**，见 §6.1 的 N50 残余。

## 6. 未修项与待决策

### 6.1 本轮不修（需用户拍板）

**#15 举报去重 TOCTOU（P3）** —— `001_initial.py:187-190` 只有 4 个非唯一索引（`address` / `status` / `report_type` / `reporter_wallet`）；`008_address_report_review.py` 只加审核列；全仓无 partial unique index；`address_repository.py:332` 仍是 `query.limit(1)` 的 check-then-act。

不修的三个原因：

1. 修复需要新增迁移 `009`，而 **N40（是否补 `009` 建 `api_keys` / `audit_logs`）正占用同一个编号** —— 需用户决定 `009` 归谁，或是否拆成 `009` + `010`。
2. partial unique index 在**存量重复数据**上会创建失败；本机无生产库，无法评估存量重复量，也无法验证清理脚本。
3. 属 schema 变更，超出「本轮只改本地代码」的授权边界。

**#13 的剩余部分（P3）** —— `risk_engine.py` 仍是死代码；本文件内的 `AlertService` 仍遮蔽 `app.services.alert_service` 的同名类；`_get_active_rules` 的链过滤仍与生产引擎不一致。

不修的原因：删除被本机安全策略禁止（`Remove-Item` / `rm` / `del` / `rmdir` / `git clean` 全部被拒）；改链过滤属死代码上的大改动且 `tests/test_risk_engine.py` 可能断言现状。本轮只做「导入上提 + 弃用横幅」，把风险显式化。

**#2 残余** —— 429 仍只重试、不计入熔断失败。报告建议 `>= 500 or == 429`。当前行为：429 会被 tenacity 重试 3 次（`_should_retry_blockscout` 认 429），但不推进熔断计数 —— 上游持续限流时断路器不会打开。是否改为计入熔断需用户决定（会缩短上游恢复后的可用时间）。

**#3 残余** —— `_validate_blockscout_url` 仍允许 `http` scheme。若 `BLOCKSCOUT_BASE_URL` 配成 `http://`，`Authorization: Bearer <API_KEY>` 会明文发出。是否在生产强制 `https` 需用户决定（可能打断存量 `http` 部署）。

**#5 残余** —— `RuleRepository.create` 无条数上限：可以无限创建规则，只是 `get_active_rules` 只取前 50 条。本轮已加截断告警（F3），但没有阻止创建。是否在 `create` 时拒绝（当活跃规则数 >= 50）需用户决定（会改变 API 行为）。

**#14 残余** —— `address_repository.search` 的 count 查询仍无界（未改 keyset 分页）。排序列已加索引（`007` 迁移），但 `COUNT(*)` 仍会全表扫描。是否改 keyset 分页需用户决定（会改变分页契约）。

**N50 残余 —— 速率窗口按连接计，重连即重置（本轮新发现，未修）** —— `monitor.py:155` 每次建连新铸 `client_id = f"ws_{secrets.token_urlsafe(16)}"`；`websocket_manager.py:47` 的 `self._client_message_counts: dict[str, list[datetime]]` 以 `client_id` 为键。N50 堵住了「同一连接内 `update_subscription` 重置窗口」这条路，但**客户端断开重连会拿到全新 `client_id` 与干净窗口**，30 条/分钟限速仍可被「断开重连」绕过。

现存缓解（实测）：(1) 必须通过 API Key 认证（`verify_api_key`，失败带 100-500 ms 随机延迟）；(2) 全局连接上限 `MONITOR_MAX_CONNECTIONS = 100`（`config.py:289` 默认值，`websocket_manager.py:67` 判定）；(3) 未认证并发闸门 `_MAX_PENDING_AUTH` + 10 s 认证超时；(4) `finally: manager.disconnect(client_id)`（`monitor.py:364`）在真正断开时删除窗口条目，**无内存泄漏**。

**缺失** —— 全仓无按 API Key / 来源 IP 维度的连接数上限或消息限速：`monitor.py` 与 `websocket_manager.py` 均未读取 `websocket.client.host`（`request.client.host` 只出现在 `controllers/contact.py:190` 与 `core/security.py:1006,1145`）。

**与 F2 的叠加** —— F2 让每次建连的握手帧 + 初始快照帧绕过限速（最多 101 帧）。重连循环因此同时是「限速绕过」与「出站放大」向量，只受全局 100 连接上限与认证成本约束。是否改为按 API Key / 来源 IP 维度限速需用户决定（会改变限速语义与 `get_stats()` 形状）。

### 6.2 环境限制导致无法验证

- 无 Docker / 无 PostgreSQL 服务 / 无 bash / 无 kubectl / 无 forge / 无 pwsh —— 迁移与部署的**运行时**结论只能停在静态分析。**例外**：已用 `pgserver` 在本机起临时 PostgreSQL 并跑通 backend 全量 pytest。
- 无 git —— 唯一回滚手段是只读快照 `.audit-backup-20261207`。
- `MAX_RESPONSE_BYTES = 8 MiB` 是类常量，未接 `settings`；是否改为可配置需用户决定（需连带改 `app/config.py` 与 `.env` 模板）。

## 7. 破坏性变更与需用户知悉

### 7.1 行为变更（对外可见）

1. **Blockscout 响应体超过 8 MiB 现在抛 `BlockscoutAPIException(status_code=413)` 且不重试**。修复前会读完整个 body 再在 JSON 解析阶段抛 502（并重试 3 次）。若某个上游端点真的返回 > 8 MiB 的合法响应，该调用现在会失败 —— 需要确认生产 Blockscout 实例的最大响应体尺寸。
2. **`200 + 非法 JSON` 现在会计入熔断失败**（修复前会先把计数清零）。上游持续返回坏 body 时，断路器会在 5 次后打开，Blockscout 停用 5 分钟（`CIRCUIT_TTL = 300`）。**告警规则若按 `blockscout_invalid_json` 计数，失败率会上升。**
3. **WebSocket 订阅数 > 29 的客户端现在会真正收到全部初始快照**（修复前只有前 30 条）。这会增加建连瞬间的出站流量：单连接最多 101 帧。
4. **`update_subscription` 不再重置速率窗口**（N50）。若某个客户端依赖「发 `update_subscription` 就能绕过限速」的既有行为，现在会被限速。

### 7.2 不改变契约的部分

- `get_active_rules` 返回的规则集与修复前**完全一致**（按 priority 排序的前 50 条），仅多一次 `LIMIT 51` 的取数与一条告警。
- `send_message` / `disconnect` 的新增参数都是 keyword-only 且默认 False，既有位置参数调用方（`tests/test_api_pending.py`、`tests/test_loop_regressions.py`）行为不变。
- `risk_engine.py` 仍可导入，`RiskEngine` / `AlertService` / `sa_cast` / `Numeric` 全部保留。
- 4xx 仍不计入熔断失败（#2 既有修复保持）。
- SSRF 白名单与 `_is_blocked_ip_host` 未改动。

## 8. 复现命令

```powershell
$root='C:\Users\wesleyyang\Documents\MiniMax\FidesOrigin'
$py="$root\backend\.venv\Scripts\python.exe"
$env:PYTHONIOENCODING='utf-8'

# 静态契约校验
& $py "$root\.verify\scratch\check-f11-static.py" "$root\backend"

# 探针 v2：Blockscout 有界读取 + 熔断记账
& $py "$root\.verify\scratch\probe-f11-blockscout-v2.py" "$root\backend"

# 探针：WebSocket 初始快照 + 速率窗口
& $py "$root\.verify\scratch\probe-f11-ws.py" "$root\backend"

# 探针：规则截断告警
& $py "$root\.verify\scratch\probe-f11-rules.py" "$root\backend"

# 全量 pytest（pgserver 起临时库，约 171 s）
& $py "$root\.verify\scratch\run-backend-pytest-args.py" tests

# 单文件 / 过滤：把 tests 换成具体路径
& $py "$root\.verify\scratch\run-backend-pytest-args.py" tests/test_audit2026_f11_services.py

# 哈希 / 行尾核验
$nodeDir="$root\.tools\node-v22.23.5-win-x64"
& "$nodeDir\node.exe" "$root\.verify\scratch\verify-f08-hashes.cjs" $root <rel...>
& "$nodeDir\node.exe" "$root\.verify\scratch\eol-check-f08.cjs" $root <rel...>
```

探针 B / C / D 的 `PROBE_*` 输出可直接与本文件 §4.3 / §4.4 / §4.5 的表格逐行对照。

**为什么用 `run-backend-pytest-args.py` 而不是 `run-backend-pytest.py`** —— 后者的 `subprocess.run(..., text=True, timeout=900)` **缺 `encoding="utf-8", errors="replace"`**，中文断言输出会让驱动脚本在 GBK 解码时抛 `UnicodeDecodeError` 并丢失失败明细；且它把目标硬编码为 `tests`。前者两者都已修正，本轮全部 pytest 运行均走前者。
