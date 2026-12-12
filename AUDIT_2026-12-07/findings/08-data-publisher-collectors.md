# 审查单元 08：data-publisher 采集器

All evidence is collected and cross-checked against the installed dependency sources and the on-chain contracts. Here is the independent verification audit.

---

# Independent Verification Audit — `data-publisher` collectors

Scope: the 11 collector/ingest files in `data-publisher/src/`. `apps/web` and `packages/ui` were never opened. Nothing was created, edited, or deleted; no builds, tests, or network calls were run.

## Files read

**In scope (read in full, line by line)**

| File | Lines |
|---|---|
| `data-publisher/src/batch-collector.ts` | 989 |
| `data-publisher/src/collector.ts` | 349 |
| `data-publisher/src/collectors-extended.ts` | 186 |
| `data-publisher/src/ofac-fetcher.ts` | 297 |
| `data-publisher/src/opensanctions-collector.ts` | 377 |
| `data-publisher/src/fatf-collector.ts` | 159 |
| `data-publisher/src/fatf-publisher.ts` | 298 |
| `data-publisher/src/fatf-scheduler.ts` | 197 |
| `data-publisher/src/processor.ts` | 200 |
| `data-publisher/src/address-enricher.ts` | 196 |
| `data-publisher/src/address-utils.ts` | 82 |

**Supporting context (read for evidence only; cited, not audited)**

`data-publisher/src/config.ts`, `types.ts`, `riskTier.ts`, `logger.ts`, `index.ts`, `scheduler.ts`, `batch-scheduler.ts`, `kms-key-manager.ts`; `apps/contracts/contracts/RiskRegistry.sol`, `PolicyEngine.sol`; `apps/contracts/gas-report.txt`; `apps/contracts/test/RiskRegistry.test.js`, `FidesOrigin.test.js`, `R2AuditFixes.test.js`; `data-publisher/tests/pagination-loop-contract.test.js`; `LOOP_AUDIT_REPORT_2026-12-06.md`, `FULL_CODE_AUDIT_2026-12-06.md`; installed sources `node_modules/node-cron/dist/{node-cron,_shared}.js`, `node_modules/ethers/lib.commonjs/abi/bytes32.js`, `node_modules/axios/lib/defaults/index.js`.

All 11 in-scope files were also diffed against `.audit-backup-20261207/data-publisher/src/*` — **all IDENTICAL**, so no previously-claimed fix was silently reverted inside the scope.

**Re-verification of the three prior-report claims**

| Claim | Verdict |
|---|---|
| `LOOP_AUDIT_REPORT_2026-12-06.md:67` (R1-19, P1): "1000 页硬上限、重复页签名检测、payload 数组校验；新增两项终止测试" | **Implemented but incomplete.** All three mechanisms exist (`collector.ts:252`, `:270`, `:275-279`) and `tests/pagination-loop-contract.test.js:22-34` holds the two claimed termination tests. The duplicate detector, however, compares each page only with the **immediately previous** page, and the abort is swallowed upstream. See P1-9. |
| Duplicate-page detection | **Present but insufficient** — `previousPageSignature` only. See P1-9. |
| Payload validation | **Present and correct** — `Array.isArray(pageResults)` at `collector.ts:279`, matching the test at `tests/pagination-loop-contract.test.js:30-34`. No defect. |
| `FULL_CODE_AUDIT_2026-12-06.md` "data-publisher 77 tests / 7 suites" | **Not executed** (no Node runtime — see *Not covered*). The 7 suite files are present and consistent with the claim. |

## Findings

### [P0] FATF weekly cron task is created but never started — the pipeline never fires
- Location: `data-publisher/src/fatf-scheduler.ts:64`
- Code:
```ts
    this.task = cron.createTask(cronExpr, async () => {
      await this.runPipeline();
    }, {
      timezone: 'UTC',
      noOverlap: true,
    });

    logger.info('FATFScheduler: started');
```
- Root cause: node-cron v4 `createTask()` only *constructs* a task. Verified in `data-publisher/node_modules/node-cron/dist/node-cron.js:648` (`function createTask(...)`) versus `:631-635`, where `schedule()` alone performs `started = task.start()`. `fatf-scheduler.ts` never calls `this.task.start()` — the only other reference to `this.task` is `this.task.stop()` at `:79`. The two sibling schedulers in the same package do call `.start()` (`src/batch-scheduler.ts:49`).
- Impact: The scheduled FATF enrichment pipeline never executes. `src/index.ts:62-63` builds the scheduler and calls `start()`, which logs "FATFScheduler: started" — it is a false ready signal. The only remaining execution path is `src/index.ts:65-70`, which fires the pipeline once **only when `config.fatf.dryRun` (`FATF_DRY_RUN`) is true**, i.e. in the documented dry-run posture. With `FATF_DRY_RUN=false` (production posture) the FATF pipeline never runs at all: OFAC crypto addresses are never enriched with FATF blacklist/greylist tiering and never published. A sanctions-compliance feature is silently dead in production while reporting itself as started.
- Fix: call `this.task.start();` immediately after `createTask`, or replace `cron.createTask(...)` with `cron.schedule(...)` (which starts the task) and keep the returned handle for `stop()`.
- Confidence: confirmed

### [P1] FATF publisher ignores `FATF_RISK_REGISTRY_ADDRESS` and hardcodes a contract address
- Location: `data-publisher/src/fatf-publisher.ts:57`
- Code:
```ts
    const rpcUrl = opts?.rpcUrl ?? config.publisher.rpcUrl;
    const chainId = opts?.chainId ?? config.publisher.chainId;
    const registryAddress = opts?.registryAddress ?? '0x7a41abE5B170085fDe9d4e0a3BaD47A70bAC52bc';
```
- Root cause: `data-publisher/src/config.ts:264` defines `fatf.riskRegistryAddress: getEnv('FATF_RISK_REGISTRY_ADDRESS')`, and `data-publisher/src/config.ts:46` makes that variable **required** (module load throws if unset). A grep of `data-publisher/src` for `config.fatf.` returns only `enabled`, `dryRun`, `blacklistUrl`, `greylistUrl`, `useFallback`, `ofacTimeout`, `cron` — `fatf.riskRegistryAddress` is never read anywhere. `fatf-scheduler.ts:157` constructs `new FATFPublisher()` with no options, so the literal always wins.
- Impact: The FATF oracle always targets the literal `0x7a41…52bc` on `config.publisher.chainId` (default 11155111/Sepolia, `data-publisher/src/config.ts:173`), while the deployment manifests operators actually configure inject `FATF_RISK_REGISTRY_ADDRESS` as if it were honoured (`k8s/deployment.yaml:77`, `k8s/cronjob.yaml:93`). If that literal is not the contract deployed on the configured chain, `initialize()` fails the ORACLE_ROLE probe (`fatf-publisher.ts:81-92`) and the pipeline aborts; if some *other* contract lives at that address on that chain, FATF tiers are written to the wrong registry and the main publisher's registry never sees them. The env var is required-but-dead — a configuration trap that produces no error.
- Fix: `const registryAddress = opts?.registryAddress ?? config.fatf.riskRegistryAddress;` and delete the literal (keep any fallback behind an explicit `NODE_ENV !== 'production'` guard).
- Confidence: confirmed

### [P1] `FATF_DRY_RUN` does not gate FATF publishing
- Location: `data-publisher/src/fatf-publisher.ts:62`
- Code:
```ts
    this.dryRun = opts?.dryRun ?? config.publisher.dryRun;
    this.gasLimit = opts?.gasLimit ?? config.publisher.gasLimit;
```
- Root cause: The publisher reads `config.publisher.dryRun` (`DRY_RUN`), never `config.fatf.dryRun` (`FATF_DRY_RUN`, `data-publisher/src/config.ts:268`). Across `data-publisher/src`, `config.fatf.dryRun` is read in exactly one place — `data-publisher/src/index.ts:65` — and that use only decides whether to fire the one-shot dry-run pipeline. `fatf-scheduler.ts:157` creates `new FATFPublisher()` without a `dryRun` option, so the FATF publisher's flag is always `DRY_RUN`.
- Impact: `FATF_DRY_RUN` is shipped and documented as the FATF safety switch (`k8s/configmap.yaml:113` sets `FATF_DRY_RUN: "true"`; `k8s/README.md:93` describes it as the FATF dry-run control), but it does **not** stop the FATF publisher from signing and broadcasting transactions. An operator who sets `DRY_RUN=false` while leaving `FATF_DRY_RUN=true` still gets live on-chain writes from the FATF path. `fatf-publisher.ts:90` additionally uses `this.dryRun` to decide whether to tolerate a missing ORACLE_ROLE, so the wrong flag also disables a safety check.
- Fix: `this.dryRun = opts?.dryRun ?? config.fatf.dryRun ?? config.publisher.dryRun;`, and pass `dryRun: config.fatf.dryRun` explicitly at `fatf-scheduler.ts:157`.
- Confidence: confirmed

### [P1] `stringToBytes32` truncates nothing — it throws instead
- Location: `data-publisher/src/address-utils.ts:73`
- Code:
```ts
export function stringToBytes32(str: string): string {
  const encoded = ethers.encodeBytes32String(str);
  // If the string is 31 bytes or less, encodeBytes32String returns a valid bytes32
  if (encoded.length === 66) return encoded;

  // String is too long — truncate at byte boundary
  const bytes = Buffer.from(str, 'utf8');
```
- Root cause: `ethers.encodeBytes32String` throws `"bytes32 string must be less than 32 bytes"` when the UTF-8 length exceeds 31 bytes (`data-publisher/node_modules/ethers/lib.commonjs/abi/bytes32.js:13-19`). Because the encode call happens **first**, the `encoded.length === 66` guard can never be false — the function always throws before reaching the truncation branch, making the documented fallback (`:63-72`, "safely truncates longer strings at byte boundaries") unreachable code.
- Impact: Every caller relying on the documented truncation receives an exception instead. This is live, not theoretical: `fatf-publisher.ts:409-411` routes all FATF tags through this function, and `batch-collector.ts:658` calls `ethers.encodeBytes32String` directly with no wrapper at all. Two concrete dependent failures are filed separately (P1-5, P1-6). Even if reached, `bytes.slice(0,31).toString('utf8')` would split a multi-byte UTF-8 character.
- Fix: measure before encoding, truncating on a code-point boundary:
```ts
export function stringToBytes32(str: string): string {
  let bytes = Buffer.from(str, 'utf8');
  if (bytes.length > 31) {
    let end = 31;
    while (end > 0 && (bytes[end] & 0xc0) === 0x80) end--;
    bytes = bytes.subarray(0, end);
  }
  return ethers.encodeBytes32String(bytes.toString('utf8'));
}
```
- Confidence: confirmed

### [P1] FATF publisher silently drops every address whose entity name is ≥ 25 characters
- Location: `data-publisher/src/fatf-publisher.ts:281`
- Code:
```ts
    if (jur.entityName) {
      // Truncate entity name to fit bytes32 (31 chars max after hex encoding)
      const name = jur.entityName.slice(0, 31);
      tags.push(`entity:${name}`);
    }
```
- Root cause: The 31-byte budget applies to the **whole tag string**, but the code truncates the name to 31 *characters* and then prepends the 7-byte prefix `entity:`. Any entity name of 25+ characters yields a tag of 32+ bytes → `stringToBytes32` → `ethers.encodeBytes32String` throws (P1-4). The throw is caught per address at `fatf-publisher.ts:132-139`, which records `status: 'failed'`.
- Impact: OFAC SDN entity names routinely exceed 25 characters. Every such address is marked failed and never published, and the failure surfaces only as a per-address log line while the pipeline still reports a "complete" run (`fatf-scheduler.ts:161-176`). The entities silently dropped are precisely the large, well-known sanctioned organisations where FATF tiering matters most.
- Fix: budget the prefix, `const name = jur.entityName.slice(0, 31 - 'entity:'.length);`, and pass it through the byte-safe encoder; or store the entity id instead of the display name.
- Confidence: confirmed

### [P1] One over-long country tag destroys an entire 100-address batch
- Location: `data-publisher/src/batch-collector.ts:828`
- Code:
```ts
      tags: ofacCandidates.map(e => [OFAC_SOURCE.tag, `country:${e.country.toLowerCase().replace(/\s+/g, '_')}`]),
```
Encode site — `data-publisher/src/batch-collector.ts:657`:
```ts
      const validTags = validIndices.map(idx => batchTags[idx]).map(tagArr =>
        tagArr.map(t => ethers.encodeBytes32String(t))
      );
```
- Root cause: `e.country` is **free text**, not an ISO2 code: `resolveOwnerCountry` → `extractCountry` (`batch-collector.ts:396-410`) returns the raw FTM `properties.country` value, and the module's own `ofac-fetcher.ts:294` shows the pattern of falling back to the original name. A value such as "Korea, Democratic People's Republic of" becomes `country:korea,_democratic_people's_republic_of` = 48 bytes. `ethers.encodeBytes32String` is called directly (no safe wrapper) inside the per-batch `try`, so the throw escapes to the batch-level `catch` at `batch-collector.ts:730`, which pushes **all** `batchAddrs` — 100 addresses — into `failedAddresses`.
- Impact: One long country name fails a whole 100-address batch rather than the single offending address; the per-address pre-validation at `:632-646` validates only the *address*, never the tag bytes. Because the same OFAC record is re-fetched every run, the failing batch is retried and fails identically, permanently blocking the ~100 addresses that share it.
- Fix: clamp the country before concatenation (`e.country.slice(0, 24)`) and use a byte-safe encoder; isolate tag encoding per address so one bad tag cannot fail the batch, e.g. catch per tag and fall back to `OFAC_SOURCE.tag` alone.
- Confidence: confirmed

### [P1] Batch verification reports stale on-chain state — and RPC errors — as "published"
- Location: `data-publisher/src/batch-collector.ts:706`
- Code:
```ts
            const profile = await registry.getRiskProfile(addr);
            if (profile && profile[3] && Number(profile[3]) > 0) {
              verifiedSuccess.push(addr);
            } else {
              contractSkipped.push(addr);
            }
          } catch {
            // If verification call fails, conservatively assume success (tx was mined)
            verifiedSuccess.push(addr);
          }
```
- Root cause: `getRiskProfile` returns `(uint8 riskScore, uint8 tier, bytes32[] tags, uint256 lastUpdated, bool isSanctioned)` (ABI at `batch-collector.ts:792`). `profile[3]` is `lastUpdated` — the timestamp of *some* previous write, never compared against the current transaction. Any address written once in the past satisfies `Number(profile[3]) > 0` forever. The contract's batch path **skips** rather than reverts on the 1-hour rate limit (`RiskRegistry.sol:309-311` emits `BatchUpdateSkipped("Update too frequent")`), so a legitimate skip is indistinguishable from a successful write. The `catch` branch additionally classifies every RPC error as success.
- Impact: Addresses the contract skipped are written into `state.sources['ofac-sdn'].addresses` as synced (`:836-839`) and removed from the failed set, so they are never retried. Local state permanently diverges from chain state, and the reported `failed` count understates real failures.
- Fix: compare against the mined block's timestamp — require `Number(profile[3]) >= minedAt` where `minedAt` comes from `receipt.blockNumber` — and treat a failed `getRiskProfile` as *unverified* (retry) rather than success.
- Confidence: confirmed

### [P1] A ScamSniffer outage is recorded as a successful sync
- Location: `data-publisher/src/batch-collector.ts:550`
- Code:
```ts
  const resp = await axios.get(SCAM_SOURCE.url, { timeout: 30000 });

  if (!Array.isArray(resp.data)) {
    logger.warn('ScamSniffer response is not an array, skipping');
    return [];
  }
```
- Root cause: No `validateStatus` is supplied, so axios resolves any 2xx and hands any 3xx/4xx/5xx body to `Array.isArray`. A 404 JSON error object (`{"message":"Not Found"}`) or a 500 HTML page takes the `!Array.isArray` branch and returns `[]` — indistinguishable from "the source legitimately has no new addresses". `runBatchSync` then treats an empty candidate list as "nothing to do" (`:881`, `:908-910`) and still advances the clock: `state.lastSync = now; … saveState(state);` (`:913-918`). There is also no retry/backoff here, unlike `collector.ts:109-146`.
- Impact: A dead or moved upstream URL (a raw GitHub URL, `batch-collector.ts:114`) is silently converted into "sync succeeded, 0 new addresses". Phishing addresses are never published, and every external monitor keyed on `lastSync` reports the source as healthy. Because the state advances, the failure is baked in and there is nothing to alert on.
- Fix: require HTTP 200 (`validateStatus: s => s === 200`), treat a non-array or empty response as an error to be retried and surfaced, and do not advance `state.lastSync` when a source failed.
- Confidence: confirmed

### [P1] OpenSanctions pagination detects only *consecutive* duplicate pages, and the abort is swallowed
- Location: `data-publisher/src/collector.ts:275`
- Code:
```ts
      const pageSignature = JSON.stringify(pageResults.map((entity: any) => entity?.id ?? entity?.caption ?? null));
      if (pageSignature === previousPageSignature) {
        throw new Error('OpenSanctions pagination returned a duplicate page');
      }
      previousPageSignature = pageSignature;
```
- Root cause: Re-verification of the prior-report claim (`LOOP_AUDIT_REPORT_2026-12-06.md:67`): all three claimed mitigations **are present** — the 1000-page cap (`:252`, `:260`), the signature check (`:275-279`), the payload array check (`:270`) — and `data-publisher/tests/pagination-loop-contract.test.js:22-34` holds the two claimed termination tests. But the detector compares each page only against the **immediately previous** page, so an upstream that alternates between two distinct pages (A, B, A, B, …) is never flagged. The loop then runs to the 1000-page cap, issuing up to 1000 sequential requests at `OPENSANCTIONS_TIMEOUT` (default 30 000 ms, `data-publisher/src/config.ts:194`) — up to ~8 hours of wall clock — and the cap error is swallowed by `collectAll` (`:194-205`), which logs a warning and returns the partial result set as if complete.
- Impact: The P1 claim "fixed" is only partially implemented. Termination is bounded, but the exact upstream scenario R1-19 describes (upstream ignoring `offset`) now stalls the publisher for hours before aborting, and the caller cannot distinguish a truncated page set from a complete one — sanctions data can be silently partial.
- Fix: keep a `Set` of all seen page signatures (not just the previous), abort on any repeat, cap the accumulated record count, and rethrow per-source failures out of `collectAll` (or return a per-source error map) instead of degrading to partial data.
- Confidence: confirmed

### [P1] Fixed 100-address batches, 5 M gas cap, and no fallback chunking
- Location: `data-publisher/src/batch-collector.ts:669`
- Code:
```ts
      const gasLimit = (estimatedGas * 120n) / 100n; // 20% buffer
      const maxGasLimit = 5000000n;
      if (gasLimit > maxGasLimit) {
        throw new Error(`Gas limit ${gasLimit} exceeds maximum ${maxGasLimit}. Reduce batch size.`);
      }
```
- Root cause: The batch size is hard-coded to the contract maximum `BATCH_MAX = 100` (`:121`, matching `RiskRegistry.sol:277`) and there is **no fallback**: when the cap trips, the message asks the operator to "Reduce batch size", but nothing reduces it — the exception is caught at `:277` and all 100 addresses are marked failed. The repository's own gas report shows `batchUpdateRiskProfiles` averaging 195 047 gas (`apps/contracts/gas-report.txt:88`), and every call site in `apps/contracts/test` uses **two** addresses (`RiskRegistry.test.js:81-87`, `FidesOrigin.test.js:95-101`). To stay under the cap the estimate must be ≤ ~4.17 M, i.e. ≤ ~41.7 k gas per address, whereas the measured per-address cost at N=2 is roughly 85 k (195 047 minus the 21 k base cost, halved). A linear extrapolation puts a 100-address batch near ~8.5 M gas — roughly twice the effective budget.
- Impact: At the hard-coded batch size the OFAC sync is expected to fail on every batch, so the collector can only make progress in batches far smaller than the code ever attempts, and each failure costs 100 addresses of retry churn.
- Fix: make the batch size adaptive — on the gas-cap error, halve the chunk size and retry (or estimate gas for a smaller chunk before sending) rather than discarding the whole batch.
- Confidence: confirmed for the missing fallback; suspicious for the gas magnitude at N=100 — extrapolated from the repo's two-address gas report, because the estimator could not be executed here (no Node runtime, no chain).

### [P2] CSV/JSON import always assigns `riskScore` 0 (duplicated fallback key)
- Location: `data-publisher/src/collectors-extended.ts:95`
- Code:
```ts
          const riskScore = parseInt(row.riskScore || row.riskScore || '0', 10);
```
Same defect — `data-publisher/src/collectors-extended.ts:148`:
```ts
    const riskScore = item.riskScore || item.riskScore || 0;
```
- Root cause: Both expressions repeat the same property. The evident intent was `row.riskScore || row.score` (and `item.riskScore || item.score`), so any record carrying only `score` is read as 0.
- Impact: Every imported record gets `riskScore = 0` → `scoreToTier(0)` = `RiskTier.UNKNOWN` (0) (`data-publisher/src/riskTier.ts:44-45`) → the record is published with tier UNKNOWN and score 0, i.e. inert and invisible to enforcement (`PolicyEngine.sol:588` blocks on HIGH, `:591` flags MEDIUM). A CSV/JSON import of genuine risk data therefore contributes nothing.
- Fix: `parseInt(row.riskScore ?? row.score ?? '0', 10)` and `item.riskScore ?? item.score ?? 0` — use `??` so a legitimate `0` is not silently replaced.
- Confidence: confirmed

### [P2] CSV import reads an arbitrary operator-controlled local file and publishes its content on-chain
- Location: `data-publisher/src/collectors-extended.ts:76`
- Code:
```ts
export async function fetchCSV(config: DataSourceConfig): Promise<RawRiskData[]> {
  const filePath = config.endpoint.replace('file://', '');
  
  try {
    await fs.access(filePath);
```
- Root cause: The path is taken verbatim from the source endpoint, which `data-publisher/src/config.ts:157` defines as `getEnv('CSV_PATH', 'file:///app/data/risk-data.csv')` — an arbitrary environment variable with no allow-list, no directory confinement and no traversal check. The file is then parsed and the `reason` / `source` / `tags` columns are pushed into `RawRiskData` (`:101-110`), which flows into the publisher and onto a public blockchain.
- Impact: Anyone able to set `CSV_PATH` (deployment config, env-injection, a compromised manifest) can read any file the process can read and exfiltrate its contents into immutable public chain state via the `reason` field. The innocuous default `file:///app/data/risk-data.csv` masks the arbitrary-path behaviour.
- Fix: resolve the path and confine it to a fixed data directory — `const root = path.resolve('/app/data'); const filePath = path.resolve(root, path.basename(config.endpoint.replace('file://',''))); if (!filePath.startsWith(root + path.sep)) throw …`.
- Confidence: confirmed

### [P2] Elliptic request URL is malformed (literal space in the path)
- Location: `data-publisher/src/collectors-extended.ts:23`
- Code:
```ts
  const response = await axios.get(`${config.endpoint}v2/wallet Screening`, {
    headers: {
      'x-api-key': config.apiKey,
      'Content-Type': 'application/json',
    },
    timeout: config.timeout,
    maxRedirects: 0,
  });
```
- Root cause: The path is built by naive concatenation and contains a literal space (`v2/wallet Screening`), which is not a legal URL path and must be percent-encoded. Separator handling also depends on the endpoint happening to end in `/`.
- Impact: The Elliptic source is non-functional as written — every request is malformed and returns 4xx, so the source contributes zero records while `collector.ts:123-124` treats it as a normal source. It is disabled by default (`ELLIPTIC_ENABLED=false`, `src/config.ts:134`), which is why the defect is invisible in production.
- Fix: `` `${config.endpoint.replace(/\/$/,'')}/v2/wallet-screening` `` — or take the full path from the endpoint config and validate it.
- Confidence: confirmed

### [P2] `fetchJSON` bypasses the SSRF guard and treats error pages as valid data
- Location: `data-publisher/src/collectors-extended.ts:129`
- Code:
```ts
  if (config.endpoint.startsWith('http')) {
    const response = await axios.get(config.endpoint, {
      timeout: config.timeout,
      maxRedirects: 0,
    });
    data = response.data;
  } else {
```
Payload handling — `data-publisher/src/collectors-extended.ts:142`:
```ts
  const items = Array.isArray(data) ? data : data.addresses || data.results || [];
```
- Root cause: Unlike `collector.ts`, which routes every HTTP call through `safeAxiosGet` → `assertSafeUrl` (`:58-62`), `fetchJSON` performs a raw `axios.get` with no host validation, no `validateStatus` and no `maxContentLength`. A non-2xx body (HTML error page, `{"message":"Not Found"}`) is accepted as data; `data.addresses || data.results || []` then yields `[]` and the function returns an empty result with no error raised.
- Impact: An unreachable or erroring endpoint is indistinguishable from "no risk data", so the source silently drops out of the merged profile set — the aggregate log only says "No data collected from any source" (`src/scheduler.ts:230-231`). No response-size cap either (see P2-17).
- Fix: route through the same `assertSafeUrl`/`safeAxiosGet` helper used by `collector.ts`, add `validateStatus: s => s === 200` and `maxContentLength`, and throw when the payload does not match the expected shape.
- Confidence: confirmed

### [P2] SSRF guard's IPv6 patterns can never match; decimal/short-form IPv4 and redirects bypass it
- Location: `data-publisher/src/collector.ts:19`
- Code:
```ts
  /^::ffff:(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/i,
  /^fc00:/i,
  /^fe80:/i,
  /^fd[0-9a-f]{2}:/i,
  /\.local$/i,
```
- Root cause: `assertSafeUrl` tests `parsed.hostname` (`:45`). Per the WHATWG URL standard an IPv6 host is serialised **with its brackets**, so `new URL('http://[::1]/').hostname === '[::1]'` and `new URL('http://[::ffff:127.0.0.1]/').hostname === '[::ffff:7f00:1]'`. Each of the four IPv6 patterns requires a leading `:`, `f`, `fc` or `fd` at position 0, so they can never match the bracketed form — this half of the guard is dead code. The IPv4 patterns also miss `127.1` (`/^127\./` requires a dot), decimal (`http://2130706433/`), hex (`http://0x7f000001/`) and the CGNAT range `100.64.0.0/10`. Finally, only the initial URL is validated, while axios follows up to 5 redirects unchecked (`collector.ts:155`, `:265`).
- Impact: The guard is materially weaker than it reads, and its own IPv6 intent is not implemented at all. Practical exploitability is bounded because the endpoints are operator-controlled (`src/config.ts:88`, `:113`, `:135`), but a redirect from a compromised or hijacked upstream reaches cloud metadata and internal hosts.
- Fix: normalise before testing — strip brackets, expand IPv4 shorthand/decimal/hex via `net.isIP` on the resolved address — and re-validate each redirect hop (axios `beforeRedirect`, or `maxRedirects: 0` with manual re-validation).
- Confidence: confirmed

### [P2] ZIP fallback uses `unzipSync` with no decompression bound and only handles single-entry archives
- Location: `data-publisher/src/ofac-fetcher.ts:100`
- Code:
```ts
          const zlib = await import('zlib');
          // ZIP files contain one or more entries. We need to parse the ZIP format.
          // For simplicity, use the unzipSync which handles standard ZIP files.
          const unzipped = zlib.unzipSync(buffer);
          const xml = unzipped.toString('utf-8');
```
- Root cause: (a) `zlib.unzipSync` has no output-size limit, so a small compressed payload can expand without bound (decompression bomb). (b) Node's `zlib.unzipSync` operates on a **single**-entry archive and raises `ERR_MULTIPLE_ENTRIES` when the archive contains more than one member — while the comment two lines above states the archive "contain[s] one or more entries". The OFAC `SDN_XML.ZIP` publication normally ships several members (`sdn.xml`, `sdn_advanced.xml`, `add_ids.xml`, …). (c) The primary path accepts any body longer than 1000 characters as "the SDN list" (`:54`) and `validateStatus: status < 400` accepts 3xx bodies as content (`:51`, `:78`).
- Impact: If the primary `treasury.gov` URLs fail, the fallback either throws (multi-entry archive) or decompresses unbounded; the failure path then throws `'OFAC SDN XML could not be fetched from any source'` (`:120`) and the entire OFAC source is lost rather than degraded.
- Fix: use a ZIP reader that enumerates members (`adm-zip`/`yauzl`), select `sdn.xml` by name, and bound the output (`zlib.inflateRawSync(..., { maxOutputLength })`).
- Confidence: suspicious — Node's multi-entry behaviour for `unzipSync` and the member list of the upstream ZIP could not be verified in this environment (no Node runtime, no network).

### [P2] No response-size cap on any upstream fetch; the 49 MB OFAC file is buffered twice
- Location: `data-publisher/src/batch-collector.ts:465`
- Code:
```ts
  const resp = await axios.get(OFAC_SOURCE.url, { responseType: 'text', timeout: 120000 });
  const entities = parseFTMResponse(resp.data as string);
```
- Root cause: axios v1 defaults `maxContentLength: -1, maxBodyLength: -1` (`data-publisher/node_modules/axios/lib/defaults/index.js:154-155`) — i.e. **no cap** — and no fetcher in this module sets one. The OFAC FTM export is ~49 MB (`opensanctions-collector.ts:438`). `responseType: 'text'` materialises it as one string, and `parseFTMResponse` then does `JSON.parse(trimmed)` on the whole string (`batch-collector.ts:229`), allocating a second full copy plus the parsed object graph. The same applies to `opensanctions-collector.ts:438` (CSV fallback — `responseType: 'text'`, so the "stream-parse" design does not actually stream), `ofac-fetcher.ts:171`/`:171`, `collector.ts:157`/`:157` and `collectors-extended.ts:130`.
- Impact: Peak memory in the publisher pod is several hundred MB for a single fetch, and an upstream returning an unbounded body can exhaust the container.
- Fix: set an explicit `maxContentLength` (≈64 MB for the FTM export, ≈16 MB elsewhere) on every request, and use a streaming JSON parser instead of `JSON.parse` on the whole body.
- Confidence: confirmed

### [P2] Reverse-reference index build is O(n²)
- Location: `data-publisher/src/batch-collector.ts:285`
- Code:
```ts
          const refId = typeof ref === 'string' ? ref : ref?.id;
          if (refId && typeof refId === 'string' && byId.has(refId)) {
            const existing = reverseRefs.get(refId) || [];
            if (!existing.includes(ent.id)) {
              existing.push(ent.id);
              reverseRefs.set(refId, existing);
            }
          }
```
- Root cause: `existing.includes(ent.id)` is a linear scan of an array for every property value of every entity, so an entity referenced R times costs O(R²), summed over the whole FTM export.
- Impact: The OFAC fetch degrades noticeably on large exports — and this is the same anti-pattern the file already fixed elsewhere: `runBatchSync` carries the comment "[Audit-Fix #15] Use Set for O(1) membership checks instead of Array.includes()" (`:810-811`) for exactly this reason, but the fix was never applied here.
- Fix: keep a `Set` per referenced id (or a `Set` of composite `refId + '|' + ent.id` keys) alongside the array used for iteration.
- Confidence: confirmed

### [P2] FATF "online verification" never parses the country lists
- Location: `data-publisher/src/fatf-collector.ts:126`
- Code:
```ts
        if (blackHtml.includes('DPRK') && greyHtml.includes('Algeria')) {
          logger.info('FATFCollector: online verification passed, hardcoded list is current');
          return this.collect();
        }

        logger.warn('FATFCollector: online content mismatch — FATF lists may have changed. Using fallback.');
```
- Root cause: The check is a two-substring test on raw HTML; the actual black/grey lists are never parsed, so a jurisdiction being **added to** or **removed from** a list is undetectable. The "mismatch" branch only logs a warning and then falls through to `return this.collect()` — the same hardcoded list — so `useFallback: false` (`config.fatf.useFallback`) never fires on a content mismatch, only on a fetch failure (`:139-141`). The data is also mislabelled: `HARDCODED_AS_OF = '2026-06-25'` (`:64`) and the greylist comment "Source: FATF Plenary, June 2026" (`:29`), while both URLs point at the **February 2026** pages (`:78-79`) and the blacklist comment says February 2026 (`:18`).
- Impact: The list presented as "verified current" is a hardcoded February-2026 snapshot labelled as June 2026. A jurisdiction added at the June 2026 plenary is absent from the blacklist → its entities are published at MEDIUM instead of CRITICAL, and `PolicyEngine.sol:588` (block on `tier == HIGH`) does not fire.
- Fix: parse the country names from the HTML (or consume FATF's published list data), compare the parsed set against the hardcoded set, throw on any difference when `useFallback === false`, and correct the `asOf`/URL pairing.
- Confidence: confirmed

### [P2] Arbitrary country selection plus two divergent country maps
- Location: `data-publisher/src/address-enricher.ts:125`
- Code:
```ts
    for (const c of countries) {
      const trimmed = c.trim();
      if (trimmed.length === 2) return trimmed.toUpperCase();
      // Attempt to convert common names — caller should pass iso2 but handle gracefully
      const normalised = COUNTRY_NAME_TO_ISO2[trimmed.toLowerCase()];
      if (normalised) return normalised;
    }
```
- Root cause: (a) The **first** country that is two characters or present in the map wins, with no preference for the sanctions-relevant one — an entity with `["RU", "IR"]` is classified RU (not FATF-listed → MEDIUM) rather than IR (blacklist → CRITICAL). (b) `COUNTRY_NAME_TO_ISO2` (`:155-194`) is a different, smaller map from the one in `ofac-fetcher.ts:236-292`: it lacks `russia`, `cuba`, `sudan`, `libya`, `zimbabwe`, `afghanistan`, `pakistan`, `china`, `uae`, `turkey`, `ivoire`, `congo, democratic republic of the`, `lao people's democratic republic`, and others.
- Impact: Tier misclassification flows straight into the on-chain tier (`fatf-publisher.ts:249-258`), and `PolicyEngine.sol:588` blocks **only** on exact `tier == HIGH`. An entity that should be HIGH but is classified MEDIUM silently escapes the block.
- Fix: choose the country by FATF relevance (prefer a blacklisted, then greylisted, jurisdiction among the entity's countries) instead of array order, and share one country-name→ISO2 module between `address-enricher.ts` and `ofac-fetcher.ts`.
- Confidence: confirmed

### [P2] Merged profile mixes a weighted-average score with a max tier
- Location: `data-publisher/src/processor.ts:97`
- Code:
```ts
      const avgScore = totalWeight > 0 ? Math.round(totalScore / totalWeight) : 0;

      merged.push({
        address,
        source: sources.join('+'),
        riskScore: avgScore,
        tier: maxTier,
```
- Root cause: `riskScore` is the confidence-weighted **average** of the contributing sources while `tier` is the **maximum** tier — two different aggregation rules producing one record. An OFAC CRITICAL record (score 100) merged with a low-confidence record (score 10) yields `riskScore ≈ 55` with `tier = 4 (CRITICAL)`. `validateAndNormalize` then keeps the supplied tier (`processor.ts:138`, `let tier = item.tier || this.scoreToTier(score);`) and only overrides score and tier when `isSanctioned` is set (`:141-144`).
- Impact: The chain stores a self-contradictory profile (score 55, tier CRITICAL). The contract treats tier as authoritative for scoring (`PolicyEngine.sol:495-501` maps CRITICAL→100, HIGH→75, MEDIUM→50), so a consumer reading `riskScore` sees materially different risk than the tier implies; `RiskRegistry.sol:349` (`wasHighRisk = profile.riskScore >= 80`) then makes high-risk-array membership depend on the average rather than on the tier.
- Fix: derive one from the other — `tier: scoreToTier(avgScore)` or `riskScore: Math.max(avgScore, tierToScore(maxTier))` — and re-derive the tier in `validateAndNormalize` rather than trusting the supplied one.
- Confidence: confirmed

### [P2] FATF publisher issues one transaction per address, with no confirmation timeout, on a path that reverts inside the rate-limit window
- Location: `data-publisher/src/fatf-publisher.ts:226`
- Code:
```ts
    const receipt = await tx.wait(1);

    const status = receipt && receipt.status === 1 ? 'success' : 'failed';
```
Per-address pacing — `data-publisher/src/fatf-publisher.ts:148`:
```ts
      // Rate limit between txs
      if (!this.dryRun && this.txInterval > 0 && i < total) {
        await new Promise(r => setTimeout(r, this.txInterval));
      }
```
- Root cause: The FATF publisher issues one `updateRiskProfile` per address with a `txInterval` delay between them (default `TX_INTERVAL_MS` = 2000, `data-publisher/src/config.ts:192`), while the contract offers `batchUpdateRiskProfiles` (used by `batch-collector.ts:674`). `tx.wait(1)` has **no timeout** — contrast `batch-collector.ts:683-688`, which races the wait against a 120 s timeout. Additionally, the single-address path reaches `_updateRiskProfileInternal`, which **reverts** with `UpdateTooFrequent` when the address was updated within `MIN_UPDATE_INTERVAL` (1 hour, `RiskRegistry.sol:73`, `:345-347`), whereas the batch path skips instead of reverting (`RiskRegistry.sol:309-311`).
- Impact: For ~800 OFAC crypto entities the pipeline issues ~800 sequential transactions plus ~800 × 2 s of sleeping — around 27 minutes of pure delay before RPC latency. A hung RPC provider hangs `tx.wait(1)` indefinitely and the pipeline never returns. Re-running within the hour produces a reverted transaction (gas burned) per address, each recorded as `status: 'failed'`.
- Fix: use `batchUpdateRiskProfiles` with the same bounded wait, or at minimum wrap `tx.wait(1)` in the 120 s timeout race and batch the per-address writes.
- Confidence: confirmed

### [P2] OpenSanctions collector in `collector.ts` queries only `schema=Person` and silently drops non-string crypto addresses
- Location: `data-publisher/src/collector.ts:261`
- Code:
```ts
      const url = `${config.endpoint}entities/?schema=Person&limit=${pageSize}&offset=${offset}`;
```
Extraction — `data-publisher/src/collector.ts:283`:
```ts
        const cryptoAddresses = entity?.properties?.cryptoAddress || [];
        for (const addr of cryptoAddresses) {
          if (typeof addr !== 'string') continue;
```
- Root cause: (a) The query is hard-restricted to `schema=Person`, so entities typed `Organization` / `Company` / `LegalEntity` — the owners of most OFAC crypto wallets — are never returned. (b) The extractor accepts only `typeof addr === 'string'`; the sibling implementation in the same module handles the structured form explicitly (`opensanctions-collector.ts:226`: `typeof item === 'string' ? item : item?.value ?? item?.address`) and documents it (`opensanctions-collector.ts:222`: "Format 1: properties.cryptoAddress = [{ value: "0x...", ... }]"). If the API returns the structured form, **every** crypto address is discarded.
- Impact: The `opensanctions` source in the main publisher path (`src/scheduler.ts:225` → `collector.ts:90`) contributes few or no records, while the FATF path (via `opensanctions-collector.ts`) does collect them — an interface/data-flow mismatch between two implementations of the same upstream.
- Fix: drop the `schema=Person` restriction (or query `Person` and `Organization`/`Company`), and accept both the string and the `{value}`/`{address}` shapes exactly as `opensanctions-collector.ts:14` does.
- Confidence: confirmed for the `schema=Person` restriction; suspicious for the `{value}` shape — the OpenSanctions API response format could not be verified offline (no network access).

### [P3] Tag count is bounded but tag byte length is not
- Location: `data-publisher/src/processor.ts:151`
- Code:
```ts
    const truncatedTags = tags.slice(0, 10); // Max 10 tags
    if (tags.length > 10) {
      logger.warn(`Tags truncated for ${address}: ${tags.slice(10).join(', ')}`);
    }
```
- Root cause: The count limit matches `RiskRegistry.MAX_TAGS_PER_ADDRESS = 10` (`RiskRegistry.sol:76`), but no bound is placed on each tag's **byte** length. The downstream encoder calls `ethers.encodeBytes32String`, which throws above 31 bytes.
- Impact: A long upstream tag (a free-text reason, a country name) throws at the publish step; in the batch path that throw is caught at the batch level (`batch-collector.ts:730`) and fails 100 addresses (P1-6).
- Fix: normalise every tag through the byte-safe encoder here, so both the count and the byte budget are enforced before the record leaves the processor.
- Confidence: confirmed

### [P3] CSV fallback writes to a predictable temp file and buffers the whole body
- Location: `data-publisher/src/opensanctions-collector.ts:164`
- Code:
```ts
    const tmpFile = path.join(os.tmpdir(), `opensanctions-${Date.now()}.csv`);
    fs.writeFileSync(tmpFile, response.data);

    return new Promise<OpenSanctionsEntry[]>((resolve, reject) => {
```
- Root cause: The temp file name is fully predictable (`opensanctions-<ms>.csv`) and is created without the exclusive flag, so in a shared `/tmp` another process can pre-create it as a symlink and redirect the write. The body was already fetched as a single string (`responseType: 'text'`, `:156`), so the "write to a temp file then stream-parse" design does not reduce memory.
- Impact: Local file-overwrite / privilege escalation in a multi-tenant temp directory, plus the memory cost the design was meant to avoid.
- Fix: use `fs.mkdtempSync(path.join(os.tmpdir(), 'opensanctions-'))` and write with `{ flag: 'wx' }`, and fetch the CSV as a stream so it is never fully buffered.
- Confidence: confirmed

### [P3] Currency guessing is unreachable for every address that survives normalisation
- Location: `data-publisher/src/opensanctions-collector.ts:304`
- Code:
```ts
  private guessCurrency(address: string): string {
    const a = address.trim().toLowerCase();
    if (a.startsWith('0x') && a.length === 42) return 'ETH';
    if (a.startsWith('bc1') || (a.startsWith('1') || a.startsWith('3'))) return 'BTC';
    if (a.startsWith('t1')) return 'ZEC';
```
- Root cause: `guessCurrency` is only ever called on the output of `normalizeAddress` (`address-utils.ts:38-45`), which returns a value only when it matches `/^0x[0-9a-f]{40}$/`. Every such address satisfies the first branch, so the BTC/ZEC/DASH/LTC branches are unreachable.
- Impact: The `currency` field on every `OpenSanctionsEntry` is always `'ETH'`; the non-Ethereum chains the same upstream contains (OFAC lists BTC/XMR/LTC wallets) are silently mislabelled rather than rejected.
- Fix: drop the unreachable heuristics and label unknown currency explicitly, or change `normalizeAddress` to return the raw value plus a detected chain.
- Confidence: confirmed

### [P3] FATF tier→score mapping diverges from the contract's own mapping
- Location: `data-publisher/src/fatf-publisher.ts:253`
- Code:
```ts
      case 'HIGH':
        return { riskScore: 80, tierNum: 3 }; // RiskTier.HIGH
      case 'MEDIUM':
      default:
        return { riskScore: 60, tierNum: 2 }; // RiskTier.MEDIUM
```
- Root cause: The contract maps tiers to canonical scores in `PolicyEngine.sol:495-501` (CRITICAL→100, HIGH→75, MEDIUM→50, LOW→10); this table uses 80 and 60. The authoritative TS table (`src/riskTier.ts:38-46`) uses 95/80/50/30, so the module now contains three different tier→score conventions.
- Impact: FATF-greylist entries are written with score 80, which crosses `RiskRegistry.sol:349` (`wasHighRisk = profile.riskScore >= 80`) and therefore enters the on-chain `highRiskAddresses` array, while `PolicyEngine` would score the same tier 75. Small numerically, but it changes array membership and any consumer reading the score rather than the tier.
- Fix: derive the score from the single `src/riskTier.ts` thresholds and align `PolicyEngine._tierToRiskScore` with it, instead of keeping a local table.
- Confidence: confirmed

### [P3] FATF pipeline failures are swallowed with no result signal
- Location: `data-publisher/src/fatf-scheduler.ts:178`
- Code:
```ts
    } catch (error) {
      const elapsed = ((Date.now() - startedAt) / 1000).toFixed(1);
      logger.error('FATFScheduler: pipeline FAILED', {
        error: (error as Error).stack,
        elapsed: `${elapsed}s`,
      });
    } finally {
      this.running = false;
    }
```
- Root cause: `runPipeline` returns `Promise<void>` and swallows every error, so `src/index.ts:67` (`fatfScheduler.runPipeline().catch(...)`) can never observe a failure, and no metric, state field or health probe records the outcome.
- Impact: A weekly FATF run that fails for any reason (RPC outage, contract revert, empty source) leaves no durable trace beyond a log line. Combined with P0-1 (no scheduled run at all), any future regression would be equally invisible.
- Fix: return a structured result (`{published, failed, aborted, error}`), persist it, and have `src/index.ts` surface it to the health endpoint.
- Confidence: confirmed

## Cross-module notes

1. **Contract semantics drive three of the findings.** `RiskRegistry.sol:309-311` makes the batch path *skip* (emit `BatchUpdateSkipped`) on the 1-hour `MIN_UPDATE_INTERVAL`, while `_updateRiskProfileInternal` *reverts* (`RiskRegistry.sol:345-347`). The FATF publisher uses only the reverting single-address path, so a re-run inside the hour burns gas per address (P2-22); the batch collector uses the skipping path, so its verification step must distinguish "skipped" from "written" and currently does not (P1-7).
2. **`PolicyEngine` enforces by exact enum equality.** `PolicyEngine.sol:588` blocks only on `tier == RiskTier.HIGH` and `:591` flags MEDIUM; `_tierToRiskScore` (`:495-501`) maps HIGH→75, MEDIUM→50. Any tier error upstream (P2-20, P2-21) therefore changes enforcement, not merely display.
3. **RiskTier numbering is consistent** — `src/types.ts:40-46` (UNKNOWN=0, LOW=1, MEDIUM=2, HIGH=3, CRITICAL=4) matches `RiskRegistry.sol:49` (`enum RiskTier { UNKNOWN, LOW, MEDIUM, HIGH, CRITICAL }`), so `OFAC_SOURCE.tier = 4` (CRITICAL) and `SCAM_SOURCE.tier = 2` (MEDIUM) in `batch-collector.ts:99-119` are correct. The *thresholds* are not: `data-publisher/src/riskTier.ts:38-46` (30/50/80/95) vs `PolicyEngine` (10/50/75/100) vs `fatf-publisher.ts:320-329` (60/80/100) — three conventions coexist (P3-27).
4. **Config keys that are read vs. dead.** `config.fatf.riskRegistryAddress` (P1-2) and `config.fatf.dryRun` as a publisher gate (P1-3) are the two dead ends; `config.fatf.enabled`, `.cron`, `.blacklistUrl`, `.greylistUrl`, `.useFallback`, `.ofacTimeout` are live (`fatf-scheduler.ts:34-38`, `:51`, `:60`).
5. **Duplicated country-name maps.** `address-enricher.ts:155-194` and `ofac-fetcher.ts:236-292` are two divergent tables for the same domain (P2-20). `ofac-fetcher.ts` additionally returns the *original* free-text name when unmapped (`:294`), which is what allows over-long country strings to reach the bytes32 encoder (P1-6).
6. **Duplicated OpenSanctions parsing.** `collector.ts:244-311` and `opensanctions-collector.ts:88-142` implement the same upstream differently: the batch path (`batch-collector.ts:222-259`, `parseFTMResponse`) correctly tries a JSON-array parse first, while the FATF path parses line-by-line and swallows every parse error in an empty `catch {}` (`opensanctions-collector.ts:130-132`) — a total parse failure is indistinguishable from "no crypto entities" there. `collector.ts` restricts to `schema=Person` and drops non-string crypto addresses (P2-23), while `opensanctions-collector.ts:226` handles the structured form.
7. **The `opensanctions-collector` CSV fallback is described as streaming but is not** — `responseType: 'text'` (`:157`) buffers the whole body before the temp-file write (P3-25), and the FTM path (`:91-96`) uses `responseType: 'stream'` but then reads it line-by-line, so a pretty-printed JSON array yields zero entities with no error.
8. **`csv-parser` internals were not verified** — the `(await import('csv-parser')).default` interop at `opensanctions-collector.ts:152` was not confirmed against the installed package, so no finding rests on it.
9. **Prior-report status, restated.** R1-19's three mechanisms are present and two termination tests exist (`tests/pagination-loop-contract.test.js:22-34`); the implementation is incomplete in the ways described in P1-9. No audit-claimed fix was reverted inside the scope — all 11 files are byte-identical to `.audit-backup-20261207/data-publisher/src/*`.
10. **`apps/web` and `packages/ui` were never opened**, per the assignment.

## Not covered

- **No execution of any kind.** `node` and `npm` are not on PATH in this environment, so no test suite, build, type-check or runtime reproduction was possible. All library-behaviour claims are derived from reading the installed sources under `data-publisher/node_modules` (node-cron, ethers, axios) — not from running them. The `FULL_CODE_AUDIT_2026-12-06.md` "77 tests / 7 suites" claim was therefore **not** re-verified.
- **No network access**, so the upstream data shapes were not observed: the exact `entities.ftm.json` layout (array vs JSON Lines), the OpenSanctions API representation of `properties.cryptoAddress` (string vs `{value}`), the member list of `SDN_XML.ZIP`, and the length distribution of OFAC entity names are unverified. Findings depending on these are marked *suspicious* where stated.
- **No chain access**, so the N=100 gas figure in P1-10 is an extrapolation from the repo's own two-address gas report and contract tests, not an estimator run. The structural defect (no fallback chunking) is confirmed independently of the magnitude.
- **No on-chain state inspection** — only the Solidity sources, the gas report and the test files were read.
- **Out-of-scope files read as context only, not audited:** `src/publisher.ts`, `src/scheduler.ts`, `src/batch-scheduler.ts`, `src/index.ts`, `src/config.ts`, `src/kms-key-manager.ts`, `src/logger.ts`, `src/types.ts`, `src/riskTier.ts`. Defects living in those files are cited as impact evidence only.
- **Prior audit reports other than the three named claims** (R1-17, R1-18, R3-01…R3-03, and the `FULL_CODE_AUDIT` findings) were not re-verified.
- **`apps/web` and `packages/ui`** — excluded by instruction; no file in either was opened.

**VERDICT: FAIL** — 1 × P0, 9 × P1, 12 × P2, 6 × P3. The P0 alone (the FATF weekly pipeline never starting, `fatf-scheduler.ts:64`) blocks launch of the FATF compliance feature: in production posture the pipeline never executes at all. The prior report's P1 pagination claim is confirmed as implemented but incomplete (P1-9). The most consequential P1s are configuration/silent-failure defects rather than memory-safety issues: a required-but-ignored registry address (P1-2), a dry-run switch that does not dry-run (P1-3), and two places where an upstream error is recorded as success (P1-7, P1-8).