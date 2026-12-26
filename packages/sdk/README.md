# @fintechguy71/fidesorigin-sdk

Version 0.4.0 adds scoped HTTP screening, decision digest checks and per-item batch errors. The SDK provides read-only screening results. Every screening decision has `transaction_authorized: false`.

## Install from GitHub Packages

Use Node.js 22 and an account with read access to the package. Set `@fintechguy71:registry=https://npm.pkg.github.com` in your package manager configuration and authenticate with GitHub Packages. After this version is published, install it with your project's React 18 or 19 peer dependency.

```sh
pnpm add @fintechguy71/fidesorigin-sdk@0.4.0 react@19
```

## Screen an address

In a server application, set the origin of the API explicitly. Keep API keys and HMAC secrets on the server. Browser clients can use a same-origin backend proxy.

```ts
import { FidesOriginClient, verifyScreeningDigest } from '@fintechguy71/fidesorigin-sdk';

const client = new FidesOriginClient({
  baseUrl: process.env.FIDESORIGIN_API_URL!,
  apiKey: process.env.FIDESORIGIN_API_KEY,
});
const address = '0x1111111111111111111111111111111111111111';
const scope = { chain: 'sepolia', asset: 'native', operation: 'screen' } as const;
const result = await client.checkAddress(address, scope);
const decision = result.screening;
if (decision && verifyScreeningDigest(decision)) {
  console.log(decision.list_status, decision.quality, decision.action, decision.expires_at);
} else {
  console.warn('Review required', result.errorCode);
}
const batch = await client.checkBatchAddresses({ addresses: [address, address], ...scope });
for (const row of batch.results) {
  console.log(row.index, row.errorCode, row.screening?.reason_codes);
}
```

The client checks the requested chain, asset, address and operation against the response. Scoped calls require an explicit chain. A transfer screen requires `operation: 'transfer'` and either an EVM asset address or `'native'`. One batch uses a single scope. Always inspect each index, including repeated addresses. A timeout, missing result or duplicate index requires review.

## Interpret the result

- `list_status` records `match`, `no_match` or `unknown`. The risk score, `known_address`, `registry_flag` and `community_listed` are separate signals.
- `sources` lists matching sources. For a covered `no_match` it is empty. Check `covered_sources`, snapshot root and block, `data_version`, `policy_version`, `evidence_at`, `evaluated_at`, `read_at` and `expires_at`. Times are ISO 8601 or null.
- `quality` records valid, stale, conflicting or unavailable evidence. The SDK downgrades mismatched, incomplete or expired negative evidence to unknown. Re-screen before reusing a cached decision.
- The SDK accepts `allow` only for a current `screen` decision bound by digest to the returned address, chain and score. It requires coverage of `ofac`, `hmt` and `openSanctions`, a versioned policy and snapshot, a score below 80, no errors or triggered rules, and explicit false values for `registry_flag`, `degraded` and `community_listed`. A `community_unavailable` review can coexist with a covered list no-match.
- `action` is the policy recommendation. Even `allow` leaves execution to the asset contract. `isSafe(risk)` rechecks the decision and its expiry on every call. It also requires a known low-risk profile with positive confidence. Legacy profiles, level strings and unsigned data without a matching decision digest return false.
- `verifyScreeningDigest(decision)` recomputes the backend's screening.v1 SHA-256 over canonical JSON, including nulls and additional wire fields. It returns false for absent, changed or unsupported data. An unsigned digest cannot authenticate the server, prove the underlying records or establish freshness.

## Ethereum issuer restrictions in this checkout

The source build exposes `issuer_screening` on raw single and batch rows and `issuerScreening` on the convenience results. These typed additions are pending a package release. A screen with `chain: 'ethereum'` and no asset checks both USDC and USDT. An explicit Ethereum token contract limits coverage to that token. Native assets, other contracts and other chains receive no issuer assessment.

On a match the gateway applies a score floor of 75 once. Keep the returned score and any stricter block. The original decision ID and digest, asset names, archive hash, root and deadlines are in `screening.issuer`. The SDK checks the scope, expiry and membership proof against the HTTP response and compares each token's latest restriction or release with the recorded contract state. Verify the root independently against the current Sepolia anchor before relying on a proof. A `no_match` means no active label in the covered snapshot. An `unavailable` result requires review. Neither grants transfer permission.

## Upgrade from 0.3

The convenience methods expose `AddressRisk` with nullable `assessedAt` and confidence. Legacy calls without a scope default to Ethereum and can still receive older responses without `screening`. Treat those as lacking current screening evidence. The lower-level `checkRisk` and `batchCheckRisk` take `chainId` and keep snake_case fields such as `error_code`. Both interfaces retain the same nested screening object for valid responses.

React consumers can import `useRiskCheck` and `useBatchRiskCheck` from `@fintechguy71/fidesorigin-sdk/react`. Pass `{ client, chain, asset, operation }` as the hook options. The root package also exports `RulesManager`, `RuleTemplates` and `FidesOriginWebSocket`.

## Release check

From this repository, run `pnpm --filter @fintechguy71/fidesorigin-sdk run check:package`. This builds the tarball, installs it in a fresh consumer directory, compiles strict TypeScript and loads both ESM and CommonJS, including the React entry point. It does not publish the package.
