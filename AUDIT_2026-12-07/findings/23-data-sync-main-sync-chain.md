# 审查单元 23：data-sync 同步主链路

All nine in-scope files and the supporting modules are read and traced. Here is the audit report.

## Files read

In scope (read in full, line by line):

| File | Lines |
|---|---|
| `data-sync/sanctions-sync.js` | 1443 |
| `data-sync/scripts/daily-sync.js` | 1301 |
| `data-sync/scripts/daily-sync-scheduler.js` | 160 |
| `data-sync/scripts/verify-daily-runtime.js` | 132 |
| `data-sync/scripts/update-merkle-root.js` | 53 |
| `data-sync/scripts/syncToChain.js` | 47 |
| `data-sync/scripts/batch-verify.js` | 40 |
| `data-sync/scripts/checkStatus.js` | 58 |
| `data-sync/scripts/switch-db.js` | 55 |

Supporting files read (as evidence for in-scope findings): `data-sync/src/merkleBuilder.js`, `src/chainProfileSync.js`, `src/dailySchedule.js`, `src/utils/nonceManager.js`, `src/utils/config.js`, `src/services/blockchainService.js`, `src/services/chainWriteLock.js`, `src/scripts/push-to-backend-db.js`, `data-sync/prisma/schema.prisma`, `data-sync/package.json`, `apps/contracts/contracts/RiskRegistry.sol`, `apps/contracts/contracts/MerkleRiskRegistry.sol`, `packages/shared/src/kms/KmsSigner.ts`, `packages/shared/dist/index.js`, `data-sync/node_modules/ethers/lib.esm/crypto/signature.js`, `.github/workflows/daily-sanctions-sync.yml`, `backend/app/services/risk_engine_service.py`.

No file was created, modified, or deleted. No script was executed, no install/test/build was run.

## Findings

### [P1] `--dry-run` can never succeed — runtime verification compares the unpushed root against the chain and exits 1

- Location: `data-sync/scripts/daily-sync.js:1270-1273`; `data-sync/scripts/verify-daily-runtime.js:26-27, 42-55, 111-122`
- Code:
```js
// daily-sync.js:1270
    if (result?.runtimeVerification?.pass === false) {
      console.error('\n❌ Daily runtime verification failed (chain/public/local checks); see runtimeVerification in the sync log');
      process.exit(1);
    }
```
```js
// verify-daily-runtime.js:53
    pass: diff.changed.length === 0 && diff.readErrors.length === 0 && Boolean(expectedRoot) && root.toLowerCase() === expectedRoot.toLowerCase(),
```
- Root cause: `verifyDailyRuntime` runs the `chain` and `public` checks unconditionally (`verify-daily-runtime.js:111-122`); `summary.dryRun` is only recorded (`:126`), never used to skip. In a dry run `syncMerkleRoot` returns before pushing (`daily-sync.js:850-853`), so the on-chain root is the previous one while `expectedRoot = summary.merkle.root` is the freshly computed local root — the comparison at `:53` can never be true. `checkChain` additionally throws when `RISK_REGISTRY_ADDRESS` is unset (`:29`), which the catch at `:119-121` records as a failed check.
- Impact: `--dry-run` always exits 1. The CI exposes this mode (`.github/workflows/daily-sanctions-sync.yml:104, 96-97`), so a manual dry-run dispatch is always red, with a cause unrelated to data quality; the rehearsal path that operators rely on before a real run is unusable.
- Fix: gate the exit on `!dryRun` (`if (!dryRun && result?.runtimeVerification?.pass === false) { … process.exit(1); }`) and, in `verify-daily-runtime.js:111-115`, push `{ name, skipped: true, pass: true, reason: 'dry-run' }` for `chain`/`public` when `summary.dryRun` is true.
- Confidence: confirmed (full path traced; the mismatch is deterministic).

### [P1] `--dry-run` mutates persistent state — it overwrites the fallback dataset and the published-root file

- Location: `data-sync/scripts/daily-sync.js:1085, 1126` (call sites) and `daily-sync.js:798-803, 1007-1011` (writers)
- Code:
```js
// daily-sync.js:798-803
    const treeFile = path.join(CONFIG.cacheDir, 'merkle-tree.json');
    fs.writeFileSync(treeFile, dumpTree(tree));
    // 保存根到单独文件（供脚本读取）
    const rootFile = path.join(CONFIG.cacheDir, 'merkle-root-latest.txt');
    fs.writeFileSync(rootFile, tree.root);
```
```js
// daily-sync.js:1126
    this.saveDatabase(merged);
```
- Root cause: `buildMerkleTree()` (`:788`) and `saveDatabase()` (`:1007`) are called unconditionally, with no `dryRun` guard — unlike the backend push, which is guarded (`daily-sync.js:1114 if (!dryRun)`).
- Impact: a dry run replaces `cache/risk-database.json`, which is the *fallback dataset* for the next run when the primary source fails (`:1060` → `loadLocalCache()` `:680-692`), with whatever a possibly-degraded fetch produced; it also replaces `cache/merkle-root-latest.txt`, the file the CI publishes as the current root (workflow `:109`) although nothing was ever pushed on-chain. Publishing that file later would push a root that was never verified against the chain.
- Fix: guard both writes with `if (!dryRun)`, or write to `*.dryrun.json` / `merkle-root-latest.dryrun.txt` so a rehearsal cannot clobber live state.
- Confidence: confirmed.

### [P1] The "exclusive" chain write is silently skipped when Redis is not configured — the CI runs without the lock

- Location: `data-sync/scripts/daily-sync.js:1091-1097`; `data-sync/src/services/chainWriteLock.js:12, 72-76, 143-154`
- Code:
```js
// daily-sync.js:1091-1097
    const { ChainWriteLock } = require('../src/services/chainWriteLock');
    const chainWriteLock = new ChainWriteLock();
    await chainWriteLock.runExclusive(async () => {
      chainResult = await this.syncToChain(merged, dryRun);
      merkleResult = await this.syncMerkleRoot(tree, dryRun);
      delistResult = await this.syncDelisted(merged, dryRun);
    });
```
```js
// chainWriteLock.js:72-76
  async acquire() {
    if (!this.url) {
      if (this.required) throw new Error('REDIS_URL is required for coordinated chain writes');
      return false;
    }
```
- Root cause: `ChainWriteLock` is constructed with no options, so `required` defaults to `process.env.CHAIN_WRITE_LOCK_REQUIRED === 'true'` (`chainWriteLock.js:12`) → false. With no `REDIS_URL`, `acquire()` returns `false` and `runExclusive` executes the callback anyway (`:143-154`). The CI job env sets neither `REDIS_URL` nor `CHAIN_WRITE_LOCK_REQUIRED` (`.github/workflows/daily-sanctions-sync.yml:15-27`).
- Impact: in the production pipeline the on-chain write is *not* mutually exclusive with the data-publisher's chain writer (same `RiskRegistry`), even though the code and comments assert exclusivity. Overlapping submissions cause nonce contention and race the contract's 1-hour per-address rate limit (`RiskRegistry.sol:73, 345-347`), so one writer's addresses are silently skipped (`BatchUpdateSkipped`, `RiskRegistry.sol:307-311`). Nothing in the summary or the alert path reports that the lock was never taken.
- Fix: `new ChainWriteLock({ required: true })` in `daily-sync.js:1321` (or set `CHAIN_WRITE_LOCK_REQUIRED=true` in the workflow) so the run fails loudly instead of writing unserialised, and provide `REDIS_URL` in the job env.
- Confidence: confirmed.

### [P1] The local fallback dataset has no freshness bound and is published to the chain as the Merkle root

- Location: `data-sync/scripts/daily-sync.js:1060, 680-692` (contrast `:221-223, 388, 483, 571, 919`)
- Code:
```js
// daily-sync.js:1060
    const localData = this.primarySourceOk ? [] : this.loadLocalCache();
```
```js
// daily-sync.js:680-692
  loadLocalCache() {
    const cacheFile = path.join(CONFIG.cacheDir, 'risk-database.json');
    if (!fs.existsSync(cacheFile)) return [];
    try {
      const data = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
      console.log(`   📦 Local cache: ${data.length} addresses`);
      return data;
```
- Root cause: every other fallback in this file is age-bounded — the OFAC raw cache (`OFAC_CACHE_MAX_AGE_MS`, `:221-223`), the HMT / OpenSanctions / ScamSniffer snapshots (48 h at `:388, 483, 571`), the delist hold set (48 h at `:919`). `loadLocalCache()` has no age check, and CI restores `cache/risk-database.json` across runs (workflow `:68, 71-72`), so it can be arbitrarily old.
- Impact: when the primary source fails, an arbitrarily old list is merged, written to the chain (`:1094`) and published as the Merkle root (`:1095`). Addresses delisted on-chain in the meantime are re-added, and the published root stops representing the real list, while the run still exits 0 — the only signal is the `sourceHealth.ofac=false` alert (`:1195-1197`).
- Fix: apply the same age cap used by the other fallbacks inside `loadLocalCache()`; when the fallback is used, skip the Merkle push, mark the summary degraded, and exit non-zero (or at minimum refuse to publish a root built from an expired cache).
- Confidence: confirmed.

### [P1] `update-merkle-root.js` calls a method that does not exist and the wrong role — the manual root-publish path cannot work

- Location: `data-sync/scripts/update-merkle-root.js:19-30`; `apps/contracts/contracts/MerkleRiskRegistry.sol:143-146, 177-180`; `data-sync/scripts/daily-sync.js:107-112`
- Code:
```js
// update-merkle-root.js:19-30
  const abi = [
    'function updateMerkleRoot(bytes32 newRoot) external',
    'function merkleRoot() view returns (bytes32)',
    'function owner() view returns (address)',
    'event MerkleRootUpdated(bytes32 oldRoot, bytes32 newRoot)'
  ];
  const contract = new ethers.Contract(contractAddress, abi, wallet);
  const owner = await contract.owner();
```
- Root cause: `MerkleRiskRegistry` has no `owner()` function (grep for `owner`/`Ownable` in that file → no matches), and its `updateMerkleRoot` is `onlyRole(ADMIN_ROLE)` (`MerkleRiskRegistry.sol:143-146`), whereas the publisher role the pipeline actually uses is `updateMerkleRootFromOracle` = `onlyRole(ORACLE_ROLE)` (`:177-180`, matching `daily-sync.js:108`).
- Impact: `await contract.owner()` reverts, so the script aborts before doing anything; the documented manual procedure for publishing the root is inoperable. Even if the `owner()` check were deleted, `updateMerkleRoot` would still revert for an ORACLE-only operator wallet (the role the pipeline is provisioned with, workflow `:85-90`).
- Fix: reuse the pipeline ABI (`daily-sync.js:107-112`: `updateMerkleRootFromOracle`, `merkleRoot`, `lastOracleRootUpdate`), drop the `owner()` call, and verify authorisation with `hasRole(ORACLE_ROLE, wallet.address)`.
- Confidence: confirmed.

### [P1] `switch-db.js` writes the invalid Prisma provider literal `postgres` and hides the resulting failure

- Location: `data-sync/scripts/switch-db.js:32-45, 53-56`; `data-sync/prisma/schema.prisma:25-28`
- Code:
```js
// switch-db.js:32-38
const ALLOWED = new Set(['sqlite', 'postgres']);
...
const updated = schema.replace(
  /provider\s*=\s*"(sqlite|postgres)"(\s*\/\/[^\n]*)?/,
  (match, current, comment) => `provider = "${target}"${comment || ''}`
);
```
```js
// switch-db.js:41, 53-56
fs.writeFileSync(schemaPath, updated);
console.log(`✅ datasource provider: ${target}`);
...
} catch {
  console.warn('⚠️ prisma generate skipped (npx prisma not available)');
}
```
- Root cause: Prisma's PostgreSQL datasource provider literal is `postgresql`; `postgres` is not a valid provider. The repo's own schema header uses `postgresql://` in the example URL (`schema.prisma:13`) and the live block is `provider = "sqlite"` (`schema.prisma:26`); no `provider = "postgresql"` exists anywhere in the repo, i.e. this path has never produced a valid schema. The write happens before any validation, and the `prisma generate` failure is caught and reported as "prisma not available" regardless of the actual cause.
- Impact: following the documented production procedure (`switch-db.js:10`: `node scripts/switch-db.js postgres`) leaves `schema.prisma` with an invalid provider → `prisma generate` / `prisma migrate deploy` fail → the service cannot be built or migrated, while the script prints "✅ datasource provider: postgres". The write is also non-atomic with no backup, so an interrupted run corrupts the schema.
- Fix: use `'postgresql'` in `ALLOWED` and in the regex; validate against Prisma's provider list before writing; write through temp+rename keeping a `.bak`; distinguish "prisma failed" from "prisma unavailable" (inspect `error.status`) instead of a blanket `catch {}`.
- Confidence: confirmed.

### [P1] `syncToChain.js` breaks in four independent ways: missing method, wrong signature, unread result fields, wrong config key

- Location: `data-sync/scripts/syncToChain.js:13-40`; `data-sync/src/services/blockchainService.js:80-87, 610, 614, 619, 647, 732-736`
- Code:
```js
// syncToChain.js:13-24
  const service = new BlockchainSyncService();
  if (checkOnly) {
    await service.checkChainStatus();
  } else {
    const result = await service.syncToChain(20);
    if (result.success) {
```
- Root cause: (1) `BlockchainSyncService` exposes no `checkChainStatus` (its surface is `_initWallet`/`_ensureWallet`/`_init*Wallet`/`_deriveAddressFromPublicKey`/`_calculateRetryDelay`/`_addToRetryQueue`/`_processRetryQueue`/`_safeRpcCall`/`_sendBatchWithGasLimit`/`syncToChain`/`getStatus`) → `--check` throws `TypeError`. (2) `async syncToChain()` (`blockchainService.js:610`) takes no parameter → the `20` is silently ignored; it returns `undefined` on its early-return paths (`:614, :619, :647`) and `{ successCount, failedCount, retryQueueLength }` (`:732-736`) otherwise — never `success`, `synced` or `error`. (3) The constructor demands `RISK_REGISTRY_CONTRACT` (`blockchainService.js:80-83`) while the deployed environment provides `RISK_REGISTRY_ADDRESS` (workflow `:90`; `daily-sync.js:73` accepts both) → the constructor throws before anything runs.
- Impact: the script cannot run in the deployed environment; where it does run it either throws or prints "❌ 同步失败: undefined" and exits 1 *after* a successful write, so an operator reacting to the false failure may re-run it and submit duplicate transactions.
- Fix: use `await service.getStatus()` for `--check`, call `await service.syncToChain()` with no argument and branch on `result.failedCount` / `result.successCount`, and make the service resolve the contract address as `process.env.RISK_REGISTRY_ADDRESS || process.env.RISK_REGISTRY_CONTRACT` exactly like `daily-sync.js:170`.
- Confidence: confirmed.

### [P2] `update-merkle-root.js` swallows every failure and still exits 0

- Location: `data-sync/scripts/update-merkle-root.js:53`
- Code:
```js
updateMerkleRoot().catch(console.error);
```
- Root cause: the top-level promise is terminated by `.catch(console.error)`, which prints the error and resolves; the process then exits with code 0.
- Impact: a missing input file, an unreachable RPC, a reverted transaction or a non-existent method all look like a successful "root published" run to any shell, CI step or operator script — the classic report-success-on-failure defect, on the one action that publishes the on-chain data root.
- Fix: `updateMerkleRoot().catch((e) => { console.error(e); process.exit(1); });` (or set `process.exitCode = 1` before rethrowing).
- Confidence: confirmed.

### [P2] `update-merkle-root.js` reads a non-existent, CWD-relative root file and defaults to the wrong network

- Location: `data-sync/scripts/update-merkle-root.js:4, 14`; `data-sync/scripts/daily-sync.js:802-803`
- Code:
```js
// update-merkle-root.js:4, 14
  const rpcUrl = process.env.RPC_URL || 'https://rpc.moderato.tempo.xyz';
  ...
  const newRoot = fs.readFileSync('data-sync/cache/merkle-root-v91.txt', 'utf8').trim();
```
- Root cause: the pipeline writes `cache/merkle-root-latest.txt` (`daily-sync.js:802-803`); `merkle-root-v91.txt` does not exist in the repo (no `data-sync/cache/*` artifact is present), and the path is relative to the process CWD, so the script only works when launched from the repository root. The default RPC points at a Tempo endpoint while the deployed registries are on Sepolia (workflow `:84, :90, :92`).
- Impact: the script can only ever fail on the default configuration, and with a mis-set `RPC_URL` it targets a chain where the contract does not exist, so the operator's "publish" attempt silently hits the wrong network.
- Fix: read `path.join(__dirname, '..', 'cache', 'merkle-root-latest.txt')` and default the RPC to the pipeline's Sepolia endpoint (`https://ethereum-sepolia-rpc.publicnode.com`).
- Confidence: confirmed.

### [P2] The delist path uses the single-profile setter, which reverts on the contract's 1-hour rate limit instead of skipping

- Location: `data-sync/scripts/daily-sync.js:974-985`; `apps/contracts/contracts/RiskRegistry.sol:221-236, 303-311, 345-347`
- Code:
```js
// daily-sync.js:974-979
    for (const addr of delisted) {
      try {
        const tx = await this.contract.updateRiskProfile(addr, 0, 0, [], false);
        const receipt = await tx.wait();
        if (receipt.status !== 1) throw new Error(`Delist transaction reverted: ${receipt.hash}`);
```
- Root cause: `updateRiskProfile` delegates to `_updateRiskProfileInternal` (`RiskRegistry.sol:233`), which reverts `UpdateTooFrequent` when the profile was updated less than `MIN_UPDATE_INTERVAL` (1 hour) ago (`RiskRegistry.sol:345-347`). Only the batch entry point pre-checks and skips such addresses (`RiskRegistry.sol:307-311` → `BatchUpdateSkipped`); the single-profile entry point has no pre-check.
- Impact: when two sync runs land inside one hour — the scheduler's own retry delay is 15 minutes, and the local scheduler can overlap the CI cron — the delist transaction reverts, the address stays sanctioned on-chain, `delist.ok` becomes false and the daily run exits 1 (`daily-sync.js:1242-1246`). The path also sends one transaction per address (`:974`) instead of one batch, which is gas- and latency-heavy for a large delist set.
- Fix: publish delists through `batchUpdateRiskProfiles` (which skips too-frequent entries and emits `BatchUpdateSkipped` instead of reverting), or pre-read `lastUpdated` and skip addresses inside the interval; surface the skipped addresses in the summary.
- Confidence: confirmed.

### [P2] A backend-database sync that never ran is recorded as "skipped" and does not fail the run

- Location: `data-sync/scripts/daily-sync.js:1152-1157`; `data-sync/scripts/push-to-backend-db.js:26-30`
- Code:
```js
// daily-sync.js:1152-1157
      backendDb: {
        status: dryRun ? 'not_run' : backendDbError ? 'failed'
          : backendDbResults.length > 0 && backendDbResults.every(result => result && result.skipped) ? 'skipped' : 'success',
        results: backendDbResults,
        error: backendDbError,
      },
```
- Root cause: `pushToBackendDb` returns `{ skipped: true }` whenever `BACKEND_DATABASE_URL` / `DATABASE_URL_SYNC_VALUE` is unset (`push-to-backend-db.js:26-30`). That maps to `status: 'skipped'`, which is neither `'failed'` nor one of the exit-1 conditions (`:1246-1268`). In CI the URL comes from an optional secret (workflow `:94`).
- Impact: if the secret is missing or empty, the backend database silently stops being refreshed while the daily job reports success and the chain keeps advancing — the only trace is `summary.backendDb.status === 'skipped'` inside a log artifact nobody reads.
- Fix: when entries were expected, treat "skipped" as a failure (or at least emit `sendAlert` and set a non-zero exit code), and log which URL source was used.
- Confidence: confirmed.

### [P2] The chain id is hardcoded to 11155111 in the provider and in the verification probes

- Location: `data-sync/scripts/daily-sync.js:142-147`; `data-sync/scripts/verify-daily-runtime.js:26-27, 60-64`
- Code:
```js
// daily-sync.js:142-147
    const rpcUrls = (process.env.RPC_URLS || CONFIG.rpcUrl)
      .split(',').map(value => value.trim()).filter(Boolean);
    const providers = rpcUrls.map(url => new ethers.JsonRpcProvider(url, 11155111));
    this.provider = providers.length > 1
      ? new ethers.FallbackProvider(providers, 11155111, { quorum: 1 })
      : providers[0];
```
```js
// verify-daily-runtime.js:27
  const provider = new ethers.JsonRpcProvider(rpcUrl, 11155111, { staticNetwork: true });
```
- Root cause: the chain id is a literal rather than an env value or a value derived from the RPC, and `staticNetwork: true` disables ethers' chain-id detection, so a mismatch is never surfaced. The public-API probes hardcode the same id (`verify-daily-runtime.js:61-63`). The repository itself contains a non-Sepolia default endpoint (`update-merkle-root.js:30`), so pointing `RPC_URL` elsewhere is a realistic operator action.
- Impact: the pipeline talks to whatever the hardcoded id claims, and the post-sync verification compares the local database against a possibly different network's state, producing a pass/fail verdict for the wrong chain instead of failing loudly.
- Fix: read the chain id from `CHAIN_ID` (or `await provider.getNetwork()`), assert it against the expected deployment before any write, and drop `staticNetwork: true` so a mismatch raises.
- Confidence: confirmed.

### [P2] Merkle leaf ordering uses locale-dependent collation, so the published root is machine-dependent

- Location: `data-sync/src/merkleBuilder.js:71-74` (consumed by `data-sync/scripts/daily-sync.js:791-792`)
- Code:
```js
// merkleBuilder.js:71-74
  // 排序（按地址小写）保证确定性
  const sorted = [...entries].sort((a, b) =>
    a.address.toLowerCase().localeCompare(b.address.toLowerCase())
  );
```
- Root cause: `localeCompare` is ICU-locale dependent, while the leaf order determines the tree and therefore the root. The result is not byte-wise deterministic across runtimes (Windows ICU build vs the Linux CI image).
- Impact: the same dataset can produce a different root on the dev box than in CI → the on-chain root flips between runs, causing spurious `updateMerkleRootFromOracle` transactions that each consume the 1-hour oracle window (`MerkleRiskRegistry.sol:177, 184-187`); proofs produced by `getProof` (`merkleBuilder.js:115-129`, which locates the leaf by index) are valid only against the tree built locally.
- Fix: compare byte-wise — `const ax = a.address.toLowerCase(), bx = b.address.toLowerCase(); return ax < bx ? -1 : ax > bx ? 1 : 0;`
- Confidence: confirmed.

### [P2] Address extraction has no token boundary, so upstream non-address tokens become published sanctions

- Location: `data-sync/scripts/daily-sync.js:440` (unfiltered), `:43` (OFAC), `:529` (Scam Sniffer), `:587`
- Code:
```js
// daily-sync.js:440
      const matches = text.match(/0x[a-fA-F0-9]{40}/g) || [];
```
- Root cause: the pattern matches any 40-hex *window* inside a longer hex token — a `0x`+64-hex token yields its first 40 hex characters as an "address". On the OpenSanctions path the scan runs over the whole 68 MB CSV with no column restriction (the OFAC path is at least restricted to `Digital Currency Address` features, `:42`); `validateSource` only checks the *shape* of a value, never its provenance, so a truncated token passes validation.
- Impact: a non-address token in upstream data becomes a risk-100/CRITICAL "sanctioned" address written to the chain (profile + Merkle leaf) — a false sanction against a live wallet if the truncated value happens to collide with one.
- Fix: require token boundaries — `/0x[a-fA-F0-9]{40}(?![0-9a-fA-F])/g` with a preceding `(?<![0-9a-fA-F])` — and restrict the OpenSanctions scan to the address/identifier columns rather than the whole CSV.
- Confidence: suspicious (the mechanism is confirmed; whether the current upstream payloads contain such tokens could not be checked — no cached copy of the OFAC/OpenSanctions/ScamSniffer artifacts exists in the repo, and fetching them would violate the read-only mandate).

### [P2] The "possible data source compromise" check in `sanctions-sync.js` is unreachable

- Location: `data-sync/sanctions-sync.js:1269-1286`
- Code:
```js
// sanctions-sync.js:1270-1286
    const cached = await this.readCache(sourceKey);
    if (cached) {
      console.log(`[${sourceKey}] Using cached data (${cached.total} records)`);
      return cached;
    }
    const data = await adapter.fetch();
    if (cached && cached.total > 100 && data.total < cached.total * 0.1) {
      console.error(
        `[${sourceKey}] ANOMALY: Record count dropped from ${cached.total} to ${data.total}. ` +
        `Possible data source compromise. Skipping cache update.`
      );
      return cached; // 使用旧缓存
    }
```
- Root cause: the early `return cached` at `:1273` guarantees `cached` is `null` at `:1280`, so the drop-detection branch can never execute.
- Impact: a source that suddenly returns a fraction of its records silently overwrites the cache and the merged `sanctions-cache.json`; the protection the code advertises is dead code, so a hijacked or truncated upstream response propagates into the sanctions dataset.
- Fix: keep the cached total separately (e.g. read the cache metadata before the early return), fetch, compare against it, and only then decide whether to keep the old cache.
- Confidence: confirmed.

### [P2] Cache-integrity HMAC is disabled by default and fails open on an empty signature file

- Location: `data-sync/sanctions-sync.js:21, 283-289, 1206-1219`
- Code:
```js
// sanctions-sync.js:283-289
function verifyHmac(data, signature) {
  if (!CACHE_HMAC_KEY || !signature) return true; // no verification if key not set
  return crypto.timingSafeEqual(
    Buffer.from(computeHmac(data)),
    Buffer.from(signature)
  );
}
```
- Root cause: `CACHE_HMAC_KEY` defaults to `''` (`:21`) → `verifyHmac` always returns `true` and the "tampering detected" branch in `readCache` (`:1211-1213`) is dead code. Even with a key configured, an *empty* `.sig` file yields `signature === ''` → `!signature` → verification passes silently; the `catch` at `:1214-1218` only covers a read error, not an empty file. The comparison also encodes the hex digests as ASCII instead of 32 raw bytes, so a length mismatch throws out of `timingSafeEqual` rather than being handled.
- Impact: the "[Audit Fix #13] HMAC integrity verification" control is inert in the default configuration: a locally modified cache file is accepted and merged into `sanctions-cache.json`, and the merged output is likewise unsigned unless a key is explicitly exported.
- Fix: make the key mandatory outside development (fail closed when it is missing), require a non-empty signature when a key is configured (`if (CACHE_HMAC_KEY && !signature) return false;`), and compare `Buffer.from(hex, 'hex')` digests with an explicit length check.
- Confidence: confirmed.

### [P2] `npm run sanctions` is a silent no-op that exits 0

- Location: `data-sync/package.json:8`; `data-sync/sanctions-sync.js:1421-1443`
- Code:
```json
// package.json:8
    "sanctions": "node sanctions-sync.js",
```
```js
// sanctions-sync.js:1421-1427 (end of file)
module.exports = {
  CONFIG,
  OFACAdapter,
  UNAdapter,
  HMTAdapter,
  EUAdapter,
  SanctionsDataManager,
```
- Root cause: `sanctions-sync.js` only declares classes/adapters and exports them; there is no `require.main === module` entry point (grep for `require.main` / `process.argv` in the file → no matches), so `node sanctions-sync.js` performs no work.
- Impact: the documented sanctions-refresh command reports success without refreshing anything, and `SanctionsDataManager.syncAll()` (`:1295`) / `syncSource()` (`:1262`) are never invoked from the CLI.
- Fix: add an entry point that runs `await new SanctionsDataManager().syncAll()` and exits non-zero on failure.
- Confidence: confirmed.

### [P2] `checkStatus.js` reports success (exit 0) when the status check itself fails

- Location: `data-sync/scripts/checkStatus.js:45-53`
- Code:
```js
// checkStatus.js:45-53
  } catch (error) {
    console.error('检查失败:', error.message);
  } finally {
    await db.disconnect();
  }
```
- Root cause: the catch swallows the error and `main()` resolves normally → the process exits 0.
- Impact: any automation wrapping `checkStatus.js` (cron, monitoring, a CI gate) treats a failed status check as a pass — the opposite of the intent of a status gate.
- Fix: set `process.exitCode = 1` in the catch, or rethrow so `main()` fails loudly.
- Confidence: confirmed.

### [P2] `batch-verify.js` cannot run and would validate a different tree than the one published on-chain

- Location: `data-sync/scripts/batch-verify.js:1-8, 28-31`
- Code:
```js
// batch-verify.js:1-8
const { StandardMerkleTree } = require('@openzeppelin/merkle-tree');
...
const treePath = path.join(baseDir, 'data-sync', 'cache', 'merkle-tree-v91.json');
const dataPath = path.join(baseDir, 'data-sync', 'cache', 'address-labels-v91.json');

const tree = StandardMerkleTree.load(
  JSON.parse(fs.readFileSync(treePath, 'utf8'))
);
```
- Root cause: `@openzeppelin/merkle-tree` is not a dependency (`data-sync/package.json:19-30`) and is not installed → `MODULE_NOT_FOUND` at require time; both cache files are absent (the pipeline writes `cache/merkle-tree.json` and `cache/risk-database.json` — `daily-sync.js:798, 1008`); and `StandardMerkleTree`'s leaf encoding is precisely the format `daily-sync.js:1` and `merkleBuilder.js` abandoned as incompatible with the contract's typed double-hash leaf (`MerkleRiskRegistry.sol:108-116`).
- Impact: the only batch-proof verification utility in the repo is unusable; patched naively it would prove a tree that is not the one published on-chain — a false assurance of Merkle correctness.
- Fix: reimplement it on `src/merkleBuilder.js` (`buildMerkleTree` + `getProof`) against `cache/merkle-tree.json`, and cross-check the result against the contract's `verifyAddress`.
- Confidence: confirmed.

### [P2] The scheduler retries faster than the contract's oracle interval allows, and its schedule basis differs from CI's

- Location: `data-sync/scripts/daily-sync-scheduler.js:12-16, 46`; `data-sync/src/dailySchedule.js:6-11`; `apps/contracts/contracts/MerkleRiskRegistry.sol:166, 184-187`; `.github/workflows/daily-sanctions-sync.yml:9-10`
- Code:
```js
// daily-sync-scheduler.js:12-16
const hour = Number(process.env.DAILY_SYNC_HOUR || 3);
const minute = Number(process.env.DAILY_SYNC_MINUTE || 37);
const timeoutMs = Number(process.env.DAILY_SYNC_TIMEOUT_MS || 30 * 60 * 1000);
const retryDelayMs = Number(process.env.DAILY_SYNC_RETRY_DELAY_MS || 15 * 60 * 1000);
const maxAttempts = Number(process.env.DAILY_SYNC_MAX_ATTEMPTS || 3);
```
```js
// daily-sync-scheduler.js:46
      timezone: process.env.TZ || 'Asia/Shanghai',
```
- Root cause: the contract enforces `MIN_ORACLE_UPDATE_INTERVAL = 1 hours` between oracle root updates (`MerkleRiskRegistry.sol:166, 184-187`), but the scheduler's retry delay is 15 minutes — so a retry that follows a root-push conflict is guaranteed to fail again for up to 45 minutes, and `resolveSchedule` allows only 3 attempts inside the same window. Separately, the scheduler fires at 03:37 **local** time (`dailySchedule.js:6-11` uses `setHours`) while CI fires at 03:47 **UTC** (workflow `:9-10`) — on a UTC host the two runs are 10 minutes apart, i.e. inside the oracle interval. The recorded timezone label is a hardcoded `'Asia/Shanghai'` whenever `TZ` is unset, which is the normal case on Windows.
- Impact: a failed root publication is retried on a cadence that cannot succeed, and the day's root can be lost after three attempts; on a UTC host the local scheduler and the CI job can both push within the oracle window, so the second run fails the oracle check and exits 1. The state file's `timezone` field misstates the actual schedule basis.
- Fix: derive the retry delay from the on-chain `lastOracleRootUpdate()` (or set it above the oracle interval with margin), schedule in a single documented timezone (UTC) for both the scheduler and CI, and record `Intl.DateTimeFormat().resolvedOptions().timeZone` instead of a constant.
- Confidence: confirmed.

### [P2] Whole-file materialisation in the XML/CSV parsers is the main memory risk of the job

- Location: `data-sync/scripts/daily-sync.js:34, 440, 529`
- Code:
```js
// daily-sync.js:34
  const chunks = xml.split(/<Feature\s/i);
```
- Root cause: `split` materialises an array of every Feature block of a ~200 MB XML (size per the code's own comment at `:24`) while the original string remains alive; the CSV/JSON paths materialise a match array of every occurrence (`text.match(/0x[a-fA-F0-9]{40}/g)` over 68 MB at `:440`; `response.data.match(...)` at `:529`).
- Impact: resident memory grows to several times the source size on the runner — the dominant OOM risk of the daily job, and a hard failure on a small CI runner rather than a graceful degradation.
- Fix: scan with `indexOf`/`RegExp.exec` in a loop instead of `split`, and push matches straight into the accumulating `Set`.
- Confidence: confirmed (code), impact estimated from the sizes stated in the file.

### [P3] Scheduler logs grow without bound and are never rotated

- Location: `data-sync/scripts/daily-sync-scheduler.js:56-60, 75-82`
- Code:
```js
// daily-sync-scheduler.js:56-60
function log(message) {
  const line = `${new Date().toISOString()} ${message}\n`;
  fs.appendFileSync(logFile, line);
  process.stdout.write(line);
}
```
- Root cause: `logFile` and `liveLogFile` (`:75`) are append-only with no rotation or cap, although the project already depends on `winston-daily-rotate-file` (`package.json:29`) and the synced job's stdout is verbose.
- Impact: unbounded disk growth on the long-lived scheduler host; a full disk makes the state write (`:52`) fail, which is not alerted.
- Fix: rotate/truncate `logFile` by day or size and cap `liveLogFile` per run.
- Confidence: confirmed.

### [P3] The Chainalysis and local-cache paths have no health bit, so their degradation never triggers an alert

- Location: `data-sync/scripts/daily-sync.js:1158-1163, 1195-1197, 695-713`
- Code:
```js
// daily-sync.js:1158-1163
      sourceHealth: {
        ofac: this.primarySourceOk,
        hmt: this.hmtSourceOk,
        openSanctions: this.openSanctionsOk,
        scamSniffer: this.scamSnifferOk,
      },
```
- Root cause: `loadChainalysisCache()` (`:695-713`) returns `[]` silently when the cache is missing or unparsable, and there is no `chainalysisOk` (nor `localCacheOk`) flag in `sourceHealth`, so the alert at `:1195-1197` can never mention them.
- Impact: a missing or expired Chainalysis cache silently reduces screening coverage; the only trace is `summary.stats.chainalysis === 0` in the log artifact.
- Fix: add `chainalysis` (and a `localCache` bit) to `sourceHealth` so the existing alert path covers them.
- Confidence: confirmed.

## Cross-module notes

1. **`daily-sync.js:155` `require('../../packages/shared/dist/index.js')` is correct — the suspected "shared module path" defect does not exist.** From `data-sync/scripts/`, `../../` resolves to the repository root, and `packages/shared/dist/index.js` exists and re-exports `./kms` (`dist/index.js:26`). `createSigner` accepts `providerInstance` (`KmsSigner.ts:59`) and `daily-sync.js:156` passes exactly that. The KMS branch of the pipeline is wired correctly.
2. **The KMS flat-signature encoding is fixed.** `KmsSigner.ts:247-266` emits a one-byte parity (27/28), producing a 65-byte flat signature that ethers' `Signature.from` can parse (`signature.js:76-81` accepts only v ∈ {27,28}); the older EIP-155 8-hex-digit `v` would have made every production KMS transaction fail. No finding.
3. **Audit claim H-16 (nonce-manager self-deadlock) is genuinely fixed**: `nonceManager.js:41-49` calls `initialize()` before `_acquireLock()`, and `initialize()` itself takes the lock (`:23`). All callers use existing methods — `chainSyncer.js:401, 477, 526, 539, 544` (`initialize`, `getNextNonce`, `markSubmitted`, `syncFromChain`, `markCompleted`) and `scheduler.js:450` (`syncFromChain`) — so there is no method-name mismatch. (An earlier hypothesis that `chainSyncer`/`scheduler` call `getNonce`/`confirmNonce`/`syncNonce` was **not** reproducible against the current code.)
4. **Audit claim M-20 (daily-sync ABI + KMS + fail-closed) is substantially real.** `updateMerkleRootFromOracle(bytes32)` matches `MerkleRiskRegistry.sol:177`; the post-write root re-read is present (`daily-sync.js:864-877`); and the fail-closed guard at `:159-161` always triggers when no signer exists, because `merkleRegistryAddress` has a hardcoded default (`:75`). The residual problems in that area are findings 5, 8, 9 (the separate `update-merkle-root.js` still uses the obsolete ADMIN/`owner()` API) and finding 12 (the delist path's rate-limit behaviour).
5. `data-sync/src/chainProfileSync.js:293-297` — the "nonce resync" performed after a nonce-class error only logs `wallet.getNonce('pending')`; it resets no state (ethers re-fetches the nonce on the next send), so the recovery is effectively a no-op.
6. `data-publisher/src/fatf-publisher.ts` writes OFAC-SDN addresses to registry `0x7a41abE5B170085fDe9d4e0a3BaD47A70bAC52bc`, while `daily-sync` manages `0x953f985f38f94d6159c0600d1f15D543895cE896`. `syncDelisted` diffs only `RISK_REGISTRY_ADDRESS`'s sanctioned set (`daily-sync.js:949`), so a delisting never reaches the publisher's registry — the two registries can disagree about the same address.
7. `backend/app/services/risk_engine_service.py:114, 141` matches tags by **exact equality** against `("OFAC", "sanctioned", "sdn", "STATIC_SNAPSHOT")`; those markers are the *source-label* vocabulary produced by `daily-sync` (`source: 'OFAC_SDN_ADVANCED'` at `:114`, `'STATIC_SNAPSHOT'` at `:114`), while the canonical tags written to the backend come from `riskGrading.tagsForEntry`. The two vocabularies are coupled by convention only. `push-to-backend-db.js:62-64` additionally falls back to `['OFAC']` when both `sources` and `source` are missing, which would mislabel a non-OFAC entry as OFAC — a file outside this audit's scope, flagged here as cross-module risk.
8. `RiskRegistry.sol:111-112` (`BatchUpdateSkipped`, `BatchUpdateCompleted`) and `getRiskProfile`'s 5-value return (`:690`) match the ABIs used by `daily-sync.js:92-104` and `chainProfileSync.js` — no ABI drift found in the in-scope pipeline. The only ABI drift is in `update-merkle-root.js` (finding 5).

## Not covered

- `apps/web` and `packages/ui` — excluded by instruction; not inspected.
- Kubernetes manifests and the H-12 "plaintext key" claim (`FULL_CODE_AUDIT_2026-12-06.md:31`) — outside the nine in-scope files, not inspected.
- Runtime behaviour: no script, test, build or install was executed (read-only mandate), so every conclusion is from static analysis. Specifically **not** verified by execution: (a) whether the current upstream OFAC/OpenSanctions/ScamSniffer payloads contain 40-hex tokens that the boundary-less regex would truncate (finding "address extraction"); (b) live gas/nonce behaviour of the KMS signer against a real AWS KMS key; (c) the on-chain role membership of the CI operator key, and the current value of the on-chain Merkle root.
- `data-publisher`, `backend` (Python), `packages/shared` and `data-sync/src/**` were read only as supporting evidence for in-scope findings; their own defects are not audited here beyond the notes above.
- The two root-level audit reports were treated as unverified claims; I adjudicated only the three claims that touch in-scope code (M-20, H-16, the shared-module path) and did not re-audit the remainder of their scope.
- No credentials, secret values or `.env` contents were read; no network calls were made.

**VERDICT: FAIL** — 7 P1 findings (dry-run always exits 1; dry-run mutates live state; the chain-write lock is silently disabled in CI; an unbounded-stale fallback list is published on-chain; `update-merkle-root.js` uses a non-existent method/role; `switch-db.js` writes an invalid Prisma provider; `syncToChain.js` is non-functional in the deployed environment) plus 12 P2 and 2 P3 findings. No P0 was confirmed. The three audited "claimed fixed" items are genuinely fixed in `daily-sync.js` (M-20 ABI/KMS/fail-closed, H-16 nonce deadlock, shared-module path), but the surrounding operator tooling and the dry-run/CI/lock behaviour remain unsafe.