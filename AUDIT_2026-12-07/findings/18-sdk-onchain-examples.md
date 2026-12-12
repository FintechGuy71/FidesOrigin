# 审查单元 18：packages/on-chain-sdk 链上包与示例

Evidence gathering is complete. Here is the audit report.

---

# SDK Audit — `packages/sdk/on-chain` + `packages/on-chain-sdk` (+ legacy `packages/sdk`)

**Scope:** `packages/sdk/on-chain/src/*`, `packages/on-chain-sdk/src/*`, legacy `packages/sdk/*` (root `abis.js`, `fides-origin-sdk.js`, `examples/`, `rollup.config.mjs`, `publish.sh`), cross-checked against `apps/contracts/contracts/**` + `DEPLOYED.md` + `packages/config/src/chains.ts`.
**Method:** full source read + static ABI↔Solidity cross-check + offline ethers 6.16.0 decode experiments (bundled Node `.tools/node-v22.23.5-win-x64/node.exe`, no network, no installs, no builds, no tests run).
**Note:** `packages/sdk/src/index.ts` was modified by another writer during this audit (mtime `2026/12/8 0:24`); all citations below reflect the tree as read. Two findings that *were* valid against the earlier revision of that file (missing `isRisky`/`isSafe`/`getRiskLabel` exports) are **not** reported — the fix landed mid-audit.

## Files read

**`packages/sdk/on-chain/` (in scope)**
- `src/compliance.ts` (355), `src/abis.ts` (159), `src/types.ts` (112), `src/utils.ts` (98), `src/index.ts` (44)
- `package.json` (26), `tsconfig.json` (18)

**`packages/on-chain-sdk/` (in scope)**
- `src/index.ts` (186), `src/abi.ts` (39), `src/types.ts` (67), `src/index.test.ts` (48), `tsup.config.ts` (15), `package.json` (48)

**`packages/sdk/` legacy/root (in scope)**
- `abis.js` (196), `fides-origin-sdk.js` (404), `examples/node.js` (203), `examples/react.tsx` (459), `examples/website-react.tsx` (31), `rollup.config.mjs` (133), `publish.sh` (19), `package.json` (64), `.npmrc` (2), `tsup.config.ts` (22)

**Cross-check sources (contracts & config)**
- `apps/contracts/contracts/interfaces/IAssetCompliance.sol`, `IWalletCompliance.sol`, `IPreTransactionGuard.sol`
- `apps/contracts/contracts/RiskRegistry.sol`, `MerkleRiskRegistry.sol`, `PolicyEngine.sol`, `ComplianceEngine.sol`, `ComplianceViews.sol`, `QuarantineVault.sol`, `examples/CompliantStableCoin.sol`, `examples/FidesCompliance.sol`, `facets/AssetComplianceFacet.sol`, `facets/WalletComplianceFacet.sol`
- `packages/config/src/chains.ts`, `DEPLOYED.md`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`, `apps/guard-sdk/src/index.ts`

## Findings

### [P0] `getRiskProfile` swaps `isSanctioned` and `lastUpdated` — every tracked address is reported as sanctioned
**Location:** `packages/sdk/on-chain/src/compliance.ts:93-101`
**Code:**
```ts
  async getRiskProfile(address: string): Promise<RiskProfile> {
    const [riskScore, tier, tags, isSanctioned, lastUpdated] = await this.riskRegistry.getRiskProfile(address);
    return {
      riskScore: Number(riskScore),
      tier: Number(tier) as RiskTier,
      tags: tags.map((t: string) => ethers.decodeBytes32String(t)),
      isSanctioned,
      lastUpdated: new Date(Number(lastUpdated) * 1000),
    };
```
**Root cause:** The contract returns the flat 5-tuple `(riskScore, tier, tags, lastUpdated, sanctioned)` — `apps/contracts/contracts/RiskRegistry.sol:690-705`:
```solidity
    function getRiskProfile(address addr) external view returns (
        uint8 riskScore, RiskTier tier, bytes32[] memory tags,
        uint256 lastUpdated, bool sanctioned
    ) {
```
The SDK's own ABI fragment has the correct order (`packages/sdk/on-chain/src/abis.ts:71`: `"function getRiskProfile(address account) view returns (uint8 riskScore, uint8 tier, bytes32[] tags, uint256 lastUpdated, bool isSanctioned)"`), but the consumer destructures positions 3 and 4 in the wrong order. `isSanctioned` receives the `uint256` timestamp (a bigint — **truthy for any address ever updated**), `lastUpdated` receives the boolean (`new Date(1 * 1000)` = 1970-01-01). The `RiskProfile` type declares `isSanctioned: boolean`, so the bigint leaks through the type lie. Note the sibling `packages/sdk/on-chain/src/abis.ts:44-46` carries a comment saying this exact field swap was already fixed **in the ABI** — the consumer was never updated.
**Impact:** The primary compliance query of this SDK returns `isSanctioned = <timestamp>` for every address with `lastUpdated != 0`. Any integrator gating transfers/users on `profile.isSanctioned` blocks 100% of addresses (self-inflicted DoS at launch scale); `lastUpdated` is destroyed, so staleness checks are impossible. This is a silent false positive on the single most security-sensitive field in the API.
**Fix:** `const [riskScore, tier, tags, lastUpdated, isSanctioned] = await this.riskRegistry.getRiskProfile(address);` and coerce `isSanctioned: Boolean(isSanctioned)`. Add a unit test asserting `isSanctioned === false` for an unsanctioned address and `lastUpdated` ≈ now.
**Confidence:** confirmed (ABI order read from the deployed `RiskRegistry.sol`; the SDK ABI in the same package matches it, so the destructuring is the sole defect).

### [P0] `simulateStableCoinTransfer` reports HOLD and engine-failure as "would succeed"
**Location:** `packages/sdk/on-chain/src/compliance.ts:248-261`
**Code:**
```ts
    const coin = this.getStableCoinContract(coinAddress);
    const [wouldSucceed, decision, reason] = await coin.simulateTransfer(from, to, amount);
    return {
      wouldSucceed,
      decision: Number(decision) as Decision,
      reason,
    };
```
**Root cause:** `wouldSucceed` is forwarded verbatim from the contract, which computes it as "not BLOCK" and fails open — `apps/contracts/contracts/examples/CompliantStableCoin.sol:370-377`:
```solidity
        try complianceEngine.validateTransfer(from, to, amount, address(this)) returns (
            IAssetCompliance.Decision d, string memory r
        ) {
            return (d != IAssetCompliance.Decision.BLOCK, d, r);
        } catch {
            return (true, IAssetCompliance.Decision.ALLOW, "engine check skipped (unauthorized or unavailable)");
        }
```
So `HOLD` (value 3, `IAssetCompliance.sol:50-55`) yields `wouldSucceed = true`, and any unreachable/unauthorized engine yields `true, ALLOW`. The SDK applies no ALLOW/FLAG-only rule here, unlike its own `validateTransfer` / `wouldTransferSucceed` (`compliance.ts:158`, `compliance.ts:172`).
**Impact:** A user-facing "simulation" tells the integrator that a transfer that was **frozen into quarantine** — or that the compliance engine could not even evaluate — will succeed. Integrators use this to pre-approve transfers before the on-chain call; the result is a silent pass of exactly the cases that must not pass. The `catch` path additionally hides engine outages behind a green "ALLOW" result.
**Fix:** Do not trust the contract's `wouldSucceed`. Derive it: `wouldSucceed = [Decision.ALLOW, Decision.FLAG].includes(decision) && reason !== 'engine check skipped (unauthorized or unavailable)'`; alternatively treat any `HOLD` or the "engine check skipped" reason as not-succeeding and surface it as an explicit error/indeterminate state.
**Confidence:** confirmed (contract source + SDK source read; the SDK's own `validateTransfer` shows the intended ALLOW/FLAG rule that was omitted here).

### [P1] `validateTransfer` reverts for any caller that is not the sender — the SDK's headline feature is unusable by third parties
**Location:** `packages/on-chain-sdk/src/index.ts:55-68` and `packages/sdk/on-chain/src/compliance.ts:150-162`
**Code:**
```ts
    const [decision, reason]: [bigint, string] = await this.engine.validateTransfer(
      from, to, amount, token
    );
    return { decision: Number(decision) as Decision, reason };
```
**Root cause:** The deployed engine gates the view function on the caller — `apps/contracts/contracts/facets/AssetComplianceFacet.sol:68-71`:
```solidity
        if (
            msg.sender != from && !hasRole(OPERATOR_ROLE, msg.sender)
        ) revert UnauthorizedCaller(msg.sender);
        return _validateTransferLogic(from, to, amount, assetContract);
```
`msg.sender` for an `eth_call` is the EOA/contract that sends it, so a backend risk service, a relayer, or a wallet operator without `OPERATOR_ROLE` always reverts. Both SDKs call it exactly that way (`this.engine.validateTransfer(...)` / `this.complianceEngine.validateTransfer(...)`), with no OPERATOR_ROLE handling and no fallback to a public view. The contract authors knew: `CompliantStableCoin.sol:367-369` comments *"引擎 validateTransfer 要求 msg.sender==from 或 OPERATOR_ROLE，代币合约调用必然 Unauthorized"* and wraps it in try/catch.
**Impact:** `sdk.validateTransfer(...)` / `sdk.wouldTransferSucceed(...)` throw `UnauthorizedCaller` for the documented use case ("Guard 交易前校验" from a third-party integrator). Additionally, the engine's internal logic only ever returns `ALLOW` or `BLOCK` (`AssetComplianceFacet.sol:70-93`) — there is no `FLAG`/`HOLD` path — so the SDK's `Decision.FLAG` handling (`index.ts:81`) and `Decision.HOLD` handling are dead code against the deployed contract, and the "FLAG counts as success" semantic is untestable.
**Fix:** Call an unauthenticated view instead. `ComplianceViews.evaluateTransfer` / `ComplianceCoreFacet` expose a public evaluation path, or the SDK should expose `getAddressRisk`-based pre-checks plus an explicit `OPERATOR_ROLE` note; at minimum, detect the `UnauthorizedCaller` revert and surface a typed error telling the integrator to grant `OPERATOR_ROLE` to the calling address.
**Confidence:** confirmed (both the facet guard and the SDK call sites read directly).

### [P1] `getIssuerPolicy` decodes into silently garbage values (flat ABI vs 8-field struct)
**Location:** `packages/sdk/on-chain/src/abis.ts:19` (ABI) and `packages/sdk/on-chain/src/compliance.ts:218-221` (consumer)
**Code:**
```ts
  "function getIssuerPolicy(address issuer) view returns (uint256 maxTxAmount, uint256 dailyLimit, bool allowMediumRisk, bool allowHighRisk, bool blockMixer, bool requireDestinationKYC, uint256 cooldownPeriod)",
```
```ts
  async getIssuerPolicy(issuer: string): Promise<IssuerPolicy> {
    const policy = await this.complianceEngine.getIssuerPolicy(issuer);
    return this._parseIssuerPolicy(policy);
  }
```
**Root cause:** The contract returns a struct with 8 fields — `apps/contracts/contracts/interfaces/IAssetCompliance.sol:38-47`:
```solidity
    struct IssuerPolicy {
        uint256 maxTxAmount; uint256 dailyLimit; bool allowMediumRisk; bool allowHighRisk;
        bool blockMixer; bool requireDestinationKYC; uint256 cooldownPeriod;
        address[] blockedTokens;       // 阻止的代币列表
    }
```
The SDK declares a flat 7-value return. Since the struct is dynamic (contains `address[]`), the ABI decoder mis-aligns the words. Offline experiment (ethers 6.16.0, contract-shaped struct encoded then decoded through the SDK's flat ABI) returned **without error**:
`["32","97433442488726861213578988847752201310395502865",true,true,false,true,"0"]` — i.e. `maxTxAmount = 32` (the dynamic offset word), `dailyLimit` = garbage, `cooldownPeriod = 0`. The same defect applies to `PolicyEngineABI.defaultIssuerPolicy` (`abis.ts:96`) against `PolicyEngine.sol:153` (`IssuerPolicy public defaultIssuerPolicy`).
**Impact:** An integrator that reads `maxTxAmount`/`dailyLimit` to enforce issuer limits gets 32 wei and a 99-digit nonsense value — a limit check that is simultaneously absurdly permissive (32 wei) and non-comparable. No exception is raised, so this is a silent-wrong-data bug in a policy-reading API.
**Fix:** Declare the ABI as a tuple matching the contract: `returns (tuple(uint256 maxTxAmount, uint256 dailyLimit, bool allowMediumRisk, bool allowHighRisk, bool blockMixer, bool requireDestinationKYC, uint256 cooldownPeriod, address[] blockedTokens))` and read the named fields (ethers v6 returns a `Result` with named properties), then extend `IssuerPolicy` in `types.ts` with `blockedTokens`.
**Confidence:** confirmed (struct layout from the deployed interface + `PolicyEngine.sol:104-113`; decode behaviour reproduced offline with the repo's ethers 6.16.0).

### [P1] `getAddressRisk` ABI shape and field order do not match the contract's struct return
**Location:** `packages/sdk/on-chain/src/abis.ts:14`
**Code:**
```ts
  "function getAddressRisk(address account) view returns (uint8 riskScore, uint8 tier, bytes32[] tags, bool isSanctioned, uint256 lastUpdated)",
```
**Root cause:** The contract returns a single struct — `apps/contracts/contracts/interfaces/IAssetCompliance.sol:73`:
```solidity
    function getAddressRisk(address account) external view returns (RiskProfile memory);
```
and the facet implements it the same way (`facets/AssetComplianceFacet.sol:138-140`, `RiskProfile` = `riskScore, tier, tags, lastUpdated, isSanctioned` per `IAssetCompliance.sol:29-35`). The SDK fragment is flat **and** has positions 3/4 inverted. Offline experiment: decoding a contract-shaped struct through this flat ABI fails loudly — `BAD_DATA: could not decode result data` — because the `lastUpdated` word is decoded as `bool`.
**Impact:** `sdk.complianceEngine.getAddressRisk(addr)` (the contract instance is public on the SDK) always throws on a real chain. The legacy SDK has the correct tuple for this same function (`packages/sdk/abis.js:7`), so the two SDKs disagree about the very same contract call.
**Fix:** `"function getAddressRisk(address account) view returns (tuple(uint8 riskScore, uint8 tier, bytes32[] tags, uint256 lastUpdated, bool isSanctioned))"`.
**Confidence:** confirmed (struct return in the interface and the deployed facet; decode failure reproduced offline).

### [P1] Hold-management API targets functions that exist in no deployed contract
**Location:** `packages/sdk/on-chain/src/abis.ts:28-31` and `packages/sdk/on-chain/src/compliance.ts:268-286`
**Code:**
```ts
  "function getHeldFunds(address owner, address asset) view returns (uint256)",
  "function getAllHoldRecords() view returns (bytes32[])",
  "function getHoldRecord(bytes32 holdId) view returns (tuple(address owner, address asset, uint256 amount, uint256 timestamp, string reason, bool released))",
  "function releaseHold(bytes32 holdId)",
```
**Root cause:** A repository-wide grep over `apps/contracts/contracts/**` for `releaseHold|getHeldFunds|getAllHoldRecords|getHoldRecord|heldFunds` returns **zero matches** — no contract, facet or interface implements them. The deployed hold mechanism is `QuarantineVault.releaseFunds(bytes32)` (`apps/contracts/contracts/QuarantineVault.sol:430-432`), and the Diamond's `TransferValidated`/`FundsHeld`/`FundsReleased` events (`abis.ts:73-75`) are declared but never emitted anywhere (grep for `emit TransferValidated` → zero matches).
**Impact:** Four public SDK methods are permanently broken: the three views throw `call revert exception` / `could not decode result data`, and `releaseHold` — a **write** — can never succeed. The ABI also models a `holdId` concept the current contract does not have, so the data model (owner/asset/amount/timestamp/reason/released) cannot be sourced from chain at all. A compliance operator told "funds are held, release them" has no working path.
**Fix:** Delete the four methods and their ABI entries, and re-expose the real quarantine flow: bind `QuarantineVault` (`releaseFunds(bytes32)`, plus whatever read helpers it actually has) and have the SDK return the vault address + hold id from the engine's actual events.
**Confidence:** confirmed (exhaustive grep of the contracts tree; the vault's real function name read from source).

### [P1] `SanctionAdded` is declared but never emitted by the deployed registry — `onSanctionAdded` is dead
**Location:** `packages/sdk/on-chain/src/abis.ts:49`, `packages/sdk/on-chain/src/compliance.ts:314-317`, `packages/on-chain-sdk/src/abi.ts:22`, `packages/on-chain-sdk/src/index.ts:163-171`
**Code:**
```ts
  /** Listen for sanction additions. Returns unsubscribe function. */
  onSanctionAdded(callback: (account: string, reason: string) => void): () => void {
    this.riskRegistry.on('SanctionAdded', callback);
    return () => this.riskRegistry.off('SanctionAdded', callback);
  }
```
**Root cause:** `event SanctionAdded(address indexed account, string reason)` exists only in `apps/contracts/contracts/RiskRegistryV2.sol:128` (explicitly deprecated and not deployed per `DEPLOYED.md:54-64`, which lists `RiskRegistry` at `0x953f…`). The authoritative `RiskRegistry.sol` defines `RiskProfileUpdated` (`:97`) and `AddressTagged` (`:113`) but **no** `SanctionAdded`. Both SDKs point at `RiskRegistry` (`packages/on-chain-sdk/src/abi.ts:36`, `packages/sdk/on-chain/src/compliance.ts:69-73`) and listen for an event that contract never emits.
**Impact:** The documented real-time sanction alert silently never fires in both SDKs. Integrators relying on it get no notification of new sanctions; the only visible effect is that a `provider.on('log')` subscription stays quiet forever. (Also note: `packages/sdk/on-chain/src/abis.ts:13` declares `SanctionRemoved`, which exists in no contract at all.)
**Fix:** Replace the listener with the events the deployed registry actually emits (`RiskProfileUpdated` / `AddressTagged`), or add a `SanctionAdded` event to `RiskRegistry.sol` and redeploy. Also drop `SanctionRemoved` (`abis.ts:50`).
**Confidence:** confirmed (grep across all contracts; only the deprecated V2 defines it).

### [P1] The SDKs read sanctions from `RiskRegistry`, but the deployed OFAC list lives in `MerkleRiskRegistry` — sanctions are invisible (fail-open)
**Location:** `packages/on-chain-sdk/src/abi.ts:33-39` and `packages/on-chain-sdk/src/index.ts:113-116`
**Code:**
```ts
export const SEPOLIA_ADDRESSES = {
  complianceEngine: '0xdF36A8b16F064308eeDE21A740FAc4e87b724F0E', // DiamondComplianceEngine
  riskRegistry: '0x953f985f38f94d6159c0600d1f15D543895cE896',     // RiskRegistry
```
**Root cause:** `DEPLOYED.md:61,70-78` states the OFAC SDN list (76 addresses, score 100, tier 4 CRITICAL) is pushed to **MerkleRiskRegistry** (`0x31A034efbe22eDc1a78ceb37F52BA869D869c33B`) via `updateMerkleRootFromOracle`, and `MerkleRiskRegistry.sol` owns `getMerkleRoot` (`:426`), `verifyAddress` (`:276`) and `updateMerkleRootFromOracle` (`:177`). `RiskRegistry.sol` contains **no** merkle logic at all (grep: zero matches) — it holds only profiles and its own `sanctioned` flag (`RiskRegistry.sol:652-654`), populated by `emergencySanction`, not by the OFAC sync. Neither SDK references merkle/verification (grep over `packages/on-chain-sdk` and `packages/sdk`: zero matches).
**Impact:** `sdk.isSanctioned(addr)` reads `RiskRegistry.riskProfiles[addr].sanctioned`, which the OFAC pipeline never writes. Every OFAC-sanctioned address therefore reads as **not sanctioned** — a silent fail-open on the exact check the product exists to perform. The same applies to `getRiskProfile(...).isSanctioned`.
**Fix:** Point the SDKs at `MerkleRiskRegistry` for sanction status (expose `getMerkleRoot` + `verifyAddress(addr, proof)` with the proof fetch path from `data-sync`), or have `RiskRegistry` consume the merkle root and answer `isSanctioned` from it. Add an integration test asserting a known OFAC address reports `isSanctioned === true`.
**Confidence:** confirmed for the data-layout facts (DEPLOYED.md + contract sources + zero merkle references in `RiskRegistry.sol`); the end-to-end consequence is a source-level inference, not an on-chain read — flagged as **confirmed (static) / suspicious (runtime)**.

### [P1] No chain-id validation anywhere: a mainnet provider silently returns "not sanctioned" for Sepolia addresses
**Location:** `packages/on-chain-sdk/src/index.ts:33-47` (constructor) and `packages/on-chain-sdk/src/abi.ts:33-39` (hardcoded addresses)
**Code:**
```ts
  constructor(addresses: ContractAddresses, provider: Provider) {
    if (!addresses?.complianceEngine) {
      throw new Error('FidesOriginSDK: addresses.complianceEngine is required');
    }
    ...
    this.engine = new Contract(addresses.complianceEngine, COMPLIANCE_ENGINE_ABI, provider);
    this.registry = new Contract(addresses.riskRegistry, RISK_REGISTRY_ABI, provider);
  }
```
**Root cause:** The SDK never calls `provider.getNetwork()` and never compares `chainId`. The canonical chain constants exist (`packages/config/src/chains.ts:36-51`: `sepolia: { id: 11155111, ... }`) but are not used by either on-chain SDK. `packages/sdk/on-chain/src/compliance.ts:38-84` likewise accepts any provider with any address set.
**Impact:** Pointing a mainnet provider at the exported `SEPOLIA_ADDRESSES` (the documented default) queries addresses with no code → `RiskRegistry.getRiskProfile` on an empty account returns all-zero values → `riskScore 0`, `tier UNKNOWN`, **`isSanctioned false`**. The SDK reports "clean" for every address, including sanctioned ones, with no error. This is a fail-open security posture created by a missing one-line check.
**Fix:** In the constructor, `const net = await provider.getNetwork()` and compare `net.chainId` against the expected chain (from `packages/config/src/chains.ts`), throwing on mismatch; make the expected chain-id an explicit constructor argument alongside the addresses.
**Confidence:** confirmed (no `getNetwork`/`chainId` reference in either SDK; zero-value behaviour of `RiskRegistry.getRiskProfile` for unknown accounts read from `RiskRegistry.sol:690-705`).

### [P1] Policy-write ABIs omit contract fields — `setIssuerPolicy` / `setWalletPolicy` revert
**Location:** `packages/sdk/on-chain/src/abis.ts:86-87` and `packages/sdk/fides-origin-sdk.js:376-388`
**Code:**
```ts
  "function setIssuerPolicy(address issuer, tuple(uint256 maxTxAmount, uint256 dailyLimit, bool allowMediumRisk, bool allowHighRisk, bool blockMixer, bool requireDestinationKYC, uint256 cooldownPeriod) policy)",
  "function setWalletPolicy(address wallet, tuple(uint256 maxTxValue, uint256 maxTokenTxAmount, uint256 dailyEthLimit, uint256 dailyTokenLimit, bool blockContractCalls, bool blockUnknownTokens, bool requireWhitelist, address[] allowedDex, address[] blockedContracts) policy)",
```
**Root cause:** The deployed `PolicyEngine` structs carry more fields — `apps/contracts/contracts/PolicyEngine.sol:104-126`:
```solidity
    struct IssuerPolicy { uint256 maxTxAmount; uint256 dailyLimit; bool allowMediumRisk; bool allowHighRisk;
        bool blockMixer; bool requireDestinationKYC; uint256 cooldownPeriod; address[] blockedTokens; }
    struct WalletPolicy { uint256 maxTxValue; ...; bool blockUnknownToken; bool requireWhitelist;
        address[] allowedDex; address[] blockedContracts; address[] whitelistedContracts; }
```
The SDK's `IssuerPolicy` tuple has 7 fields (contract: 8) and its `WalletPolicy` tuple has 9 fields (contract: 10). A tuple encoded with too few members cannot be decoded by the contract → the write reverts. `IWalletCompliance.sol:44-55` defines yet another 10-field `WalletPolicy` whose last member is `bytes32[] whitelistedContracts` (vs `address[]` in `PolicyEngine`), so the two contracts' structs are themselves inconsistent — an SDK targeting one cannot satisfy the other. The legacy SDK hits the same wall from the other direction: `fides-origin-sdk.js:383` passes a plain 7-field object to a contract expecting 8.
**Impact:** Policy management — the write half of the compliance product — is non-functional in both SDKs. It fails as a revert (no silent corruption), which is the better failure mode, but it is still a hard blocker for any integrator configuring limits.
**Fix:** Generate the ABI from the compiled artifact (`apps/contracts/artifacts/…/PolicyEngine.json`) rather than hand-writing fragments, and add `blockedTokens` / `whitelistedContracts` to the tuples and to the `IssuerPolicy`/`WalletPolicy` types.
**Confidence:** confirmed (struct layouts read from `PolicyEngine.sol` and `IWalletCompliance.sol`; the tuple field counts differ).

### [P1] `@fidesorigin/on-chain-sdk` cannot be built or consumed as published
**Location:** `packages/sdk/on-chain/package.json:5-12`
**Code:**
```json
  "main": "dist/cjs/index.js",
  "module": "dist/esm/index.js",
  "types": "dist/types/index.d.ts",
  "files": [
    "dist"
  ],
  "scripts": {
    "build": "tsc && tsc -p tsconfig.cjs.json",
```
**Root cause:** Three compounding problems. (a) `tsconfig.cjs.json` **does not exist** — the package directory contains only `package.json` and `tsconfig.json` (directory listing), so `pnpm build` fails on the second `tsc` invocation and the CJS output is never produced. (b) The root `packages/sdk/on-chain/tsconfig.json:8-9` emits only ESM + declarations (`"declarationDir": "./dist/types"`, `"outDir": "./dist/esm"`) — there is no CJS pass, so `main: dist/cjs/index.js` can never be generated. (c) The package has no `"type"` field, so the ESM `.js` files in `dist/esm` are parsed as CommonJS by Node → `SyntaxError: Cannot use import statement outside a module` on `require()`.
**Impact:** `pnpm --filter @fidesorigin/on-chain-sdk build` fails outright, and even a hand-made `dist` would be unloadable by both `require()` and `import`. The package is not publishable or installable as configured. Additionally, `packages/sdk/on-chain` has **no importer entry** in `pnpm-lock.yaml` (importers exist for `packages/on-chain-sdk:415` and `packages/sdk:431`, but not for `packages/sdk/on-chain`) even though `pnpm-workspace.yaml` globs `packages/*` — so the package is not lock-tracked and a frozen-lockfile install will not materialise it.
**Fix:** Switch to `tsup` (as the sibling packages do) with `format: ['cjs','esm']` and `outExtension` → `.js`/`.mjs`, set `main: dist/index.js`, `module: dist/index.mjs`, `types: dist/index.d.ts`, add `"type"` only if the layout requires it, and add the missing importer to `pnpm-lock.yaml`.
**Confidence:** confirmed (directory listing of `packages/sdk/on-chain/`, `tsconfig.json` contents, importer list extracted from `pnpm-lock.yaml`).

### [P2] `on-chain-sdk` accepts any address string — zero-address and bad-checksum targets pass validation
**Location:** `packages/on-chain-sdk/src/index.ts:33-47`
**Code:**
```ts
    if (!addresses?.complianceEngine) {
      throw new Error('FidesOriginSDK: addresses.complianceEngine is required');
    }
    if (!addresses?.riskRegistry) {
      throw new Error('FidesOriginSDK: addresses.riskRegistry is required');
    }
```
**Root cause:** Only presence is checked — no format, no EIP-55 checksum, no zero-address check. The sibling SDK does all three (`packages/sdk/on-chain/src/compliance.ts:45-62`, which rejects `0x000…0` and bad checksums). The test that looks like coverage does not cover this: `packages/on-chain-sdk/src/index.test.ts:22-24` passes `''` for one field, so the throw comes from the *missing* check, not from address validation:
```ts
    expect(() => new FidesOriginSDK({ complianceEngine: '', riskRegistry: '0x0' } as never, provider)).toThrow();
```
**Impact:** `new FidesOriginSDK({ complianceEngine: '0x0', riskRegistry: '0x0' }, provider)` is accepted; every subsequent call targets a non-contract and fails at call time with an opaque `could not decode result data` rather than a configuration error. A mistyped address silently becomes a "no data → risk 0 / not sanctioned" answer (see the chain-id finding). This is the exact phishing class the sibling SDK's comment claims to prevent.
**Fix:** Reuse the sibling validation (`ethers.getAddress` + zero-address check) in `on-chain-sdk`'s constructor, and add a test asserting `'0x0'` and a bad-checksum address throw.
**Confidence:** confirmed.

### [P2] `decodeBytes32String` on raw tags throws for non-UTF-8 bytes32 — `getRiskProfile`/`getTags` can throw
**Location:** `packages/sdk/on-chain/src/compliance.ts:98` and `packages/sdk/on-chain/src/utils.ts:127-130`
**Code:**
```ts
      tags: tags.map((t: string) => ethers.decodeBytes32String(t)),
```
**Root cause:** `RiskRegistry.addTag(address, bytes32)` accepts arbitrary bytes32 (`RiskRegistry.sol`), and merkle-derived tags are raw hashes. ethers v6 `decodeBytes32String` requires a NUL-terminated UTF-8 string; offline probe on a 32-byte non-terminated value throws `invalid bytes32 string - no null terminator`. The newer `packages/on-chain-sdk/src/index.ts:101-107` wraps the same call in `try/catch` and falls back to the raw value; this SDK does not.
**Impact:** A single non-UTF-8 tag makes the whole `getRiskProfile` / `getTags` call reject — one malformed tag disables risk display for that address, and the rejection is indistinguishable from an RPC failure.
**Fix:** Wrap the decode in `try/catch` and return the raw hex on failure (mirror `packages/on-chain-sdk/src/index.ts:101-107`).
**Confidence:** confirmed (ethers 6.16.0 probe reproduced the throw; contract accepts unconstrained bytes32).

### [P2] `RiskTier` omits `CRITICAL = 4` — the tier the contracts use for sanctioned addresses renders as "Unknown"
**Location:** `packages/sdk/on-chain/src/types.ts:15-20` and `packages/sdk/on-chain/src/utils.ts:19-27`
**Code:**
```ts
export enum RiskTier {
  UNKNOWN = 0, // 未知
  LOW = 1,     // 低风险
  MEDIUM = 2,  // 中风险
  HIGH = 3,    // 高风险
}
```
**Root cause:** The contract enum has five members — `IAssetCompliance.sol:20-26`: `UNKNOWN, LOW, MEDIUM, HIGH, CRITICAL`. `RiskRegistry.getRiskTier` returns `CRITICAL` for every sanctioned address (`apps/contracts/contracts/RiskRegistry.sol:680-685`), and the deployed OFAC entries are exactly tier 4 (`DEPLOYED.md:83`). The `Record<RiskTier, string>` maps in `utils.ts` (`formatRiskTier`, `getRiskColor`, `getRiskIcon`) therefore fall through to the `?? 'Unknown'` / grey-`#9CA3AF` branch for tier 4. The sibling SDK models it correctly (`packages/on-chain-sdk/src/types.ts:15-21` includes `CRITICAL = 4`).
**Impact:** The most dangerous tier in the system is displayed to users as "Unknown" (grey, ❓) — sanctioned addresses look unclassified. `getRiskColor(4)` returns the neutral colour instead of red. This is a UI-layer false-negative on the highest-severity bucket.
**Fix:** Add `CRITICAL = 4` to `RiskTier` and to the three `Record<RiskTier, …>` maps (red/`🚫`/`⛔`); keep the two SDKs' enums identical.
**Confidence:** confirmed.

### [P2] Legacy `_parseDecision` / `_parseRiskTier` map the contract enums one value off
**Location:** `packages/sdk/fides-origin-sdk.js:223-245`
**Code:**
```js
    _parseDecision(decision) {
        const decisions = { 0: 'ALLOW', 1: 'BLOCK', 2: 'REVIEW', 3: 'HOLD' };
        ...
    _parseRiskTier(tier) {
        const tiers = { 0: 'LOW', 1: 'MEDIUM', 2: 'HIGH', 3: 'CRITICAL' };
```
**Root cause:** The contract enums are `Decision { ALLOW, BLOCK, FLAG, HOLD }` (`IAssetCompliance.sol:21-26`) and `RiskTier { UNKNOWN, LOW, MEDIUM, HIGH, CRITICAL }` (`IAssetCompliance.sol:20-26`). Value 2 is `FLAG`, not `'REVIEW'`; tier 0 is `UNKNOWN`, not `'LOW'`. The legacy labels are therefore shifted: every unknown/unrated address is reported as LOW risk, every MEDIUM address as HIGH, every sanctioned/CRITICAL address as out-of-range `'UNKNOWN'`.
**Impact:** Consumers of the legacy SDK get wrong risk labels with no error signal — an unrated address presented as "LOW" (i.e. safe) is a false negative at the tier level.
**Fix:** Use the enum values verbatim: `{0:'ALLOW',1:'BLOCK',2:'FLAG',3:'HOLD'}` and `{0:'UNKNOWN',1:'LOW',2:'MEDIUM',3:'HIGH',4:'CRITICAL'}` — ideally import shared enums rather than re-declaring them.
**Confidence:** confirmed.

### [P2] Legacy `validateTransfer` treats FLAG as "not allowed", contradicting both newer SDKs
**Location:** `packages/sdk/fides-origin-sdk.js:293-300`
**Code:**
```js
            return {
                allowed: Number(decision) === 0, // Decision.ALLOW = 0
                decision: this._parseDecision(decision),
                decisionCode: Number(decision),
                reason: reason,
                blocked: Number(decision) === 1, // Decision.BLOCK = 1
                held: Number(decision) === 3, // Decision.HOLD = 3
            };
```
**Root cause:** `allowed` is true only for `ALLOW`. The contract's own comment defines `FLAG` as *"标记 (记录可疑但放行)"* — flagged but allowed (`IAssetCompliance.sol:15`). The typed SDKs implement `ALLOW || FLAG` (`packages/sdk/on-chain/src/compliance.ts:561`, `packages/on-chain-sdk/src/index.ts:81`), so the two SDKs disagree about the same contract's semantics.
**Impact:** Integrators that block on `allowed === false` block legitimate flagged transfers — a false positive that differs from the behaviour of the other two SDKs in the same repo.
**Fix:** `allowed: Number(decision) === 0 || Number(decision) === 2` (ALLOW || FLAG), matching the typed SDKs; add a shared `isAllowed(decision)` helper used by all three.
**Confidence:** confirmed.

### [P2] `simulateOperation` hardcodes "risk 0 / tier UNKNOWN" instead of reading the engine's assessment
**Location:** `packages/sdk/on-chain/src/compliance.ts:192-199`
**Code:**
```ts
    return {
      wouldSucceed: [Decision.ALLOW, Decision.FLAG].includes(Number(decision)),
      decision: Number(decision) as Decision,
      reason,
      riskScore: 0,
      tier: RiskTier.UNKNOWN,
    };
```
**Root cause:** The SDK exposes `analyzeOperationRisk` (`compliance.ts:204-211`) but the simulation path never calls it; the risk fields are hardcoded placeholders.
**Impact:** Any consumer reading `result.tier` / `result.riskScore` from `simulateOperation` sees "UNKNOWN / 0" for every operation, including operations against sanctioned targets — a silent false-negative in a risk field.
**Fix:** Call `this.analyzeOperationRisk(op)` inside `simulateOperation` and use its values (one extra `eth_call`, or batch via `Promise.all`).
**Confidence:** confirmed.

### [P2] `parseRiskProfile` fallback reads `lastUpdated` where it means `isSanctioned`
**Location:** `packages/sdk/on-chain/src/utils.ts:39-45`
**Code:**
```ts
export function parseRiskProfile(raw: any): { score: number; tier: RiskTier; sanctioned: boolean } {
  return {
    score: Number(raw.riskScore ?? raw[0] ?? 0),
    tier: Number(raw.tier ?? raw[1] ?? 0) as RiskTier,
    sanctioned: Boolean(raw.isSanctioned ?? raw[3] ?? false),
  };
}
```
**Root cause:** The positional fallback `raw[3]` is `lastUpdated` in the contract's return order (`RiskRegistry.sol:690-705`), not `isSanctioned` (index 4). The named-property branch is correct, so this only bites when the caller passes an array-shaped result.
**Impact:** Same class of bug as the P0 above, one layer down: a caller that hands the helper an ordered array gets `sanctioned = <timestamp>` (truthy). It is latent today because ethers v6 always supplies named fields.
**Fix:** `sanctioned: Boolean(raw.isSanctioned ?? raw[4] ?? false)`, and prefer `raw.lastUpdated` for the timestamp.
**Confidence:** confirmed (index order from the deployed contract).

### [P3] Examples import build paths the tsup build never produces
**Location:** `packages/sdk/examples/node.js:12`, `packages/sdk/examples/react.tsx:16-21` and `:452`
**Code:**
```js
const { FidesOriginClient, fides, isRisky, isSafe, getRiskLabel, getRiskColor } = require('../dist/cjs/index.js');
```
```tsx
} from '../dist/esm/index.js';
```
**Root cause:** The package builds with tsup (`packages/sdk/package.json:34` → `"build": "tsup"`), and `packages/sdk/tsup.config.ts:9-21` emits `dist/index.js` (CJS), `dist/index.mjs` (ESM) and `dist/react/index.js|.mjs` — there is no `dist/cjs/` or `dist/esm/` directory. Those paths come from the stale `packages/sdk/rollup.config.mjs:21-24` (`file: 'dist/esm/index.js'`) / `:42-45` (`file: 'dist/cjs/index.js'`), which is not wired into any script (grep for `rollup` in `packages/sdk/*.json` → no matches).
**Impact:** Both examples fail immediately with `MODULE_NOT_FOUND`; they are the only usage documentation for the package. The example also imports `isRisky/isSafe/getRiskLabel/getRiskColor` — these *are* now exported from `packages/sdk/src/index.ts:54-65` (the export fix landed during this audit), so only the paths are wrong.
**Fix:** Point the examples at the real output (`../dist/index.js` / `../dist/index.mjs`), or better, at the package entry (`'@fintechguy71/fidesorigin-sdk'`), and delete `rollup.config.mjs`.
**Confidence:** confirmed.

### [P3] `fides.checkAddress` does not exist — the documented quick-check flow throws
**Location:** `packages/sdk/examples/node.js:47-51` vs `packages/sdk/src/index.ts:93-96`
**Code:**
```js
    const quickCheck = await fides.checkAddress(
      SAMPLE_ADDRESSES[0],
      CONFIG.apiKey,
      { baseUrl: CONFIG.baseUrl, chain: 'ethereum' }
    );
```
```ts
export const fides = {
  version: typeof __SDK_VERSION__ === 'string' ? __SDK_VERSION__ : '0.3.5',
  createClient: async (options: ClientOptions) => new (await import('./client')).FidesOriginClient(options),
};
```
**Root cause:** `fides` exposes only `version` and `createClient`. The address-check helper exists as a named export (`packages/sdk/src/index.ts:55`, `checkAddress` from `src/risk.ts`) but was never attached to the `fides` convenience object.
**Impact:** The first documented example path throws `TypeError: fides.checkAddress is not a function` — swallowed by the example's `catch` and printed as "Quick check failed", which reads like a network/API problem rather than a code bug.
**Fix:** Either add `checkAddress` to the `fides` object or update the example to `import { checkAddress } from '…'`.
**Confidence:** confirmed.

### [P3] `website-react.tsx` imports a hook that `src/react.ts` does not export, with an incompatible signature
**Location:** `packages/sdk/examples/website-react.tsx:2` and `:11-14`
**Code:**
```tsx
import { useRiskCheck } from '../src/react';
...
  const { data, loading, error, check, refetch } = useRiskCheck({
    baseUrl: 'https://fidesorigin.com',
    apiKey: 'pk_...'
  });
```
**Root cause:** Two different `useRiskCheck` implementations coexist in the package. `packages/sdk/src/react.ts` exports only `useRiskCheckByOptions` / `useBatchRiskCheckByOptions` / `useComplianceCheckByOptions` (`src/react.ts:133,250,358`); the documented `useRiskCheck(address, options)` lives in `packages/sdk/src/react/useRiskCheck.ts:95` and is re-exported by `packages/sdk/src/react/index.ts:11-15`. The example imports from `../src/react` (the `*ByOptions` module) and destructures `check`, which only the `*ByOptions` variant returns — so even after fixing the import the call shape (`useRiskCheck(options)` + `check(address, chain)`) matches `useRiskCheckByOptions`, not `useRiskCheck`.
**Impact:** The example cannot compile (`useRiskCheck` is not exported from `../src/react`) and would throw at runtime even if it did. It also documents an API shape (`check(address, chain)`) that differs from the published `useRiskCheck(address, options)`.
**Fix:** Import from `'../src/react/index'` (the barrel that exports both families) and align the call with `useRiskCheck(address, { client })` — or delete the example in favour of the published hook.
**Confidence:** confirmed.

### [P3] `publish.sh` publishes a scope that `.npmrc` does not route to GitHub Packages
**Location:** `packages/sdk/publish.sh:15-17` and `packages/sdk/.npmrc:1-2`
**Code:**
```sh
# .npmrc already references ${GITHUB_TOKEN} via env substitution
echo "🔐 Publishing @fidesorigin/sdk to GitHub Packages..."
npm publish --access restricted
```
```ini
@fidesorigin:registry=https://npm.pkg.github.com
//npm.pkg.github.com/:_authToken=${GITHUB_TOKEN}
```
**Root cause:** The package name is `@fintechguy71/fidesorigin-sdk` (`packages/sdk/package.json:2`), but the registry override is scoped to `@fidesorigin` only. The `@fintechguy71` scope has no registry mapping, and `publish.sh` passes no `--registry` (it relies on `publishConfig.registry` in package.json, which npm honours only for that package's `publishConfig`). The success/failure outcome therefore depends on npm's scope fallback (npmjs or error), not on the intended GitHub Packages target. The log message also names a package that does not exist in this repo.
**Impact:** A release either lands on the public npm registry under an unintended scope (if the token has publish rights there) or fails with a 404/401 against `npm.pkg.github.com` — with a log line that says a different package name, so the failure is misleading.
**Fix:** Add `@fintechguy71:registry=https://npm.pkg.github.com` to `packages/sdk/.npmrc`, pass `--registry https://npm.pkg.github.com` explicitly, and fix the message to name `@fintechguy71/fidesorigin-sdk`.
**Confidence:** confirmed (name, `.npmrc` contents and script body read directly).

### [P3] `rollup.config.mjs` is a dead build path with a misleading output layout
**Location:** `packages/sdk/rollup.config.mjs:21-24` (and `:42-45`, `:64-67`, `:123-126`)
**Code:**
```js
    input: 'src/index.ts',
    output: {
      file: 'dist/esm/index.js',
      format: 'esm',
```
**Root cause:** No npm script references rollup (`packages/sdk/package.json:48-55` uses `tsup`), and none of the five rollup plugins it imports (`@rollup/plugin-node-resolve`, `@rollup/plugin-commonjs`, `@rollup/plugin-typescript`, `rollup-plugin-dts`, `@rollup/plugin-terser`) is in `devDependencies` (`packages/sdk/package.json:48-54`). It also predates the current source layout (`src/risk.ts`, `src/rules.ts`, `src/react/`) and declares `dist/esm` / `dist/cjs` / `dist/umd` outputs that the real build does not produce — the same stale layout the examples import (see the examples finding).
**Impact:** A second, unbuildable build definition sits next to the real one, describing an output layout that does not exist; it is the plausible origin of the broken example import paths and will mislead integrators reading the package root.
**Fix:** Delete `packages/sdk/rollup.config.mjs` (or convert it to a working `tsup`/tsc config) so one build definition governs the published layout.
**Confidence:** confirmed (no script/plugin references; devDependencies checked).

### [P3] The legacy SDK file exports nothing and is referenced by nothing
**Location:** `packages/sdk/fides-origin-sdk.js:404` (end of file) and `packages/sdk/abis.js:1-40`
**Code:**
```js
        } catch (err) {
            throw this._wrapCallError('getDailySpent', err);
        }
    }
}
```
**Root cause:** The file contains no `module.exports` / `exports.` statement (grep: zero matches), so `require('./fides-origin-sdk')` yields `{}` — the class is unreachable. Nothing in the package references it (grep for `fides-origin-sdk.js`: zero matches); the published entry is `dist/index.js` built from `packages/sdk/src/index.ts` (`packages/sdk/package.json:5-7`).
**Impact:** A 404-line, hand-written parallel SDK sits in the package root with a full ABI set (`packages/sdk/abis.js`) that is *not* the published API. Its `RiskRegistry` ABI references a `contractRegistry` mapping that does not exist in the deployed `RiskRegistry.sol`, and its `getRiskProfile` is declared as a tuple while the contract returns flat 5 values (`RiskRegistry.sol:690-705`) — a mismatch that would mis-decode if anyone ever wired it up.
**Fix:** Delete `packages/sdk/fides-origin-sdk.js` and `packages/sdk/abis.js`, or move them under an explicitly experimental path with a matching `module.exports` and a regenerated ABI.
**Confidence:** confirmed (grep for exports statements and for references).

### [P3] Numeric edge cases: `_validateAmount` loses wei precision; `formatAmount` truncates and mishandles negatives
**Location:** `packages/sdk/fides-origin-sdk.js:203-211` and `packages/sdk/on-chain/src/utils.ts:91-96`
**Code:**
```js
    _validateAmount(amount, paramName = 'amount') {
        if (amount === null || amount === undefined) {
            throw new Error(`Invalid ${paramName}: value is required`);
        }
        const num = Number(amount);
        if (isNaN(num) || num < 0) {
```
```ts
export function formatAmount(wei: bigint, decimals = 18, precision = 4): string {
  const divisor = 10n ** BigInt(decimals);
  const integer = wei / divisor;
  const remainder = wei % divisor;
  const fractional = remainder.toString().padStart(decimals, '0').slice(0, precision);
  return `${integer}.${fractional}`;
}
```
**Root cause:** `Number(amount)` on a wei-scale value loses precision above 2^53 (≈9.0e15 wei ≈ 0.009 ETH) and accepts non-integers, so the validation is neither a correctness check nor a precision-safe one; the raw value is then passed to the contract. `formatAmount` slices instead of rounding (0.9999999 → `0.9999`), and for negative `wei` the remainder is negative so `padStart` does not apply and the output becomes e.g. `-1.-5` (malformed string).
**Impact:** Display rounding is wrong at the 4th decimal, and negative-wei formatting produces an invalid string that can propagate into UI labels. The `_validateAmount` check provides no real protection for large values.
**Fix:** Validate with `BigInt` (`let v = BigInt(amount); if (v < 0n) throw …`) and round in `formatAmount` (`(remainder * 10n ** BigInt(precision) + divisor / 2n) / divisor`), handling the sign explicitly.
**Confidence:** confirmed (arithmetic behaviour; no runtime test run).

## Cross-module notes

1. **Two on-chain SDKs, one contract set, divergent contracts.** `packages/sdk/on-chain` (`@fidesorigin/on-chain-sdk` v1.0.0) and `packages/on-chain-sdk` (`@fintechguy71/on-chain-sdk` v0.1.0) wrap the same deployed contracts but disagree on: `RiskTier` (the former omits `CRITICAL = 4`), `RiskProfile.lastUpdated` (`Date` vs `number`), constructor signature (addresses-first, provider second, in both — but the former demands all four addresses while the latter makes `policyEngine`/`riskOracle` optional), and the risk-profile return (the former's `getRiskProfile` is broken — P0-1 — while the latter's is correct). Only the latter is in `pnpm-lock.yaml`. Nothing in the repo designates one as canonical.
2. **The typed SDK and the legacy hand-written SDK disagree about the same contract.** For `getAddressRisk`, `packages/sdk/abis.js:7` uses the correct tuple and `packages/sdk/on-chain/src/abis.ts:14` uses a wrong flat form. For `Decision`/`RiskTier` labels, the legacy file is off by one value (P2 findings above) while the typed files are correct. For `allowed`, the legacy file excludes FLAG while both typed files include it. Any consumer migrating between them gets different answers from the same chain.
3. **`packages/sdk/src/**` (typed, published) and `packages/sdk/fides-origin-sdk.js` + `abis.js` (hand-written, unpublished) are two parallel SDKs** with different class names, different constructor argument orders (provider-first vs addresses-first) and different error models. The published surface is the typed one; the legacy files are orphaned (P3 above) but still readable as documentation, which is itself a hazard.
4. **Chain constants exist but are unused by the on-chain SDKs.** `packages/config/src/chains.ts:36-51` holds `sepolia: { id: 11155111, contracts: { RiskRegistry: 0x953f…, ComplianceEngine: 0xdF36…, … } }`. The addresses hardcoded in `packages/on-chain-sdk/src/abi.ts:33-39` match `DEPLOYED.md:54-64` exactly, but the chain-id is never asserted (P1 finding) and the config package is not a dependency of either on-chain SDK.
5. **Prior-audit claim (a) — "the on-chain SDK treats only ALLOW/FLAG as success (HOLD is not silently allowed)": partially true.** `packages/sdk/on-chain/src/compliance.ts:158` and `:172` do implement `ALLOW || FLAG`, and `packages/on-chain-sdk/src/index.ts:81` matches. But `simulateStableCoinTransfer` (P0-2) returns the contract's `d != BLOCK` verdict, so HOLD is reported as success there; and the legacy SDK (P2 finding) excludes FLAG from `allowed`. The claim does not hold across the SDK surface.
6. **Prior-audit claim (b) — "guard-sdk has explicit ABI types": technically true, but the types are wrong.** `apps/guard-sdk/src/index.ts:56-114` does define an explicit JSON ABI, but its `assessAddress` / `assessTransaction` outputs are 8-component tuples `(action, riskScore, category, tags, confidence, reason, merkleRoot, assessmentTime)`, whereas `apps/contracts/contracts/interfaces/IPreTransactionGuard.sol:7-13` defines a 5-field `RiskAssessment`:
   ```solidity
       struct RiskAssessment {
           Action action; uint256 riskScore; uint256 confidence;
           string reason; uint256 assessmentTime;
       }
   ```
   The guard SDK's decode therefore mis-maps `confidence` onto `category`, `reason` onto `tags`, etc. (`apps/guard-sdk` is outside the named file scope, so this is recorded as a note rather than a finding — but the claim should not be repeated as-is.)
7. **Ethers v6 event semantics were checked and the SDKs are correct here.** `node_modules/.pnpm/ethers@6.16.0/.../contract/contract.js:480-486` calls `listener.call(contract, ...passArgs)` where `passArgs` is the decoded positional arguments **plus** a trailing `ContractEventPayload`. The 6-argument listeners in `packages/sdk/on-chain/src/compliance.ts:306-311` and `packages/on-chain-sdk/src/index.ts:142-157` therefore receive the expected positional arguments — no defect there. (An earlier hypothesis that ethers v6 delivers a single payload object was tested against the installed source and rejected.)
8. **ethers v6 address/bytes32 behaviour was verified empirically** (bundled Node, ethers 6.16.0): `ethers.isAddress` **does** exist at the v6 top level (`ethers.utils` is `undefined`), so the legacy SDK's v5/v6 compat shim (`packages/sdk/fides-origin-sdk.js:59-82`) is functional under the pinned `ethers ^6.0.0`; `getAddress` accepts all-lowercase addresses and rejects bad mixed-case checksums; `decodeBytes32String` throws `invalid bytes32 string - no null terminator` for non-NUL-terminated values.
9. **The Diamond engine cannot return FLAG or HOLD.** `AssetComplianceFacet._validateTransferLogic` (`apps/contracts/contracts/facets/AssetComplianceFacet.sol:88-111`) returns only `ALLOW` or `BLOCK`, and `ComplianceViews.evaluateTransfer` is the component that produces HOLD paths (`ComplianceViews.sol:117-168`). Both SDKs model FLAG/HOLD as first-class outcomes of `validateTransfer` on the engine, which the deployed engine never returns — the enum handling is correct but unreachable against the deployed contract.
10. **`packages/sdk/on-chain`'s `ContractAddresses` requires four addresses while only two are used.** `packages/sdk/on-chain/src/types.ts:41-46` requires `complianceEngine, riskRegistry, policyEngine, riskOracle`; `compliance.ts:74-83` constructs all four contracts and the constructor validates all four, so callers must supply a `riskOracle` address that no code path uses.

## Not covered

- **No build, test, install, or lint was executed** (per the brief): `pnpm build`, `vitest`, `tsc --noEmit` and `npm pack --dry-run` were not run. Every packaging claim above is derived from `package.json` / `tsconfig.json` / `tsup.config.ts` / directory listings / `pnpm-lock.yaml` contents, not from a produced artifact. The missing `packages/sdk/on-chain/tsconfig.cjs.json` was confirmed by directory listing, not by watching a build fail.
- **No on-chain or RPC verification.** No contract was called, no transaction sent, no deployment read. Statements about runtime behaviour of the deployed contracts (e.g. that `RiskRegistry.getRiskProfile` returns zeros for an unknown account, or that the OFAC list is absent from `RiskRegistry`) are derived from source plus `DEPLOYED.md`, not from an `eth_call`. The `MerkleRiskRegistry` vs `RiskRegistry` sanction-visibility finding is therefore **source-confirmed but not runtime-confirmed**.
- **No Solidity compilation.** ABI fragments were compared by hand against the `.sol` sources; I did not compile the contracts or diff the compiled artifacts (`apps/contracts/artifacts/**`) against the SDK fragments. A compiler-generated ABI diff would likely surface further drift, especially in `RiskOracleABI` (`packages/sdk/on-chain/src/abis.ts:110-133`), whose `requestRiskUpdate(string source, bytes encryptedSecretsUrls, uint8 donHostedSecretsSlotID, uint64 donHostedSecretsVersion, string[] args)` does not match `RiskOracle.sol`'s `requestRiskUpdate(reqType, source, subscription, …)` signature ordering — flagged here as unverified.
- **`apps/web`, `packages/ui`, and `apps/api` were not audited** (explicitly out of scope). `apps/guard-sdk` was read only to test the prior report's claim (cross-module note 6) and was not audited in depth.
- **The repository was being modified concurrently**: `packages/sdk/src/index.ts` changed at `2026/12/8 0:24` during the audit, and `packages/sdk/src/risk.ts` / `src/rules.ts` now export helpers the examples import. Findings reflect the state read at the end of the session; re-run the export-surface and example findings against the final tree.
- **Environment limitations:** `node` is not on `PATH` (all ethers probes used the repo-bundled `.tools/node-v22.23.5-win-x64/node.exe`), and PowerShell 5.1 mangles quoting for `node -e`, so probes were piped via stdin.
- **Not examined:** `packages/sdk/src/client.ts`, `src/websocket.ts`, `src/error.ts`, `src/config.ts` and the REST-side of the SDK beyond targeted greps (`createWebSocket` signature at `src/client.ts:920`, `src/client.ts:920`); the `examples/react.tsx` body beyond the provider/badge/list sections read; `apps/contracts/scripts/**` deployment wiring; and the `docs/` and `gas-report` artefacts that reference the non-existent hold functions.