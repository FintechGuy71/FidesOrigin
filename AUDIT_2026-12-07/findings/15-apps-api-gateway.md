# 审查单元 15：apps/api 网关

I have completed a full read of every file in scope plus the cross-module verification needed to test the prior reports' claims. Here is the audit.

## Files read

**apps/api/ (all 34 files, complete line-by-line)**
- `api/risk-sync.js` (367 lines)
- `api/v1/rules.js`, `api/v1/rules/[id].js`, `api/v1/auth/[action].js`, `api/v1/contact.js`, `api/v1/contact/[id]/receipt.js`, `api/v1/dashboard/events.js`, `api/v1/dashboard/stats.js`, `api/v1/public/[action].js`, `api/v1/risk/check.js`, `api/v1/risk/batch-check.js`, `api/v1/risk/address/[address].js`
- `api/_lib/utils.js` (772), `api/_lib/proxy.js` (163), `api/_lib/jwt.js` (105), `api/_lib/cookies.js` (127), `api/_middleware/rateLimit.js` (198)
- `lib/public/risk-check.js`, `lib/public/stats.js`
- `openapi.yaml` (753), `vercel.json`, `package.json`, `api/package.json`, `turbo.json`, `tsconfig.json`, `eslint.config.mjs`, `BOUNDARY.md`, `.gitignore`
- `test/remediation.test.js`, `test/public.test.js`, `test/proxy-retry.test.js`, `test/contact-receipt.test.js`

**Cross-module (read-only, to test the claimed fixes):** `backend/app/core/security.py` (1113), `backend/app/controllers/{rules,public,dashboard,addresses,auth,contact}.py`, `backend/app/schemas.py`, `backend/app/main.py`, `backend/app/config.py`; `apps/web/vercel.json`; `packages/sdk/src/{client.ts,risk-mapper.ts}`; `FULL_CODE_AUDIT_2026-12-06.md`, `LOOP_AUDIT_REPORT_2026-12-06.md`; repo-root layout (`pnpm-workspace.yaml`, all `vercel.json` files).

## Findings

### [P1] OpenAPI spec claim "M-15 已修复" is false: it documents response shapes no route produces, and omits 8 live routes
- Location: `apps/api/openapi.yaml:541` (also `:419`, `:603`, `:19-353`)
- Code:
```yaml
    RiskCheckResult:
      type: object
      required:
        - address
        - chain
        - overallScore
        - overallLevel
        - scores
        - flags
        - addressType
        - timestamp
```
- Root cause: Every risk route is a thin proxy (`apps/api/api/v1/risk/check.js:32`, `apps/api/api/v1/risk/address/[address].js:33`, `apps/api/lib/public/risk-check.js:60`), so the wire shape is the backend's `AddressRiskDetailResponse` / `BatchRiskCheckResultItem` (`backend/app/schemas.py:57-104`: `risk_score`, `risk_level`, `risk_factors[]`, `known_address`, `transactions_count`). The documented shape (`overallScore`, `overallLevel`, `scores`, `flags`, `addressType`) is produced **only** by `buildRiskCheckResult`/`buildAddressRisk` in `apps/api/api/_lib/utils.js:365,399` — both are exported but called by **nothing** (grep over the whole repo returns only their definitions). `RiskLevel` is declared uppercase (`enum: [LOW, MEDIUM, HIGH, CRITICAL, UNKNOWN]`, line 421) while the backend emits lowercase (`low/medium/high/critical/unknown`, `backend/app/schemas.py:64`). Additionally the spec documents only 7 paths; `/v1/public/stats`, `/v1/auth/login|refresh|me|logout`, `/v1/contact`, `/v1/contact/{id}/receipt`, `/v1/dashboard/events` are all implemented but absent.
- Impact: Any client generated from this spec (the stated purpose of M-15) deserializes into a type whose required fields are never sent, and the risk level string fails the enum. Third-party consumers of the public stats/auth/contact/dashboard-events endpoints have no contract at all. `packages/sdk/src/risk-mapper.ts` survives only because it defensively reads both `result.risk_level ?? result.overallLevel` — the spec itself is the broken artifact.
- Fix: Replace `RiskCheckResult`/`AddressRisk`/`RiskFlag`/`Entity` with the backend's `AddressRiskDetailResponse`/`BatchRiskCheckResultItem`/`RiskFactor` shapes; change `RiskLevel` to lowercase; add the 8 missing paths; add a contract test that asserts each documented response property exists in a captured backend response.
- Confidence: confirmed

### [P1] Gateway rewrite table does not route the SDK's batch-check path — `api/v1/risk/batch-check.js` is unreachable via the published URL
- Location: `apps/api/vercel.json:2-6` (with `apps/web/vercel.json:4-6`)
- Code:
```json
  "rewrites": [
    { "source": "/v1/address/:address/risk", "destination": "/api/v1/risk/address/:address" },
    { "source": "/api/v1/address/:address/risk", "destination": "/api/v1/risk/address/:address" },
    { "source": "/v1/:path*", "destination": "/api/v1/:path*" }
  ],
```
- Root cause: `packages/sdk/src/client.ts:535` posts to `/api/v1/address/batch-check` (the backend's own path, `backend/app/controllers/addresses.py:57`). Through the frontend, `/api/v1/*` → `https://fidesorigin-api.vercel.app/v1/*` (`apps/web/vercel.json:4-6`); through the gateway, `/v1/:path*` → `/api/v1/:path*` → `/api/v1/address/batch-check`. There is no function there (the file is `api/v1/risk/batch-check.js`) and the legacy rewrite only covers `/address/:address/risk`. The same gap hits `/api/v1/monitor/stats` (`packages/sdk/src/client.ts:558`), which the gateway does not implement at all.
- Impact: `batchCheckRisk()` and `getDashboardStats()` return 404 for any SDK configured with the documented `baseUrl: "https://fidesorigin.com"` (`packages/sdk/src/client.ts:718-719`). The implemented, tested handler `api/v1/risk/batch-check.js` is only reachable at the undocumented `/v1/risk/batch-check`.
- Fix: Add `{ "source": "/api/v1/address/batch-check", "destination": "/api/v1/risk/batch-check" }` **before** the `/v1/:path*` rule (and the equivalent `/v1/...` form), or add a rewrite for `/api/v1/monitor/stats` → the dashboard summary handler; then assert the rewrite set in `test/contact-receipt.test.js:38-46`, which currently pins only the three legacy rules.
- Confidence: confirmed

### [P2] No CSRF protection exists anywhere in `apps/api` — the claimed "CSRF protection on rules/[id].js" is absent
- Location: `apps/api/api/v1/rules/[id].js:19-25`
- Code:
```js
async function handler(req, res) {
  if (['PUT', 'PATCH', 'DELETE'].includes(req.method) && !checkApiKey(req, res, SCOPE.WRITE)) {
    return;
  }
```
- Root cause: `grep -i csrf apps/api` → **no matches in any file**. The write path authenticates only with a static key in `X-API-Key`/`Authorization` (`apps/api/api/_lib/utils.js:118-121`) plus the Origin allowlist (`apps/api/api/_lib/utils.js:89-101`). The claim that `rules/[id].js` carries CSRF protection is not implemented; the file's own comment argues the opposite (`apps/api/api/v1/rules.js:6-9`: "Origin 头校验仅对浏览器跨站请求有意义… 防线在作用域化 API Key"). Meanwhile the admin channel **is** cookie-authenticated (`apps/api/api/_lib/utils.js:668-676`, `apps/api/api/_lib/cookies.js:24-30`), so the moment a cookie-authenticated write route is added the gap becomes live.
- Impact: No currently exploitable CSRF — the only cookie-authenticated routes are GET-only (`dashboard/stats.js`, `dashboard/events.js`, `contact/[id]/receipt.js`), and the refresh/logout cookies are `SameSite=Lax` (`apps/api/api/_lib/cookies.js:47-52`). This is a **missing control that the report claims exists**, and the protection for the read/write API-key path rests entirely on "browsers cannot set custom headers cross-origin".
- Fix: Either implement a double-submit CSRF token (issue a readable `csrf_token` cookie on the gateway, require an `X-CSRF-Token` header on POST/PUT/PATCH/DELETE, compare in constant time) for any cookie-authenticated route, or delete the CSRF claim from the audit record so the gap is not carried forward as closed.
- Confidence: confirmed

### [P2] Rate-limit key is derived from unvalidated, client-controllable proxy headers — the class of defect the backend already fixed (H-04) is still open in the gateway
- Location: `apps/api/api/_middleware/rateLimit.js:109-122`
- Code:
```js
const TRUST_PROXY = process.env.TRUST_PROXY === 'true' || !!process.env.VERCEL;

function getClientIp(req) {
  if (TRUST_PROXY) {
    const rawIp =
      req.headers?.['x-real-ip'] ||
      req.headers?.['x-forwarded-for']?.split(',')[0]?.trim() ||
      req.socket?.remoteAddress ||
      'unknown';
```
- Root cause: `TRUST_PROXY` is force-enabled on Vercel by `!!process.env.VERCEL`, so the opt-in described in the comment ("仅在 TRUST_PROXY=true 时才信任代理头") never applies in production. The value is used verbatim as the Redis counter key (`rateLimit.js:132` → `const key = \`${prefix}:${ip}:${windowStart}\``) with **no IP validation** — no `net.isIP()` check, no fallback to the peer address on malformed input. `x-forwarded-for` is a *list*; the code takes element `[0]`, which is the client-supplied first hop, not the proxy-appended last hop. The backend fixed exactly this class in the same release wave (`FULL_CODE_AUDIT_2026-12-06.md:27`, H-04: "使用 ipaddress 校验网络和转发 IP，非法值回退到直连对端") — the gateway was not given the same treatment.
- Impact: On any deployment where `x-real-ip` is absent (internal health checks, non-Vercel targets, or a proxy that does not set it), a client rotating the first `x-forwarded-for` element gets a fresh counter bucket per request. That defeats every quota in the module: the global 60/min, `ratelimit:auth-login` 5/min (`api/v1/auth/[action].js:43-48`), `ratelimit:contact` 5/hour (`api/v1/contact.js:20`), and `ratelimit:public` 20/min (`lib/public/risk-check.js:21`). The backend's account lockout (`backend/app/controllers/auth.py:400-414`) still protects the admin credential, so this is rate-limit bypass rather than credential compromise.
- Fix: Validate the resolved address with `net.isIP()` and fall back to `req.socket.remoteAddress` on failure; take the **last** `x-forwarded-for` entry (the one appended by the closest trusted proxy) rather than the first; make `VERCEL` imply trust only for `x-real-ip`, not for `x-forwarded-for`.
- Confidence: suspicious (depends on whether Vercel always sets `x-real-ip`; it is absent from the repo and could not be verified here — the missing-validation defect itself is confirmed)

### [P2] `lib/public/stats.js` applies a public CDN cache header to upstream error responses
- Location: `apps/api/lib/public/stats.js:27-31`
- Code:
```js
    const data = await response.json();
    // 聚合指标允许短暂 CDN 缓存（60s），降低源站压力
    res.setHeader('Cache-Control', 'public, max-age=60, stale-while-revalidate=300');
    return res.status(response.status).json(data);
```
- Root cause: The header is set unconditionally, before the status code is inspected, so a backend 500/502/503 JSON body is served with `public, max-age=60, stale-while-revalidate=300`. Note also that `await response.json()` here has **no** `.catch(() => null)` (unlike every sibling handler), so a non-JSON upstream body throws into the `catch` and is converted to a generic 502 — inconsistent with `apps/api/api/v1/rules.js:64` and `apps/api/api/_lib/proxy.js:150`.
- Impact: A transient backend failure is cached at the edge for up to 5 minutes (60 s fresh + 300 s stale-while-revalidate) and served to every visitor of the homepage metrics block, turning a blip into a sustained wrong reading. The `public` cache directive also permits shared-cache storage of an upstream-generated error payload.
- Fix: Set `Cache-Control` only when `response.ok`; for non-2xx use `res.setHeader('Cache-Control', 'no-store')` and return the generic 502.
- Confidence: confirmed

### [P2] Gateway contact-form validation is looser than the backend model → raw FastAPI 422 payloads reach users, and `use_case` is forwarded unvalidated
- Location: `apps/api/api/v1/contact.js:32-34` and `:44-49`
- Code:
```js
  for (const [field, max] of [['name', 200], ['email', 320], ['company', 200], ['message', 5000], ['website', 500]]) {
    const v = body[field];
    if (v !== undefined && v !== null && (typeof v !== 'string' || v.length > max)) {
      return sendError(res, 400, 'BAD_REQUEST', `invalid field: ${field}`);
    }
  }
```
```js
      body: JSON.stringify({
        name: body.name,
        email: body.email,
        company: body.company,
        use_case: body.use_case,
```
- Root cause: The backend model is stricter (`backend/app/controllers/contact.py:29-32`: `name` max 100, `email` max 255, `company` max 100, `use_case` max 50). The gateway permits 200/320/200 and applies **no** check at all to `use_case`, which is forwarded verbatim.
- Impact: A 150-character name, a 300-character email, a 120-character company, or any `use_case` over 50 characters passes the gateway and is rejected by FastAPI with a 422 whose body is `{"detail":[{...}]}` — a schema the frontend does not parse and the OpenAPI `ApiError` schema does not describe (see next finding). The gateway's stated job ("第一道防线") does not actually bound what it forwards.
- Fix: Align the gateway limits to the backend model (`name` 100, `email` 255, `company` 100, `use_case` 50) and add `use_case` to the validated-field loop.
- Confidence: confirmed

### [P2] Four incompatible error envelopes exist across the API; none matches the OpenAPI `ApiError` schema
- Location: `apps/api/api/_middleware/rateLimit.js:186-192`, `apps/api/api/_lib/utils.js:685`, `apps/api/api/_lib/utils.js:163`, `apps/api/openapi.yaml:377-393`
- Code:
```js
    res.status(429).json({
      error: 'Rate limit exceeded. Try again later.',
      retryAfter,
      limit: max,
      window,
    });
```
- Root cause: The same API returns four shapes — `{code, message}` from `sendError` (`utils.js:163`), `{error:{code:'UNAUTHORIZED'}}` from `withAdminAuth` (`utils.js:685`, asserted by `test/contact-receipt.test.js:30`), `{error, retryAfter, limit, window}` from the rate limiter, and FastAPI's `{"detail": ...}` for anything relayed from the backend (`rules.js:97`, `auth/[action].js:133`). The OpenAPI declares a single `ApiError` with `required: [code, message]`.
- Impact: A generic client that reads `body.code` gets `undefined` on 429 and on every admin 401, and `body.message` is absent on all of them. The published contract cannot be satisfied by the implementation, which is the same class of defect as the M-15 finding but on the error path.
- Fix: Normalise every error exit through one helper that emits `{code, message, details?}`; change `withAdminAuth` to `sendError(res, 401, 'UNAUTHORIZED', ...)`, and map the rate limiter to `{code:'RATE_LIMITED', message: ...}` while keeping `retryAfter` in `details`. Update `ApiError` to match.
- Confidence: confirmed

### [P2] `risk-sync.js` still sniffs `NODE_ENV` for auth and keeps the pre-fix CORS allowlist — the backup production origin it fixed elsewhere is still rejected here
- Location: `apps/api/api/risk-sync.js:16-22` and `:28-46` and `:70-99`
- Code:
```js
const ALLOWED_ORIGINS = [
  'https://fidesorigin.com',
  'https://www.fidesorigin.com',
  'https://admin.fidesorigin.com',
  'http://localhost:3000',
  'http://localhost:5173',
];
```
```js
  const allowed = ALLOWED_ORIGINS.includes(origin);
  if (!allowed && process.env.NODE_ENV !== 'development') {
    res.status(403).json({ error: 'Forbidden: Origin not allowed' });
```
- Root cause: Three divergences from `apps/api/api/_lib/utils.js`: (a) `https://repo-opal-mu.vercel.app` is **absent** — the exact defect the audit recorded as fixed at `apps/api/api/_lib/utils.js:46` ("备用生产域名的统计请求经重写到 API 后被 CORS 白名单拒绝", `FULL_CODE_AUDIT_2026-12-06.md:94`) was fixed in one file only; (b) `includes(origin)` is an exact match, while `utils.js` accepts `origin.startsWith(allowedOrigin + '/')` — with the `Referer` fallback (`risk-sync.js:31`), a browser `Referer: https://fidesorigin.com/sync` is not in the list, so a **same-origin** request is rejected with 403; (c) auth is switched by `NODE_ENV === 'development'` with `TEST_API_KEY` (`risk-sync.js:70-84`), so the "explicit `AUTH_REQUIRED` config replaces NODE_ENV sniffing" remediation applies only to `utils.js`, and in development the API key check is skipped entirely when `TEST_API_KEY` is unset.
- Impact: The backup production site (`repo-opal-mu.vercel.app`) is still CORS-rejected by this endpoint; same-origin requests carrying only a `Referer` header get 403; and the module has an independent, weaker auth policy than the rest of the API, so `AUTH_REQUIRED=false` does not and cannot switch this module off — the two policies can disagree in either direction.
- Fix: Delete the duplicated `checkOrigin`/`checkApiKey` in `risk-sync.js` and import them from `apps/api/api/_lib/utils.js`; if a distinct key is required, add it to `_lib/utils.js` behind an explicit env flag rather than `NODE_ENV`.
- Confidence: confirmed

### [P2] The 1 MB body cap only guards the gateway's manual parse, which is skipped whenever the runtime already parsed the body
- Location: `apps/api/api/_lib/utils.js:624-641` and `:711-724`
- Code:
```js
    if (
      ['POST', 'PUT', 'PATCH'].includes(req.method) &&
      req.body === undefined &&
      req.headers['content-type']?.includes('application/json')
    ) {
```
- Root cause: `parseBody` is the **only** place `MAX_BODY_SIZE = 1024 * 1024` is enforced, and it is invoked only when `req.body === undefined`. On the Vercel Node runtime (`@vercel/node` v3, declared in `apps/api/package.json:17`) the request body is parsed and assigned to `req.body` before the handler runs, so on the deployment target the condition is false and the cap is never applied by the gateway. There is also no `Content-Length` pre-check and no `maxBodySize`/`body` size configuration in `apps/api/vercel.json`. The 1 MB limit is additionally untested — all four test files construct request mocks with `body` already populated (`test/remediation.test.js:20-29`), so `parseBody` is never exercised.
- Impact: The "body size limits" remediation is present in source but likely inert in production. The effective control becomes Vercel's platform limit (4.5 MB) and the backend's `ContentSizeLimitMiddleware` (`backend/app/main.py:364`), not the gateway's advertised 1 MB.
- Fix: Enforce the limit before parsing, on the raw stream, regardless of whether `req.body` is already populated — e.g. check `content-length` and abort at 1 MB in a wrapper applied to all POST/PUT/PATCH routes — and add a test that posts a >1 MB body with `body` unset.
- Confidence: suspicious (the `@vercel/node` body-parsing behaviour could not be verified: `node_modules` is not installed in this workspace)

### [P3] The "rules write lock with ownership token" (H-08) guards a store that no route uses; the live rules path never touches it
- Location: `apps/api/api/_lib/utils.js:485-512` and `apps/api/api/v1/rules.js:60-99`
- Code:
```js
const RULES_WRITE_LOCK_KEY = 'fidesorigin:rules:write-lock:v1';
let memoryWriteChain = Promise.resolve();
async function _withRulesLock(fn) {
  if (!_kv) {
    const operation = memoryWriteChain.then(fn);
```
- Root cause: `getRules`, `addRule`, `updateRule`, `deleteRule`, `initDefaultRules` (`utils.js:511-568`) are exported but referenced nowhere outside `utils.js` itself. `apps/api/api/v1/rules.js:87-92` and `apps/api/api/v1/rules/[id].js` proxy every read and write to the backend PostgreSQL. The lock implementation itself is correct (NX+EX, random ownership token, token-checked Lua release), but it protects dead code; the live write path is protected only by the backend's unique constraint and HMAC signature. The dead store also models rules differently from the live one — `generateRuleId()` emits `rule_<uuid>` (`utils.js:459`) while the live backend and the OpenAPI use integer ids (`openapi.yaml:660-662`).
- Impact: The audit item is recorded as closed on the strength of a mechanism that is not on the request path; the two rule models will drift further, and a future maintainer wiring `addRule` into a route would reintroduce a divergent rule store.
- Fix: Delete the unused KV rules store and lock from `utils.js`, or wire the rules routes to it and stop proxying to the backend — but not both. Until then, correct the audit record to state that the H-08 lock is not on the live path.
- Confidence: confirmed

### [P3] `dashboard/events.js` forwards query parameters the backend ignores — the recorded fix is a no-op
- Location: `apps/api/api/v1/dashboard/events.js:16-23`
- Code:
```js
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(req.query || {})) {
      if (typeof v === 'string') qs.set(k, v);
    }
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    const response = await proxyToBackend('/api/v1/dashboard/events' + suffix, {
```
- Root cause: The comment claims the previous version "丢弃全部查询参数 → 事件流只能取默认第一页", but the upstream handler accepts no parameters at all and hard-codes the result set (`backend/app/controllers/dashboard.py:164-171`: `select(RiskEvent).order_by(RiskEvent.detected_at.desc()).limit(20)`). The forwarded query string is discarded by the backend, and no allowlist caps the parameters the gateway will append.
- Impact: No functional benefit; the recorded "fix" gives a false impression that the event stream is paginable. It also means arbitrary client-supplied parameter names are relayed to the backend (harmless today because the backend ignores them, but an unbounded relay if the endpoint later gains pagination).
- Fix: Delete the forwarding block and the stale comment, or implement pagination on the backend and add a strict parameter allowlist (`limit` capped, `offset`) on the gateway.
- Confidence: confirmed

### [P3] The SDK's `chain` parameter is silently dropped; `getAddressRisk()` requests mainnet and receives Sepolia data
- Location: `apps/api/api/v1/risk/address/[address].js:16-33`
- Code:
```js
  const { address, chainId = '11155111' } = req.query || {};
  ...
  const chain = getChainName(chainId);
  if (chain === 'unknown') {
    return sendError(res, 400, 'UNSUPPORTED_CHAIN', 'Unsupported chain ID');
  }
```
- Root cause: The SDK sends `?chain=<name>` (`packages/sdk/src/client.ts:505-512`), but this route only reads `chainId`; `chain` is ignored and the chain always resolves from `chainId` (default `11155111` = Sepolia). `packages/sdk/src/client.ts:548-550` calls `checkRisk({address, chainId: 1})` — mainnet — so the request asks for Ethereum and the gateway answers with Sepolia. The `amount` parameter is dropped the same way. The OpenAPI likewise omits `chainId` from this path (`openapi.yaml:142-177`) while documenting `chainId` on `/v1/risk/check` (`:34`).
- Impact: A caller that requests a chain gets data for a different chain with no error — a silent correctness failure in a risk-scoring API, which is exactly the failure mode the `getChainName` "unknown chain no longer falls back to ethereum" fix was meant to prevent.
- Fix: Accept the SDK's `chain` name in addition to `chainId` (map it through `CHAIN_ID_TO_NAME`), or change the SDK to send `chainId`; return 400 when both are present and disagree.
- Confidence: confirmed

### [P3] Empty-string `chainId` is rejected on one route and defaulted on another
- Location: `apps/api/api/v1/risk/check.js:30-32` vs `apps/api/lib/public/risk-check.js:41-43`
- Code:
```js
  if (chainId !== undefined && !isValidChainId(chainId)) {
    return sendError(res, 400, 'INVALID_CHAIN_ID', 'Invalid chain ID');
  }

  const effectiveChainId = chainId === undefined || chainId === '' ? '11155111' : chainId;
```
- Root cause: In `api/v1/risk/check.js` the validation runs *before* the `chainId === ''` default is applied, so `?chainId=` is a 400, while the identical public route treats it as "use the default". The dead `chainId === ''` branch in `risk/check.js` shows the intent was the same as the public route.
- Impact: Identical query strings produce different status codes on two routes that expose the same backend operation; a client that appends `chainId=` unconditionally breaks against the keyed route.
- Fix: Normalise `chainId` once (`const effectiveChainId = chainId === undefined || chainId === '' ? '11155111' : chainId;`) and validate only the normalised value, in both routes.
- Confidence: confirmed

### [P3] `ALLOWED_ORIGINS` ships `http://localhost` origins in the production allowlist
- Location: `apps/api/api/_lib/utils.js:46-54`
- Code:
```js
const ALLOWED_ORIGINS = [
  'https://fidesorigin.com',
  ...
  'http://localhost:3000',
  'http://localhost:5173',
];
```
- Root cause: The list is not environment-scoped. On the production deployment, any page served from `http://localhost:3000` or `http://localhost:5173` passes `checkOrigin` (`utils.js:89-101`), which reflects the origin into `Access-Control-Allow-Origin`.
- Impact: For the `SCOPE.PUBLIC` routes (`/v1/public/risk-check`, `/v1/public/stats`, `/v1/contact`, `/v1/auth/login`) the CORS allowlist is the only browser-side control, so a malicious local dev server on those ports becomes an allowed origin for the victim's browser. The blast radius is bounded: `Access-Control-Allow-Credentials` is never set (`utils.js:104`), so admin cookies are not sent, and the affected data is public; `contact` spam and login attempts are additionally limited by the rate limiter (subject to the finding above).
- Fix: Gate the localhost entries on a non-production flag, e.g. `...(isDev ? ['http://localhost:3000','http://localhost:5173'] : [])`.
- Confidence: confirmed

### [P3] `apps/api` build and type-check are no-ops, and the spec's `id` type contradicts the route
- Location: `apps/api/package.json:9` with `apps/api/tsconfig.json:11-12`; `apps/api/openapi.yaml:275-279`
- Code:
```json
    "build": "tsc",
```
```json
        "noEmit": true,
        "allowJs": true,
        "checkJs": false
```
- Root cause: `tsc` with `noEmit: true` produces no artefacts, and `checkJs: false` means the entire JavaScript codebase (all 20 route/lib files) is excluded from type checking. `npm run build` and `npm run typecheck` therefore validate nothing. Separately, the OpenAPI declares `/v1/rules/{id}` `id` as `type: string`, while `apps/api/api/v1/rules/[id].js:26-28` requires a positive integer (`/^\d+$/`).
- Impact: The package's advertised quality gates are inert, which is why the discrepancies above were able to accumulate. A string id in the spec invites clients to send a UUID, which the route rejects with 400.
- Fix: Set `checkJs: true` with a `// @ts-check`-scoped subset, or remove the misleading `build`/`typecheck` scripts; change the spec's `id` to `type: integer, format: int64`.
- Confidence: confirmed

## Cross-module notes

**Claims from `FULL_CODE_AUDIT_2026-12-06.md` that I re-verified as present and correct** (contradicting the "treat as unverified" instruction only where the evidence supports it):

- **H-07 (atomic Lua rate limiting with window TTL)** — holds. `apps/api/api/_middleware/rateLimit.js:133-138` runs `INCR` + conditional `EXPIRE` in a single `eval` script with `window + 1` TTL; the memory fallback uses a bounded `resetTime` record. Caveat: the key includes `windowStart` (`rateLimit.js:131-132`) whereas the memory fallback does not (`rateLimit.js:157`), so `Retry-After` (`rateLimit.js:184`) is accurate for Redis but approximate for the memory path.
- **H-08 (rules write lock with ownership token)** — the lock mechanism is correct (`apps/api/api/_lib/utils.js:494` `nx/ex`, random token, token-checked Lua release at `:503-507`, 409 on contention at `:495-499`), but it is **not on the live request path** (see the P3 finding above).
- **M-12 (strict JSON parsing)** — holds for the manual parse path: `apps/api/api/_lib/utils.js:733` returns 400 on malformed JSON and `{}` only for a genuinely empty body. Caveat in the P2 body-cap finding.
- **M-13 (single retry path)** — holds. `apps/api/api/_lib/utils.js:216-219` destroys on timeout so only the `error` handler schedules a retry; `apps/api/api/risk-sync.js:150-154` does the same and additionally rejects non-2xx upstream responses (`:126-136`) instead of parsing an error page as data.
- **M-14 (risk-sync refresh lock)** — holds, as a 60 s cooldown rather than mutual exclusion: `apps/api/api/risk-sync.js:229-247` uses KV `set(..., {nx:true, ex:60})` and falls back to an in-process timestamp; the lock is intentionally never released, which matches the stated cooldown intent. Minor: the cache entry is stamped with the pre-fetch `now` (`risk-sync.js:265`, `:341`), so `cachedAt` can be up to one upstream fetch (~16 s) stale.
- **Timing-safe comparison** — holds and is applied consistently in all three implementations (`apps/api/api/_lib/utils.js:105-109`, `apps/api/api/_lib/jwt.js:38-42`, `apps/api/api/risk-sync.js:58-62`): SHA-256 digest then `timingSafeEqual`, giving constant-length comparison. The JWT verifier also pins `alg=HS256` (`jwt.js:73-76`), validates `exp`, and requires `role === 'admin'` (`jwt.js:88`).
- **HMAC signing** — the gateway and backend agree on the wire format: `apps/api/api/_lib/proxy.js:29-31` builds `"{method}\n{path}\n{timestamp}\n{body}"` and `backend/app/core/security.py:437-448` computes the same string; the backend reconstructs the signed path with the query string (`backend/app/core/security.py:522`), and the gateway signs the same `backendPath` it fetches (`proxy.js:84-88`). The backend requires a signature on **all** methods under `/api/v1/rules` (`backend/app/core/security.py:479-483`) — the gateway signs its rules GET (`apps/api/api/v1/rules.js:63`) and rules GET/PUT/PATCH/DELETE (`apps/api/api/v1/rules/[id].js`), so this is correctly satisfied. Public write paths (`/api/v1/auth/login|refresh|logout`, `/api/v1/contact`) are exempt on both sides (`backend/app/core/security.py:492-498` vs `apps/api/api/v1/contact.js:44-46`, `apps/api/api/v1/auth/[action].js:117-120`).
- **Response-header allowlist in the proxy** — holds (`apps/api/api/_lib/proxy.js:153-162`): `Set-Cookie` and internal service identifiers from the backend are not relayed.
- **"URL encoding of chainId"** — the premise does not apply to this module: `chainId` never enters a URL path or query in `apps/api`. It is converted to a chain *name* via `getChainName` before being placed in `?chain=<name>` (`apps/api/api/v1/risk/check.js:36`, `apps/api/lib/public/risk-check.js:53`), or sent as a JSON body field (`apps/api/api/v1/risk/batch-check.js:59`). All URL-interpolated values are either regex-validated (`isValidEthereumAddress`, `apps/api/api/_lib/utils.js:159`) or drawn from the fixed `CHAIN_ID_TO_NAME` map, so no injection path exists.
- **Proxy retry path** — single and correct (`apps/api/api/_lib/proxy.js:95-102`): only `GET`/`HEAD` retry, writes never do, the retry decrements `retries`, and the recursion re-derives the sanitised header set so caller-supplied `X-API-Key` / `X-Request-Signature` cannot survive (`proxy.js:50-57`). Covered by `test/proxy-retry.test.js`.
- **Cookie flags** — correct: `HttpOnly`, `Secure`, `SameSite=Lax`, host-only (no `Domain`), `Max-Age` present, access scoped to `/api/v1` and refresh to `/api/v1/auth` (`apps/api/api/_lib/cookies.js:41-58`), matching the same-origin rewrite (`apps/web/vercel.json:4-6` → `apps/api/vercel.json:6`).
- **Admin auth** — `withAdminAuth` (`apps/api/api/_lib/utils.js:664-699`) requires a token (cookie or Bearer), verifies locally when `JWT_SECRET_KEY`/`SECRET_KEY` is set, and otherwise defers to the backend's authoritative `get_current_admin_user` (`backend/app/core/security.py:300-309`). The gateway never returns the signing secret.
- **SSRF** — no attacker-controlled host: the upstream base is the fixed `BACKEND_API_URL` (`apps/api/api/_lib/proxy.js:11`) and every path segment is either a literal or a validated/encoded value. `createProxyHandler`'s `encodeURIComponent` (`proxy.js:124`) is safe but the helper is dead code (no route imports it).

**Backend dependencies of the gateway** (relevant to deployment, not defects in `apps/api`): `/api/v1/address/batch-check`, `/api/v1/address/{address}/risk`, `/api/v1/rules/*` and `/api/v1/public/stats` all require a credential at the backend (`get_current_user` / `verify_api_key`), so the keyless public route `/v1/public/risk-check` only works because `proxyToBackend` injects the server-side `X-API-Key` (`apps/api/api/_lib/proxy.js:68`). If `BACKEND_API_KEY` is unset, that "keyless" public endpoint fails with a backend 401 rather than a clear configuration error.

## Not covered

- **Runtime execution.** No tests, builds, installs or servers were run (read-only constraint). All behavioural conclusions come from static tracing of `apps/api` against `backend/app`; the four test files were read but not executed.
- **`node_modules` absent** → the `@vercel/node` body-parsing behaviour underlying the body-cap finding could not be confirmed, and the ESLint `--ext` flag in `apps/api/package.json:17` could not be validated against the installed ESLint 10.
- **`apps/web` and `packages/ui`** were excluded per scope; `apps/web/vercel.json` and `packages/sdk/src/{client.ts,risk-mapper.ts}` were read only to trace the gateway's data flow and are not audited.
- **`backend/`, `packages/sdk`, `packages/shared`** were read only as evidence for interface mismatches; their own defects are out of scope.
- **Production environment state** — actual values of `RISK_SYNC_API_KEY`, `RULES_ADMIN_API_KEY`, `BACKEND_API_KEY`, `HMAC_SECRET`, `JWT_SECRET_KEY`, `AUTH_REQUIRED`, `TRUST_PROXY`, `REDIS_URL`, `KV_REST_API_URL` were not observable. Findings that depend on them (the rate-limit key derivation, the rules-lock dead-code assessment, the `AUTH_REQUIRED` divergence) are marked accordingly.
- **Live CORS / cookie behaviour in a browser** and **Redis/Vercel KV availability** were not exercised.
- **The `.audit-backup-20261207/` tree** was observed during grepping but not audited; it appears to be a pre-fix snapshot of `apps/api` and may explain where some remediation comments originated.