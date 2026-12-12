All checks complete. Here is my audit report.

## Files read

In scope (read in full, every line):

| File | Lines | Notes |
|---|---|---|
| `packages/shared/src/kms/KmsSigner.ts` | 464 | file is 464 lines, not the 376 cited in the brief |
| `packages/shared/src/kms/KmsSigner.test.ts` | 376 | likewise longer than the 288 cited |
| `packages/shared/src/kms/index.ts` | 29 | |
| `packages/shared/src/constants/index.ts` | 408 | |
| `packages/shared/src/types/index.ts` | 482 | |
| `packages/shared/src/index.ts` | 14 | |
| `packages/shared/package.json` | 49 | |
| `packages/shared/vitest.config.mjs` | 8 | |
| `packages/shared/tsconfig.json` | 17 | |
| `packages/config/src/chains.ts` | 93 | |
| `packages/config/tailwind.config.js` | 79 | |
| `packages/config/postcss.config.js` | 6 | |
| `packages/config/eslint.config.js` | 46 | |
| `packages/config/package.json` | 27 | |

Cross-check sources (read/grepped for verification only): `node_modules/.pnpm/ethers@6.16.0/.../src.ts/crypto/signature.ts`, `.../crypto/signing-key.ts`, `.../transaction/transaction.ts`, `.../providers/abstract-signer.ts`; `packages/shared/dist/kms/KmsSigner.js` (shipped artifact); `apps/contracts/contracts/{RiskRegistry,ComplianceEngine}.sol`; `data-sync/src/merkleBuilder.js`; `data-publisher/src/{riskTier.ts,kms-key-manager.ts}`; `data-sync/scripts/daily-sync.js`; `backend/app/{models.py,services/risk_engine.py}`; `packages/sdk/src/{_shared.ts,utils.ts,types/index.ts}`; `k8s/*.yaml`, `data-sync/docker-compose.yml`; `FULL_CODE_AUDIT_2026-12-06.md`, `LOOP_AUDIT_REPORT_2026-12-06.md`.

**Runtime verification method (read-only, no files written, no network):** the portable Node in `.tools/node-v22.23.5-win-x64/node.exe` was used to load the *shipped* `packages/shared/dist/kms/KmsSigner.js` against a mocked KMS client (returns a real DER ECDSA signature over the digest the signer sends) and a stub provider. This exercises the exact production code path.

## Findings

### [P0] `signTransaction` can never produce a transaction — ethers rejects the `from` field that `populateTransaction` injects
- Location: `packages/shared/src/kms/KmsSigner.ts:85-86`
- Code:
```ts
  async signTransaction(tx: TransactionLike): Promise<string> {
    const populated = await this.populateTransaction(tx);
    const txObj = Transaction.from(populated);
```
- Root cause: ethers v6 `AbstractSigner.populateTransaction()` unconditionally sets `pop.from = signer.getAddress()`, and `Transaction.from()` rejects any unsigned transaction carrying `from`: `assertArgument(result.isSigned(), "unsigned transaction cannot define '.from'", "tx", tx)` (`node_modules/.pnpm/ethers@6.16.0/node_modules/ethers/src.ts/transaction/transaction.ts:1550`). ethers' own `Wallet` avoids this by deleting `from` before constructing the `Transaction`; this signer does not.
- Impact: the shared KMS signer fails on **every** chain, before any cryptography happens. Runtime proof against the shipped `dist` with a mock KMS: `sepolia_tx → THREW: unsigned transaction cannot define '.from'`, and identically for chainId 1, 31337, 111, 137. Live consumer affected: `data-sync/scripts/daily-sync.js:155-156` loads this exact module (`require('../../packages/shared/dist/index.js')`) with a Sepolia provider and passes the signer to `new ethers.Contract(..., signer)` → every `RiskRegistry`/`MerkleRiskRegistry` write in KMS mode throws.
- Fix: strip the signer-only fields before building the transaction, e.g.
```ts
const { from, hash, ...unsignedTx } = await this.populateTransaction(tx);
const txObj = Transaction.from(unsignedTx);
```
- Confidence: confirmed

### [P0] EIP-155 `v` encoding emits a >65-byte flat signature for chainId ≥ 111 → `Signature.from` throws; `signMessage` returns an invalid signature
- Location: `packages/shared/src/kms/KmsSigner.ts:197-205` and `:218-222`
- Code:
```ts
    const vCandidates: number[] = [];

    if (chainId !== undefined && chainId !== 0) {
      // EIP-155 chain-specific v values
      const baseV = 35 + chainId * 2;
      vCandidates.push(baseV, baseV + 1);
    }
    // Legacy v values (fallback for pre-EIP-155 or mainnet)
    vCandidates.push(27, 28);
```
```ts
          const vHex = v.toString(16);
          return rHex + sNormalized.slice(2) + (vHex.length % 2 ? '0' + vHex : vHex);
```
- Root cause: the EIP-155 candidate is tried **first**, and ethers' `recoverPublicKey` accepts `v ≥ 35` (it maps to `yParity` via `Signature.getNormalizedV`), so the EIP-155 branch always matches and is always returned. `35 + 2·chainId` needs >1 byte for chainId ≥ 111, producing a 66/68-byte hex string. `Signature.from(string)` accepts only 64 or 65 bytes: `assertError(false, "invalid raw signature length")` (`src.ts/crypto/signature.ts`). The v-value belongs to the *legacy* encoding only; for typed (EIP-1559) transactions ethers serialises `sig.yParity` and puts the chain id in the payload (`transaction.ts:530+`), so an EIP-155 `v` here is both unnecessary and fatal.
- Impact: runtime proof — Sepolia (11155111): flat signature = **68 bytes** → `Signature.from` → `THREW: invalid raw signature length`; chainId 1 → 65 bytes → parses (`v=27 yParity=0`). So even after the P0 above is fixed, KMS signing still fails on Sepolia (11155111), Hardhat (31337), Polygon (137), Arbitrum (42161) and Base (8453) — every network except Ethereum/BSC/Optimism. `signMessage` is already broken today: with a provider attached, `_kmsSign` passes `chainId ?? this._chainId` into `_derToRSV` (`:124-128`), so `signMessage` returns a 68-byte hex on Sepolia and `ethers.verifyMessage` throws `invalid raw signature length` (runtime-confirmed). This directly contradicts the audit claim that KMS signing "now carries the EIP-155 chain id": the code carries it in a form ethers cannot parse.
- Fix: return a standard 65-byte flat signature with parity only, and let ethers derive the EIP-155 `v` from `tx.chainId` at serialisation:
```ts
    vCandidates.length = 0;
    vCandidates.push(27, 28);            // parity only — 65-byte flat sig
    ...
    return rHex + sNormalized.slice(2) + v.toString(16).padStart(2, '0');
```
(or `Signature.from({ r: rHex, s: sNormalized, yParity })`), and drop the EIP-155 branch entirely.
- Confidence: confirmed

### [P1] Plaintext private key is the *default* signer; the production guard is one exact `NODE_ENV` string comparison
- Location: `packages/shared/src/kms/KmsSigner.ts:368-371`, `:398-411`, `:455-461`
- Code:
```ts
  const kmsProvider: KmsProvider =
    config?.provider ??
    (process.env.KMS_PROVIDER as KmsProvider) ??
    'local'; // fallback to local if no env set
```
```ts
    const privateKey =
      config?.localPrivateKey ??
      process.env.SYNC_PRIVATE_KEY ??
      process.env.PRIVATE_KEY;
```
- Root cause: the factory fails **open** to the plaintext-key signer when `KMS_PROVIDER` is unset, and the only barrier is `process.env.NODE_ENV === 'production'`. Any value that is not exactly `production` (`undefined`, `prod`, `Production`, `production `) bypasses it, and `createLocalSigner` — a public export of the package — repeats the same single-string check.
- Impact: a deployment that forgets `KMS_PROVIDER` (or sets `NODE_ENV=prod`) silently signs on-chain transactions with a plaintext key taken from `SYNC_PRIVATE_KEY`/`PRIVATE_KEY`, with no error and only a `console.warn` (`:416-422`). The k8s manifests do set `NODE_ENV: "production"` and `KMS_PROVIDER: "aws"` (`k8s/configmap.yaml:18,27`), so that path is covered, but nothing in the code enforces it — the safety property is configuration, not code.
- Fix: invert the default and require explicit opt-in:
```ts
  const kmsProvider: KmsProvider = config?.provider ?? process.env.KMS_PROVIDER ?? 'aws';
  if (kmsProvider === 'local' && process.env.ALLOW_LOCAL_SIGNER !== 'true')
      throw new Error('KMS_PROVIDER=local requires ALLOW_LOCAL_SIGNER=true');
```
and treat any `NODE_ENV` other than `development`/`test` as production.
- Confidence: confirmed

### [P2] `createSigner` discards the provider — AWS mode without `providerInstance` can neither sign nor know the chain id
- Location: `packages/shared/src/kms/KmsSigner.ts:362-366`
- Code:
```ts
  const provider =
    config?.providerInstance ??
    (config?.awsRegion
      ? undefined
      : undefined);
```
- Root cause: both ternary branches are `undefined`; the expression is equivalent to `config?.providerInstance`. The `awsRegion` branch was clearly meant to build a provider and never did. Consequently `this._chainId` is only ever set when the caller passes `providerInstance` (`:386-393`), and ethers' `populateTransaction` hard-requires a provider (`assert(false, "missing provider", "UNSUPPORTED_OPERATION", { operation: "populateTransaction" })`, `src.ts/providers/abstract-signer.ts:29`) — confirmed at runtime: `missing provider (operation="populateTransaction")`.
- Impact: the documented usage in `packages/shared/src/kms/index.ts:7-13` (`createSigner({ provider: 'aws', awsKeyId, awsRegion })`) yields a signer that throws on `signTransaction` and has no chain id, so no EIP-155 binding is applied even when the chain id is known. The failure surfaces as an opaque ethers error at signing time rather than at construction.
- Fix: build a provider from a configured RPC URL, or fail fast:
```ts
  const provider = config?.providerInstance ?? null;
  if (!provider) throw new Error('createSigner requires providerInstance (e.g. new JsonRpcProvider(rpcUrl, chainId))');
```
- Confidence: confirmed

### [P2] `ADDRESS_LENGTHS` / `ADDRESS_PREFIXES` omit `sepolia`, so the published SDK rejects every Sepolia address
- Location: `packages/shared/src/constants/index.ts:268-277` and `:280-289`
- Code:
```ts
export const ADDRESS_LENGTHS: Record<string, { min: number; max: number }> = {
  ethereum: { min: 42, max: 42 },
  bitcoin: { min: 26, max: 62 },
  polygon: { min: 42, max: 42 },
  bsc: { min: 42, max: 42 },
  ...
  solana: { min: 32, max: 44 },
} as const;
```
- Root cause: `sepolia` is a first-class chain in the same file (`CHAIN_IDS:13`, `CHAIN_NAMES:26`, `CHAIN_CURRENCIES:39`, `CHAIN_EXPLORERS:52`) and in the `Chain` type (`packages/shared/src/types/index.ts:14-24`), but is absent from both address maps. The maps end at `solana` (line 276/288) with no `sepolia` entry.
- Impact: `packages/sdk/src/utils.ts:33-40` does `const lengths = ADDRESS_LENGTHS[chain]; ... if (!lengths) return false;` → `isAddress(addr, 'sepolia')` returns **false for every address**, for all users of the published SDK (the SDK vendors this map, `packages/sdk/src/_shared.ts:34`). `packages/ui/src/components/AddressInput.tsx:75` masks the same gap with `?? ADDRESS_LENGTHS.ethereum`, so the defect is invisible in the web app but breaks the SDK.
- Fix: add `sepolia: { min: 42, max: 42 }` to `ADDRESS_LENGTHS` and `sepolia: ['0x']` to `ADDRESS_PREFIXES` (and mirror in `packages/sdk/src/_shared.ts`).
- Confidence: confirmed

### [P2] Two divergent chain registries, plus non-EVM sentinel chain ids that break EIP-155 `v` math
- Location: `packages/shared/src/constants/index.ts:11-21` vs `packages/config/src/chains.ts:17-61`
- Code:
```ts
export const CHAIN_IDS: Record<string, number> = {
  ethereum: 1,
  sepolia: 11155111,
  bitcoin: -1, // 非 EIP-155 链使用独立哨兵
  polygon: 137,
  ...
  solana: -2,
} as const;
```
- Root cause: `packages/config/src/chains.ts` is the stated "single source of truth" (`SUPPORTED_CHAINS` = ethereum/sepolia/hardhat) but `packages/shared` does not depend on `@fidesorigin/config` and ships its own, inconsistent map. `CHAIN_IDS` has no `hardhat` (31337, defined in `packages/config/src/chains.ts:63`), and adds six chains (polygon/bsc/arbitrum/optimism/base + non-EVM) that have no RPC, explorer or contract configuration. The sentinels `-1`/`-2` are also invalid inputs to the signer's EIP-155 math: `baseV = 35 + (-1)*2 = 33` → ethers' `getNormalizedV` asserts `v ≥ 35` → `invalid v`; and `chainId 0` is silently treated as "no chain id" by `chainId ? Number(chainId) : undefined` (`KmsSigner.ts:111`).
- Impact: consumers that derive a chain id from `CHAIN_IDS` can hand the signer a chain id the chain has never heard of, or omit `hardhat` entirely; the failure mode is a late, confusing signing error rather than an early config error. No single registry can be trusted as authoritative.
- Fix: make `packages/shared` import/re-export `@fidesorigin/config/chains` (or add a unit test asserting `CHAIN_IDS` ⊇ `SUPPORTED_CHAINS` ids), use `null`/`undefined` instead of negative sentinels for non-EVM chains, and reject `chainId <= 0` in `KmsSigner.signTransaction`.
- Confidence: confirmed

### [P2] The test suite pins the broken 68-byte shape and never exercises `signTransaction`
- Location: `packages/shared/src/kms/KmsSigner.test.ts:313-330` (and `:29-45`)
- Code:
```ts
  it('should emit EIP-155 v for a chain-specific signature', () => {
    ...
    const flat = (signer as any)._derToRSV(der, msgHash, wallet.address, chainId);
    ...
    // 注意：此时 flat 不是 65 字节标准签名，无法喂给 recoverAddress（这是 EIP-155 的预期行为，
    // 交易序列化时由 Transaction.from 处理），故此处校验 v 的取值与字节对齐而非恢复地址。
    const vHex = flat.slice(130);
```
- Root cause: the only "transaction" test (`:29-45`) exercises `LocalSigner` (an `ethers.Wallet`), never `KmsSigner.signTransaction`. The DER test suite calls the private `_derToRSV` directly and asserts the *shape that `Signature.from` rejects*, with a comment asserting that "Transaction.from handles it" — it does not; `Transaction.serialized` requires a `Signature` instance, and `Signature.from` rejects 66/68-byte strings. The P0 defects are therefore invisible to CI.
- Impact: the audit-fix comments (`[FIX 2026-10-02]`) were believed to have restored the AWS path, but no test crosses the `_derToRSV → Signature.from → Transaction.serialized` boundary that production crosses.
- Fix: add an end-to-end test with a mocked KMS client (sign a real digest) that asserts `await signer.signTransaction(tx)` resolves, that `ethers.Transaction.from(serialized)` parses, and that `ethers.recoverAddress(tx.unsignedHash, serialized)` equals the KMS address; add the same for `signMessage` + `verifyMessage`.
- Confidence: confirmed

### [P3] `RISK_LEVEL_ORDER` omits `unknown`, which every other risk constant includes
- Location: `packages/shared/src/constants/index.ts:138-143` vs `:79`, `:157-163`
- Code:
```ts
export const RISK_LEVEL_ORDER: Array<'low' | 'medium' | 'high' | 'critical'> = [
  'low',
  'medium',
  'high',
  'critical',
];
```
- Root cause: `RiskLevel` (`packages/shared/src/types/index.ts:11`) and `RISK_LEVELS`/`RISK_THRESHOLDS` all include `unknown`; the ordering array's element type excludes it, so any consumer that iterates `RISK_LEVEL_ORDER` to render tiers or build a legend silently never shows the "no defensible assessment" tier that `RISK_THRESHOLDS.unknown` defines.
- Impact: display/ordering consumers under-report the unknown tier; the type also prevents a consumer from using `RISK_LEVEL_ORDER` as a `RiskLevel[]`.
- Fix: `export const RISK_LEVEL_ORDER: RiskLevel[] = ['unknown', 'low', 'medium', 'high', 'critical'];` (and import `RiskLevel`).
- Confidence: confirmed

### [P3] `isValidEthereumAddress` accepts mixed-case addresses with a broken EIP-55 checksum
- Location: `packages/shared/src/constants/index.ts:292-296`
- Code:
```ts
export function isValidEthereumAddress(address: string): boolean {
  if (!address) return false;
  const cleanAddress = address.trim();
  return /^0x[a-fA-F0-9]{40}$/.test(cleanAddress);
}
```
- Root cause: the regex only checks shape. A mixed-case address whose EIP-55 checksum is invalid (i.e. a typo in a checksummed address) passes validation.
- Impact: callers that use this as the safety gate before a chain write or a compliance lookup accept mistyped addresses; the checksum is exactly the mechanism that would have caught them. Low impact because the hex itself is still well-formed.
- Fix: reject checksum-invalid mixed-case input, e.g. `try { ethers.getAddress(cleanAddress); return true; } catch { return false; }` (or re-implement the EIP-55 check to avoid pulling ethers into the constants module).
- Confidence: confirmed

## Cross-module notes

- **Audit claim M-21 (`FULL_CODE_AUDIT_2026-12-06.md:61`, "`data-publisher/src/kms-key-manager.ts:371` … 使用链 ID 构建标准 EIP-155 签名并校验恢复地址。**已修复**") is only partly true.** Verified: (a) *recovered-address verification* is genuinely implemented and works — both the shared signer (`KmsSigner.ts:182-192`) and the publisher's (`data-publisher/src/kms-key-manager.ts:371-382`) recover the public key and compare it to the KMS-derived address, and the parity search succeeds (runtime-confirmed). (b) *"standard EIP-155 signature"* is not what either file produces: the publisher tries `v = 27/28` first (`kms-key-manager.ts:371`), so its EIP-155 branch (`:371-386`) is unreachable dead code; the shared signer does the opposite and therefore *breaks* for chainId ≥ 111. (c) *"生成错误交易"* is **not** fixed: `data-publisher/src/kms-key-manager.ts:371-373` contains the identical `Transaction.from(populated)` `from`-field defect, so the publisher's AWS KMS signer cannot sign a transaction either.
- **`packages/shared/src/kms/KmsSigner.ts` is live, not dead code**: `data-sync/scripts/daily-sync.js:267-268` imports the built package (`require('../../packages/shared/dist/index.js')`) and uses `createSigner({ providerInstance })` with a **Sepolia** provider (`daily-sync.js:267`), then binds that signer to `new ethers.Contract(..., signer)` — the P0 findings therefore block the daily on-chain registry write in KMS mode. `packages/shared/dist` is newer than `src` (2026-12-07 01:01 vs 2026-12-06 06:17) and contains the same logic, so the shipped artifact matches the audited source.
- **The `packages/shared` package is consumed only by `packages/ui`** (`packages/ui/package.json:50`); the SDK vendors a copy instead (`packages/sdk/src/_shared.ts`, workspace protocol `workspace:*` is unpublishable). That vendored copy has **already drifted**: `packages/sdk/src/_shared.ts:19-28` `CHAIN_NAMES` lacks `sepolia`, which the shared original has (`constants/index.ts:26`). The drift is invisible because the SDK keeps its own `sepolia: 11155111` map (`packages/sdk/src/client.ts:408`). A structural fix (publish `shared` properly, or generate the vendored file) is preferable to the current "must stay in sync" comment.
- **Plaintext key material still reaches signing code in the wider repo**: `data-sync/docker-compose.yml:22-32` injects `PUBLISHER_PRIVATE_KEY_FILE`, `ORACLE_PRIVATE_KEY_FILE` and `SYNC_PRIVATE_KEY` with **no `NODE_ENV`** set, and `data-sync/scripts/daily-sync.js:149-153` and `data-sync/src/chainSyncer.js:209-211` accept a plaintext `PRIVATE_KEY` under the same single-string `NODE_ENV === 'production'` guard used by the shared signer. The k8s path is clean (`k8s/configmap.yaml:42,27`; `k8s/cronjob.yaml:76` records `PUBLISHER_PRIVATE_KEY` removal), so the residual risk is the compose path.
- **Risk tier constants are consistent across the stack** (no contradiction found): shared `RISK_THRESHOLDS` 30/50/80/95 (`constants/index.ts:157-163`) = `data-publisher/src/riskTier.ts:scoreToTier` = `data-sync/src/merkleBuilder.js:36-43` = `backend/app/services/risk_engine.py:117-122`. The Solidity side stores the caller-supplied tier (`RiskRegistry.sol:355 profile.riskTier = uint8(tier)`) and blocks on `riskScore >= 80` (`RiskRegistry.sol:372,414,646`; `ComplianceEngine.sol:153` → `ComplianceViews.checkRisk`), matching the shared thresholds. Note only a naming difference: the backend DB enum is uppercase (`backend/app/models.py:34-40 RiskLevel.LOW = "LOW"`) while the shared `RiskLevel` type is lowercase (`'low' | 'medium' | …`) and `backend/app/schemas.py:64` documents lowercase — a case-conversion boundary to watch, but not a contradiction in the shared package itself.
- **`CHAIN_IDS` vs `packages/config/src/chains.ts`** also disagree on deployments: `chains.ts` lists five Sepolia contract addresses (RiskRegistry `0x953f985f…E896`, ComplianceEngine, PolicyEngine, FidesCompliance, CompliantStableCoin) with `startBlock: 11550000`, while `FIDES_REGISTRY_ADDRESSES` (`constants/index.ts:70-72`) publishes only the RiskRegistry address — consistent with the Sepolia RiskRegistry address, but the two files are separate sources of truth with no linkage check.
- `packages/shared/src/kms/KmsSigner.ts:110-133` correctly uses `MessageType: 'DIGEST'` + `ECDSA_SHA_256` with the 32-byte keccak digest, enforces low-s, bounds the recovery loop (≤4 candidates), and rejects malformed DER — those parts are sound. The AWS SDK's default retry policy covers KMS throttling; the signer adds no unbounded loops.

## Not covered

- `apps/web` and `packages/ui` — excluded by instruction (only their consumption of shared constants was checked indirectly).
- No live AWS KMS call, no real RPC, no transaction broadcast, no contract deployment: all runtime proof used the shipped `dist` with a **mocked** KMS client and a **stub** provider.
- No test suite or build was executed (per instructions); test files were read and analysed, never run. The `packages/shared` vitest config was read but not exercised.
- Solidity review was limited to the tier/threshold semantics (`RiskRegistry.sol`, `ComplianceEngine.sol`); not a full contract audit. `RiskRegistryV2/V3`, facets and layer1/layer3 contracts were only grep-matched, not read line by line.
- `backend/` (Python/FastAPI) was read only for enum/threshold comparison (`models.py`, `schemas.py`, `services/risk_engine.py`); the rest of the backend was not audited.
- `packages/sdk`, `packages/on-chain-sdk`, `data-publisher`, `data-sync` were read only along the KMS/constant-consumer paths; their other modules were not audited.
- The 464-line `KmsSigner.ts` and 376-line `KmsSigner.test.ts` are larger than the brief's stated line counts; the brief's counts appear stale and were not used as a completeness check.
- Chain-specific replay testing (same signed payload replayed on another chain) was analysed statically only — ethers binds the chain id into `unsignedHash` and `populateTransaction` asserts `tx.chainId === network.chainId`, but no cross-chain replay was executed.