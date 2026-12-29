# FidesOrigin SDK API Documentation

Use `@fintechguy71/fidesorigin-sdk` for HTTP screening, rules and monitoring. Use the [on-chain SDK](../on-chain-sdk/README.md) for contract reads. Neither SDK authorizes transfers.

## Table of Contents

- [FidesOriginClient](#fidesoriginclient)
- [Risk Assessment](#risk-assessment)
- [Rules Management](#rules-management)
- [WebSocket](#websocket)
- [React Hooks](#react-hooks)
- [Error Handling](#error-handling)
- [Types](#types)

## FidesOriginClient

Use Node.js 22 and TypeScript ESM. [Configure GitHub Packages](./INSTALL.md) with read access first. React 18 and 19 are supported.

```sh
pnpm add @fintechguy71/fidesorigin-sdk@0.6.1 --save-exact
```

### Constructor

The server examples below reuse this client and address. Set `FIDESORIGIN_API_URL` to the server origin. The SDK appends paths under `/api/v1/`. Keep API keys and HMAC secrets on the server.

```typescript
import { FidesOriginClient } from '@fintechguy71/fidesorigin-sdk';

const baseUrl = process.env.FIDESORIGIN_API_URL;
if (!baseUrl) throw new Error('Set FIDESORIGIN_API_URL');
const client = new FidesOriginClient({
  baseUrl,
  apiKey: process.env.FIDESORIGIN_API_KEY,
  hmacSecret: process.env.FIDESORIGIN_HMAC_SECRET,
});
const address = '0x1111111111111111111111111111111111111111';
```

| Option | Usage |
|--------|-------|
| `baseUrl` | Required server origin or browser proxy URL |
| `apiKey` | Server credential for endpoints that require API authentication |
| `hmacSecret` | Server secret for signed requests, including batch screening and all rule requests |
| `timeout` | Request timeout in milliseconds, default 30000 |
| `retryConfig` | Retry limit, delay bounds and retryable HTTP statuses |
| `headers` | Additional request headers |
| `replayProtection` | Opt in to signed nonces only on a compatible backend |
| `debug` | Enable diagnostic logging, off by default |

### Methods

| Method | Resolves to | Use |
|--------|-------------|-----|
| `checkAddress(address, options?)` or `getAddressRisk(address, options?)` | `AddressRisk` | Read a single profile with the `chain` option |
| `checkBatchAddresses({ addresses, chain, asset, operation })` | `BatchRiskCheckResponse` | Inspect each row and the recalculated summary |
| `checkRisk({ address, chainId, asset, operation })` | `RiskCheckResult` | Read a single result with wire field names |
| `batchCheckRisk({ addresses, chainId, asset, operation })` | `BatchRiskCheckResult` | Read batch results with wire field names |
| `getDashboardStats()` | Dashboard statistics | Use a separate server client with an authorized administrator session in `headers.Authorization` (Bearer JWT). Missing or expired counts can be `null`. |
| `listRules(options?)`, `getRules(options?)` | `RuleListResponse`, `Rule[]` | Read one page or collect results as described in [Rules Management](#rules-management) |
| `createRule(request)`, `updateRule(id, request)`, `deleteRule(id)` | `Rule`, `Rule`, `void` | Submit authorized rule changes |

`createWebSocket(config)` returns a disconnected [FidesOriginWebSocket](#websocket) immediately.

## Risk Assessment

### Single and batch screening

Use one scope per batch. The convenience methods default to Ethereum only when no scope is supplied. Include the chain whenever you specify an asset or operation. A transfer screen requires `operation: 'transfer'` and an EVM asset address or `'native'`.

```typescript
import { isSafe, verifyScreeningDigest } from '@fintechguy71/fidesorigin-sdk';

const scope = { chain: 'sepolia', asset: 'native', operation: 'screen' } as const;
const risk = await client.checkAddress(address, scope);
console.log(risk.recordScope, risk.screening?.action, risk.errorCode);
if (risk.errorCode || !verifyScreeningDigest(risk.screening) || !isSafe(risk)) {
  console.warn('Keep existing blocks and review the evidence');
}

const batch = await client.checkBatchAddresses({ addresses: [address, address], ...scope });
for (const row of batch.results) {
  console.log(row.index, row.recordScope, row.evaluationStatus, row.errorCode, row.screening?.action);
}
console.log(batch.summary, batch.failed, batch.errors);
```

- Match responses by `index`. Repeated addresses keep separate rows. Both batch methods recalculate `summary` after validation. `highRisk` combines high and critical rows. A failed row can also count as high risk.
- A `historical_only` record provides archive evidence. A `completed` evaluation can still require review. For `invalid` or `unavailable` rows, zero is a placeholder. Older servers can omit status fields. A single result typically has no batch evaluation status.
- The raw methods use `record_scope`, `evaluation_status`, `error_code` and `issuer_screening`. The nested `screening` object retains wire names in both interfaces. Its `transaction_authorized` field is always `false`, even for `action: 'allow'`.
- `verifyScreeningDigest` checks consistency with the decision digest. Independently check the source, scope, freshness and snapshot. A missing or expired decision requires review. Keep any existing block.

### Issuer restrictions

An Ethereum screen without an asset checks issuer evidence for both USDC and USDT. Specify one of their mainnet contract addresses to limit the check to that token. Native assets, other contracts and other chains have no automatic issuer assessment.

```typescript
const mainnet = await client.checkAddress(address, { chain: 'ethereum', operation: 'screen' });
console.log(mainnet.issuerScreening?.status, mainnet.screening?.action, mainnet.errorCode);
```

A match sets a score floor of 75. Use the returned score and retain stricter actions. Missing evidence in scope requires review. See [issuer evidence and verification](./README.md#ethereum-issuer-restrictions).

### Helper Functions

The standalone helpers take the API key as their second argument. Supply the server origin explicitly. Pass the HMAC secret for batch requests.

```typescript
import { checkAddress, checkBatchAddresses, getRiskLabel, isRisky } from '@fintechguy71/fidesorigin-sdk';

const apiKey = process.env.FIDESORIGIN_API_KEY;
const hmacSecret = process.env.FIDESORIGIN_HMAC_SECRET;
if (!apiKey || !hmacSecret) throw new Error('Configure server credentials');
const single = await checkAddress(address, apiKey, { baseUrl, ...scope });
const rows = await checkBatchAddresses([address], apiKey, { baseUrl, hmacSecret, ...scope });
console.log(getRiskLabel(single.risk.level), isRisky(single.risk.level), rows.summary);
```

| Helper | Behavior |
|--------|----------|
| `isRisky(level, threshold?)` | Defaults to `medium` and returns true for an unknown level or threshold |
| `isSafe(risk)` | Requires a known low-risk profile, positive confidence and a current validated allow decision. A level string alone returns false. |
| `getRiskColor(level)`, `getRiskLabel(level)` | Return display values for a risk level |

### RiskAssessor Class

```typescript
import { RiskAssessor } from '@fintechguy71/fidesorigin-sdk';

const assessor = new RiskAssessor(client);
const profile = await assessor.check(address, scope);
const assessed = await assessor.checkBatch([address], {
  chainId: 11155111, asset: 'native', operation: 'screen',
});
console.log(profile.errorCode, assessed.results[0]?.evaluationStatus);
```

`findHighRisk(addresses, threshold?)` and `validateAllSafe(addresses)` use the default Ethereum batch scope. The latter returns `safe`, `riskyAddresses` and `unknownAddresses`.

## Rules Management

Use a server client with rule access and HMAC signing. `listRules` returns one page. With no paging options, `getRules` and `RulesManager.list` collect all matching pages. Active rules are the default. Use `activeOnly: false` to include both states, or `status: 'inactive'` for disabled rules only. Combining `activeOnly` with `status` or requesting `draft` raises `BAD_REQUEST`.

### RulesManager Class

```typescript
import { RulesManager } from '@fintechguy71/fidesorigin-sdk';

const rules = new RulesManager(client);
const page = await client.listRules({ activeOnly: false, page: 1, pageSize: 20 });
const inactive = await rules.list({ status: 'inactive' });
console.log(page.total, inactive.length);
```

`page` starts at 1, and `pageSize` accepts 1–100. `rules.get(id)` searches the default active list. `rules.getByPriority(50)` selects active rules with priority at most 50. Lower numbers take precedence.

### Rule Templates

Templates produce `CreateRuleRequest` objects locally. For writes, connect a trusted server directly to the backend with an administrator Bearer JWT and HMAC signing. A gateway API key alone does not establish this administrator session. Only call `admin.createRule(request)` when you intend to persist a rule.

```typescript
import { RuleTemplates } from '@fintechguy71/fidesorigin-sdk';

const templates = [
  RuleTemplates.flagSanctioned(100),
  RuleTemplates.reviewScam(90),
  RuleTemplates.reviewLargeVolume(100, 50), // ETH threshold, priority
  RuleTemplates.reviewHighFrequency(10, 40), // Transactions per hour, priority
];
```

### RuleBuilder Class

Creation requires `name`, `rule_type`, `category` and a single `condition` object. The client rejects legacy `conditions` and `actions` arrays in create and update requests. Calling `build()` sends a write request. This example defines a function and leaves the write to its caller.

```typescript
import { createRuleBuilder } from '@fintechguy71/fidesorigin-sdk';

export function createLargeTransferRule(admin: FidesOriginClient) {
  return createRuleBuilder(admin)
    .name('large_amount_transfer')
    .ruleType('THRESHOLD')
    .category('amount')
    .condition({ threshold_eth: 100 })
    .impact(30)
    .priority(50)
    .build();
}
```

Use `admin.updateRule(id, { is_active: false })` to deactivate a rule and `admin.deleteRule(id)` to remove it.

## WebSocket

Supply 1–100 EVM addresses and a server client with a valid API key. Use a backend with a secure monitor stream. Supported data events are `transaction`, `risk_alert` and `compliance_alert`. Callbacks receive the event payload directly.

```typescript
export async function startMonitor() {
  const ws = client.createWebSocket({
    addresses: [address],
    subscriptions: ['transaction', 'risk_alert'],
    autoReconnect: true,
  });
  ws.on('connect', () => console.log('Connected'));
  ws.on('risk_alert', (event) => console.log(event.type));
  ws.on('error', (error) => console.warn(error.code));
  ws.on('disconnect', () => console.log('Disconnected'));
  try {
    await ws.connect();
    return ws;
  } catch (error) {
    ws.disconnect();
    throw error;
  }
}
```

After `const ws = await startMonitor()`, call `ws.isConnected()` to check the connection, `ws.subscribe(['compliance_alert'])` to add an event or `ws.unsubscribe(['transaction'])` to remove one. Call `ws.disconnect()` on shutdown.

## React Hooks

Import hooks from the React entry point. Pass a stable client configured with a same-origin proxy URL and no credentials. The proxy authenticates and signs requests on the server. Use these hooks inside client components.

```typescript
import type { FidesOriginClient as ProxyClient } from '@fintechguy71/fidesorigin-sdk';
import { useRiskCheck, useBatchRiskCheck, useRiskDisplay } from '@fintechguy71/fidesorigin-sdk/react';

export function useAddressScreen(proxy: ProxyClient, account: string) {
  const result = useRiskCheck(account, { client: proxy, chain: 'ethereum', operation: 'screen' });
  const { getLabel } = useRiskDisplay();
  return { ...result, label: getLabel(result.data?.risk.level ?? 'unknown') };
}

export function useAddressBatch(proxy: ProxyClient, accounts: string[]) {
  return useBatchRiskCheck(accounts, {
    client: proxy, chain: 'ethereum', operation: 'screen', enabled: accounts.length > 0,
  });
}
```

Both hooks return `data`, `loading`, `error` and `refetch`. `useRiskCheck` also returns `clear` and supports `pollInterval` in milliseconds. Check batch row errors even when the hook's `error` is null. `useRiskDisplay` also provides `getColor` and `getIcon`.

## Error Handling

```typescript
import { FidesOriginError } from '@fintechguy71/fidesorigin-sdk';

try {
  await client.checkAddress('invalid');
} catch (error) {
  if (!(error instanceof FidesOriginError)) throw error;
  console.log(error.code, error.status, error.requestId); // INVALID_ADDRESS, 400, undefined
}
```

| Code | Meaning |
|------|---------|
| `CONFIG_ERROR` | Missing or invalid client configuration |
| `INVALID_ADDRESS`, `INVALID_CHAIN_ID`, `INVALID_AMOUNT`, `BAD_REQUEST` | Input or request validation failed |
| `NON_EXECUTABLE_RULE` | Rule request cannot be executed |
| `UNAUTHORIZED`, `FORBIDDEN` | Check credentials, permissions and required signatures |
| `NOT_FOUND` | Resource missing |
| `RATE_LIMITED`, `NETWORK_ERROR`, `TIMEOUT`, `SERVER_ERROR` | Potentially retryable. Check `error.isRetryable()` and whether the operation is safe to repeat. |
| `API_ERROR`, `UNKNOWN` | Other API or unexpected failures |

## Types

Import public types from the package to keep your application aligned with the installed release.

```typescript
import type {
  AddressRisk, BatchRiskCheckResponse, Chain, CreateRuleRequest, IssuerScreening,
  RiskCheckOptions, RiskLevel, Rule, RuleListOptions, Screening, UpdateRuleRequest,
} from '@fintechguy71/fidesorigin-sdk';
```

`RiskLevel` includes `'unknown'` alongside `'low'`, `'medium'`, `'high'` and `'critical'`. `AddressRisk.assessedAt` and `risk.confidence` can be null. The optional `screening` and `issuerScreening` fields carry separate decisions. See the [examples](./examples) for complete integrations.
