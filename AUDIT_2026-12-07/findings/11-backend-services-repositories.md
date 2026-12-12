# 审查单元 11：backend 服务层与仓储层

Audit complete — all 12 in-scope files read in full, plus supporting files for interface/claim verification.

## Files read

**In scope (read in full, line by line):**
- `backend/app/services/risk_engine.py` (583 lines) — legacy engine, not wired into DI
- `backend/app/services/risk_engine_service.py` (721) — production engine
- `backend/app/services/risk_sync_service.py` (381)
- `backend/app/services/blockscout_service.py` (528)
- `backend/app/services/websocket_manager.py` (229)
- `backend/app/services/alert_service.py` (128)
- `backend/app/services/chain_registry_service.py` (70)
- `backend/app/services/__init__.py` (18)
- `backend/app/repositories/address_repository.py` (335)
- `backend/app/repositories/rule_repository.py` (222)
- `backend/app/repositories/transaction_repository.py` (220)
- `backend/app/repositories/__init__.py` (11)

**Read for claim/interface verification only:** `app/models.py`, `app/schemas.py`, `app/validators.py`, `app/config.py`, `app/core/{di,lock_manager,message_queue,logging,exceptions}.py`, `app/services/cache_service.py`, `app/controllers/{addresses,rules,monitor}.py`, `app/database.py`, `alembic/versions/001_initial.py`, `alembic/versions/003_chain_keying.py`, `scripts/init-db.sql`, `scripts/seed-data.sql`, `FULL_CODE_AUDIT_2026-12-06.md`, `LOOP_AUDIT_REPORT_2026-12-06.md`.

## Findings

### [P0] `transactions.value` DECIMAL(36,18) cannot hold wei ≥ 1 ETH — every such transaction is silently lost, and the large-amount rule can never fire
- Location: `backend/app/repositories/transaction_repository.py:81` (value → wei `Decimal`), `backend/app/models.py:256` (`value = Column(Numeric(36, 18))`), `backend/app/services/risk_engine_service.py:675` (`value=str(value_wei)`), `backend/app/services/risk_engine_service.py:302` (threshold comparison), `backend/app/services/risk_engine_service.py:685` (swallowed failure)
- Code:
```python
# transaction_repository.py:81-97
        from decimal import Decimal as _Decimal
        try:
            value_decimal = _Decimal(str(value))          # wei, e.g. 10**20 for 100 ETH
            if not value_decimal.is_finite() or value_decimal < 0:
                raise ValueError(...)
        ...
            value=value_decimal,                          # -> Numeric(36,18)
```
```python
# risk_engine_service.py:669-686
                await self.transaction_repo.create(
                    ...
                    value=str(value_wei),
                )
            except Exception as e:
                logger.warning("transaction_persist_failed", tx_hash=tx_hash, error=str(e))
```
- Root cause: `Numeric(36, 18)` = 36 total digits with 18 after the point → at most 18 integer digits (max 999 999 999 999 999 999 ≈ 1e18). The code stores the value in **wei**, and 1 ETH = 1e18 wei already needs 19 integer digits. PostgreSQL raises `numeric field overflow` for any value ≥ 1e18. The column comment in `scripts/init-db.sql:127` (`value DECIMAL(36,18) -- 交易金额 (原生代币)`) suggests ETH was intended; the code stores wei. The same precision limit makes `cast(Transaction.value, Numeric) >= threshold_wei` (100 ETH = 1e20) unsatisfiable for any stored row.
- Impact: (a) every transaction with value ≥ 1 ETH is never persisted — the `DataError` is swallowed by `except Exception` at `risk_engine_service.py:685`, so the API still returns HTTP 200 with the analysis while the row is lost; (b) the `large_amount_transfer` strategy (default `threshold_eth: 100`) can never trigger on DB data — it is a dead rule; (c) the `>100 ETH` indicator in `analyze_transaction` works only because it uses the upstream value, not the DB.
- Fix: widen the column and align the unit, e.g. migration `ALTER TABLE transactions ALTER COLUMN value TYPE numeric(78,18)` (78 digits supports 1e60 wei) or store ETH as `numeric(36,18)` and keep wei in a separate `value_wei numeric(78,0)`; then compare using the same unit in `LargeTransferStrategy` (divide the threshold by `10**18` or compare against a wei column). Additionally, do not swallow persistence failures — at minimum log at `error` and surface `transaction_persist_failed` in the response/metrics.
- Confidence: confirmed

### [P1] `RiskFactor.weight` is bounded to 0..1 but `rule.risk_weight` is not clamped — one admin rule with weight > 1 makes *every* address risk calculation return 500
- Location: `backend/app/services/risk_engine_service.py:482` (factor construction), `backend/app/schemas.py:39` (`weight … le=1`), `backend/app/schemas.py:217` (`risk_weight … le=10`)
- Code:
```python
# risk_engine_service.py:479-487
                if score > 0:
                    total_score += score
                    risk_factors.append(RiskFactor(
                        name=rule.name,
                        weight=float(rule.risk_weight if rule.risk_weight is not None else 1.0),
                        score=float(score),
                        description=description or rule.description
                    ))
```
```python
# schemas.py:37-41
class RiskFactor(BaseModel):
    weight: float = Field(..., ge=0, le=1, description="权重")
    score: float = Field(..., ge=0, le=100, description="评分")
```
- Root cause: audit item **M-06** (“权重可导致评分越过 0–100 … 已修复”) clamped the *score* inside `_evaluate_rule` (`risk_engine_service.py:399-405`) but left the *factor weight* untouched, while the factor schema rejects weight > 1. The rule API accepts `risk_weight` up to 10 (`backend/app/schemas.py:217`, `rules.py` passes it straight to `RuleRepository.create`), and the column is `Numeric(5,2)` (max 999.99). The comment at `risk_engine_service.py:397-398` even states “Weights may exceed one” while the schema forbids it.
- Impact: a rule with `risk_weight = 2..10` that matches (e.g. `reported_address` with a confirmed report, or any custom rule with `condition.always_apply=true`) raises a Pydantic `ValidationError` inside `calculate_address_risk` → caught by the outer `except Exception` → `RiskCalculationException` → **HTTP 500 for every address**, not just the offending one (rules are global). A single admin action or seeded rule creates a persistent DoS on the core risk API. The legacy engine has the identical construction (`risk_engine.py:472`).
- Fix: clamp the factor weight at the single construction point, e.g. `weight=min(max(float(rule.risk_weight or 1.0), 0.0), 1.0)`, and tighten the API/DB contract to `le=1` (`backend/app/schemas.py:332`, `Numeric(5,2)` → `Numeric(3,2)`), or widen `RiskFactor.weight` to `le=10` and re-map the multiplier semantics consistently.
- Confidence: confirmed

### [P1] Public-RPC `eth_call` runs synchronously inside the risk request path — a batch check of 100 addresses issues up to 100 sequential outbound RPC calls
- Location: `backend/app/services/risk_engine_service.py:128` (strategy → RPC), `backend/app/services/chain_registry_service.py:181-223` (per-address RPC), `backend/app/controllers/addresses.py:65` (batch default chainId 11155111 → `sepolia`)
- Code:
```python
# risk_engine_service.py:120-137
        impact = float(rule.risk_score_impact if rule.risk_score_impact is not None else 100)
        weight = float(rule.risk_weight if rule.risk_weight is not None else 1.0)
        score = min(min(impact, 100) * weight, 100)

        onchain = await chain_registry_service.is_sanctioned(address, chain)
        if onchain is True:
            return score, "Sepolia RiskRegistry 官方制裁名单在册（链上回读）"
```
```python
# chain_registry_service.py:60-72
        for rpc_url in self._rpc_urls():
            try:
                async with httpx.AsyncClient(timeout=settings.CHAIN_READ_TIMEOUT) as client:
                    response = await client.post(rpc_url, json=payload)
```
- Root cause: `sanctioned_list` is one of only two rules seeded at startup (`app/database.py:130-152`), it has `priority=1`, and `SanctionedListStrategy` always calls the chain (the DB tag path is only a fallback). The RPC has no concurrency cap, no circuit breaker, no shared HTTP client (a new TLS connection per call), and a 60 s in-process cache keyed per address. `POST /api/v1/address/batch-check` defaults to `chainId=11155111` → `sepolia` → every address triggers an RPC round-trip.
- Impact: one authenticated batch request can hold a worker for ~100 × 10 s (≈17 min) when the RPC is slow/dead; the public RPC endpoint can rate-limit the deployment; and when all RPC endpoints fail, `chain_registry_service.py:84` raises `RuntimeError`, which `SanctionedListStrategy` does not catch → the whole risk calculation fails → `GET /api/v1/address/{addr}/risk?chain=sepolia` returns **500** (the risk API’s availability is now coupled to a third-party public RPC).
- Fix: (a) treat chain-read failure as “unknown” instead of fatal — catch `RuntimeError`/`ValueError` in `SanctionedListStrategy` and fall back to the DB tag with an explicit “chain read unavailable” marker; (b) bound the work — resolve the batch with a shared semaphore/`asyncio.gather` cap (e.g. 10) and a per-request deadline, and skip the chain read entirely for the batch path; (c) reuse one `httpx.AsyncClient` and add a circuit breaker mirroring `BlockscoutService`.
- Confidence: confirmed

### [P1] `address_risks.id` is `uuid` in the ORM but `BIGINT` in the Alembic migration — on a migration-provisioned DB every first-time address-risk write fails
- Location: `backend/app/repositories/address_repository.py:101` (INSERT of a new `AddressRisk`), `backend/app/models.py:175`, `backend/alembic/versions/001_initial.py:41`
- Code:
```python
# models.py:175-181
class AddressRisk(Base):
    """地址风险记录（兼容 AddressRepository）"""
    __tablename__ = "address_risks"
    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
```
```python
# alembic/versions/001_initial.py:38-41
    op.create_table('address_risks',
        sa.Column('id', sa.BigInteger(), nullable=False),
```
- Root cause: the migration comment says “id 类型改为 BigInteger 以匹配 models.py”, but the model was later switched to `UUID`. `Base.metadata.create_all` (called by `init_db()`, `app/database.py:103`) never alters an existing table, and the documented deploy path is `alembic upgrade head` (`backend/docker-compose.yml:143`, `backend/deploy.sh:145`). Tests build the schema from the models (`backend/tests/conftest.py:46`), so the mismatch is invisible in CI.
- Impact: on any DB created by the migrations, `AddressRepository.create_or_update` inserts a `uuid4` into a `BIGINT` column → `DataError` (not `IntegrityError`, so the `except IntegrityError` at `address_repository.py:105` does not catch it) → the risk calculation raises → `RiskCalculationException` → **HTTP 500 for every address not already present in `address_risks`**. Same drift exists for `address_reports`/`sanctions_lists` UUID ids vs. the `Address`/`Transaction` `BigInteger` ids.
- Fix: add a migration that converts the column to the model type (`ALTER TABLE address_risks ALTER COLUMN id TYPE uuid USING id::uuid` with a generated default), or revert `backend/app/models.py:179` to `BigInteger` with `autoincrement=True` and update `schemas.py` (`AddressRiskResponse.id: UUID`) accordingly; then add a migration-vs-model parity test (`alembic upgrade head` on an empty DB, compare column types).
- Confidence: suspicious (the model/migration mismatch is confirmed by reading both files; the live production schema could not be inspected — no DB access in this environment)

### [P2] Blockscout circuit breaker can latch permanently open — the half-open probe flag is not reset when the failure happens before the `try` block
- Location: `backend/app/services/blockscout_service.py:199` (flag set), `backend/app/services/blockscout_service.py:246-256` (code between the flag set and the `try`), `backend/app/services/blockscout_service.py:286-288` (flag reset)
- Code:
```python
# blockscout_service.py:192-200
        if self._circuit_open:
            opened_at = getattr(self, "_circuit_opened_at", None)
            if (
                opened_at is None
                or (asyncio.get_running_loop().time() - opened_at) < self.CIRCUIT_TTL
                or self._half_open_probe_active
            ):
                raise CircuitBreakerOpenException()
            self._half_open_probe_active = True
```
```python
# blockscout_service.py:245-256 + 286-288
        if self._client is None:
            await self.connect()
        url = urljoin(f"{self.base_url}/", endpoint.lstrip("/"))
        if not _validate_blockscout_url(url):
            raise BlockscoutAPIException(... status_code=403)      # <-- flag never reset
        async with self._get_semaphore():
            try:
                ...
            finally:
                self._half_open_probe_active = False                # <-- only reset here
```
- Root cause: `_half_open_probe_active` is set in `_check_circuit()` (line 199) but only cleared in the `finally` of the inner `try` (line 288). Any exception raised between them — `connect()` failing, or the SSRF validation at line 252 — leaves the flag `True` forever.
- Impact: once the flag latches, `_check_circuit` always hits the `or self._half_open_probe_active` branch → every Blockscout call raises `CircuitBreakerOpenException` for the lifetime of the process (and the open state is persisted in Redis for other instances). The R3-H4 “half-open probe” fix (LOOP audit) is therefore incomplete: the breaker never closes again.
- Fix: reset the probe flag in a `finally` that wraps the whole post-check section, e.g. wrap lines 245-289 in `try: ... finally: self._half_open_probe_active = False`, and additionally clear the flag when `_check_circuit` raises.
- Confidence: confirmed

### [P2] Deterministic 4xx responses count as circuit-breaker failures — 5 consecutive 404s disable Blockscout for 5 minutes
- Location: `backend/app/services/blockscout_service.py:266-268`, `backend/app/services/blockscout_service.py:239-246` (`_record_failure`)
- Code:
```python
# blockscout_service.py:259-268
            try:
                response = await self._client.request(
                    method=method, url=url, params=params, json=json_data
                )
                response.raise_for_status()
                await self._record_success()
                return response.json()
            except httpx.HTTPStatusError as e:
                await self._record_failure()
```
- Root cause: audit item B8 fixed the *retry* predicate to skip 4xx (`_should_retry_blockscout`, `blockscout_service.py:320-336`), but the *breaker* accounting was left unchanged: every `HTTPStatusError` (including 404/400/422) calls `_record_failure()`, which increments `_failure_count` and opens the circuit at the 5th consecutive failure.
- Impact: 5 not-yet-indexed addresses (a plausible 404 from Blockscout) open the breaker for `CIRCUIT_TTL = 300 s`; during that window the `new_address` strategy gets no data and every Blockscout-backed call fails fast with 503. A burst of 404s from one misbehaving upstream disables the whole integration.
- Fix: in the `HTTPStatusError` branch, call `_record_failure()` only for `status >= 500 or status == 429` (mirror `_should_retry_blockscout`), and treat 4xx as a neutral outcome; alternatively keep a separate `_record_client_error()` that does not count toward the trip threshold.
- Confidence: confirmed

### [P2] SSRF host allowlist contains loopback hosts and matches any subdomain of them
- Location: `backend/app/services/blockscout_service.py:40-50` (allowlist), `backend/app/services/blockscout_service.py:72-74` (suffix matching)
- Code:
```python
# blockscout_service.py:40-50
_ALLOWED_BLOCKSCOUT_HOSTS = frozenset(
    {
        "blockscout.com",
        "eth.blockscout.com",
        ...
        "localhost",
        "127.0.0.1",
    }
)
```
```python
# blockscout_service.py:72-74
        for allowed in _ALLOWED_BLOCKSCOUT_HOSTS:
            if hostname_lower == allowed or hostname_lower.endswith(f".{allowed}"):
                return True
```
- Root cause: the suffix rule means `http://foo.localhost/…`, `http://127.0.0.1.nip.io/…` (not matched) and any `*.localhost` host pass; `localhost`/`127.0.0.1` are loopback targets. The allowlist is the only SSRF control for `BLOCKSCOUT_BASE_URL` (audit item H-05 / P2-7).
- Impact: a compromised or mis-set `BLOCKSCOUT_BASE_URL` (env var, deploy template) turns the backend into an SSRF proxy against the pod/node network (metadata endpoints, internal admin ports), and the `Authorization: Bearer <BLOCKSCOUT_API_KEY>` header is attached to that request (`blockscout_service.py:118-121`).
- Fix: remove `localhost`/`127.0.0.1` from the production allowlist (gate them behind an explicit dev-only flag), resolve the host and reject private/loopback/link-local/CGNAT ranges, and require `https` in production; never attach the API key to a non-allowlisted host.
- Confidence: confirmed

### [P2] No response-size limit on Blockscout responses — the full body is buffered into memory and parsed
- Location: `backend/app/services/blockscout_service.py:258-265`
- Code:
```python
                response = await self._client.request(
                    method=method, url=url, params=params, json=json_data
                )
                response.raise_for_status()
                await self._record_success()
                return response.json()
```
- Root cause: `httpx` reads the entire response body into memory; there is no `Content-Length` check, no streaming read with a byte cap, and no `max_response_size` equivalent. The client is also configured with `max_connections=20` and a 5-permit semaphore, so 20 large bodies can be resident at once.
- Impact: a compromised/misbehaving upstream or an intercepted response can drive memory exhaustion in the API process (each of the 20 in-flight requests can buffer an arbitrarily large body). The same pattern exists in `chain_registry_service.py:63-66` (a fresh client per call, body fully buffered).
- Fix: stream the response and cap the bytes read (e.g. `async with client.stream(...) as r: data = bytearray(); async for chunk in r.aiter_bytes(): if len(data)+len(chunk) > MAX: raise`), plus reject a `Content-Length` above the cap before reading.
- Confidence: suspicious (depends on the upstream being compromised or MITM’d; the missing bound itself is confirmed)

### [P2] The rule set is unbounded in the production engine — the legacy 50-rule DoS guard was lost in the refactor
- Location: `backend/app/repositories/rule_repository.py:212-218` (no `LIMIT`), `backend/app/services/risk_engine_service.py:482` (loop over all rules), `backend/app/services/risk_engine.py:165` + `:193` (the legacy guard)
- Code:
```python
# rule_repository.py:212-218
    async def get_active_rules(self) -> List[RiskRule]:
        """获取所有活跃规则（按优先级排序）"""
        result = await self.db.execute(
            select(RiskRule)
            .where(RiskRule.is_active == True)
            .order_by(RiskRule.priority)
        )
        return list(result.scalars().all())
```
```python
# risk_engine.py:165 / 193  (legacy engine — guard exists here only)
    MAX_RULES_EVALUATION = 50
            .limit(self.MAX_RULES_EVALUATION)  # [HIGH Fix #4] 限制规则数量
```
- Root cause: the legacy engine carried an explicit “max rule evaluations” DoS guard (`[HIGH Fix #4]`); the refactored production engine calls `rule_repo.get_active_rules()` with no limit, and each rule may issue 1–3 DB queries plus an external RPC call.
- Impact: rule creation is admin-authenticated but otherwise unbounded (`RuleRepository.create` has no count check), so a large or malicious rule set multiplies the per-request query/RPC load linearly — an unbounded-work path on the hottest endpoint (`/api/v1/address/{addr}/risk`, called per address).
- Fix: reinstate the bound in `get_active_rules()` (e.g. `.limit(50)`) with a logged warning when truncated, and enforce a maximum rule count in `RuleRepository.create`.
- Confidence: confirmed

### [P2] `create_or_update` rolls back the entire request-scoped transaction on an `IntegrityError`, discarding other pending writes
- Location: `backend/app/repositories/address_repository.py:101-115`
- Code:
```python
        self.db.add(new_record)
        try:
            await self.db.flush()
        except IntegrityError:
            # [AUDIT FIX 2026-09-18 R3-L16] 并发首查同一新地址的读-改-写竞态：
            await self.db.rollback()
            existing = await self.get_by_address(address, chain)
```
- Root cause: `self.db` is the request-scoped `AsyncSession` from `get_db()` (`app/core/di.py`), which commits once at the end of the request. `session.rollback()` therefore discards **every** uncommitted change made earlier in the same request, not just the failed insert.
- Impact: in `POST /api/v1/address/batch-check` (100 addresses in one session) a single concurrent-insert collision rolls back the risk rows already written for the preceding addresses — those addresses then 404 (`NotFoundException` in `addresses.py`) until recomputed. The same pattern exists in `rule_repository.py:84` and `:134`.
- Fix: use a nested/savepoint transaction for the insert only — `async with self.db.begin_nested(): self.db.add(...); await self.db.flush()` — so a unique-violation rolls back just the savepoint, not the outer transaction.
- Confidence: confirmed

### [P2] The risk cache is written before the database row — a DB failure poisons the cache and turns later requests into 404s
- Location: `backend/app/services/risk_engine_service.py:512-527`
- Code:
```python
            # 缓存结果
            cache_data = {...}
            await self.cache.set_json(
                cache_key,
                cache_data,
                expire=settings.RISK_CACHE_TTL
            )

            # 更新数据库记录
            await self.address_repo.create_or_update(
                address=address, chain=chain, risk_score=total_score, ...
            )
```
- Root cause: the cache is populated first; if the DB write then fails, the exception propagates (500) but the cache entry survives for `RISK_CACHE_TTL = 300 s`.
- Impact: for the next 5 minutes, `calculate_address_risk` returns the cached score from the cache-hit branch (`risk_engine_service.py:455-467`) and **skips** `create_or_update` entirely; the controller then does `repo.get_by_address(...)` and raises `NotFoundException` because the row was never written → the endpoint returns **404 “AddressRisk not found”** for a legitimately-known address.
- Fix: write the DB row first and only then populate the cache (or delete the cache key in an `except` block around the DB write).
- Confidence: confirmed

### [P2] The 30 msg/min client rate limit silently swallows the initial per-address risk snapshot for subscriptions with more than 30 addresses
- Location: `backend/app/services/websocket_manager.py:36`, `:131-138`, `:161-176`; consumer `backend/app/controllers/monitor.py` (initial `risk_alert` loop)
- Code:
```python
# websocket_manager.py:36
    MAX_MESSAGES_PER_MINUTE = 30
```
```python
# websocket_manager.py:127-138
        if not self._check_message_rate(client_id):
            logger.warning(
                "websocket_rate_limit_exceeded",
                client_id=client_id,
                max_per_minute=self.MAX_MESSAGES_PER_MINUTE,
            )
            return False
```
```python
# websocket_manager.py:161-176
        counts = self._client_message_counts.get(client_id, [])
        counts = [t for t in counts if t > minute_ago]
        if len(counts) >= self.MAX_MESSAGES_PER_MINUTE:
            self._client_message_counts[client_id] = counts
            return False
```
- Root cause: the rate limiter is applied to *all* outbound frames including the connection handshake and the initial per-address snapshot; the monitor controller sends one `risk_alert` per subscribed address (up to `_MAX_SUBSCRIPTION_ADDRESSES = 100`) and ignores the `send_message` return value.
- Impact: a client subscribing to 31+ addresses receives the `connected` frame plus only 29 `initial_risk` frames; the remaining addresses’ risk snapshots are dropped with only a server-side warning. The client silently renders an incomplete initial state — a monitoring product defect, not a cosmetic one.
- Fix: exempt control/snapshot frames from the broadcast rate limit (apply the limit only to `broadcast`/`broadcast_to_address` traffic), or batch the initial snapshot into a single message, and have the controller check the `send_message` return value and surface a `subscription_truncated` frame.
- Confidence: confirmed

### [P2] `get_new_since` returns an unbounded result set
- Location: `backend/app/repositories/transaction_repository.py:221-232`
- Code:
```python
    async def get_new_since(
        self,
        since: datetime,
        chain: str = "ethereum"
    ) -> List[Transaction]:
        """获取指定时间后的新交易"""
        result = await self.db.execute(
            select(Transaction)
            .where(
                Transaction.chain == chain,
                Transaction.created_at > since
            )
            .order_by(Transaction.created_at.asc())
        )
        return list(result.scalars().all())
```
- Root cause: no `LIMIT` and no pagination; every other list method in this repository bounds its result set (`limit(page_size)`, `limit(limit)`).
- Impact: on the partitioned, ever-growing `transactions` table, a wide `since` window loads the whole set into memory as ORM objects → memory pressure/DoS. It currently has no production caller (only the repository API), so the risk is latent but the method is public API of the repository.
- Fix: add `limit` (e.g. 1000) plus a keyset cursor on `(created_at, id)`, and document the bound.
- Confidence: confirmed

### [P3] `broadcast_to_address` compares an unvalidated `risk_score` value — a non-numeric score aborts the whole broadcast
- Location: `backend/app/services/websocket_manager.py:195-201`
- Code:
```python
        msg_risk_score = message.data.get("risk_score", 0)
        recipients = [
            client_id
            for client_id in client_ids
            if (config := self.connection_configs.get(client_id)) is not None
            and message.type in config.event_types
            and msg_risk_score >= max(min_risk_score, config.min_risk_score)
        ]
```
- Root cause: `message.data` is `Dict[str, Any]` (`schemas.py`), so `risk_score` may be `None`, a `str`, or a `Decimal`; the comparison with a `float` then raises `TypeError` (or `decimal.InvalidOperation`), and the exception escapes `broadcast_to_address` before any message is sent.
- Impact: one malformed message aborts the broadcast for **all** subscribers of that address (the list comprehension is evaluated eagerly). The method currently has no production caller (tests only), so the impact is latent.
- Fix: coerce defensively — `raw = message.data.get("risk_score", 0); msg_risk_score = float(raw) if isinstance(raw, (int, float)) and not isinstance(raw, bool) else 0.0`.
- Confidence: confirmed

### [P3] `is_sanctioned` raises unhandled `ValueError`/`RuntimeError` that aborts the whole risk calculation
- Location: `backend/app/services/chain_registry_service.py:44-46`, `:69-72`, `:84`; consumer `backend/app/services/risk_engine_service.py:128-137`
- Code:
```python
# chain_registry_service.py:42-46
    async def is_sanctioned(self, address: str, chain: str) -> bool | None:
        if chain.lower() != "sepolia" or not settings.CHAIN_READ_FALLBACK_ENABLED:
            return None
        if not re.fullmatch(r"0x[a-fA-F0-9]{40}", address):
            raise ValueError("Invalid EVM address")
```
```python
# chain_registry_service.py:69-72 / 84
                if not isinstance(result, str) or not result.startswith("0x"):
                    raise RuntimeError("Invalid eth_call result")
        raise RuntimeError("All Sepolia RPC endpoints failed: " + " | ".join(errors))
```
- Root cause: (a) a non-EVM address raises `ValueError` — `SanctionedListStrategy` only guards the DB read (`risk_engine_service.py:105-114`), not the chain call, so the error escapes to `calculate_address_risk` → 500; (b) an RPC outage raises `RuntimeError` → 500 for the whole calculation even though the DB tag was already read successfully; (c) an empty `"0x"` eth_call result (contract missing/wrong chain) is treated as an RPC failure and retried against every endpoint, then raises.
- Impact: on `chain=sepolia`, an RPC outage or a malformed address turns the risk endpoint into a 500 rather than a degraded/unknown answer. Note the API layer currently validates EVM addresses (`validators.validate_address`), so (a) is only reachable through internal callers — hence P3 rather than P1.
- Fix: return `None` (“unknown”) instead of raising for an invalid address and for a total RPC outage; treat an empty `"0x"` result as a definitive “not sanctioned” only if the registry address is known to be deployed, otherwise as “unknown”. Catch `Exception` around the chain call in `SanctionedListStrategy` and fall back to the DB tag with an explicit marker.
- Confidence: confirmed

### [P3] `handle_message_queue_update` raises `ValueError` on an unknown tier, causing 3 retries and DLQ routing
- Location: `backend/app/services/risk_sync_service.py:339-346`
- Code:
```python
        level = tier if isinstance(tier, RiskLevel) else RiskLevel(str(tier).upper())
        await self.address_repo.create_or_update(
            address=address,
            chain=chain,
            risk_score=score,
            risk_level=level,
            risk_factors=None,
            status=None,
        )
```
- Root cause: `tier` comes from the publisher’s confirmation payload (external producer). Any value outside `LOW/MEDIUM/HIGH/CRITICAL/UNKNOWN` raises `ValueError` inside the handler.
- Impact: `MessageQueue._process_stream_message` treats it as a handler failure → the message is redelivered 3× and then moved to the DLQ (`message_queue.py`), so a single bad tier poisons the queue slot three times before parking. The evidence-preservation part of this method (passing `risk_factors=None`/`status=None` so `AddressRepository.create_or_update` keeps existing factors/tags/status) is correctly implemented — audit item M-05 is genuinely fixed.
- Fix: `try: level = RiskLevel(str(tier).upper()) except ValueError: log warning; return` (skip the update, do not DLQ a malformed-but-recoverable confirmation).
- Confidence: confirmed

### [P3] `risk_engine.py` is dead code that lacks the fixes the audit reports claim, shadows the real `AlertService`, and imports at the bottom of the module
- Location: `backend/app/services/risk_engine.py:29-104` (shadowing `AlertService`), `:250`, `:314-316` (no chain filter), `:330-333` (`chain` parameter ignored), `:582` (bottom-of-file import)
- Code:
```python
# risk_engine.py:246-252 / 310-317  — no Transaction.chain == chain anywhere
        result = await self.db.execute(
            select(func.count(AddressReport.id))
            .where(
                AddressReport.address == address,
                AddressReport.status.in_(["pending", "confirmed"])
            )
        )
```
```python
# risk_engine.py:580-582
# 辅助函数
from sqlalchemy import Numeric, cast as sa_cast  # noqa: E402
```
- Root cause: `app/core/di.py` wires only `RiskEngineService`; `RiskEngine` (this file) is imported solely by `backend/tests/test_risk_engine.py` and `backend/_r5_verify.py`. The file therefore keeps a second `AlertService` implementation (different `send_alert` signature), the pre-fix chain-unfiltered queries, the `Transaction.address` compat-column semantics, and a module-level import placed after the class body.
- Impact: audit item **H-20** (“频率与大额策略漏掉 chain 过滤 … 已修复”) is fixed only in `risk_engine_service.py:205/301`; the legacy engine still cross-contaminates chains, and any future re-wiring of `RiskEngine` would silently reintroduce cross-chain risk scoring and the divergent `AlertService`. `sa_cast` at the bottom works only by accident of import ordering.
- Fix: delete `app/services/risk_engine.py` and its test (`backend/tests/test_risk_engine.py`), or move it under a clearly-marked legacy namespace with the chain filters applied and the import hoisted to the top.
- Confidence: confirmed

### [P3] `address_repository.search` counts and sorts on an unindexed column
- Location: `backend/app/repositories/address_repository.py:190-215`; index set `backend/alembic/versions/001_initial.py:59-62`
- Code:
```python
        base_query = select(AddressRisk).where(
            AddressRisk.risk_score >= min_score,
            AddressRisk.risk_score <= max_score
        )
        ...
        count_query = select(func.count()).select_from(base_query.subquery())
        ...
        result = await self.db.execute(
            base_query.order_by(AddressRisk.risk_score.desc())
            .offset(offset).limit(page_size)
        )
```
- Root cause: `address_risks` has indexes on `address`, `(chain, address)`, `risk_level`, `status` — **none** on `risk_score` (`ix_addresses_risk_score_active` is on the unrelated `addresses` table). Every search does a full scan + sort + a second full scan for the count.
- Impact: the admin/API search endpoint degrades linearly with table size; the count query is unbounded work on every request.
- Fix: add an index on `address_risks.risk_score` (e.g. `CREATE INDEX ix_address_risks_risk_score ON address_risks (risk_score DESC)`) and consider dropping the exact count for keyset pagination.
- Confidence: confirmed

### [P3] Report de-duplication is check-then-act (TOCTOU) with no database constraint
- Location: `backend/app/repositories/address_repository.py:286-301` (dedup query), `backend/app/controllers/addresses.py` (check → `create_report`), `backend/alembic/versions/001_initial.py:169-187` (no unique constraint on `address_reports`)
- Code:
```python
# address_repository.py:266-277
        query = select(AddressReport).where(
            AddressReport.address == address,
            AddressReport.chain == chain,
            AddressReport.status == "pending",
        )
        if reporter_wallet:
            query = query.where(AddressReport.reporter_wallet == reporter_wallet)
        else:
            query = query.where(AddressReport.reporter_wallet.is_(None))
        result = await self.db.execute(query.limit(1))
```
- Root cause: audit item M-02 fixed the *query* (address + chain + reporter identity incl. NULL + `limit 1`), but there is no unique index enforcing one pending report per (address, chain, reporter), so two concurrent report submissions both pass the check and insert duplicates.
- Impact: duplicate pending reports for the same reporter/address/chain; `increment_report_count` then double-counts, inflating `report_count` (which is displayed in `AddressRiskResponse.report_count`).
- Fix: add a partial unique index (`CREATE UNIQUE INDEX uix_address_reports_pending ON address_reports (address, chain, COALESCE(reporter_wallet,'')) WHERE status = 'pending'`) and map the unique violation to `ConflictException`.
- Confidence: confirmed

## Cross-module notes

1. **Claims verified as genuinely fixed** (checked against current code, not the reports): H-05 redirect (`follow_redirects=False`, `blockscout_service.py:180`) + joined-URL re-validation (`:180`); H-20 chain filters (`risk_engine_service.py:205, 301`); M-02 dedup query (`address_repository.py:266-277`); M-03 finite/non-negative/integer wei validation (`transaction_repository.py:83-92`); M-04 `IntegrityError → ConflictException` (`rule_repository.py:83-85, 133-135`); M-05 evidence preservation on sync confirmation (`risk_sync_service.py:384-391` + `address_repository.py:68-75` — factors/tags/status are preserved when `risk_factors=None`); M-06 score clamping and finiteness for *strategy* rules (`risk_engine_service.py:395-405`); LOOP R2-02/R2-03/R2-04/R3-01/R3-08/R3-09 (WebSocket close-all on DI shutdown, pending-auth quota, 10 s/5 s timeouts, concurrent broadcast, `create_risk_sync_service` alias, event-type whitelist).
2. **M-06 is only partially fixed** — the *factor weight* boundary is still unenforced (finding P1 above), which is the exact case the report describes ("权重 … 统一入口未执行有限性与边界检查").
3. `app/services/cache_service.py` lock ownership is correct: `acquire_lock` mints an unguessable token and `release_lock` compares it via a Lua CAS (`cache_service.py:~300-330`); `core/lock_manager.py` additionally guards the watchdog by token (`_stop_watchdog(resource, expected_token=token)`). No finding.
4. `risk_sync_service.py` has **no production caller**: `sync_risk_to_chain` / `sync_batch_to_chain` are only referenced by tests and `backend/_r5_verify.py`; the direct-write path raises `NotImplementedError` by design (`risk_sync_service.py:176-180`) and reports `success: false` honestly. The `_direct_write_to_chain` fallback also drops the `chain` argument (`risk_sync_service.py:132`) — harmless today, but the queue and fallback paths would diverge if direct writing is ever implemented.
5. `WebSocketManager.broadcast` / `broadcast_to_address` have **no production producer** — `controllers/monitor.py` only pushes to the requesting client. The concurrent-broadcast machinery (LOOP R3-01) is therefore exercised only by tests; live subscribers receive no transaction/risk pushes.
6. `app/database.py:113-152` seeds only `sanctioned_list` and `scam_list` (both `risk_weight=1.0`). The strategies fixed under H-20 (`high_frequency_transactions`, `large_amount_transfer`) have no seeded rule, so the chain-filter fix and the `Numeric` precision defect (P0) are only observable once an operator creates those rules — or, for the precision defect, once real transaction rows are written.
7. `scripts/seed-data.sql:13-18` inserts into `risk_rules` with columns that no longer exist (`rule_config`, `threshold_low/medium/high/critical`, `is_enabled`); the current schema has `condition`, `risk_weight`, `risk_score_impact`, `is_active`. That script cannot run against the current schema — relevant context for the "no rules seeded" question, though `app/database.py:ensure_default_rules()` covers the two engine-critical rules.
8. `scripts/init-db.sql` partitions `transactions` by month but only creates partitions up to 2026-07 plus a DEFAULT partition; new rows land in `transactions_default` — a data-retention/performance concern outside this module's scope.
9. `Transaction.address` (backend/app/models.py:252) is a compatibility column that `TransactionRepository.create` fills with the *sender only*; the production engine matches `from_address`/`to_address` while the legacy engine matches `address`. Any query built on `Transaction.address` under-counts by half.

## Not covered

- `apps/web` and `packages/ui` — out of scope by instruction; not read.
- `app/controllers/*`, `app/core/*`, `app/models.py`, `app/schemas.py`, `app/config.py`, `alembic/*`, `scripts/*`, `packages/*`, `apps/contracts/*`, `data-publisher/*`, `data-sync/*` — read only where needed to verify interface contracts, claim status, or schema reality; **not** audited for defects beyond the cross-module notes above.
- No code was executed: no test suite, build, migration, DB, Redis, RPC or network call was run (read-only mandate, and the parent session owns execution). All "runtime consequence" statements are derived from PostgreSQL/httpx/Pydantic/SQLAlchemy semantics plus the code paths read.
- The **live production database schema** could not be inspected, so the runtime outcome of the `address_risks.id` type drift (P1) depends on which provisioning path created that database — the mismatch itself is confirmed by reading `models.py:179` vs `alembic/versions/001_initial.py:41`.
- Whether `BLOCKSCOUT_BASE_URL`, `ALERT_WEBHOOK_URL` or `SEPOLIA_RPC_URLS` are writable at runtime by an operator/API (which would raise the severity of the SSRF/allowlist findings) was not determined — `config.py` shows them as environment-sourced only.
- `backend/tests/**` were not reviewed as deliverables; they were consulted only to establish which schema the tests exercise (`conftest.py:46` → `Base.metadata.create_all`), which is why the P1 schema drift is invisible in CI.

**VERDICT: FAIL** — one P0 (wei precision → silent transaction data loss + dead large-amount rule), three P1 (RiskFactor weight contract → global 500s, unbounded external RPC in the request path, `address_risks.id` model/migration drift), nine P2 and six P3.