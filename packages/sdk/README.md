# @fintechguy71/fidesorigin-sdk

Version 0.6.1 corrects the package imports in the TypeScript examples. It retains the 0.6.0 checks for issuer evidence on applicable Ethereum screens, exposes record and evaluation status, and recomputes batch totals after validation. Every screening decision has `transaction_authorized: false`.

## Install from GitHub Packages

Use Node.js 22 and an account with read access to the package. Set `@fintechguy71:registry=https://npm.pkg.github.com` in your package manager configuration and authenticate with GitHub Packages. Install it with your project's React 18 or 19 peer dependency.

```sh
pnpm add @fintechguy71/fidesorigin-sdk@0.6.1 --save-exact
```

## Screen an address

In a server application, set the origin of the API explicitly. Keep API keys and HMAC secrets on the server. Browser clients can use a same-origin backend proxy.

```ts
import { FidesOriginClient, verifyScreeningDigest } from '@fintechguy71/fidesorigin-sdk';

const client = new FidesOriginClient({
  baseUrl: process.env.FIDESORIGIN_API_URL!,
  apiKey: process.env.FIDESORIGIN_API_KEY,
  hmacSecret: process.env.FIDESORIGIN_HMAC_SECRET, // Required for signed batch requests on the server.
});
const address = '0x1111111111111111111111111111111111111111';
const scope = { chain: 'sepolia', asset: 'native', operation: 'screen' } as const;
const result = await client.checkAddress(address, scope);
console.log(result.recordScope, result.errorCode);
const decision = result.screening;
if (decision && verifyScreeningDigest(decision)) {
  console.log(decision.list_status, decision.quality, decision.action, decision.expires_at);
} else {
  console.warn('Review required', result.errorCode);
}
const batch = await client.checkBatchAddresses({ addresses: [address, address], ...scope });
for (const row of batch.results) {
  console.log(row.index, row.recordScope, row.evaluationStatus, row.errorCode, row.screening?.reason_codes);
}
```

The client checks the requested chain, asset, address and operation against the response. Scoped calls require an explicit chain. A transfer screen requires `operation: 'transfer'` and either an EVM asset address or `'native'`. One batch uses a single scope. Always inspect each index, including repeated addresses. A timeout, missing result or duplicate index requires review.

The raw methods expose `record_scope`, `evaluation_status` and `error_code`. The convenience methods use `recordScope`, `evaluationStatus` and `errorCode`. Older servers may omit these fields. A single check normally has no batch evaluation status. A `historical_only` record represents archive evidence. A batch status of `completed` can still require review. For `invalid` or `unavailable`, the zero score is a placeholder.

```ts
const batchResult = await client.batchCheckRisk({ chainId: 11155111, addresses: [address, address] });
for (const row of batchResult.results) {
  console.log(row.index, row.record_scope, row.evaluation_status, row.error_code);
}
for (const error of batchResult.errors ?? []) {
  console.warn(error.index, error.error_code, error.record_scope, error.evaluation_status);
}
console.log(batchResult.summary, batchResult.failed);
```

Both batch methods calculate `summary` from the final rows in input order. `highRisk` combines HIGH and CRITICAL. `unknownRisk` counts UNKNOWN rows. `failed` tracks errors separately and retains repeated addresses, one per failed input. A high-score block with expired list evidence can appear in both `highRisk` and `failed`. Use the row index and error code to identify local validation failures.

## Query administrative data

Use a separate server-side client with an authorized administrator session in `headers.Authorization` (Bearer JWT). The public screening API key alone cannot authorize dashboard access. `getDashboardStats()` requests `/api/v1/dashboard/stats`. Select `getDashboardStats('summary')` explicitly for an older self-hosted backend. Render missing or expired counts as unavailable (`null`). Only the independent high-risk count from the current release populates `highRiskCount`.

`listRules({ activeOnly: false, page: 3, pageSize: 20 })` includes both active and inactive rules. Use `status: 'inactive'` alone to request disabled rules. Pages start at one. The alternative `limit` and `offset` use a zero-based offset aligned to a complete page. Without paging options, `getRules()` and `RulesManager.list()` collect every matching page. Upgrade the gateway and backend first. Unconfirmed inactive filters and inconsistent pages raise an error.

## Interpret the result

- `list_status` records `match`, `no_match` or `unknown`. The risk score, `known_address`, `registry_flag` and `community_listed` are separate signals.
- `sources` lists matching sources. For a covered `no_match` it is empty. Check `covered_sources`, snapshot root and block, `data_version`, `policy_version`, `evidence_at`, `evaluated_at`, `read_at` and `expires_at`. Times are ISO 8601 or null.
- `quality` records valid, stale, conflicting or unavailable evidence. Mismatched, incomplete or expired negative evidence cannot justify an allow. An independently verified high-score block survives list expiry with `error_code: 'evidence_outside_window'`. Re-screen before reusing a cached decision.
- The SDK accepts `allow` only for a current `screen` decision bound by digest to the returned address, chain and score. It requires coverage of `ofac`, `hmt` and `openSanctions`, a versioned policy and snapshot, a score below 80, no errors or triggered rules, and explicit false values for `registry_flag`, `degraded` and `community_listed`. A `community_unavailable` review can coexist with a covered list no-match.
- `action` is the policy recommendation. Even `allow` leaves execution to the asset contract. `isSafe(risk)` rechecks the decision and its expiry on every call. It also requires a known low-risk profile with positive confidence. Legacy profiles, level strings and unsigned data without a matching decision digest return false.
- `verifyScreeningDigest(decision)` recomputes the backend's screening.v1 SHA-256 over canonical JSON, including nulls and additional wire fields. It returns false for absent, changed or unsupported data. An unsigned digest cannot authenticate the server, prove the underlying records or establish freshness.

## Ethereum issuer restrictions

The SDK exposes `issuer_screening` on raw single and batch rows and `issuerScreening` on the convenience results. A screen with `chain: 'ethereum'` and no asset checks both USDC and USDT. An explicit Ethereum USDC or USDT contract limits coverage to that token. Native assets, other contracts and other chains receive no automatic issuer assessment. Missing evidence in scope requires review and preserves an existing block.

```ts
const mainnet = await client.checkAddress(address, { chain: 'ethereum' });
console.log(mainnet.issuerScreening?.status, mainnet.screening?.action, mainnet.errorCode);
```

For a separate mainnet assessment alongside a public Sepolia screen, send `include_issuer=true` once, omit the asset and use `screen`. The public API returns the Sepolia score and decision unchanged. This request sends the address to the public gateway and returns raw, unverified JSON.

```ts
const url = new URL('https://api.fidesorigin.com/v1/public/risk-check');
url.search = new URLSearchParams({
  address, chain: 'sepolia', operation: 'screen', include_issuer: 'true', read_only: 'true',
}).toString();
const response = await fetch(url);
if (!response.ok) throw new Error(`Screening failed (${response.status})`);
const publicResult = await response.json();
console.log(publicResult.record_scope, publicResult.screening?.action, publicResult.issuer_screening?.status);
```

On a match the gateway applies a score floor of 75 once. Keep the returned score and any stricter block. The original decision ID and digest, asset names, archive hash, root and deadlines are in `screening.issuer`. The SDK checks the scope, expiry and membership proof against the HTTP response and compares each token's latest restriction or release with the recorded contract state. Verify the root independently against the current Sepolia anchor before relying on a proof. A `no_match` means no active label in the covered snapshot. An `unavailable` result requires review. Neither grants transfer permission.

## Upgrade from 0.3

The convenience methods expose `AddressRisk` with nullable `assessedAt` and confidence. Legacy calls without a scope default to Ethereum and can still receive older responses without `screening`. Treat those as lacking current screening evidence. The lower-level `checkRisk` and `batchCheckRisk` take `chainId` and keep snake_case fields such as `error_code`. Both interfaces retain the same nested screening object for valid responses.

React consumers can import `useRiskCheck` and `useBatchRiskCheck` from `@fintechguy71/fidesorigin-sdk/react`. Pass `{ client, chain, asset, operation }` as the hook options. The root package also exports `RulesManager`, `RuleTemplates` and `FidesOriginWebSocket`.

## Release check

From this repository, run `pnpm --filter @fintechguy71/fidesorigin-sdk run check:package`. This builds the tarball, installs it in a fresh consumer directory, compiles strict TypeScript and loads both ESM and CommonJS, including the React entry point. It does not publish the package.
