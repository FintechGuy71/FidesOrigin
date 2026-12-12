# 审查单元 14：data-sync 脚本、测试与运维

## Files read

Read completely (line by line) — 40 files in scope:

**A) `data-sync/scripts/` (20)**
`aggregateOpenSource.js` (215), `expand-library.js` (35), `fetchChainalysisData.js` (306), `fetchEtherscanData.js` (269), `fetchRealRiskData.js` (143), `importComprehensive.js` (249), `importEtherscanStatic.js` (148), `importHistoricalData.js` (47), `push-to-backend-db.js` (152), `debug/manageRetry.js` (136), `debug/retryEtherscan.sh` (47), `debug/testAllEndpoints.js` (104), `debug/testAuthMethods.js` (112), `debug/testChainalysisDocs.js` (212), `debug/testChainalysisEndpoints.js` (68), `debug/testEtherscanDebug.js` (46), `debug/testEtherscanRetry.js` (56), `debug/testEtherscanSimple.js` (46), `debug/testReactorDeep.js` (105), `debug/test_etherscan_detailed.js` (238)

**B) `data-sync/test/` (11)**
`audit-logger-loop.test.js` (50), `chainlink-loop.test.js` (31), `csv.test.js` (239), `daily-signer-path.test.js` (14), `dailySchedule.test.js` (71), `loop-lock.test.js` (76), `nonce-manager.test.js` (31), `provenance.test.js` (744), `resilientDownload.security.test.js` (84), `resilientDownload.test.js` (109), `runtimeVerification.test.js` (78)

**C) ops (9)**
`package.json`, `Dockerfile`, `docker-compose.yml`, `.dockerignore`, `.env.example` (76), `README.md`, `prisma/schema.prisma` (181), `prisma/migrations/20260401074407_init/migration.sql`, `prisma/migrations/migration_lock.toml`

Supporting reads for evidence only (not audited): `chainlink-automation.js` (head/tail), `src/index.js` (head/tail), `src/utils/healthCheck.js:36-86`, `src/syncService.js:90-150`, `src/services/scheduler.js:25-55`, `sanctions-sync.js` (CONFIG.cache + `ensureCacheDir`), `package-lock.json` (pin grep), `packages/shared/dist/index.js`, `prisma/data/riskdb.sqlite` (table names), `.github/workflows/daily-sanctions-sync.yml:30-100`, the two root audit reports (grep).

**Verification performed:** no script, test, build, or install was executed (read-only constraint). Checks were static: full-file reads, targeted greps, byte-level table extraction from the SQLite file, and PowerShell JSON/package-lock inspection.

**Claims verified / disproved**
- ✅ `pretest=prisma generate` **is** present (`package.json:16`) and the generated client is currently **absent** (`data-sync/node_modules/.prisma/client` does not exist) — the fix is real, but see P1-8 for how CI defeats it.
- ✅ `docker-compose.yml` runs non-root with `read_only: true`; `Dockerfile` installs → generates client → `npm prune --omit=dev`; healthcheck target `http://localhost:3001/health` **is correct** (`src/utils/healthCheck.js:49`, `src/index.js:178`).
- ✅ **No hardcoded API keys / private keys / secrets remain** in any in-scope file — every script reads `process.env`. The previously leaked Etherscan keys are gone from `debug/test_etherscan_detailed.js` (now env-driven). No SQL injection (`push-to-backend-db.js` is fully parameterized, `BACKEND_CHAIN` regex-validated), no SSRF (upstream addresses are regex-validated before use; all HTTP calls carry 10–30 s timeouts).
- ⚠️ "116 tests" — the 11 test files contain exactly **116** `test()` declarations (5+9+5+1+2+5+2+59+3+23+2). The *count* is consistent; whether all pass is unverified (P1-8, P2-14, P2-15), and one of the 116 is a no-op without its fixture.
- ❌ The `syncLog` write path is broken in 4 of the audited scripts (P1-1) and the migration set does not match the schema (P1-2, P1-3).

## Findings

### [P1] `prisma.syncLog` does not exist — four import scripts crash at the audit-log write and still exit 0
- Location: `data-sync/scripts/fetchChainalysisData.js:212` (also `fetchEtherscanData.js:248`, `importComprehensive.js:224`, `importEtherscanStatic.js:103`)
- Code:
```js
    // 记录同步日志
    await prisma.syncLog.create({
      data: {
        source: 'Chainalysis_API',
        addressesCount: addresses.length,
```
- Root cause: `prisma/schema.prisma` has no `model SyncLog` — the model is `SyncHistory`, mapped to a different table name:
```prisma
model SyncHistory {        // schema.prisma:68
...
  @@map("sync_histories")  // schema.prisma:91
```
  Prisma delegate names come from *model* names, so the client exposes `prisma.syncHistory`, not `prisma.syncLog`. The legacy table `sync_logs` still exists in the migration (`migration.sql:19`) and in `prisma/data/riskdb.sqlite` (extracted `CREATE TABLE "sync_logs"`), proving the model was renamed without a migration.
- Impact: `prisma.syncLog.create(...)` throws `TypeError: Cannot read properties of undefined (reading 'create')` *after* the address rows are written. Every script ends with `.catch(console.error)` (e.g. `fetchChainalysisData.js:305`) → **exit code 0, error printed, no sync-log/audit row ever persisted**. The DB mutation succeeds, the audit trail silently does not.
- Fix: rename the model to `SyncLog` with `@@map("sync_logs")` (or map `SyncHistory` to `sync_histories` and migrate), regenerate the client, and add a migration. Independently: make the top-level catch `process.exit(1)`.
- Confidence: confirmed

### [P1] Migration set does not match the schema — `prisma migrate deploy` builds a DB missing 5 of 7 models
- Location: `data-sync/prisma/migrations/20260401074407_init/migration.sql:2,19,31` vs `data-sync/prisma/schema.prisma:57,68,91,124,136,171`
- Code:
```sql
CREATE TABLE "risk_addresses" (        -- migration.sql:2
CREATE TABLE "sync_logs" (             -- migration.sql:19
CREATE TABLE "data_source_configs" (   -- migration.sql:31
```
- Root cause: the migration creates 3 tables; the schema defines 7 models mapped to `risk_addresses`, `sync_histories`, `address_change_logs`, `data_source_configs`, `sync_failures`, `backup_records`, `system_configs`. The migration also creates only `UNIQUE("risk_addresses_address_key") ON ("address")`, while the schema declares `@@unique([address, chain], name: "unique_address_chain")` (`schema.prisma:57`), and `data_source_configs` lacks `lastSyncCursor` / `lastSyncMode` (`schema.prisma:124`).
- Impact: after `npm run db:migrate:prod` (`package.json:14`), any query against `SyncHistory`, `AddressChangeLog`, `SyncFailure`, `BackupRecord` or `SystemConfig` fails with P2021 *table does not exist* — i.e. the DLQ, backup registry and change-audit paths are dead in any freshly deployed DB. The stricter-than-schema `UNIQUE(address)` rejects the same address on a second chain (P2002), and `DataSourceConfig` reads fail on the missing columns.
- Fix: regenerate migrations from the current schema (`prisma migrate dev --name sync_models` against an empty DB) and commit the resulting SQL; add `prisma migrate status` to CI so drift fails the build instead of production.
- Confidence: confirmed

### [P1] The documented production PostgreSQL path cannot be bootstrapped
- Location: `data-sync/prisma/schema.prisma:26`, `data-sync/prisma/migrations/migration_lock.toml:3`, `data-sync/package.json:14`
- Code:
```prisma
datasource db {
  provider = "sqlite" // 切换用 scripts/switch-db.js，勿手改
  url      = env("DATABASE_URL")
}
```
```toml
provider = "sqlite"     # migration_lock.toml:3
```
- Root cause: `schema.prisma:7-11` instructs operators to run `node scripts/switch-db.js postgres` for production, `docker-compose.yml` ships a `postgres:16-alpine` service and passes `DATABASE_URL`, and `db:migrate:prod` is `prisma migrate deploy`. But the migration history is locked to `sqlite`, and the only migration SQL uses sqlite-only types (`DATETIME`, `BOOLEAN`, `TEXT`).
- Impact: `prisma migrate deploy` against a `postgresql://` URL aborts with a provider mismatch ("the migration provider is sqlite does not match the datasource provider postgresql"), and even if forced, the SQL is not valid PostgreSQL. **The production DB is never created** → the container has no schema and the service cannot serve.
- Fix: ship a second migration set generated against PostgreSQL (separate migrations dir per provider, or one provider-agnostic schema), and make `switch-db.js` regenerate/lock migrations for the target provider. Failing that, run the container on SQLite (`file:` URL) and drop the postgres service.
- Confidence: confirmed

### [P1] Etherscan API key printed to stdout/logs, TLS verification disabled, key interpolated into a shell command
- Location: `data-sync/scripts/debug/test_etherscan_detailed.js:49-52`
- Code:
```js
  const curlResult = execSync(
    'curl -v -k --max-time 30 "https://api.etherscan.io/api?module=account&action=balance&address=0x742d35Cc6634C0532925a3b844Bc9e7595f0bEb&tag=latest&apikey=${API_KEYS[0]}" 2>&1 || echo "curl失败"',
    { encoding: 'utf8', timeout: 35000 }
  );
  console.log(curlResult.substring(0, 3000));
```
- Root cause: `-v` makes curl print the full request line (including `apikey=`) to stderr, and `2>&1` folds stderr into the captured output that is then printed. `-k` disables TLS certificate verification. The key is also placed inside a shell command line, so it appears in `ps`, shell history and process listings.
- Impact: a live Etherscan API key is written to stdout and therefore to any CI/terminal log; combined with `-k`, a MITM on that request can harvest the key. The key is also unquoted-escaped inside `"` — a key containing `$`, `` ` `` or `"` would break out of the quoted URL.
- Fix: delete the `curl -v` branch or strip the URL before printing; never use `-k`; pass the key via `--config`/env expansion that is not echoed; redact `apikey=` in any captured output.
- Confidence: confirmed

### [P1] Containerised data-sync cannot write its sanctions cache — the failure is swallowed
- Location: `data-sync/docker-compose.yml:26`, `data-sync/sanctions-sync.js:65-66,1181-1187`, `data-sync/src/services/scheduler.js:41`
- Code:
```js
  async ensureCacheDir() {
    try {
      await fs.mkdir(this.cacheDir, { recursive: true });
    } catch (e) {
      // 目录可能已存在，忽略
    }
  }
```
- Root cause: the compose service sets `read_only: true` with only `/tmp` (tmpfs) and `./logs` writable; `CONFIG.cache.dir = './cache/sanctions'` resolves to `/app/cache/sanctions`, and `.dockerignore` excludes `cache`, so the directory is neither present nor writable. `ensureCacheDir()` swallows **every** error, including `EROFS`/`ENOENT`.
- Impact: the runtime cache (the documented static-snapshot fallback when a sanctions source is down) is silently unavailable, and the later cache writes fail with `EROFS`/`ENOENT` → the container's sync cycle breaks without a clear error at init time.
- Fix: add a writable volume for `/app/cache` (named volume or `./cache:/app/cache`), make the cache dir configurable via an absolute path env var, and only ignore `EEXIST` in `ensureCacheDir`.
- Confidence: confirmed

### [P1] Sanctions-screening errors are mapped to "not sanctioned" (false negatives) and the run still reports SUCCESS
- Location: `data-sync/scripts/fetchChainalysisData.js:162-166` (also `:109-111`, `:212-218`, `:305`)
- Code:
```js
    } catch (error) {
      // 404 或 200 with empty = 未制裁
      if (error.response?.status === 404 || error.response?.status === 200) {
        return null;
      }
      throw error;
    }
```
- Root cause: only 404 is treated as "clean"; but `error.response?.status === 200` is unreachable in a catch block, and every other failure (401 key rejected, 403 no entitlement, 429 rate limit, 5xx) is caught one level up into an `errors[]` array that is only printed — it does not fail the run. The DB write then proceeds with whatever subset screened successfully, and the sync log is written with `status: 'SUCCESS'`.
- Impact: a sanctions screen that is actually broken (auth/quota/server) produces zero flagged addresses while the operator sees "制裁地址: 0" and a SUCCESS audit row → **sanctioned addresses are never blacklisted**. This is a compliance false negative, not a cosmetic issue.
- Fix: treat only 404 as clean; retry 429/5xx with backoff; abort the import with a non-zero exit if any address failed to screen; record the error count and a non-SUCCESS status in the sync log.
- Confidence: confirmed

### [P1] The same entity is listed under different addresses across scripts — real sanctions missed, fake addresses blacklisted
- Location: `data-sync/scripts/importEtherscanStatic.js:16-17` vs `data-sync/scripts/fetchChainalysisData.js:18,20`; `data-sync/scripts/fetchEtherscanData.js:22-23`
- Code:
```js
  { address: '0x910cbd523d972eb0a6f4cae4618ad62622b39dbf', name: 'Tornado Cash 10 ETH', category: 'GRAYLIST', riskScore: 85, ... },
  { address: '0xa160cdab225685da1d56aa342ad8841c3b53f291', name: 'Tornado Cash 1 ETH', category: 'GRAYLIST', riskScore: 85, ... },
```
```js
  '0x910cbd523d972eb0a6f4cae4618ad62622b39db2',   // fetchChainalysisData.js:18
  '0xa160cdab225685da1d56a342b7840210e4115505',   // fetchChainalysisData.js:20
```
- Root cause: the repo contains three different hashes for "Tornado Cash 10 ETH"/"1 ETH". The canonical values are also present in `src/adapters/ofacSimpleAdapter.js:164,166` (`...39db2`, `0xa160cdab225685da1d56a342b7840210e4115505`), which is the OFAC adapter — so the two "wrong" hashes in the Etherscan scripts are typos, not alternative contracts. The category for the same pool also differs across scripts (`GRAYLIST`/85 in `importEtherscanStatic.js` vs `BLACKLIST`/100 in `fetchChainalysisData.js`).
- Impact: the actually-sanctioned pool contracts are never flagged by the Etherscan scripts (false negative), while the typo'd addresses are flagged at score 85–100 and are eligible to be written on-chain as sanctioned (false positive → legitimate addresses blocked). Because `importComprehensive.js` overwrites `category`/`riskScore` on update, whichever script ran last wins — the same address gets a different risk level depending on run order.
- Fix: keep one canonical, provenance-tagged address table; remove duplicates; add a regression test asserting every hardcoded address is unique across `scripts/` and `src/adapters/`, and that each blacklisted address carries a verifiable source id.
- Confidence: confirmed (intra-repo contradiction); the "these are typos rather than real contracts" part is inferred from the OFAC adapter's canonical values.

### [P1] `npm ci --ignore-scripts` in the CI job that runs the tests can defeat the `pretest=prisma generate` fix
- Location: `.github/workflows/daily-sanctions-sync.yml:47` and `:78`; `data-sync/package.json:16`
- Code:
```yaml
          cd data-sync && npm ci --ignore-scripts      # line 47
      - name: Run data-sync tests
        working-directory: data-sync
        run: npm test                                  # line 78
```
- Root cause: `--ignore-scripts` suppresses dependency lifecycle scripts, i.e. `@prisma/engines`/`@prisma/client` postinstall (which is what normally materialises the engine binaries and the client). `pretest` still runs for `npm test`, but it then has to generate the client without the postinstall-provided engines. `prisma generate` also needs `DATABASE_URL` (referenced by `env("DATABASE_URL")`) and the workflow sets no `DATABASE_URL` for the test step.
- Impact: the test gate that blocks on-chain writes (the workflow comment says "解析/抓取逻辑回归测试不过就不写链") can fail with a client-generation error instead of running, or every test importing `@prisma/client` (`audit-logger-loop`, `csv`, `provenance`) fails with "did not initialize yet" — which turns the daily chain-write pipeline red for a reason unrelated to the code under test.
- Fix: drop `--ignore-scripts` for the `data-sync` install (or add an explicit `npx prisma generate` step after the install), and export `DATABASE_URL="file:./prisma/data/riskdb.sqlite"` for the generate/test step.
- Confidence: suspicious (I could not execute `npm ci` — no network/install allowed; the engines were present in the local `node_modules`, consistent with a postinstall download)

### [P2] Every script entry point swallows the failure and exits 0
- Location: `data-sync/scripts/fetchChainalysisData.js:305`, `fetchEtherscanData.js:268`, `importComprehensive.js:248`, `importEtherscanStatic.js:147`, `data-sync/scripts/debug/testChainalysisDocs.js:212`, `debug/testReactorDeep.js:105`, `debug/test_etherscan_detailed.js:238`
- Code:
```js
main().catch(console.error);
```
- Root cause: `.catch(console.error)` prints the error and lets the process exit with status 0.
- Impact: cron, the GitHub workflow and any operator script see "success" for a run that crashed (e.g. the `prisma.syncLog` TypeError in P1-1). Failures are undetectable without reading logs.
- Fix: `.catch((e) => { console.error(e); process.exit(1); })` at every entry point.
- Confidence: confirmed

### [P2] `importComprehensive.js` records `status: 'SUCCESS'` even when every source failed
- Location: `data-sync/scripts/importComprehensive.js:75,97,114,130` (per-source catch) and `:224-231`
- Code:
```js
    await prisma.syncLog.create({
      data: {
        source: 'Comprehensive_Import',
        addressesCount: this.stats.totalImported,
        newCount: this.stats.newCount,
        updatedCount: this.stats.updatedCount,
        status: 'SUCCESS',
```
- Root cause: each `import*()` swallows its own error (`:75` OFAC, `:97` Etherscan, `:114` Chainalysis, `:130` open-source) and the run continues; the sync-log status is hard-coded to `SUCCESS` regardless.
- Impact: a total outage of all four sources still writes "SUCCESS / 0 imported" into the audit trail — the log that later justifies on-chain writes. Combined with P1-1 (the write itself throws), the audit trail is either wrong or absent.
- Fix: accumulate per-source failures and set `status` to `PARTIAL`/`FAILED` with the failure list in `details`; exit non-zero when any source failed.
- Confidence: confirmed

### [P2] Failed Etherscan lookups are persisted as real measurements (`transactionCount: 0`, `isContract: false`)
- Location: `data-sync/scripts/fetchEtherscanData.js:105-110`, `:86-88`, `:158-163`
- Code:
```js
  } catch (error) {
    return 0;
  }
```
```js
        metadata: JSON.stringify({
          name: item.name,
          isContract: contractInfo.isContract,
          transactionCount: txCount,
```
- Root cause: `getTransactionCount()` returns `0` and `getContractInfo()` returns `{isContract:false}` on *any* error (network, 429, invalid key). The fallback is indistinguishable from a genuine observation and is written into `metadata` (`etherscanVerified: contractInfo.isContract` additionally asserts "verified" from "is a contract").
- Impact: the DB stores fabricated facts for every address whose lookup failed — downstream risk scoring and any audit that reads `metadata.transactionCount` are wrong, with no error flag.
- Fix: return `null` on failure, persist `transactionCount: null` plus an `error` field, and skip the row when the lookup failed instead of writing zeros.
- Confidence: confirmed

### [P2] Bulk writes to the DB and to the production backend Postgres have no dry-run, confirmation or backup
- Location: `data-sync/scripts/importComprehensive.js:151-186`, `data-sync/scripts/importEtherscanStatic.js:69-97`, `data-sync/scripts/push-to-backend-db.js:83-120`
- Code:
```js
        if (existing) {
          // 更新
          await prisma.riskAddress.update({
            where: { address: addr.address },
            data: {
              category: addr.category,
              riskScore: addr.riskScore,
```
```js
          `UPDATE address_risks
             SET risk_score = 0, risk_level = 'UNKNOWN', tags = '[]'::jsonb,
                 status = 'CONFIRMED', last_updated_at = $2
           WHERE address = $1 AND chain = $3`,
```
- Root cause: none of the importers has a `--dry-run` switch, a confirmation prompt, or a snapshot step, and the backend path zeroes `risk_score` for delisted addresses in the live Neon database. The `risk_score = 0 / risk_level = 'UNKNOWN'` write also contradicts the module's own documented invariant (see the file header: the display layer has no `UNKNOWN` tier — 0–29 maps to `LOW`), so it may violate the backend column's expected enum.
- Impact: a single mis-scoped run silently rewrites categories/scores for every existing address and can zero real sanctions rows in the backend DB, with no rollback artifact (the repo has `src/backup.js`, unused here).
- Fix: add `--dry-run` (and make dry-run the default when the target URL is not a local DB), snapshot before bulk update, and require an explicit `--apply` for production URLs.
- Confidence: confirmed

### [P2] Provenance regression test is a no-op when its fixture is absent
- Location: `data-sync/test/provenance.test.js:326-336`
- Code:
```js
test('validateBatch: 现役 139 条制裁数据零拒绝（校验器不误伤合法数据）', () => {
  const dbFile = path.join(__dirname, '../cache/risk-database.json');
  if (!fs.existsSync(dbFile)) return; // CI 无缓存时跳过
  const db = JSON.parse(fs.readFileSync(dbFile, 'utf8'));
```
- Root cause: the test returns without any assertion when the fixture is missing. `data-sync/cache/` does not exist in the repository (verified: `Test-Path data-sync\cache` → False), and the fixture is only restored in CI via the `actions/cache` step.
- Impact: on a fresh checkout — and on any CI run where the cache key misses — this test **cannot fail**. The exact regression it guards (the validator silently rejecting legitimate sanctions data, i.e. "误伤合法数据") has no effective coverage.
- Fix: `assert.fail('fixture missing')` when the cache is absent, or check a small curated fixture into `test/fixtures/`.
- Confidence: confirmed

### [P2] CSV OpenSanctions tests assert a copy of the logic instead of the product code
- Location: `data-sync/test/csv.test.js:208-230` and `:232-240`
- Code:
```js
test('OpenSanctions: CSV 中混合大小写 0x 地址提取 + 去重 + 小写归一', () => {
  // 复刻 fetchOpenSanctions 的提取逻辑（正则 + Set 去重 + 小写）
  const csv = [ ... ].join('\n');
  const matches = csv.match(/0x[a-fA-F0-9]{40}/g) || [];
  const seen = new Set();
  const out = [];
  for (const raw of matches) {
    const addr = raw.toLowerCase();
```
- Root cause: the regex, the `Set`-based dedup and the lower-casing are re-implemented inside the test body; `sanctions-sync.js` is never called for this path.
- Impact: the test passes even if `fetchOpenSanctions` in `sanctions-sync.js` is completely broken. Two of the 116 "passing" tests provide **zero** product coverage; the same pattern appears in the HMT integration test's dedup block (`csv.test.js:130-141`).
- Fix: export the extraction/dedup helper from `sanctions-sync.js` and assert on its output; keep the CSV fixture inline.
- Confidence: confirmed

### [P2] `daily-signer-path.test.js` asserts source text and the wrong value, and needs a prebuilt artifact
- Location: `data-sync/test/daily-signer-path.test.js:7-11`
- Code:
```js
test('daily sync resolves the built shared signer without contacting KMS', () => {
  const script = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'daily-sync.js'), 'utf8');
  assert.match(script, /require\('\.\.\/\.\.\/packages\/shared\/dist\/index\.js'\)/);
  const shared = require(path.join(__dirname, '..', '..', 'packages', 'shared', 'dist', 'index.js'));
  assert.equal(typeof shared.createSigner, 'function');
});
```
- Root cause: the assertions prove (a) a string appears in `daily-sync.js` and (b) the shared package exports `createSigner`. They do **not** prove that the daily pipeline resolves and *uses* that signer to sign the Merkle update — the security-critical property. The test also hard-depends on a compiled `packages/shared/dist` (present locally, but `MODULE_NOT_FOUND` unless the package is built first — a build-order dependency inside a unit test).
- Impact: the KMS/signing path can be broken (or bypassed, e.g. by switching to a raw `PRIVATE_KEY` wallet) while this test stays green; and the suite's pass/fail becomes dependent on an unrelated build step.
- Fix: inject a fake signer into the daily-sync service and assert it is called with the Merkle root and that the tx is signed with it; keep the text assertion only as a secondary guard.
- Confidence: confirmed

### [P2] Partial API-key material is printed to logs
- Location: `data-sync/scripts/debug/testEtherscanSimple.js:12`, `debug/testChainalysisDocs.js:124`, `debug/testReactorDeep.js:57-59`, `debug/testEtherscanDebug.js:12`
- Code:
```js
  console.log(`API Key: ${API_KEY.slice(0, 4)}...${API_KEY.slice(-4)}\n`);
```
```js
  console.log(`Key长度: ${API_KEY.length}`);
  console.log(`Key前缀: ${API_KEY.slice(0, 4)}...`);
  console.log(`Key后缀: ...${API_KEY.slice(-4)}`);
```
- Root cause: key material (8 of ~32 characters, plus the exact length) is written to stdout, which in CI is the log artifact; these scripts also crash with a `TypeError` when the env var is unset.
- Impact: partial key disclosure in retained logs reduces the brute-force space of an Etherscan/Chainalysis key and identifies the key length; the `TypeError` makes the diagnostic output useless exactly when the key is missing.
- Fix: print only the key length (or a fixed mask such as `****`), and guard with `if (!API_KEY) { ...exit(1) }`.
- Confidence: confirmed

### [P2] The hourly Etherscan retry cron can never succeed, and `manageRetry.js` mutates the root crontab without confirmation
- Location: `data-sync/scripts/debug/retryEtherscan.sh:32` (and `:37`), `data-sync/scripts/debug/manageRetry.js:48-57,65`
- Code:
```sh
node scripts/testEtherscanSimple.js >> "$LOG_FILE" 2>&1   # retryEtherscan.sh:32
```
```js
    await execPromise(`echo "${newCrontab}" | crontab -`);   // manageRetry.js:8
```
- Root cause: the script lives at `scripts/debug/testEtherscanSimple.js`, not `scripts/testEtherscanSimple.js` — the cron job always fails with MODULE_NOT_FOUND and never reaches `fetchEtherscanData.js` (`:37`). `manageRetry.js` installs/replaces the crontab entry and writes a marker under `/root/.openclaw/...` with no `--dry-run`, no confirmation and no diff output.
- Impact: the documented self-healing "每小时自动重试" mechanism is dead; and running `manageRetry.js` silently installs an hourly job that writes to the risk database through `fetchEtherscanData.js` (which itself has the P2 defects above). The crontab rewrite also runs through a shell (see next finding).
- Fix: correct the path; add `--status` / `--install` / `--remove` flags and print the crontab diff before writing; use `execFile('crontab', ['-'], {input})` instead of `echo | crontab -`.
- Confidence: confirmed

### [P2] Crontab content is re-expanded by a shell during the rewrite
- Location: `data-sync/scripts/debug/manageRetry.js:52,57`
- Code:
```js
      await execPromise(`echo "${newCrontab}" | crontab -`);
```
```js
    await execPromise(`echo "${newCrontab}" | crontab -`);
```
- Root cause: the current crontab (read back with `crontab -l`) is interpolated into a shell command inside double quotes, so `$()`, backticks and `"` in any existing crontab line are evaluated by the shell before `crontab` sees them.
- Impact: a crontab line containing shell metacharacters is executed with the privileges of the cron owner (root in the documented `/root/.openclaw` deployment) when the retry helper rewrites the crontab — command injection into the shell.
- Fix: `execFile('crontab', ['-'], { input: newCrontab })` — no shell, no interpolation.
- Confidence: confirmed (code path) / suspicious (exploitability depends on the pre-existing crontab content)

### [P2] Compose: default database password and a host-published PostgreSQL port
- Location: `data-sync/docker-compose.yml:9` and `:14`
- Code:
```yaml
      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD:-changeme}
...
    ports:
      - "5432:5432"
```
- Root cause: the password falls back to `changeme` and the port is published on all host interfaces.
- Impact: any host on the network can reach the database with a guessable credential; `docker compose up` without a `.env` silently deploys a weak credential.
- Fix: remove the default (fail fast if `POSTGRES_PASSWORD` is unset) and bind the port to `127.0.0.1:5432:5432` or drop the mapping entirely.
- Confidence: confirmed

### [P2] Compose never passes the backend database URL — the backend sync silently no-ops in the container deployment
- Location: `data-sync/docker-compose.yml:27-33` vs `data-sync/scripts/push-to-backend-db.js:33-37`; `.github/workflows/daily-sanctions-sync.yml:94`
- Code:
```yaml
    environment:
      DATABASE_URL: ${DATABASE_URL}
      CHAINALYSIS_API_KEY: ${CHAINALYSIS_API_KEY}
      MISTTRACK_API_KEY: ${MISTTRACK_API_KEY}
      RPC_URL: ${RPC_URL}
      SYNC_PRIVATE_KEY: ${SYNC_PRIVATE_KEY}
      RISK_REGISTRY_CONTRACT: ${RISK_REGISTRY_CONTRACT}
```
```js
  const url = process.env.BACKEND_DATABASE_URL || process.env.DATABASE_URL_SYNC_VALUE;
  if (!url) {
    console.log('\n⏭️ 后端库未配置（BACKEND_DATABASE_URL），跳过 DB 同步');
```
- Root cause: `BACKEND_DATABASE_URL`, `DB_SSL` and `DB_SSL_CA` are absent from the compose environment, although the CI workflow does provide `BACKEND_DATABASE_URL`. The script treats "no URL" as a normal skip.
- Impact: the compose deployment never updates the backend `address_risks` table that `demo/address-check` reads, so the public endpoint and the chain diverge — the exact divergence `push-to-backend-db.js` exists to prevent — and the skip is reported as a benign informational message.
- Fix: pass `BACKEND_DATABASE_URL`, `DB_SSL` and `DB_SSL_CA` through compose (from the host env), and make the skip fail loudly when the deployment profile expects a backend sync.
- Confidence: confirmed

### [P3] Synthetic placeholder addresses are shipped as score-100 blacklist entries
- Location: `data-sync/scripts/expand-library.js:10-14`, `data-sync/scripts/importEtherscanStatic.js:43`, `data-sync/scripts/aggregateOpenSource.js:76`
- Code:
```js
  { address: '0x1e2c4c43f19e2a3c4d5e6f7a8b9c0d1e2f3a4b5', category: 'BLACKLIST', riskScore: 100, reason: 'Known Exploiter', tags: ['EXPLOITER', 'HACK'] },
  { address: '0x0000000000000000000000000000000000000001', category: 'GRAYLIST', riskScore: 50, reason: 'MEV Bot', tags: ['MEV', 'BOT'] },
```
```js
  { address: '0x9d5e8a8b6f5a7c4d3e2f1a0b9c8d7e6f5a4b3c2d', name: 'Known Scam', category: 'BLACKLIST', riskScore: 100, tags: ['Scam', 'Fraud'] },
```
- Root cause: these are hand-written placeholders (sequential/repeating hex; `0x…0001`/`0x…0002` are the canonical burn/precompile addresses) with no source id, no provenance metadata and no verification. `expand-library.js` also appends them to `aggregated-risk-data.json` and rewrites `risk-database.json`.
- Impact: if any of these reaches the chain (they are `BLACKLIST`/100 and eligible for chain write), a non-existent address is published as sanctioned. The provenance record carries only the free-text reason, so the on-chain data is indistinguishable from a verified OFAC entry.
- Fix: delete the placeholder lists; require each blacklisted row to carry a machine-verifiable source reference (`metadata.sourceId`), and add a test that every hardcoded blacklist address exists in the upstream list.
- Confidence: suspicious (no on-chain lookup was possible offline; the placeholder pattern and the absence of any provenance are visible)

### [P3] The risk baseline JSON is written non-atomically
- Location: `data-sync/scripts/expand-library.js:29,31`, `data-sync/scripts/aggregateOpenSource.js:203,211`, `data-sync/scripts/fetchRealRiskData.js:139,141`
- Code:
```js
fs.writeFileSync(aggFile, JSON.stringify(all, null, 2));
```
- Root cause: `risk-database.json` / `aggregated-risk-data.json` are overwritten in place with no temp-file + rename, and the three scripts write the same two files with no mutual exclusion.
- Impact: a crash or full disk mid-write leaves a truncated JSON file; the daily pipeline's `loadLocalCache` fallback then throws on parse and aborts the whole run — the baseline that the provenance cross-round comparison depends on is silently destroyed.
- Fix: write to `<file>.tmp` then `rename` (atomic on the same filesystem); and have one script own the aggregate output.
- Confidence: confirmed

### [P3] API keys are stored in plaintext in the database
- Location: `data-sync/prisma/schema.prisma:118`, `data-sync/prisma/migrations/20260401074407_init/migration.sql:35`
- Code:
```prisma
  apiKey    String?
```
- Root cause: `DataSourceConfig.apiKey` is an unencrypted column (the logger sanitises output, but the persisted value is cleartext).
- Impact: anyone with read access to the DB (or to a `backup_records`/backup file) obtains upstream API keys in cleartext.
- Fix: keep keys in a secret manager (or encrypt at rest with a KMS-managed key) and store only a reference in `DataSourceConfig`.
- Confidence: confirmed

### [P3] `.env.example` omits `DATABASE_URL` (and `REDIS_URL`)
- Location: `data-sync/.env.example` (76 lines; no `DATABASE_URL` entry — nearest anchors: `:11 PRIVATE_KEY=`, `:41 ETHERSCAN_API_KEY=`, `:72 BACKEND_DATABASE_URL=`)
- Root cause: `prisma/schema.prisma:27` uses `url = env("DATABASE_URL")` and the redis client is configured from `REDIS_URL` (e.g. `src/utils/lock.js`), but neither variable appears in the example file.
- Impact: an operator who copies `.env.example` gets a Prisma client that cannot resolve the datasource and a Redis client with no configured URL — a deployment papercut that surfaces as an opaque Prisma error.
- Fix: add `DATABASE_URL="file:./prisma/data/riskdb.sqlite"` (dev) and `REDIS_URL=redis://127.0.0.1:6379` to `.env.example`.
- Confidence: confirmed

### [P3] Unpinned base image and no container hardening flags
- Location: `data-sync/Dockerfile:1`, `data-sync/docker-compose.yml:26-44`
- Code:
```dockerfile
FROM node:22-alpine
```
- Root cause: the base image floats on a tag (no digest), and the compose service sets `user`/`read_only` but no `cap_drop: ALL`, `security_opt: no-new-privileges` or resource limits.
- Impact: a re-published `node:22-alpine` tag changes the runtime contents of the image that holds the chain-signing credentials; the container also keeps all default capabilities.
- Fix: pin `node:22-alpine@sha256:…`; add `cap_drop: [ALL]`, `security_opt: [no-new-privileges:true]` and memory/CPU limits.
- Confidence: confirmed

### [P3] Test temp directories are created inside the repository working tree
- Location: `data-sync/test/audit-logger-loop.test.js:10` and `:29`
- Code:
```js
  const dir = fs.mkdtempSync(path.join(process.cwd(), '.test-audit-'));
```
- Root cause: the audit tests use `process.cwd()` (`data-sync/`) instead of `os.tmpdir()`, unlike every other test in the suite.
- Impact: a crashed run leaves `.test-audit-*` directories inside the repo working tree (untracked noise; `rmSync` in `finally` never runs if the process is killed), and the test can fail with `EACCES`/`EROFS` when the suite runs from a read-only checkout.
- Fix: use `fs.mkdtempSync(path.join(os.tmpdir(), 'fides-audit-'))`.
- Confidence: confirmed

## Cross-module notes

- **The daily pipeline does not use the audited import scripts.** `scripts/daily-sync.js` (not in my scope) has its own source list and writes through `src/provenance.js` → `src/chainProfileSync.js`. Consequently P1-6 (sanctions false negatives) and P2-13 (no dry-run) affect the *auxiliary* tooling, while the production path depends on `src/provenance.js` / `src/chainProfileSync.js` — those are reviewed elsewhere. The dead `scripts/fetchEtherscanData.js` / `importEtherscanStatic.js` still sit on disk and are reachable via the cron helper (P2-16).
- **The two root audit reports overstate the current state.** `FULL_CODE_AUDIT_2026-12-06.md:93` claims "`pretest=prisma generate` … 从零依赖安装后 116 项测试通过"; the pretest script exists and the test count is exactly 116, but (a) CI installs with `--ignore-scripts` (P1-8), (b) one of the 116 is vacuous without its fixture (P2-14), and (c) two of the 116 assert test-local copies rather than product code (P2-15). `LOOP_AUDIT_REPORT_2026-12-06.md:115` says "110 passed" — the files now contain 116, so the two reports are already inconsistent with each other and with the tree.
- **The `M-29` Dockerfile claim holds**: `npm ci` → `COPY . .` → `npx prisma generate` → `npm prune --omit=dev` (Dockerfile:9,11,12,15) with a non-root user (`:133`) and a healthcheck that matches the real route (`/health` on port 3001 — `src/utils/healthCheck.js:49`, `src/index.js:178`). The `@prisma/client` postinstall runs *before* the schema is copied, so it no-ops — harmless, since `npx prisma generate` runs after.
- **Dependency pinning is sound**: `package-lock.json` is consistent with `package.json` (integrity hashes present for every direct dep), `follow-redirects` is pinned exactly to 1.16.2, and the `ws` override to 8.23.0 (package.json:35) addresses the GHSA-37g9-w4hg-h9qr finding from `LOOP_AUDIT_REPORT_2026-12-06.md:93`. `engines.node >= 20` matches the `node:22` images. The "npm audit → 0 vulnerabilities" claim could not be re-verified (no network).
- **Address hygiene is inconsistent repo-wide, not just in my scope.** Beyond the scripts in scope, `src/adapters/etherscanAdapter.js:28` (`0x8d3e657e5e5e5e…`), `chainlink-automation.js:201,207` (`0xfd8610d2…`, `0x6c2e2c2c…`) and `src/adapters/openSourceEnhancedAdapter.js:197,209,221` (the `…39dbf` / `…53f291` typos) carry the same placeholder/typo pattern. A single canonical, provenance-tagged address registry shared by `src/adapters/*` and `scripts/*` would remove this whole class of defect.
- **The `data_source_configs.apiKey` column and the `logger.js` secret-scrubbing machinery are complementary but disjoint**: the logger sanitises what is printed, while the DB persists the raw key (P3 above).
- **`importHistoricalData.js --source=<name>` is safe**: `syncSingleSource()` resolves `this.adapters[sourceName]` and throws `未知数据源` for unknown names, which the script converts to `process.exit(1)`. No path/URL injection.
- **Chainalysis endpoint reality**: the debug scripts (`testAllEndpoints.js`, `testAuthMethods.js`, `testChainalysisDocs.js`, `testReactorDeep.js`) consistently record that the v1/v2 screening endpoints return 404/410 and Reactor returns 403 — consistent with `fetchChainalysisData.js` targeting `https://api.chainalysis.com/api/v1/sanctions/screening`, which per those probes no longer exists. This reinforces P1-6: the screening path in production is likely failing *and* being reported as "no sanctioned addresses found".

## Not covered

- `data-sync/src/**` (adapters, `scheduler.js`, `chainProfileSync.js`, `provenance.js`, `riskGrading.js`, `blockchainService.js`, `resilientDownload.js` internals, `logger.js`, `config.js`, `lock.js`, `nonceManager.js`, `healthCheck.js`, `dlq.js`, `backup.js`) — read only where needed as evidence for in-scope findings.
- `data-sync/sanctions-sync.js`, `chainlink-automation.js`, and the root-level scripts not in my list (`daily-sync.js`, `syncToChain.js`, `update-merkle-root.js`, `verify-daily-runtime.js`, `checkStatus.js`, `batch-verify.js`, `switch-db.js`, `daily-sync-scheduler.js`) — other reviewers' scope.
- `packages/shared` (source and `dist`), `apps/web`, `packages/ui` (out of scope by instruction).
- `.github/workflows/*` other than `daily-sanctions-sync.yml` (read for the CI claim only); container/Kubernetes manifests outside `data-sync/`.
- The **contents** of `prisma/data/riskdb.sqlite` beyond extracted table names; no row-level data inspection.
- `node_modules` contents beyond the presence/absence of `@prisma/engines` binaries and the absent generated Prisma client.
- Runtime verification: no script, test suite, build, `npm ci`, `npm audit`, or container build was executed (read-only constraint; the parent session runs those). Consequently the actual pass/fail status of the 116 tests, whether `prisma generate` succeeds in CI, and whether `npm audit` reports 0 vulnerabilities remain **unverified by execution**.
- No on-chain lookup of the suspicious addresses (no network): the "fabricated address" judgement in P3 rests on hex-pattern analysis and on internal contradictions with `src/adapters/ofacSimpleAdapter.js`.

**VERDICT: FAIL** — 7 P1 findings (broken `prisma.syncLog` audit write, migration/schema drift, unbootstrappable production DB path, API-key disclosure with TLS verification disabled, unwritable container cache, sanctions-screening false negatives, contradictory blacklist addresses), plus 11 P2 and 7 P3 defects. The specific claims put to audit are partly substantiated (`pretest=prisma generate` exists, 116 test cases exist, Docker dev-dep pruning and healthcheck are correct) but the "116 tests passing" claim is not currently demonstrable and the audit-log write path in the import scripts is provably broken.