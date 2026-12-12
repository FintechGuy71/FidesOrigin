# 审查单元 17：packages/sdk 客户端

I have everything I need. Here is the audit report.

---

## Files read

**In scope — read in full, line by line:**
- `packages/sdk/src/client.ts` (706 lines)
- `packages/sdk/src/websocket.ts` (511)
- `packages/sdk/src/utils.ts` (295)
- `packages/sdk/src/error.ts` (202)
- `packages/sdk/src/risk.ts` (311)
- `packages/sdk/src/rules.ts` (204)
- `packages/sdk/src/react.ts` (386)
- `packages/sdk/src/react/useRiskCheck.ts` (295)
- `packages/sdk/src/react/index.ts` (22)
- `packages/sdk/src/types/index.ts` (653)
- `packages/sdk/src/_shared.ts` (134)
- `packages/sdk/src/abi.ts` (91)
- `packages/sdk/src/risk-mapper.ts` (43)
- `packages/sdk/src/rule-mapper.ts` (26)
- `packages/sdk/src/config.ts` (24)
- `packages/sdk/src/index.ts` (53)
- `packages/sdk/src/ethers-stub.d.ts` (40)
- `packages/sdk/src/client.test.ts` (187)
- `packages/sdk/src/utils.test.ts` (17)
- `packages/sdk/src/websocket.test.ts` (288)
- `packages/sdk/package.json`, `packages/sdk/tsup.config.ts`, `packages/sdk/vitest.config.mjs`

**Read as cross-module evidence (not audited):** `backend/app/controllers/monitor.py`, `addresses.py`, `rules.py`, `dashboard.py`; `backend/app/core/security.py`; `backend/app/schemas.py`; `backend/app/services/websocket_manager.py`; `backend/app/repositories/rule_repository.py`; `packages/sdk/README.md`, `API.md`, `INSTALL.md`; `FULL_CODE_AUDIT_2026-12-06.md`, `LOOP_AUDIT_REPORT_2026-12-06.md`.

**Claim verification result.** Six of the seven audited claims are genuinely implemented: idempotent-only retry (`client.ts:279-291`), `connected` handshake wait (`websocket.ts:197-203,431-438`), reconnect counter reset only on `connected` (`websocket.ts:434`), prototype-pollution-safe merge (`utils.ts:258-261`), HTTP status + redacted body (`client.ts:226-240`, `error.ts:105`), rule-type normalization (`client.ts:609-616`, matching the backend enum at `schemas.py:222-228`). **The React-hook unmount claim (LOOP R3-04) is not in the published artifact** — see P0-1.

---

## Findings

### [P0] The published React entry point is a different hook than the documented and "fixed" one — documented usage crashes on mount, and the unmount/poll fixes are in an unpublished dead file
- Location: `packages/sdk/tsup.config.ts:9-12`, `packages/sdk/src/react.ts:133`, `packages/sdk/src/react/useRiskCheck.ts:38`, `packages/sdk/src/react/index.ts:5-9`
- Code:
```ts
// packages/sdk/tsup.config.ts:9-12
entry: {
  index: 'src/index.ts',
  'react/index': 'src/react.ts',   // ← builds dist/react/index.* from src/react.ts
},
```
```ts
// packages/sdk/src/react.ts:133
export function useRiskCheck(options: ClientOptions = {}): UseRiskCheckResult {
```
- Root cause: `package.json:19-28` maps `"./react" → "./dist/react/index.mjs"`, and tsup builds that from `src/react.ts`. The file that implements the *documented* signature — `useRiskCheck(address, {client, pollInterval, enabled})`, with the unmount abort guard and serial polling — is `src/react/useRiskCheck.ts`, which **nothing imports**: grep for `react/useRiskCheck` across `src` returns only a prose comment at `types/index.ts:606`. `src/react/index.ts` is not a build entry either, and it re-exports from `'../react'`, which resolves to `src/react.ts`. So `src/react/useRiskCheck.ts` is never compiled, never exported, never published.
- Impact: `README.md:129` and `packages/sdk/API.md:404-420` document `useRiskCheck(address, { client, pollInterval: 30000 })`. Against the published build, `options` receives the address **string**: `isOptionsEqual('0xabc', '0xabc')` is `false` (string, not object), so the effect runs `new FidesOriginClient('0xabc')` → `config.baseUrl` is `undefined` → `DEFAULT_API_BASE_URL` is `''` (`config.ts:13`) → the constructor throws `CONFIG_ERROR` **inside `useEffect`** → uncaught, app crash on mount. `clear`, `pollInterval` and `enabled` do not exist in the published hook. Separately, LOOP R3-04's "卸载后更新状态" fix and serial-polling fix live only in the dead file — the published hooks in `src/react.ts` (lines 154-174, 258-297, 353-372) have **no unmount guard at all**, so `setState` still fires after unmount.
- Fix: make the fixed implementation the published one — set tsup entry to `'react/index': 'src/react/index.ts'` and change `src/react/index.ts` to `export { useRiskCheck } from './useRiskCheck'` (exporting the `../react` variants under distinct names such as `useRiskCheckByOptions`), or port the guard/polling logic into `src/react.ts` and delete the dead file. Add a build assertion that `dist/react/index.d.ts` exposes `(address, options)` and `clear`.
- Confidence: confirmed (entry mapping is deterministic from `tsup.config.ts` + `package.json`; no `dist/` exists in this workspace, so the built artifact itself was not inspected).

### [P1] Documented public API is absent from the package entry — `risk.ts` and `rules.ts` are unreachable
- Location: `packages/sdk/src/index.ts:16-46`, `packages/sdk/src/risk.ts:44`, `packages/sdk/src/rules.ts:31`
- Code:
```ts
// packages/sdk/src/index.ts:16-46
export { FidesOriginClient } from './client';
export { FidesOriginError } from './error';
export { isAddress, validateAddress, /* ...utils... */ } from './utils';
export { FidesOriginWebSocket } from './websocket';
// ← no `export * from './risk'` , no `export * from './rules'`
```
- Root cause: `src/index.ts` never re-exports `./risk` or `./rules`, although both end with `export * from './types'` and are the source of the documented helpers.
- Impact: `README.md:104` (`isRisky`), `README.md:182` and `packages/sdk/API.md:294/318/337` (`RulesManager`, `createRuleBuilder`, `RuleTemplates`), `packages/sdk/API.md:210/270` (`checkAddress`, `RiskAssessor`) and `INSTALL.md:54` (`useRiskAssessment`, which exists nowhere in the package) are all documented as importable from `@fidesorigin/sdk` but resolve to `undefined` / TS2305. Two whole modules are dead code, so every defect inside them is invisible to consumers (see P2-8).
- Fix: add explicit named re-exports to `src/index.ts` (`export { checkAddress, checkBatchAddresses, isRisky, isSafe, getRiskColor, getRiskLabel, filterByRiskLevel, sortByRiskScore, getRiskStatistics, RiskAssessor } from './risk'; export { RuleBuilder, createRuleBuilder, RuleTemplates, RulesManager } from './rules';`) — use explicit names, not `export *`, to avoid colliding with the `export * from './types'` inside both modules.
- Confidence: confirmed.

### [P1] `getDashboardStats()` calls the WebSocket-connection-stats endpoint but is typed as risk dashboard stats — every field is `undefined` at runtime
- Location: `packages/sdk/src/client.ts:556-564`, `packages/sdk/src/types/index.ts:154-173`, `backend/app/controllers/monitor.py:349-359`, `backend/app/services/websocket_manager.py:225-233`
- Code:
```ts
// packages/sdk/src/client.ts:556-560
async getDashboardStats(): Promise<DashboardStats> {
  return fetchWithRetry<DashboardStats>(
    buildUrl(this.baseUrl, '/api/v1/monitor/stats'),
```
```python
# backend/app/services/websocket_manager.py:227-233
return {
    "total_connections": len(self.active_connections),
    "total_subscribed_addresses": len(self.address_subscriptions),
    "max_connections": self.max_connections,
    "connections": list(self.active_connections.keys()),
    "connection_times": {k: v.isoformat() for k, v in self.connection_times.items()},
}
```
- Root cause: `/api/v1/monitor/stats` returns live-WS connection metrics. `DashboardStats` declares `totalAddresses / highRiskCount / mediumRiskCount / lowRiskCount / lastUpdated` (`packages/sdk/src/types/index.ts:154-173`), and the actual risk dashboard is `/api/v1/dashboard/summary`, whose shape is `{today_blocked:{value,change}, risk_addresses:{value,change}, compliance_rate, monitored_transactions, generated_at}` — matching neither.
- Impact: `stats.totalAddresses`, `stats.highRiskCount`, `stats.lastUpdated` are all `undefined`; the typed contract is a lie and any dashboard built on it renders empty/NaN. A compliance-facing counter silently reports nothing.
- Fix: call `/api/v1/dashboard/summary` and map `{value}` metrics into `DashboardStats` (or redefine `DashboardStats` to the monitor-stats shape and rename the method to `getMonitorStats`).
- Confidence: confirmed.

### [P1] `listRules()` sends query parameters the backend does not accept — pagination, offset and status filtering are silently dropped
- Location: `packages/sdk/src/client.ts:573-590`, `packages/sdk/src/types/index.ts:378-387`, `backend/app/controllers/rules.py:47-53`
- Code:
```ts
// packages/sdk/src/client.ts:574-579
const params: Record<string, string> = {};
if (options.limit !== undefined) params.limit = String(options.limit);
if (options.offset !== undefined) params.offset = String(options.offset);
if (options.status) params.status = options.status;
```
```python
# backend/app/controllers/rules.py:47-53
async def get_rules(
    active_only: bool = Query(default=True, ...),
    category: Optional[str] = Query(default=None, ...),
    rule_type: Optional[str] = Query(default=None, ...),
    page: int = Query(default=1, ge=1, ...),
    page_size: int = Query(default=20, ge=1, le=100, ...),
```
- Root cause: the SDK uses `limit/offset/status`; FastAPI ignores unknown query parameters, so the endpoint always answers `page=1, page_size=20, active_only=true`.
- Impact: `RuleListOptions.limit`, `.offset`, `.status` and `.page` have **no effect**. A caller paging through rules always receives the same first 20 active rules, and `status: 'inactive'` silently returns *active* rules instead (a compliance-relevant inversion, since `RulesManager.getActive()` then filters a list that never contained inactive entries). `RuleListResponse.total`/`page` still report the backend's values, so the caller believes pagination advanced.
- Fix: translate to the backend contract: `page` → `page`, `limit` → `page_size`, `status` → `active_only=false` plus a client-side status filter, and expose `active_only/category/rule_type` in `RuleListOptions`.
- Confidence: confirmed.

### [P1] `Rule.priority` semantics are inverted relative to the backend
- Location: `packages/sdk/src/types/index.ts:334`, `packages/sdk/src/rules.ts:190-192`, `backend/app/repositories/rule_repository.py:204,217`, `backend/app/controllers/rules.py:162`
- Code:
```ts
// packages/sdk/src/types/index.ts:333-334
/** Rule priority (higher = more important) */
priority: number;
```
```ts
// packages/sdk/src/rules.ts:190-192
async getByPriority(minPriority: number): Promise<Rule[]> {
  return (await this.list()).filter((rule) => rule.priority >= minPriority);
}
```
- Root cause: the backend documents `priority: int = Field(default=100, ge=1, le=1000, description="优先级")` and orders ascending — `query.order_by(RiskRule.priority, RiskRule.name)` (`rule_repository.py:204`), `order_by(RiskRule.priority)` (`:217`) — i.e. **smaller number = evaluated first = more important** (the controller doc says "1-1000，越小越优先").
- Impact: `getByPriority(80)` returns the *least* important rules under the backend's ordering, and the type comment tells consumers the opposite. Any rule-selection logic built on the SDK selects the wrong rules.
- Fix: invert to `rule.priority <= minPriority`, rename the parameter to `maxPriority`, and correct the doc comment to "lower = more important".
- Confidence: confirmed.

### [P1] `FidesOriginWebSocket.disconnect()` wipes every user-registered handler
- Location: `packages/sdk/src/websocket.ts:278-284`
- Code:
```ts
    // [Fix] Clear callback arrays on disconnect to prevent memory leaks in long-running apps
    this.eventCallbacks.transaction = [];
    this.eventCallbacks.risk_alert = [];
    this.eventCallbacks.compliance_alert = [];
    this.connectCallbacks = [];
    this.disconnectCallbacks = [];
    this.errorCallbacks = [];
```
- Root cause: `disconnect()` is a transport operation but also resets subscription state; `off()` already exists for individual removal.
- Impact: the documented `disconnect(); await connect();` cycle silently stops delivering events — no error, no warning. A React effect that disconnects on cleanup and re-connects on re-mount loses handlers registered once. This contradicts the project's own convention (`apps/mempool-watcher/src/watcher.test.ts:41` — "reconnects after close and preserves the previous socket callback").
- Fix: delete the clearing block from `disconnect()`; add an explicit `removeAllListeners()` if bulk removal is wanted.
- Confidence: confirmed.

### [P1] The error object keeps the full **unredacted** server response body, defeating the redaction
- Location: `packages/sdk/src/client.ts:219-240`
- Code:
```ts
const safePreview = errorBody.slice(0, 200).replace(/[\r\n]+/g, " ");
const redacted = redactSecrets(safePreview);
const err = new FidesOriginError(`API error ${response.status}${redacted ? `: ${redacted}` : ""}`, getErrorCode(response.status), { status: response.status });
// rawBody 仅在内部对象上保留，不参与 toJSON 序列化
Object.defineProperty(err, "rawBody", { value: errorBody, enumerable: false, writable: false, configurable: false });
```
- Root cause: `redactSecrets` is applied only to the 200-char preview used in `message`; the complete raw body is attached to the error and is readable as `(err as any).rawBody`.
- Impact: the M-01/AUDIT "脱敏" guarantee holds only for `error.message`/`toJSON()`. Any handler that forwards `err.rawBody` to a logger or Sentry ships the server's raw payload — which can echo the submitted API key, monitored addresses, or internal stack/SQL fragments. `enumerable:false` hides it from `JSON.stringify`, not from explicit access.
- Fix: drop `rawBody`, or store a redacted, length-capped copy: `value: redactSecrets(errorBody).slice(0, 2000)`.
- Confidence: confirmed.

### [P2] `WebSocketConfig.autoReconnect` and `.subscriptions` are accepted and ignored
- Location: `packages/sdk/src/types/index.ts:505-520`, `packages/sdk/src/client.ts:686-703`, `packages/sdk/src/websocket.ts:117-125`
- Code:
```ts
// packages/sdk/src/types/index.ts:509-518
export interface WebSocketConfig {
  url?: string;
  apiKey?: string;
  autoReconnect?: boolean;
  ...
  subscriptions?: string[];
```
- Root cause: `FidesOriginWebSocket` has no `autoReconnect` field and never reads `subscriptions`; it always auto-reconnects (`scheduleReconnect`) and relies on the server default of all three event types (`backend/app/schemas.py:328-331`).
- Impact: `createWebSocket({ autoReconnect: false })` still reconnects — a user explicitly asking for no reconnect gets surprise reconnects and traffic against the monitored address list; `subscriptions` is silently a no-op, so server-side event filtering is never applied.
- Fix: implement `autoReconnect` (guard `scheduleReconnect`) and apply `subscriptions` by calling `subscribe()` after the `connected` handshake; otherwise remove both options from the type.
- Confidence: confirmed.

### [P2] No public API accepts an `AbortSignal` — the React hook's "cancel previous request" cannot cancel anything
- Location: `packages/sdk/src/react/useRiskCheck.ts:65-78`, `packages/sdk/src/client.ts:167-215,502-520`
- Code:
```ts
// packages/sdk/src/react/useRiskCheck.ts:65-69
if (abortControllerRef.current) {
  abortControllerRef.current.abort();
}
abortControllerRef.current = new AbortController();
```
- Root cause: `fetchWithRetry` merges `options.signal` (`client.ts:205`), but no public method exposes one: `checkRisk` calls `fetchWithRetry(url, { method: 'GET' }, ...)` with no signal, and `RiskCheckInput`/`RiskCheckOptions` have no `signal` field.
- Impact: switching addresses rapidly leaves the previous request running to completion against the API — the backend enforces a per-API-key quota in `verify_api_key` (`backend/app/core/security.py:824`) — so stale requests still consume quota and rate-limit headroom. The abort only suppresses the state write, so the hook reports neither completion nor cancellation.
- Fix: add `signal?: AbortSignal` to `RiskCheckInput`/`RiskCheckOptions` and forward it as `options.signal` in `checkRisk`/`batchCheckRisk`.
- Confidence: confirmed.

### [P2] The hook file's `client` is optional in the type but dereferenced unconditionally, and the documented `options` field is never used to build a client
- Location: `packages/sdk/src/react/useRiskCheck.ts:42-47,77`, `packages/sdk/src/types/index.ts:526-536`
- Code:
```ts
// packages/sdk/src/react/useRiskCheck.ts:42-47
const { client, pollInterval = 0, enabled = true, ...riskOptions } = options;
```
```ts
// packages/sdk/src/react/useRiskCheck.ts:77
const result = await client.getAddressRisk(address);
```
- Root cause: `UseRiskCheckOptions.client` is declared optional (`client?: FidesOriginClient`) and `options?: ClientOptions` is documented as "SDK client options (will construct a new client)", but the hook never constructs one — it only spreads the leftover `options` object into `riskOptions`.
- Impact: currently latent (the file is dead — see P0-1), but it becomes the *live* path the moment the P0-1 fix ships. `useRiskCheck(addr, { options: { apiKey } })` then throws `TypeError: Cannot read properties of undefined (reading 'getAddressRisk')`, and `Object.values(riskOptions)` injects the nested client-options object into the dependency array (see P2-10).
- Fix: make `client` required in the type, or construct it from `options` (`client ?? new FidesOriginClient(options)`), and exclude `options` from `riskOptions`.
- Confidence: confirmed.

### [P2] Dependency array spreads `Object.values(riskOptions)` — an object-valued option re-creates the callback every render and can loop the request effect
- Location: `packages/sdk/src/react/useRiskCheck.ts:99,120-130`
- Code:
```ts
// packages/sdk/src/react/useRiskCheck.ts:99
  }, [address, client, enabled, ...Object.values(riskOptions)]);
```
- Root cause: the rest-options object is spread into the dependency list by value. The documented `options?: ClientOptions` member is an object, so an inline literal yields a new identity every render.
- Impact: `fetchRisk` identity changes each render → `useEffect([address, enabled, fetchRisk])` re-runs → `fetchRisk()` → `setState` → re-render → loop: continuous API traffic against the risk endpoint (cost + rate-limit exhaustion). React also throws *"The final argument passed to useCallback changed size between renders"* if the option key set changes between renders.
- Fix: depend only on stable primitives — `[address, client, enabled, chain, includeEntities, includeStats]` — and lift the client/options objects out of the render path.
- Confidence: confirmed.

### [P2] `config.headers` and `config.debug` are documented options that the client ignores
- Location: `packages/sdk/src/types/index.ts:569-584`, `packages/sdk/src/client.ts:425-434,436-468`, `packages/sdk/API.md:34-35`
- Code:
```ts
// packages/sdk/src/types/index.ts:581-583
/** Enable debug logging */
debug?: boolean;
/** Custom headers */
headers?: Record<string, string>;
```
```ts
// packages/sdk/src/client.ts:425-433
get config(): FidesOriginConfig {
  return { baseUrl: this.baseUrl, apiKey: this.apiKey, hmacSecret: this.hmacSecret,
           timeout: this.timeoutMs, debug: false, retryConfig: this.retryConfig };
}
```
- Root cause: the constructor reads only `baseUrl/apiKey/hmacSecret/retryConfig/timeout/timeoutMs/allowBrowserUsage`; `headers` is never merged into any request and `debug` is hard-coded to `false` in the getter.
- Impact: `packages/sdk/API.md:35` advertises `config.headers`; requests needing an extra header (tenant id, gateway marker) are sent without it — silently. `debug: true` produces no logs.
- Fix: store `this.headers`/`this.debug` and merge `this.headers` into the `Headers` built in `fetchWithRetry` (`client.ts:185-194`), and return `this.debug` from the getter.
- Confidence: confirmed.

### [P2] `risk.ts` ignores the caller's chain — `chainId` is hard-coded to 1 and the chain name is dropped
- Location: `packages/sdk/src/risk.ts:44-56,263-266`
- Code:
```ts
// packages/sdk/src/risk.ts:54
const result = await client.checkRisk({ address, chainId: 1, ...riskOptions });
```
```ts
// packages/sdk/src/risk.ts:263-265
async check(address: string, options?: RiskCheckOptions): Promise<AddressRisk> {
  const result = await this.client.checkRisk({ address, chainId: 1, ...options });
```
- Root cause: `RiskCheckOptions.chain` is a chain *name* (`'polygon'`), but `checkRisk` consumes `chainId`; the spread adds `chain` as an unknown field while `chainId` stays `1`. `client.checkAddress` does it correctly (`chainId: options.chain || 1`) — `client.ts:669`.
- Impact: `checkAddress(addr, key, { chain: 'polygon' })` and `RiskAssessor.check(addr, { chain: 'base' })` silently query **Ethereum** (`chain=ethereum` in the request URL) and return Ethereum risk data for a Polygon address — wrong-chain compliance data with no error.
- Fix: resolve the name to an id before the call (`chainId: resolveChainId(options.chain)`), reusing the `CHAIN_NAME_TO_ID` mapping.
- Confidence: confirmed.

### [P2] An empty/204 response makes `getAddressRisk()` throw a raw `TypeError` instead of a `FidesOriginError`
- Location: `packages/sdk/src/client.ts:247-250,550-552`, `packages/sdk/src/risk-mapper.ts:18-19`
- Code:
```ts
// packages/sdk/src/client.ts:247-250
if (response.status === 204) return undefined as T;
const text = await response.text();
if (!text) return undefined as T;
return JSON.parse(text) as T;
```
```ts
// packages/sdk/src/risk-mapper.ts:18-19
export function toAddressRisk(result: RiskCheckResult): AddressRisk {
  const level = normalizeRiskLevel(result.risk_level ?? result.overallLevel);
```
- Root cause: an empty body is mapped to `undefined` and returned as `T`; the mapper dereferences it unconditionally.
- Impact: `client.getAddressRisk(addr)` on a 204/empty 200 throws `TypeError: Cannot read properties of undefined (reading 'risk_level')` — not a `FidesOriginError`, so `err instanceof FidesOriginError` checks in consumer code (the pattern documented in `error.ts:69-76`) fail, and `err.code`/`err.status` are `undefined`.
- Fix: in `fetchWithRetry`, when a body is expected but empty, throw `new FidesOriginError('Empty response body', 'API_ERROR', { status: response.status })`; guard `toAddressRisk` against a nullish input.
- Confidence: confirmed.

### [P2] A 200 response with a non-JSON body is reported as a network error, loses the status, and is retried
- Location: `packages/sdk/src/client.ts:248-250,268-273`
- Code:
```ts
// packages/sdk/src/client.ts:268-273
} else {
  lastError = new FidesOriginError(
    `Network error: ${error.message}`,
    "NETWORK_ERROR"
  );
}
```
- Root cause: `JSON.parse` runs inside the same `try` as `fetch`, so a `SyntaxError` is classified as `NETWORK_ERROR`; `ERROR_STATUS_MAP.NETWORK_ERROR` is `0`, so `status` becomes `0`.
- Impact: an HTML error page from a proxy/edge (status 200) yields `status: 0`, message "Network error: Unexpected token '<'", and — because GET is idempotent — up to 3 more attempts with backoff, amplifying traffic against a struggling backend. The real status (200) and the fact that the server answered are both lost.
- Fix: parse the body in its own `try/catch` and throw `new FidesOriginError('Invalid JSON in response', 'API_ERROR', { status: response.status })` with a redacted preview; do not classify parse failures as retryable network errors.
- Confidence: confirmed.

### [P2] `isValidChainId()` accepts chain IDs that the API contract rejects
- Location: `packages/sdk/src/client.ts:362-399,354-360`
- Code:
```ts
// packages/sdk/src/client.ts:378-384
// 允许白名单中的 chainId；对于未知链，仍允许但要求在合理范围（1 ~ 2^32）
if (id > MAX_EIP155_CHAIN_ID) return false;
if (KNOWN_CHAIN_IDS.has(id)) return true;
// 未知链仍允许，但保留可扩展的告警钩子
return true;
```
- Root cause: any integer in `1..0xffffffff` is "valid", but the request builder then maps the ID to a chain name from a 9-entry table and throws otherwise (`getChainName`, `client.ts:354-360`), matching the backend's own whitelist (`backend/app/controllers/addresses.py:45-55,157-158`).
- Impact: `isValidChainId(424242) === true`, yet `checkRisk({chainId: 424242})` always throws `INVALID_CHAIN_ID`. A consumer that validates with the exported helper gets a green light for a request that cannot succeed.
- Fix: return `false` for IDs outside `CHAIN_NAME_TO_ID` (or rename the helper to `isPotentiallyValidChainId` and add `isSupportedChainId`).
- Confidence: confirmed.

### [P2] The browser guard rejects every real API key, and the `pk_` escape hatch does not exist server-side
- Location: `packages/sdk/src/client.ts:470-489`, `packages/sdk/src/types/index.ts:586-590`
- Code:
```ts
// packages/sdk/src/client.ts:477-483
if (isBrowser && this.apiKey && !this.apiKey.startsWith('pk_')) {
  throw new FidesOriginError(
    "[FidesOriginClient] Secret API keys are strictly forbidden in browser environments. " +
    "Use a backend proxy or a public token (pk_*) instead.",
    "UNAUTHORIZED"
  );
}
```
- Root cause: the SDK hard-codes a `pk_` public-token convention. Grepping the whole backend (`backend/app`) for `pk_`/`public_key` returns **no matches**; keys are only ever looked up by `HMAC(pepper, key)` (`backend/app/core/security.py:789-794`), so a `pk_` key works only if that exact string was registered. `allowBrowserUsage` is stored (`client.ts:454`) and never read.
- Impact: in a browser, any normally-issued key throws `UNAUTHORIZED` at construction, and the documented alternative (a `pk_*` token) is not implemented by the backend — the browser path is effectively unusable, while `allowBrowserUsage: true` looks like an opt-out but changes nothing.
- Fix: either implement a scoped public key server-side, or replace the `pk_` gate with "browser use requires a proxy" and delete the dead `allowBrowserUsage` option.
- Confidence: confirmed (backend has no `pk_` concept — grep over `backend/app` returns no matches).

### [P3] `fides.version` reports `0.2.1` while the package is `0.3.5`
- Location: `packages/sdk/src/index.ts:49-52`, `packages/sdk/package.json:3`
- Code:
```ts
// packages/sdk/src/index.ts:49-52
export const fides = {
  version: '0.2.1',
  createClient: async (options: ClientOptions) => new (await import('./client')).FidesOriginClient(options),
};
```
- Impact: `fides.version` is wrong in the published artifact; support/bug-report triage and any version gate keyed on it misbehaves.
- Fix: inject the version at build time from `package.json` (`define: { __SDK_VERSION__: JSON.stringify(pkg.version) }` in `tsup.config.ts`) or bump the literal.
- Confidence: confirmed.

### [P3] Two conflicting `WebSocketMessage` types are exported; the public one describes a frame shape the wire never uses
- Location: `packages/sdk/src/types/index.ts:432-439,492`, `packages/sdk/src/_shared.ts:112-121`
- Code:
```ts
// packages/sdk/src/types/index.ts:432-439
export interface WebSocketMessage {
  /** Event type */
  event: WebSocketEventType;
  /** Message payload */
  data: unknown;
```
```ts
// packages/sdk/src/_shared.ts:114-121
export interface WebSocketMessage<T = unknown> {
  /** Message type */
  type: string;
  /** Message payload */
  data: T;
```
- Root cause: `types/index.ts` uses `event`, `_shared.ts` (used by the runtime, `websocket.ts:6`) uses `type`. The backend wire format is `type` (`backend/app/schemas.py:315-320`).
- Impact: `WebSocketEventHandler = (message: WebSocketMessage) => void` (`types/index.ts:492`) types handlers against a shape that never arrives, and `types/index.ts` is re-exported by `risk.ts`/`rules.ts`/`react/useRiskCheck.ts` (`export * from './types'`), so the wrong shape can leak into consumer `.d.ts` files.
- Fix: delete the `types/index.ts` duplicate and re-export the `_shared` shape (renaming one of them), keeping `event`/`type` aligned with the wire format.
- Confidence: confirmed.

### [P3] `client.config` hands out the API key and HMAC secret in plaintext; the shipped sanitizer is never used
- Location: `packages/sdk/src/client.ts:425-434`, `packages/sdk/src/utils.ts:289-294`
- Code:
```ts
// packages/sdk/src/client.ts:426-433
return {
  baseUrl: this.baseUrl,
  apiKey: this.apiKey,
  hmacSecret: this.hmacSecret,
  ...
```
- Root cause: the public getter returns raw secrets. `sanitizeApiKey` (`packages/sdk/src/utils.ts:289-294`) exists and is exported but has zero call sites in `src` (grep confirms: only its own definition and the `index.ts` re-export).
- Impact: `console.log(client.config)` — a routine debugging step — prints the secret key and the HMAC signing secret to logs/CI output.
- Fix: return `apiKey: this.apiKey ? sanitizeApiKey(this.apiKey) : undefined` and replace `hmacSecret` with `hasHmacSecret: boolean`.
- Confidence: confirmed.

### [P3] `_clientCache` is unbounded and keys API secrets into map keys
- Location: `packages/sdk/src/risk.ts:21-31`
- Code:
```ts
// packages/sdk/src/risk.ts:21-31
const _clientCache = new Map<string, FidesOriginClient>();
function getCachedClient(baseUrl: string, apiKey: string): FidesOriginClient {
  const cacheKey = `${baseUrl}:${apiKey}`;
  let client = _clientCache.get(cacheKey);
  ...
```
- Impact: unbounded growth in long-running processes that vary `baseUrl`/`apiKey` (multi-tenant server use), and every API key used stays resident in the heap as a map key for the process lifetime.
- Fix: bound the cache (LRU, ~32 entries) and key it on a SHA-256 of `baseUrl:apiKey` rather than the raw key.
- Confidence: confirmed.

### [P3] WebSocket liveness is never verified — the heartbeat only detects a write failure, and reconnect backoff has no jitter
- Location: `packages/sdk/src/websocket.ts:488-501,458-486`
- Code:
```ts
// packages/sdk/src/websocket.ts:490-500
this.heartbeatTimer = setInterval(() => {
  const socket = this.ws;
  if (socket?.readyState !== getWebSocketImpl().OPEN) return;
  try {
    this.send('ping', {});
  } catch (error) {
    ...
    socket.close();
  }
}, this.options.heartbeatInterval);
```
- Root cause: the server answers pings with `{"type":"system","data":{"event":"pong"}}` (`backend/app/controllers/monitor.py:217-227`), but the client ignores system frames other than `connected` (`websocket.ts:431-438`), so a half-open connection is never detected — `send()` on a dead-but-OPEN socket succeeds locally. `scheduleReconnect` (`:469-474`) also applies a pure exponential delay with no jitter, unlike `utils.calculateBackoff` which does add jitter.
- Impact: silent event loss on zombie connections; after a backend restart, every client in the fleet reconnects in lockstep, producing a thundering herd.
- Fix: track `lastPongAt` and close/reconnect when it exceeds ~2× `heartbeatInterval`; add ±20% jitter to `exponentialDelay` in `scheduleReconnect`.
- Confidence: confirmed.

### [P3] Minor correctness/ergonomics defects in the WebSocket and rule surfaces
- Location: `packages/sdk/src/websocket.ts:115,322-329,205-225`, `packages/sdk/src/client.ts:606-608`, `packages/sdk/src/risk.ts:107-119,204-246`
- Code:
```ts
// packages/sdk/src/websocket.ts:322-328
const enforceLimit = (arr: any[]) => {
  if (arr.length >= this.MAX_CALLBACKS) {
    ...
    arr.shift(); // remove oldest callback
  }
};
```
```ts
// packages/sdk/src/client.ts:606-608
if (!strategies.has(req.name) && req.condition.always_apply !== true) {
  throw new FidesOriginError('Rule is not executable by the backend risk engine', 'NON_EXECUTABLE_RULE');
}
```
- Root cause / impact: (a) registering the 101st handler silently discards the 1st with no error, and the discarded callback can no longer be removed with `off()`; (b) `connect()` without an `apiKey` sends no auth frame, the backend closes with 4001 (`backend/app/controllers/monitor.py:201-203`), and the client surfaces a misleading `WebSocket connection timeout (10s)` after a 10s wait; (c) `createRule` rejects any rule whose `name` is not one of six registered strategies unless `condition.always_apply === true`, which is stricter than the backend (only three strategy names require threshold validation — `backend/app/schemas.py:230-243`), so custom rules cannot be created; (d) `getRiskStatistics` does `stats.byLevel[level]++` for an arbitrary backend string (`risk.ts:230-233`), producing `NaN` buckets for unrecognized levels, and `isRisky` (`risk.ts:107-119`) returns `false` for any unrecognized level string — a fail-open comparison for a risk threshold helper.
- Fix: (a) warn and reject instead of `shift()`; (b) require an `apiKey` in `createWebSocket` or surface the close code as an `UNAUTHORIZED` error; (c) relax the guard to "known strategy **or** a non-empty `condition`", matching the backend; (d) normalize the level through `normalizeRiskLevel` before counting and compare unknown levels conservatively.
- Confidence: confirmed.

---

## Cross-module notes

1. **WS protocol is genuinely correct.** The SDK's frames match the backend exactly: auth `{type:'auth', api_key}` (`websocket.ts:215` vs `backend/app/controllers/monitor.py:113-119`), handshake `{type:'system',data:{event:'connected'}}` (`websocket.ts:431-436` vs `monitor.py:161-172`), subscribe/unsubscribe `data.eventTypes` (`websocket.ts:296,304` vs `monitor.py:301-321` and `_parse_event_types` at `:56-68`), ping `{"type":"ping"}` (`websocket.ts:494` vs `monitor.py:217-227`). The LOOP R1-16/R1-17/R3-03 fixes are real and complete.
2. **HMAC signing matches the backend**, with one caveat: the backend requires a signature for *every* `POST/PUT/PATCH/DELETE` under `/api/v1/` and for **all** methods on `/api/v1/rules` (`backend/app/core/security.py:475-500`). The SDK signs `batchCheckRisk` (POST), `createRule` (POST), `updateRule` (PATCH), `deleteRule` (DELETE) and `listRules` (GET) — correct. But `types/index.ts:574` describes `hmacSecret` as "required by direct FastAPI **rule** endpoints" only; in fact any write, including `batchCheckRisk`, returns 401 "Request signature required" without it. Documentation fix, not a code defect.
3. **`checkRisk` query contract is correct**: `GET /api/v1/address/{address}/risk?chain=<name>` matches `backend/app/controllers/addresses.py:127-158`, and the SDK's 9-entry chain-name table matches the backend's `_CHAIN_ID_TO_NAME` exactly (`client.ts:338-348` vs `addresses.py:45-55`). `POST /api/v1/address/batch-check` also exists and its body (`addresses`, `chainId`, `amount`) matches `BatchRiskCheckRequestModel` (`backend/app/schemas.py:87-95`).
4. **`rule_type` normalization is verified end-to-end**: the SDK's alias table (`client.ts:609-616`) maps to `PATTERN/THRESHOLD/ML_MODEL/MANUAL`, exactly the backend's `allowed` set (`backend/app/schemas.py:222-228`). The M-17 claim holds.
5. **Deep merge is safe as claimed**: `packages/sdk/src/utils.ts:258-261` rejects `__proto__`/`prototype`/`constructor` and `Object.keys(source)` skips inherited properties; `utils.test.ts` covers both.
6. **The dead-code split is systemic**, not one typo: `src/react/useRiskCheck.ts` (dead) and `src/react.ts` (published) are two different implementations of the same hook names, and `src/risk.ts`/`src/rules.ts` (dead) duplicate functionality documented in `API.md`. `tsup.config.ts` has only two entries, so anything not reachable from `src/index.ts` or `src/react.ts` never ships. A structural fix (entry list + an export-surface test) prevents the next recurrence.
7. **`packages/sdk/src/ethers-stub.d.ts` declares `module "ethers"`, which shadows the real `ethers` types** for consumers who include the `.d.ts`; the package depends on `ethers@^6` (`package.json:5`), so the stub is stale and can mask real signature errors. Low impact today (no SDK source imports `Contract`/`JsonRpcProvider`), but it should be deleted now that `ethers` is a real dependency.

---

## Not covered

- **No builds, installs, test runs, or network calls** were performed (hard constraint). All conclusions are from static reading of the current sources plus the backend sources; the SDK's own vitest suites were not executed, and `packages/sdk/dist` does not exist in this workspace, so the built/published artifact could not be inspected (the P0-1 mapping is derived deterministically from `tsup.config.ts` + `package.json`).
- **Backend runtime behavior was not exercised**; the FastAPI code was read statically to establish the request/response contracts, and `FastAPI`'s default handling of unknown query parameters (ignored) is relied upon for P1-4.
- **Out of scope by instruction**: `apps/web`, `packages/ui`. Also not audited: `packages/sdk/on-chain/**` (separate package), `packages/sdk/examples/**`, `packages/sdk/scripts/build.mjs`, `packages/sdk/rollup.config.mjs`, `packages/sdk/abis.js`, `packages/sdk/fides-origin-sdk.js` (a stale pre-tsup bundle that still `require`s `./abis`).
- **Docs reviewed only for cross-checking** (`README.md`, `API.md`, `INSTALL.md`); they are not part of my assigned scope and were not audited as a deliverable.
- The `pk_` public-key question was answered by grepping `backend/app` only; no deployment/ops configuration (`.env*`, infra) was consulted, so it is possible that some out-of-band issuer mints `pk_`-prefixed keys.

**VERDICT: FAIL** — P0-1 (published React entry crashes on documented usage and omits the claimed unmount/poll fixes), plus 6 P1 defects (missing documented exports, wrong dashboard endpoint, dead rule pagination, inverted rule priority, `disconnect()` wiping handlers, unredacted error body retained). The seven prior-audit claims are verified as implemented **except** the React-hook unmount/lifecycle fix, which exists only in a file that is never built or published.