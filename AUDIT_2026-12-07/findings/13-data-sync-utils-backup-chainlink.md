# 审查单元 13：data-sync 工具层、备份与 Chainlink 自动化

I have completed the audit. Writing the report.

## Files read

Read **in full, line by line** (scope):

| File | Lines read |
|---|---|
| `data-sync/src/utils/config.js` | 332 / 332 |
| `data-sync/src/utils/errors.js` | 362 / 362 |
| `data-sync/src/utils/healthCheck.js` | 363 / 363 |
| `data-sync/src/utils/logger.js` | 345 / 345 |
| `data-sync/src/utils/lock.js` | 128 / 128 |
| `data-sync/src/utils/nonceManager.js` | 141 / 141 |
| `data-sync/src/utils/gracefulShutdown.js` | 85 / 85 |
| `data-sync/src/backup.js` | 628 / 628 |
| `data-sync/chainlink-automation.js` | 558 / 558 |

Note: the briefed line counts (295/303/306/294/111/119/65/511/493) are stale — every file is larger, i.e. the scope grew after the 2026-12-06 reports.

Read **partially, only to trace call paths / verify claims** (not audited line-by-line): `data-sync/src/index.js` (208, full), `data-sync/src/chainSyncer.js` (1-30, 448-558), `data-sync/src/scheduler.js` (355-466), `data-sync/prisma/schema.prisma` (model blocks), `data-sync/src/merkleBuilder.js` (tier mapping), `data-sync/test/{loop-lock,nonce-manager,chainlink-loop}.test.js` (full), `apps/contracts/contracts/RiskRegistry.sol` (enum only), plus repo-wide greps for importers/callers.

## Findings

### [P0] NonceManager API was renamed but both production callers were not updated — the Merkle root is never published on-chain
- Location: `data-sync/src/utils/nonceManager.js:8-14, 41, 93` (missing methods) vs `data-sync/src/chainSyncer.js:460, 516` and `data-sync/src/scheduler.js:448`
- Code:
```js
// data-sync/src/utils/nonceManager.js:8-16
class NonceManager {
  constructor(provider, walletAddress) {
    this.provider = provider;
    this.walletAddress = walletAddress;
    this._nonce = null;
    this._pending = new Map(); // txHash -> nonce
    this._lock = Promise.resolve();
    this._initialized = false;
  }
```
```js
// data-sync/src/chainSyncer.js:460  (imports NonceManager from './utils/nonceManager', line 15)
  const nonce = await nonceManager.getNonce();      // <-- method does not exist
...
// data-sync/src/chainSyncer.js:516
  nonceManager.confirmNonce(nonce);                 // <-- method does not exist

// data-sync/src/scheduler.js:448
        nm.syncNonce().catch((e) => secureLog.warn('[NonceManager] 同步失败:', e.message)); // <-- no such method
```
- Root cause: the class exposes `getNextNonce()` (line 41), `markSubmitted()` (76), `markCompleted()` (83), `syncFromChain()` (93). There is no `getNonce`, `confirmNonce` or `syncNonce` anywhere in the file (grep of the file for `getNonce|confirmNonce|syncNonce` returns only `getNextNonce`/`markSubmitted`/`markCompleted`; no other class in `data-sync/` defines them; the `.audit-backup-20261207` snapshot has the same gap, so this is a long-standing mismatch, not a fresh regression).
- Impact: `syncMerkleRootToChain()` throws `TypeError: nonceManager.getNonce is not a function` **after** the DB write of the risk set (`data-sync/src/scheduler.js:526`) and **before** the Merkle root broadcast (`data-sync/src/scheduler.js:526`). The cycle is caught at `data-sync/src/scheduler.js:526` → every sync ends as `SYNC_FAILED` with an alert, and the on-chain Merkle root is never updated. The 60-second nonce timer (`data-sync/src/scheduler.js:526-530`) throws the same TypeError every minute, logged as a warning only. The new regression test `data-sync/test/nonce-manager.test.js` exercises only the new API, so it passes while the production path is broken — this is exactly the class of defect the claimed "nonce manager initializes outside the lock" fix (FULL_CODE_AUDIT_2026-12-06.md H-16) did not cover.
- Fix: reconcile the two sides. Either add compatibility shims in `nonceManager.js` —
```js
  async getNonce() { return this.getNextNonce(); }
  confirmNonce(/* nonce */) { /* nonce consumed; nothing to release (EIP-1559) */ }
  async syncNonce() { return this.syncFromChain(); }
```
— or update `chainSyncer.js:460/516` and `data-sync/src/scheduler.js:448` to the real API (`getNextNonce()` + `markSubmitted(txHash, nonce)` / `markCompleted(txHash)` on receipt, `syncFromChain()` for the timer). The second option is preferred because the shim would hide future drift; either way add a test that drives `syncMerkleRootToChain()` with a stubbed NonceManager so the contract between the two modules is covered.
- Confidence: confirmed

### [P1] Logger's "exact secret pattern" redacts every Ethereum address, Merkle root and Chainlink requestId
- Location: `data-sync/src/utils/logger.js:63` (pattern) and `85-96` (application)
- Code:
```js
// data-sync/src/utils/logger.js:58-70
const SECRET_PATTERNS = [
  { name: 'ETH_PRIVATE_KEY', re: /^0x[a-fA-F0-9]{64}$/ },
  { name: 'JWT', re: /^eyJ[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+$/ },
  { name: 'AWS_ACCESS_KEY', re: /^AKIA[0-9A-Z]{16}$/ },
  { name: 'AWS_SECRET', re: /^[A-Za-z0-9/+=]{40}$/ },          // <-- 40-char run of [A-Za-z0-9/+=]
  ...
];

// data-sync/src/utils/logger.js:85-96
function scanSecretInText(str) {
  let result = str;
  for (const { name, re } of SECRET_PATTERNS) {
    const exact = scanSecretExact(result);
    if (exact) return exact;
    const globalRe = new RegExp(re.source, 'g');   // global, unanchored
    result = result.replace(globalRe, `[${name}_REDACTED]`);
  }
  return result;
}
```
- Root cause: the global, unanchored form of the `AWS_SECRET` pattern matches **any run of ≥40 characters from `[A-Za-z0-9/+=]`**. An Ethereum address is `0x` + 40 hex = 42 such characters; a Merkle root / Chainlink requestId is `0x` + 64 hex = 66; a git SHA-1 is 40. All are replaced with `[AWS_SECRET_REDACTED]`. The file header comment claims the change avoided "误杀 UUID/Base58/Merkle Root", but this rule does exactly that.
- Impact: every log line and every metadata string containing an address, a Merkle root (`chainSyncer.js:520`, `auditLogger.log('MERKLE_ROOT_UPDATED', { merkleRoot, ... })`) or a Chainlink requestId is silently rewritten. The audit trail for a sanctions system records *that* an update happened but not *which* address/root, and the hash chain (`logger.js:165-174`) locks in the corrupted content, so the corruption is not detectable after the fact.
- Fix: replace the bare40-char heuristic with a context-bound rule and explicitly exclude hex/address-shaped tokens, e.g. drop `AWS_SECRET` from `SECRET_PATTERNS` and instead redact only when a labelled prefix is present: `/((?:aws_)?secret(?:_key)?\s*[=:]\s*)[A-Za-z0-9/+=]{40}/gi`. At minimum add a negative lookahead so pure-hex/0x-prefixed strings are not matched: `^(?![0-9a-fA-F]{40}$)(?![0-9a-fA-F]{64}$)[A-Za-z0-9/+=]{40}$`, and keep the global substitution limited to `\b`-bounded tokens that are not preceded by `0x`.
- Confidence: confirmed

### [P1] Chainlink `startCron` double-start guard is bypassed by any concurrent call — two intervals, two independent overlap guards
- Location: `data-sync/chainlink-automation.js:528-546`
- Code:
```js
  async startCron(intervalMs = 3600 * 1000) {
    if (!Number.isFinite(intervalMs) || intervalMs <= 0) throw new Error('intervalMs must be positive');
    if (this.cronTimer) return this.cronTimer;          // <-- guard    console.log(`🚀 Starting Chainlink automation with interval ${intervalMs}ms`);
    let ticking = false;                                 // <-- per-closure overlap flag
    const tick = async () => {
      if (ticking) return;
      ticking = true;
      try { await this.requestSanctionsUpdate(); }
      catch (err) { console.error(`Cron tick failed: ${err.message}`); }
      finally { ticking = false; }
    };
    await tick();                                        // <-- await BEFORE the timer exists
    this.cronTimer = setInterval(tick, intervalMs);
    return this.cronTimer;
  }
```
- Root cause: `this.cronTimer` is only assigned **after** `await tick()`. Two callers that overlap in time (startup double-invoke, or `startCron()` called while the first tick is awaiting an on-chain tx) both pass the `if (this.cronTimer)` guard and both create a `setInterval`. Because each call closes over its **own** `ticking` variable, the anti-overlap flag also fails to deduplicate them.
- Impact: LOOP_AUDIT_REPORT_2026-12-06.md R2-08 claims "启动去重、tick 防重叠" as fixed; only the sequential case is fixed (`data-sync/test/chainlink-loop.test.js` awaits the first `startCron` before calling it again). In the concurrent case the automation sends **two** on-chain `requestRiskUpdate` transactions per interval, each costing gas, and ticks from the two timers can overlap. `stopCron()` (`chainlink-automation.js:549-552`) only clears `this.cronTimer`, so the second interval **leaks and keeps running forever** after a stop.
- Fix: make the guard synchronous and share the overlap flag across calls:
```js
  async startCron(intervalMs = 3600 * 1000) {
    if (!Number.isFinite(intervalMs) || intervalMs <= 0) throw new Error('intervalMs must be positive');
    if (this.cronTimer) return this.cronTimer;
    this._ticking = false;                       // instance-level, not closure-level
    this.cronTimer = setInterval(() => { void this._tick(); }, intervalMs);
    await this._tick();                          // first tick after the timer exists
    return this.cronTimer;
  }
  async _tick() {
    if (this._ticking) return;
    this._ticking = true;
    try { await this.requestSanctionsUpdate(); }
    catch (err) { console.error(`Cron tick failed: ${err.message}`); }
    finally { this._ticking = false; }
  }
```
  Add a test that calls `startCron()` twice without awaiting the first (e.g. `await Promise.all([automation.startCron(20), automation.startCron(20)])`) and asserts a single interval and one tx per tick.
- Confidence: confirmed

### [P1] Backup `isRunning` latch is never released when `ensureBackupDir()` throws — every later backup fails forever
- Location: `data-sync/src/backup.js:208-223` (latch set outside the `try`), `358-375` (`finally` only covers the inner `try`)
- Code:
```js
// data-sync/src/backup.js:208-223
  async createBackup(backupType = 'FULL') {
    if (this.isRunning) {
      throw new Error('已有备份任务在运行');
    }
    const VALID_TYPES = new Set(['FULL', 'INCREMENTAL']);
    if (!VALID_TYPES.has(backupType)) { throw new Error(...); }

    this.isRunning = true;          // <-- set OUTSIDE the try/finally

    const startTime = Date.now();
    await this.ensureBackupDir();   // <-- if this throws, isRunning stays true forever
```
- Root cause: the `try { ... } catch { ... } finally { this.isRunning = false; }` block starts at `backup.js:239`. `this.isRunning = true` (220) and `await this.ensureBackupDir()` (223) are executed before it, so any failure in `ensureBackupDir()` (EACCES/EROFS/read-only volume, invalid path, disk error) leaves the latch set.
- Impact: all subsequent `createBackup()` calls throw `已有备份任务在运行` — permanently. The cron wrapper swallows this into a console line (`backup.js:64-77`: `console.error('[Backup] 定时备份失败:', err.message)`), so nightly backups silently stop forever after one transient mkdir failure, with no alert and no DB record. Retention cleanup (`cleanupOldBackups`) also stops, so stale backups accumulate.
- Fix: move the latch inside the guarded region:
```js
    const startTime = Date.now();
    this.isRunning = true;
    try {
      await this.ensureBackupDir();
      ... // rest of the method, with the existing catch/finally
    } finally {
      this.isRunning = false;
    }
```
  (equivalently: wrap 220-234 in the same try, or reset `this.isRunning = false` inside `ensureBackupDir`'s catch).
- Confidence: confirmed

### [P1] `syncFromChain` only ever moves the nonce forward — a dropped transaction permanently wedges the writer
- Location: `data-sync/src/utils/nonceManager.js:93-107`
- Code:
```js
  async syncFromChain() {
    const release = await this._acquireLock();
    try {
      const chainNonce = await this.provider.getTransactionCount(this.walletAddress, 'pending');
      // 如果链上 nonce 大于本地，说明有外部交易，需要同步
      if (chainNonce > this._nonce) {
        this._nonce = chainNonce;
      }
      return this._nonce;
    } finally {
      release();
    }
  }
```
- Root cause: the reconciliation is strictly one-directional. There is no handling for `chainNonce < this._nonce` (a tx that was dropped, replaced too late, or mined by another process with a lower nonce), and `markCompleted()` (`nonceManager.js:153-160`) deliberately never rolls a nonce back ("EIP-规则：nonce 只能递增").
- Impact: after any dropped/replaced transaction the local `_nonce` stays permanently ahead of the chain's pending nonce. Every subsequent transaction is signed with a future nonce, stays queued in the mempool, and never confirms — the on-chain publication path stalls silently (only a `Transaction confirmation timeout after 5 minutes` error appears, `chainSyncer.js:504-509`). The 60-second "re-sync" timer in `scheduler.js:446-450` cannot recover it by construction.
- Fix: reconcile downwards when the gap is not backed by a tracked pending transaction:
```js
      const pendingNonces = new Set([...this._pending.values()].map(p => p.nonce));
      if (chainNonce > this._nonce) {
        this._nonce = chainNonce;
      } else if (chainNonce < this._nonce) {
        const gap = this._nonce - chainNonce;
        const lost = Array.from({length: gap}, (_, i) => chainNonce + i)
          .filter(n => !pendingNonces.has(n));
        if (lost.length) {
          this._nonce = chainNonce + (gap - lost.length); // rewind only over confirmed-lost nonces
          for (const [hash, info] of this._pending) {
            if (lost.includes(info.nonce)) this._pending.delete(hash);
          }
        }
      }
```
  and add a test for "chain nonce lower than local, no pending tx → local rewinds".
- Confidence: confirmed

### [P2] Backup file is written in place — a failed backup leaves a truncated file that is listed as a normal backup
- Location: `data-sync/src/backup.js:225-227, 314-318, 358-375` and `585-604` (`listBackups`)
- Code:
```js
// data-sync/src/backup.js:225-227
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const filename = `backup_${backupType.toLowerCase()}_${timestamp}.json`;
    const filepath = path.join(this.backupDir, filename);
...
// data-sync/src/backup.js:314-318
      await Promise.race([writePromise, errorPromise]);
      // 计算校验和
      const checksum = await this.calculateChecksum(filepath);
```
- Root cause: the stream writes directly to the final `backup_*.json` name; there is no temp-file + atomic `rename`, and the `catch` block (`358-372`) never unlinks the partial file. `listBackups()` selects files purely by name pattern (`backup_` prefix, `.json` suffix), so a truncated file is indistinguishable from a good one.
- Impact: after a crash, an ENOSPC, or a stream error mid-write, a truncated JSON file remains in the backup directory. `listBackups()` returns it as a normal backup and it is the newest by mtime, so any restore that picks "the latest backup" restores truncated data — and the checksum stored in the DB (`backup.js:653-666`) is the checksum **of the truncated file**, so verification "passes". The backup is silently wrong.
- Fix: write to a temp file and publish atomically, then delete the temp file on failure:
```js
    const tmpPath = `${filepath}.tmp`;
    const { safeWrite, finishStream } = this._createSafeStreamWriter(tmpPath);
    try {
      ... write ...
      await finishStream();
      const checksum = await this.calculateChecksum(tmpPath);
      await fs.rename(tmpPath, filepath);   // atomic on the same filesystem
      await this.prisma.backupRecord.update({ ... status: 'SUCCESS', checksum ... });
    } catch (err) {
      await fs.unlink(tmpPath).catch(() => {});   // never leave a partial *.json
      ...
    }
```
  and have `listBackups()` only return files that have a `backupRecord` with `status === 'SUCCESS'`.
- Confidence: confirmed

### [P2] "Streaming" backup retains every row in memory and paginates without a stable ORDER BY — incomplete backups and OOM
- Location: `data-sync/src/backup.js:384-413` (`streamRiskAddresses`), `428-455` (`streamSyncHistories`), `472-499` (`streamDataSourceConfigs`)
- Code:
```js
// data-sync/src/backup.js:393-411
    while (hasMore) {
      const batch = await this.prisma.riskAddress.findMany({
        skip,
        take: batchSize,
      });
      ...
      for (const addr of batch) {
        ...
        await safeWrite('    ' + JSON.stringify(addr));
        allAddresses.push(addr);      // <-- every record is kept in RAM
        isFirst = false;
      }
      skip += batchSize;
```
- Root cause: two defects. (1) `allAddresses`/`allHistories`/`allConfigs` accumulate every row, so the "流式写入防止内存溢出" claim in the class docstring does not hold — memory still grows linearly with the table, and `allAddresses.length` is later used for the `stats` block (`backup.js:302-306`). (2) `findMany({ skip, take })` has **no `orderBy`** for `riskAddress` and `dataSourceConfig`; with concurrent writes the row order is not stable between pages, so rows can be skipped or duplicated across pages (and `skip`/`take` is O(n²) in the DB).
- Impact: on a large table the backup process OOMs (contradicting the documented streaming guarantee), and even when it completes, the resulting file can be missing rows or contain duplicates while the DB record says `status: 'SUCCESS'` with a matching checksum — a silently incomplete compliance backup.
- Fix: keep only counters (not the rows) and use a deterministic keyset pagination:
```js
      const batch = await this.prisma.riskAddress.findMany({
        where: { id: { gt: lastId } },
        orderBy: { id: 'asc' },
        take: batchSize,
      });
      if (!batch.length) { hasMore = false; break; }
      lastId = batch[batch.length - 1].id;
      for (const addr of batch) { await safeWrite(...); total += 1; }   // count only
```
- Confidence: confirmed

### [P2] `calculateChecksum` reads the entire backup into memory — OOM on large backups
- Location: `data-sync/src/backup.js:103-108`
- Code:
```js
  async calculateChecksum(filepath) {
    const hash = crypto.createHash(this.checksumAlgorithm);
    const data = await fs.readFile(filepath);
    hash.update(data);
    return hash.digest('hex');
  }
```
- Root cause: the whole file is materialised in a Buffer before hashing, even though the class is explicitly designed around streaming ("流式写入防止内存溢出").
- Impact: a multi-hundred-MB backup makes the process allocate the file size in memory; combined with the retained row arrays above this is an easy OOM kill on the backup schedule (the container will be OOM-killed mid-backup, producing exactly the truncated-file state described above).
- Fix: hash by streaming:
```js
  async calculateChecksum(filepath) {
    const hash = crypto.createHash(this.checksumAlgorithm);
    await new Promise((resolve, reject) => {
      const s = fs.createReadStream(filepath);
      s.on('data', c => hash.update(c));
      s.on('end', resolve);
      s.on('error', reject);
    });
    return hash.digest('hex');
  }
```
- Confidence: confirmed

### [P2] Backup files and the backup directory are created world-readable
- Location: `data-sync/src/backup.js:91-99` (mkdir) and `127-133` (stream creation)
- Code:
```js
// data-sync/src/backup.js:91-99
  async ensureBackupDir() {
    try {
      await fs.mkdir(this.backupDir, { recursive: true });
    } catch (err) { ... }
  }
```
```js
// data-sync/src/backup.js:127-133
  _createSafeStreamWriter(filepath) {
    const writeStream = createWriteStream(filepath);
```
- Root cause: neither `fs.mkdir` nor `createWriteStream` passes a `mode`, so the directory is created `0755` and the file `0644` (POSIX default). The sibling module in the same service does it correctly (`chainlink-automation.js:472` uses `{ mode: 0o600 }`), so the two are inconsistent.
- Impact: on a multi-user host or a shared volume, any local account can read the full risk-address database and the (redacted) source configuration. Combined with `RiskAddress.metadata` — raw per-source payloads written without redaction (`backup.js:408`) — this widens exposure.
- Fix: `await fs.mkdir(this.backupDir, { recursive: true, mode: 0o700 })` and `createWriteStream(filepath, { mode: 0o600 })`, plus an explicit `chmod` for pre-existing files.
- Confidence: confirmed

### [P2] Advertised S3/remote backup targets and compression are never implemented — off-site backup silently does nothing
- Location: `data-sync/src/backup.js:32-35` (options) and `239-300` (only a local file is ever written)
- Code:
```js
// data-sync/src/backup.js:32-35
    this.backupTargets = options.backupTargets || ['local']; // local, s3, remote
    this.compressionEnabled = options.compressionEnabled !== false;
    this.checksumAlgorithm = options.checksumAlgorithm || 'sha256';
    this.maxMemoryRows = options.maxMemoryRows || 10000; // 流式处理阈值
```
- Root cause: `backupTargets`, `compressionEnabled` and `maxMemoryRows` are assigned and never read anywhere in the file; the class docstring advertises "支持多种备份目标（本地、S3、远程）" and "增量备份支持".
- Impact: an operator who configures `backupTargets: ['s3']` gets a success log (`[Backup] 备份创建成功`, `backup.js:345`) and a `SUCCESS` DB row while nothing leaves the local disk. Combined with the retention cleanup that only prunes the local directory, there is no off-host copy — the backup strategy gives a false sense of redundancy.
- Fix: either implement the targets (and fail the backup when a configured target fails) or remove the unused options and reject non-`local` values at construction time so misconfiguration cannot pass silently.
- Confidence: confirmed

### [P2] Database health probe has no timeout — `/health` and `/ready` can hang forever
- Location: `data-sync/src/utils/healthCheck.js:177-186` (DB check) vs `187-196` (RPC check, which does have one)
- Code:
```js
// data-sync/src/utils/healthCheck.js:177-196
    // 数据库检查
    if (this.prisma) {
      try {
        await this.prisma.$queryRaw`SELECT 1`;      // <-- no timeout
        checks.database = true;
      } catch (e) {
        logger.warn('数据库健康检查失败', { error: e.message });
      }
    }

    // 区块链检查（带 10 秒超时，防止 K8s liveness probe 挂起）
    if (this.provider) {
      try {
        await Promise.race([
          this.provider.getBlockNumber(),
          new Promise((_, reject) =>
            setTimeout(() => reject(new Error('RPC timeout')), 10000)
          ),
        ]);
```
- Root cause: the comment shows the timeout was added to the RPC probe only. A saturated Prisma connection pool, a blackholed DB endpoint or a `SELECT 1` blocked behind a long transaction leaves the request pending indefinitely.
- Impact: the K8s liveness probe never returns (the probe times out externally and the container is killed and restarted in a loop, which looks like a crash loop rather than a DB problem), and every open HTTP connection to `/health` is held forever. Note the "healthy" semantics themselves are correct — a failing DB does flip `checks.database` to false — so this is a hang, not a false-healthy.
- Fix: apply the same bounded race to the DB probe and clear the timer:
```js
      const timeout = new Promise((_, reject) => { t = setTimeout(() => reject(new Error('DB timeout')), 10000); });
      try { await Promise.race([this.prisma.$queryRaw`SELECT 1`, timeout]); checks.database = true; }
      catch (e) { logger.warn('数据库健康检查失败', { error: e.message }); }
      finally { clearTimeout(t); }
```
  (also `clearTimeout` the RPC timer for the same reason — it is currently left pending for 10 s after every probe).
- Confidence: confirmed

### [P2] `HealthCheckServer.stop()` waits for keep-alive connections — graceful shutdown hangs and exits with code 1
- Location: `data-sync/src/utils/healthCheck.js:86-94`
- Code:
```js
  stop() {
    return new Promise((resolve) => {
      if (this.server) {
        this.server.close(resolve);
      } else {
        resolve();
      }
    });
  }
```
- Root cause: `server.close()` stops accepting new connections but resolves only when **all** existing connections are idle; HTTP/1.1 keep-alive sockets held open by the kubelet probe or by a monitoring scraper keep the callback pending.
- Impact: in the live shutdown path (`data-sync/src/index.js:137` `await healthCheckServer.stop()`), the shutdown blocks until the 10 s force-exit timer fires (`data-sync/src/index.js:132` `process.exit(1)`), so every SIGTERM ends with **exit code 1** and a forced kill, and any shutdown handler registered after it never runs.
- Fix: destroy idle connections explicitly (Node ≥ 20 is declared in `data-sync/package.json`):
```js
  async stop() {
    if (!this.server) return;
    await new Promise((resolve) => {
      this.server.close(resolve);
      this.server.closeIdleConnections?.();
 });
    this.server.closeAllConnections?.();
  }
```
- Confidence: confirmed

### [P2] Chainlink transaction wait has no deadline — a hung tx silently stops the automation forever
- Location: `data-sync/chainlink-automation.js:353-370` (requestSanctionsUpdate) and `409-422` (requestBatchRiskUpdate)
- Code:
```js
// data-sync/chainlink-automation.js:363-369
    console.log(`⏳ Sanctions update tx sent: ${tx.hash}`);
    const receipt = await tx.wait(); // <-- no timeout / no deadline
    const requestId = this._extractRequestIdFromReceipt(receipt);
    console.log(`✅ Sanctions update requested. Request ID: ${requestId}`);
```
- Root cause: `tx.wait()` has no timeout. In `startCron`'s tick the `ticking` flag is only cleared in the `finally` of the tick (`chainlink-automation.js:536-542`), so a pending `tx.wait()` keeps `ticking === true` for as long as the RPC is silent; every subsequent interval tick then returns immediately at `if (ticking) return;`.
- Impact: a single non-mined transaction permanently disables the automation with **no error and no alert** — the log shows the last successful tick and then nothing. The audit brief asked specifically about "Chainlink automation tick overlap and deadline handling": the overlap flag exists, but the missing deadline converts one stalled tx into a permanent, silent outage.
- Fix: bound the wait and surface the failure:
```js
    const receipt = await tx.wait(6); // 6 confirmations
    // or wrap: await Promise.race([tx.wait(1), timeout(120000)]);
    if (!receipt || receipt.status !== 1) throw new Error(`Sanctions update tx failed: ${tx.hash}`);
```
  and reset `ticking` in a `finally` that is guaranteed to run (it already is) — but also add a per-tick deadline so a stuck RPC releases the flag.
- Confidence: confirmed

### [P2] Chainlink requests are sent with empty secrets and empty args — they can never be fulfilled, yet the code logs success
- Location: `data-sync/chainlink-automation.js:347-366` and `403-421`
- Code:
```js
// data-sync/chainlink-automation.js:348-362 async requestSanctionsUpdate() {
    const args = [
      '', // RISK_API_URL 占位
      'sanctions'
    ];

    const tx = await this.riskOracle.requestRiskUpdate(
      'sanctions',
      '0x',          // <-- encryptedSecretsUrls: empty
      0,             // <-- donHostedSecretsSlotID      0,             // <-- donHostedSecretsVersion
      args,
      { gasLimit: 500000 }
    );
```
- Root cause: the DON source that this module ships (`FUNCTIONS_SOURCE_CODE`) reads `secrets.ETHERSCAN_API_KEY` and `secrets.CHAINALYSIS_API_KEY` and `secrets.RISK_API_URL || args[0]`, but the request is created with an empty secrets URL, slot 0, version 0 and an empty `args[0]`. The contract cannot fulfil a request with no configured secrets, and the off-chain code has no API key to call Etherscan/Chainalysis with.
- Impact: the request is accepted on-chain but can never be fulfilled; the module prints `✅ Sanctions update requested. Request ID: ...`, i.e. a **false success**, and `waitForFulfillment()` (`chainlink-automation.js:487-504`) will always time out after 5 minutes. The sanctions pipeline looks alive while producing nothing.
- Fix: refuse to submit a request without secrets and make the success log honest:
```js
    if (!this.config.secretsUrl || !this.config.donHostedSecretsSlotID) {
      throw new Error('Chainlink DON secrets not configured (secretsUrl/slot/version required)');
    }
```
 and log `⏳ request submitted (awaiting fulfillment)` instead of `✅ ... requested`.
- Confidence: confirmed

### [P2] The shipped off-chain source never parses JSON — the Chainalysis source always yields zero addresses
- Location: `data-sync/chainlink-automation.js:143-168` (inside `FUNCTIONS_SOURCE_CODE`, `extractEthereumAddresses`, `type === 'json'` branch)
- Code:
```js
// data-sync/chainlink-automation.js:143-168 (executed on the DON node)
  } else if (type === 'json') {
    const MAX_DEPTH = 10;
    const searchObj = (obj, depth = 0) => {
      if (depth > MAX_DEPTH) return;
      for (const key in obj) {
        const value = obj[key];
        if (typeof value === 'string') {
          const match = value.match(/0x[a-fA-F0-9]{40}/i);
          if (match) addresses.add(match[0].toLowerCase());
        } else if (typeof value === 'object' && value !== null) {
          searchObj(value, depth + 1);
        }
      }
    };
    searchObj(data);          // <-- data is the raw response BODY (a string)
  }
```
- Root cause: `data` is the raw HTTP response body (a string), never `JSON.parse`d. `for (const key in <string>)` iterates the **character indices**, and `value` is then a single character, so the `/0x[a-fA-F0-9]{40}/` test can never match. The `MAX_DEPTH` guard added by the "[M01 修复]" comment does not address this.
- Impact: the Chainalysis entry of `sources` contributes `count: 0` and no addresses to every fulfilment, while the log/response still reports a successful source fetch. Sanctions coverage from that source is silently zero.
- Fix: parse first and bound the input size:
```js
  } else if (type === 'json') {
    let parsed;
    try { parsed = JSON.parse(data); } catch { return []; }
    if (typeof parsed !== 'object' || parsed === null) return [];
    const MAX_DEPTH = 10;
    const searchObj = (obj, depth = 0) => { ... };   // unchanged
    searchObj(parsed);
  }
```
- Confidence: confirmed

### [P2] Chainlink score scale and tier thresholds disagree with the authoritative on-chain mapping
- Location: `data-sync/chainlink-automation.js:503-507` (tier mapping), `436-441` (score validation), `452-462` (`directRiskUpdate`)
- Code:
```js
// data-sync/chainlink-automation.js:229-233
  if (score >= 8000) tier = 4; // HIGH
  else if (score >= 6000) tier = 3; // MEDIUM
  else if (score >= 4000) tier = 2; // LOW
  else if (score >= 2000) tier = 1; // WHITELIST
  else tier = 0; // UNKNOWN
```
```js
// data-sync/chainlink-automation.js:436-441
    if (typeof score !== 'number' || !Number.isFinite(score) || score < 0 || score > 10000) {
      throw new Error('Invalid score: must be a finite number in [0, 10000]');
    }
```
- Root cause: the module works in basis points (0-10000) while the authoritative mapping in the repo is 0-100 with thresholds 30/50/80/95 and the enum `RiskTier { UNKNOWN, LOW, MEDIUM, HIGH, CRITICAL }` (`apps/contracts/contracts/RiskRegistry.sol:49`; `data-sync/src/merkleBuilder.js:36-42`). Consequences inside this file: tier 4 (CRITICAL) is assigned at ≥8000 (i.e. 80 points, which the authoritative mapping calls HIGH=3), and the comment `tier = 1; // WHITELIST` is wrong — tier 1 is LOW, not WHITELIST.
- Impact: `directRiskUpdate()` writes the score **verbatim** on-chain (`this.riskOracle.updateRiskProfile(address, Math.floor(score), tier, ...)`). Any caller that passes a score produced by the rest of the pipeline (0-100) writes a 100× understated on-chain score (a CRITICAL address becomes 0.95/100 in the `riskScore` field) while the tier field says CRITICAL — inconsistent on-chain state that the compliance engine and any downstream consumer read differently. Even within the module's own basis-point scale, the tier boundaries are shifted one band too high.
- Fix: adopt the authoritative scale and derive the tier with the shared helper instead of hard-coding bands:
```js
    const { scoreToTier } = require('./src/merkleBuilder');   // or a shared riskGrading util
    if (typeof score !== 'number' || !Number.isFinite(score) || score < 0 || score > 100) {
      throw new Error('Invalid score: must be a finite number in [0, 100]');
    }
    const t = Number.isInteger(tier) ? tier : scoreToTier(score);
```
  and correct the tier constants to 30/50/80/95 with `1 = LOW`.
- Confidence: confirmed

### [P2] The nonce mutex has no timeout — one hung RPC call blocks every nonce operation permanently
- Location: `data-sync/src/utils/nonceManager.js:21-36` (await performed **while holding the lock**) and `129-137` (`_acquireLock`)
- Code:
```js
// data-sync/src/utils/nonceManager.js:21-36 async initialize() {
    // [High Fix] Use double-checked locking to prevent TOCTOU race
    if (this._initialized) return this._nonce;
    const release = await this._acquireLock();
    try {
      if (this._initialized) return this._nonce;
      this._nonce = await this.provider.getTransactionCount(this.walletAddress, 'pending');
      ...
    } finally {
      release();
    }
  }
```
```js
// data-sync/src/utils/nonceManager.js:129-137
  async _acquireLock() {
    let release;
    const newLock = new Promise(resolve => { release = resolve; });
    const oldLock = this._lock;
    this._lock = oldLock.then(() => newLock);
    await oldLock;
    return release;
  }
```
- Root cause: the mutex is a plain promise chain with no timeout and no ownership token. A network call is performed **while the lock is held**, and `_acquireLock()` waits on `oldLock` indefinitely.
- Impact: if `provider.getTransactionCount()` hangs (RPC blackhole, provider without a default timeout), the lock is never released and every subsequent `getNextNonce()` / `allocateNonces()` / `syncFromChain()` waits forever — the whole on-chain write path hangs with no error. The claim "lock 外初始化、锁内只分配" is satisfied for the *deadlock* case but not for the *hang* case.
- Fix: bound the critical section and the lock wait:
```js
  const chainNonce = await withTimeout(
    this.provider.getTransactionCount(this.walletAddress, 'pending'), 15000, 'nonce fetch timeout');
  // and in _acquireLock: race oldLock against a deadline so a stuck holder cannot wedge the manager
```
- Confidence: confirmed

### [P2] `utils/lock.js` has no renewal loop — a lock held longer than its TTL is silently lost
- Location: `data-sync/src/utils/lock.js:20-30` (`acquire`, default TTL 300000 ms) and `45-58` (`extend`, never called by any production code)
- Code:
```js
// data-sync/src/utils/lock.js:20-30
  async acquire(lockName, ttlMs = 300000) {
    validateTtl(ttlMs);
    const token = generateSecureToken();
    const key = `lock:${lockName}`;
    const result = await this.redis.set(key, token, 'NX', 'PX', ttlMs);
    if (result === 'OK') {
      this.locks.add(lockName);
      return { acquired: true, token };
    }
    return { acquired: false };
  }
```
```js
// data-sync/src/utils/lock.js:45-58
  async extend(lockName, token, ttlMs = 300000) {
    validateTtl(ttlMs);
    const key = `lock:${lockName}`;
    const luaScript = `...`;
    return await this.redis.eval(luaScript, 1, key, token, ttlMs) === 1;
  }
```
- Root cause: the TTL is fixed at acquisition; `extend()` exists but **nothing in the repository calls it** (grep for `\.extend\(` in `data-sync/` matches only `data-sync/test/loop-lock.test.js:23`). The memory implementation behaves the same way (`lock.js:100-108`).
- Impact: any critical section longer than 5 minutes (a full backup, a long chain sync) silently loses ownership: the key expires, a second worker acquires it, and both run concurrently. The token/Lua ownership machinery gives no protection because ownership is only checked at release time.
- Fix: pair every acquisition with a renewal heartbeat and verify ownership on each renewal, e.g. `setInterval(() => lock.extend(name, token, ttl), ttl/3)` with `unref()`, cleared in a `finally` that also releases the lock; abort the critical section if `extend()` returns false (ownership lost).
- Confidence: confirmed

### [P2] `utils/config.js` has no importer and `rejectInProduction` is dead code — all of its production hardening is inert
- Location: `data-sync/src/utils/config.js:35-42` (unused helper), `53-121` (production assertions), `203-215` (validator)
- Code:
```js
// data-sync/src/utils/config.js:35-42
function rejectInProduction(message) {
  return (value, helpers) => {
    if (value !== undefined && value !== null && process.env.NODE_ENV === 'production') {
      return helpers.error('any.invalid', { message });
    }
    return value;
  };
}
```
- Root cause: a repo-wide grep for `require(...utils/config)` / `require('./config')` returns **no matches**, and `rejectInProduction` appears only at its own definition (line 35). The file's own header (lines 8-12) documents that it has no callers. The live services read `process.env` directly (`chainSyncer.js:385-402`, `chainSyncer.js:209-213`).
- Impact: the documented "production hardening" (HTTPS/WSS-only RPC, DB SSL `require`, no plaintext private key, https-only Slack webhook, redis/rediss-only URL) is **not enforced anywhere**. A deployment with `RPC_URL=http://…` or `DATABASE_SSL_MODE=disable` or `PRIVATE_KEY` set in production starts normally. The header comment states this, but the audit brief treats the config layer as hardened.
- Fix: either wire `loadConfig()` into the entry points (`index.js`, `chainSyncer.js`, `scheduler.js`) and make it fail fast, or delete the module so the gap is visible. Also delete the unused `rejectInProduction` helper or use it for the fields it was written for.
- Confidence: confirmed

### [P2] `utils/gracefulShutdown.js` is never imported — the claimed shutdown-ordering hardening is dead code
- Location: `data-sync/src/utils/gracefulShutdown.js:10-84` (whole class) vs `data-sync/src/index.js:130-151` (the shutdown that actually runs)
- Code:
```js
// data-sync/src/utils/gracefulShutdown.js:69-83
  async shutdown(signal = 'UNKNOWN') {
    if (this.isShuttingDown) { logger.warn('关闭已在进行中，忽略重复信号'); return; }
    this.isShuttingDown = true;
    ...
    for (const { name, handler } of this.handlers) {
      try { await handler(); } catch (err) { logger.error(`关闭处理器失败: ${name}`, { error: err.message }); }
    }
    clearTimeout(timeoutId);
    ...
    process.exit(0);
  }
```
- Root cause: a repo-wide grep shows the class is referenced only by its own definition and `module.exports` — the running service uses the inline `gracefulShutdown()` in `data-sync/src/index.js:238`, which has a different (10 s) timeout and its own ordering.
- Impact: the priority-ordered, timeout-bounded handler registry is never exercised, so any claim about "graceful shutdown ordering" is not backed by the code that runs in production. (The inline version in `index.js` does at least stop timers → flush the audit log → stop the health server → disconnect Prisma, which is a reasonable order.)
- Fix: delete `utils/gracefulShutdown.js`, or replace the inline shutdown in `index.js` with it (passing `timeout: 10000` to match the current behaviour) so there is a single shutdown implementation.
- Confidence: confirmed

### [P2] `setupGlobalErrorHandlers` exits the process on any unhandled rejection, defeating the alert-and-continue guardian
- Location: `data-sync/src/utils/errors.js:311-343` vs `data-sync/src/index.js:145-158`
- Code:
```js
// data-sync/src/utils/errors.js:326-343
  process.on('unhandledRejection', (reason, promise) => {
    const log = logger || console;
    try {
      log.error('[Global] 未处理 Promise 拒绝 (进程即将崩溃并重启)', { reason: ..., stack: ... });
    } catch (_) { }
    // 现代 Node.js 中，未处理的 rejection 也应该导致进程退出
    setImmediate(() => process.exit(1));
  });
```
```js
// data-sync/src/index.js:152-157 (registered AFTER the global handler)
  process.on('unhandledRejection', (reason) => {
    secureLog.error('[Guardian] 未处理的 Promise 拒绝:', reason);
    sendAlert(`[CRITICAL] Promise 拒绝: ${reason}`).catch(() => {});
  });
```
- Root cause: `index.js` installs both handlers; `setupGlobalErrorHandlers()` (errors.js) is registered first and schedules `process.exit(1)` on the next `setImmediate` turn. The guardian's intent is "log and alert, keep running", but the process exits before the async `sendAlert()` HTTP request can complete.
- Impact: the critical alert for an unhandled rejection is **lost** — the process dies with only a local log line. Operators see a silent crash-loop instead of a Slack/PagerDuty alert. The same applies to `uncaughtException`. This also contradicts `config.js`'s `ha.guardian.exitOnUnhandled` default of `false` (dead config, but it documents the intended behaviour).
- Fix: make the policy explicit and single-sourced — e.g. `setupGlobalErrorHandlers(logger, { exitOnUnhandled: false })` and, when not exiting, still exit after the alert has been flushed (`await sendAlert(...)` before `process.exit`), or remove the duplicate guardian handlers in `index.js` and let `errors.js` own the policy.
- Confidence: confirmed

### [P3] The audit hash chain is in-memory only, resets on restart, and is never verified against the written file
- Location: `data-sync/src/utils/logger.js:165-174` and `302-325`
- Code:
```js
// data-sync/src/utils/logger.js:165-174
let auditHashChain = crypto
  .createHash('sha256')
  .update('fidesorigin-audit-genesis')
  .digest('hex');

function computeAuditHash(entry) {
  const data = JSON.stringify(entry) + auditHashChain;
  return crypto.createHash('sha256').update(data).digest('hex');
}
```
- Root cause: the chain head lives in a module-level variable, is seeded with a fixed genesis on every process start, and nothing in the repository recomputes or verifies the chain from the on-disk `audit-*.log`. The header comment advertises "审计日志哈希链：篡改检测（High 修复）".
- Impact: the "tamper detection" is not actually achievable: an attacker (or a bug) that rewrites a line in `audit-YYYY-MM-DD.log` is not detected by anything, and after a restart the chain simply restarts from genesis, so continuity cannot be established either. The feature provides a chain but no verifier.
- Fix: persist the chain head (or a checkpoint) alongside the audit file and add a verifier that walks the file recomputing `prevHash`/`hash`; on restart, resume from the last persisted head. Until then, soften the claim in the file header.
- Confidence: confirmed

### [P3] `AppError.toJSON()` redacts by key name only — secrets inside `message` or URL-shaped keys are returned verbatim
- Location: `data-sync/src/utils/errors.js:38-66`
- Code:
```js
// data-sync/src/utils/errors.js:38-56
  toJSON() {
    const safeDetails = JSON.parse(
      JSON.stringify(this.details, (key, value) => {
        const lowerKey = (key || '').toLowerCase();
        if (
          lowerKey.includes('password') || lowerKey.includes('token') || ...
 ) {
          return '[REDACTED]';
        }
        return value;
      })
    );
    return {
      error: {
        name: this.name, code: this.code,
        message: this.message,        // <-- never redacted
```
- Root cause: the replacer only inspects **key** names, and `this.message` bypasses the replacer entirely. A secret carried in a non-matching key (`url`, `endpoint`, `detail`) or embedded in the message survives.
- Impact: `new ExternalApiError('failed', 'etherscan', { url: 'https://api.etherscan.io/api?apikey=REALKEY' }).toJSON()` returns the API key in the HTTP response body. Low today because none of the `AppError` subclasses are instantiated anywhere in `data-sync/` (grep: `ExternalApiError` appears only at its definition), but the classes are exported as the public error contract.
- Fix: also scan values with the logger's `scanSecretInText` and redact `message`; or key the redaction on a shared helper (e.g. `redactObject`) used by both the logger and `errors.js`.
- Confidence: confirmed

### [P3] `saveFunctionsSource` writes to an arbitrary caller-supplied path, and the 0600 mode applies only when the file is created
- Location: `data-sync/chainlink-automation.js:464-475`
- Code:
```js
// data-sync/chainlink-automation.js:464-475
  async saveFunctionsSource(filePath) {
    const resolvedPath = path.resolve(filePath || './chainlink/risk-functions-source.js');
    await fs.mkdir(path.dirname(resolvedPath), { recursive: true });
    // 仅所有者可读写
    await fs.writeFile(resolvedPath, FUNCTIONS_SOURCE_CODE, { mode: 0o600 });
    console.log(`✅ Functions source saved to ${resolvedPath} (mode 0600)`);
    return resolvedPath;
  }
```
- Root cause: (a) no confinement of `filePath` to a base directory — any absolute or `../` path is accepted and (recursively) created; (b) `fs.writeFile`'s `mode` is applied **only when the file is created**, so an existing file keeps its old permissions, and the log still claims "mode 0600".
- Impact: an attacker-controlled `filePath` gives an arbitrary-file-write primitive (content is a fixed template, so impact is limited to overwriting/creating files such as `.env` or `package.json`); the permission guarantee is misleading for pre-existing files.
- Fix: resolve against a fixed base directory and reject anything outside it; `chmod` after writing (or unlink first):
```js
    const base = path.resolve('./chainlink');
    const resolvedPath = path.resolve(base, filePath || 'risk-functions-source.js');
    if (!resolvedPath.startsWith(base + path.sep)) throw new Error('path outside the chainlink directory');
    await fs.writeFile(resolvedPath, FUNCTIONS_SOURCE_CODE, { mode: 0o600 });
    await fs.chmod(resolvedPath, 0o600);
```
- Confidence: confirmed

### [P3] `/metrics` and `/health` are unauthenticated and bound to all interfaces
- Location: `data-sync/src/utils/healthCheck.js:41-77` (bind + no auth), `150-186` (`/metrics` payload)
- Code:
```js
// data-sync/src/utils/healthCheck.js:69-73
    this.server.listen(this.port, () => {
      logger.info(`健康检查端点已启动: http://localhost:${this.port}/health`);
    });
```
```js
// data-sync/src/utils/healthCheck.js:176-186 (system block of the /metrics payload)
      system: {
        uptime: process.uptime(),
        uptimeMs: Date.now() - this.startTime,
        memory: { heapUsed: ..., heapTotal: ..., rss: ... },
        pid: process.pid,
        nodeVersion: process.version,
      },
```
- Root cause: `listen(this.port)` binds `0.0.0.0`/`::` and there is no authentication, token or network restriction on any endpoint. The `Access-Control-Allow-Origin` header (`healthCheck.js:55`) only constrains browsers, not direct clients.
- Impact: process pid, hostname, node version, memory and sync counters are readable by anyone who can reach the port (in the container this port is typically exposed by the orchestrator). Low severity on its own, but it is a reconnaissance aid and the port is the one the Dockerfile health check uses.
- Fix: bind to `127.0.0.1` by default (or require `HEALTH_CHECK_HOST`), and/or require a bearer token on `/metrics`; keep `/health` and `/ready` token-free for the probe.
- Confidence: confirmed

### [P3] `GracefulShutdown` timeout edge cases and `process.exit(0)` regardless of handler failures
- Location: `data-sync/src/utils/gracefulShutdown.js:12-16` and `69-83`
- Code:
```js
// data-sync/src/utils/gracefulShutdown.js:12-16
  constructor(options = {}) {
    this.timeout = options.timeout || 30000; // 默认30秒超时
    this.handlers = [];
    this.isShuttingDown = false;
    this.startTime = null;
  }
```
```js
// data-sync/src/utils/gracefulShutdown.js:76-83 } catch (err) {
        logger.error(`关闭处理器失败: ${name}`, { error: err.message });
      }
    }

    clearTimeout(timeoutId);
    ...
    process.exit(0);
```
- Root cause: `options.timeout || 30000` maps `0` to 30000 and passes a negative value straight to `setTimeout` (which fires immediately → forced `process.exit(1)` with no handler ever running); and the exit code is always `0` even when one or more shutdown handlers (e.g. a data flush) threw.
- Impact: an orchestrator sees a **successful** shutdown although a critical handler failed → silent data loss on shutdown; a negative/zero timeout produces an immediate kill.
- Fix: validate the timeout (`Number.isFinite(t) && t > 0`, else default) and exit non-zero when any handler failed:
```js
    let failed = false;
    ... catch (err) { failed = true; logger.error(...); }
    process.exit(failed ? 1 : 0);
```
- Confidence: confirmed

### [P3] `_pending` grows without bound and the `success` flag of `markCompleted` is dead
- Location: `data-sync/src/utils/nonceManager.js:73-90`
- Code:
```js
// data-sync/src/utils/nonceManager.js:76-90
  markSubmitted(txHash, nonce) {
    this._pending.set(txHash, { nonce, submittedAt: Date.now() });
  }

  markCompleted(txHash, success = true) {
    const info = this._pending.get(txHash);
    if (info) {
      this._pending.delete(txHash);
    }
    // 如果失败，不自动回退 nonce（EIP-规则：nonce 只能递增）
    // 失败交易需要被替换（replace-by-fee）或等待被挖出
  }
```
- Root cause: entries are only removed by `markCompleted`; a transaction that is dropped, replaced without notification, or whose confirmation callback never fires leaves its entry in `_pending` forever. `success` is accepted and ignored.
- Impact: `_pending` grows without bound in a long-running service (one entry per stuck tx); `getPendingCount()`/`getStatus()` become meaningless, and the "pending" set cannot be used to reason about the nonce gap (see the `syncFromChain` finding).
- Fix: expire entries by age (`submittedAt` + TTL) and/or on the `syncFromChain` reconciliation, and use the `success` flag to drive the rewind logic.
- Confidence: confirmed

### [P3] `RedisDistributedLock.release()` clears local bookkeeping even when the ownership CAS fails
- Location: `data-sync/src/utils/lock.js:32-44`
- Code:
```js
// data-sync/src/utils/lock.js:32-44
  async release(lockName, token) {
    const key = `lock:${lockName}`;
    const luaScript = `
      if redis.call("get", KEYS[1]) == ARGV[1] then
        return redis.call("del", KEYS[1])
      else
        return 0
      end
    `;
    const result = await this.redis.eval(luaScript, 1, key, token);
    this.locks.delete(lockName);      // <-- unconditional
    return result === 1;
  }
```
- Root cause: the local `locks` set is cleared unconditionally, while Redis keeps the key when the token does not match (someone else owns it now).
- Impact: the local view diverges from Redis — the caller may believe it released a lock it never held while another owner still holds it, making later `isHeld`/diagnostics misleading. The Redis-side behaviour itself is correct (compare-and-delete), so the risk is bookkeeping, not double-release.
- Fix: `if (result === 1) this.locks.delete(lockName);` and log a warning when the CAS fails (it means the lock expired and was re-acquired by someone else).
- Confidence: confirmed

## Cross-module notes

- **Claim verification against the two prior reports (read-only, no report file written):**
  - LOOP_AUDIT_REPORT_2026-12-06.md **R1-15** (in-memory lock no longer recurses): **verified** — `data-sync/src/utils/lock.js:70-84` fails fast with `{acquired:false}`, atomic because no `await` precedes the check-and-set; `data-sync/test/loop-lock.test.js` covers immediate failure, expiry, `extend` and wrong-token release. The wall-clock/NaN part of R1-11 is also satisfied by `validateTtl` (`lock.js:10-12`).
  - FULL_CODE_AUDIT_2026-12-06.md **H-16** (nonce initialisation outside the lock): **verified for the deadlock** — `nonceManager.js:41-45` initialises before taking the lock, and `nonce-manager.test.js` passes. **But the same rewrite broke the public API** (see the P0) and the new test only covers the new API, so the production path is untested.
  - LOOP_AUDIT_REPORT_2026-12-06.md **R2-08** (Chainlink cron dedup / overlap): **incomplete** — sequential dedup and the overlap flag exist, but the guard is bypassed by concurrent calls and the overlap flag is per-closure (see P1).
  - LOOP_AUDIT_REPORT_2026-12-06.md **R2-10** (audit flush single-flight / batch cap / shutdown wait) lives in `data-sync/src/index.js`, which is outside my file scope; from the parts I read it is implemented (single-flight `_activeFlush`, `maxBufferSize*2` hard cap with fallback-file spill, `await auditLogger.flush()` at `data-sync/src/index.js:136`). Two residual issues there, for whoever owns `index.js`: the re-queue on double failure uses `this.logs = [...batch, ...this.logs].slice(-this.maxBufferSize)` (`data-sync/src/index.js:88`), which drops the **oldest** entries (i.e. the failed batch) when the combined length exceeds the cap; and `writeFallback` appends to `audit.log` in the CWD with no rotation, so that file grows without bound.
  - The "logger paths were hardened" claim is **contradicted** by the P1 above: the `AWS_SECRET` heuristic destroys addresses, Merkle roots and request IDs in every log line.
- **`data-sync/src/index.js:167-174`**: the health server is started *before* `initBlockchain()` wires the provider (`chainSyncer.js:493-495` sets `healthCheckServerRef.provider = provider`). During that window `/health` returns 503 because `checks.blockchain` is still `false` — correct-but-noisy for a liveness probe; consider wiring the provider before `start()`.
- **`data-sync/src/index.js:161-163`** registers `SIGTERM`/`SIGINT`/`SIGHUP` but not `SIGUSR2`, whereas `data-sync/src/utils/gracefulShutdown.js:39` listens for `SIGUSR2` — the two shutdown implementations disagree on the signal set (see the P2 on the unused module).
- **No restore implementation exists.** A repo-wide grep for `restore` in `data-sync/` returns only unrelated test helpers (`data-sync/test/runtimeVerification.test.js`). `BackupService` exposes `createBackup`, `listBackups`, `deleteBackup`, `verifyBackup` — but no `restoreBackup`. The audit brief's "restore correctness" claim therefore has nothing to verify against, and the silent-truncation risk in the P2 above is unmitigated by any restore-side checksum comparison today.
- **Dead modules in my scope (no production importer):** `utils/config.js`, `utils/gracefulShutdown.js`, `utils/lock.js` (`createDistributedLock` is never called; `MemoryDistributedLock` is used only by `data-sync/test/loop-lock.test.js`), `src/backup.js` (`BackupService` is instantiated nowhere) and `data-sync/chainlink-automation.js` (`ChainlinkFunctionsAutomation` is used only by `data-sync/test/chainlink-loop.test.js`). Every finding in these files is therefore **latent**, not exploitable today — but they are also not covered by any runtime test, and the moment someone wires them up the defects activate. The live production chain is `index.js → scheduler.js → chainSyncer.js`, where the P0 lives.
- **`data-sync/prisma/schema.prisma:114-133`** — `DataSourceConfig.apiKey` **is** correctly redacted by `backup.js:187-195` (`'apikey'` is in `sensitiveFields`); no leak there. Note however that `RiskAddress.metadata` ("各数据源的原始元数据 (JSON)") is written to the backup **without** redaction (`backup.js:408`) and may contain raw upstream payloads.
- **`data-sync/src/chainSyncer.js:504-509`** — the confirmation wait does have a 5-minute deadline and a `Promise.race` (the pattern the Chainlink module is missing), so the same class of hang that I flagged in `chainlink-automation.js` is already handled on the Merkle-root path.

## Not covered

- `apps/web` and `packages/ui` were excluded by instruction and were not read.
- `apps/contracts` Solidity sources were not audited; only `RiskRegistry.sol:49` (`enum RiskTier { UNKNOWN, LOW, MEDIUM, HIGH, CRITICAL }`) was read, to validate the tier semantics used in the Chainlink finding.
- `data-sync/src/chainSyncer.js`, `src/scheduler.js`, `src/index.js`, `src/services/chainWriteLock.js`, `src/services/*`, `src/adapters/*`, `src/syncService.js` and `scripts/*` were **not** read line by line — only the regions quoted above (chainSyncer 1-30/448-558, scheduler 355-466, index.js in full) were inspected for call-graph tracing. The P0's caller side is therefore traced, but a full audit of those files remains outstanding.
- `data-sync/src/merkleBuilder.js` and `src/riskGrading.js` were read only around the tier mapping; the full risk-scoring pipeline was not audited.
- **No execution**: no test suite, build, script or REPL evaluation was run (per the read-only constraint). All conclusions are from static reading plus repo-wide greps. Consequently: (a) the logger P1 is derived from the regex semantics of `/[A-Za-z0-9/+=]{40}/g` applied to `0x`+40/64 hex strings, not from an executed example; (b) the chainlink double-start was not reproduced at runtime (the concurrency window is the `await tick()` at line 544 before the assignment at 545); (c) `node-cron@4.6.0` behaviour on an invalid cron expression, `ioredis` failure modes and winston transport behaviour were not exercised.
- The two prior reports (`FULL_CODE_AUDIT_2026-12-06.md`, `LOOP_AUDIT_REPORT_2026-12-06.md`) were **grepped for the specific claims** only; they were not read in full, so other claims they make about these files may exist that I did not check.
- The `.audit-backup-20261207/` snapshot was used only to confirm that the nonce API mismatch is pre-existing; it was not audited.
- Disk-full, corrupted-backup and clock-skew scenarios were analysed statically (from the code paths above) but not reproduced against a real filesystem.

**VERDICT: FAIL** — one P0 (the `NonceManager` API mismatch breaks on-chain Merkle-root publication on every sync cycle) plus four P1s (two of them contradicting the 2026-12-06 audit's own "已修复" claims), all confirmed by full-path tracing.