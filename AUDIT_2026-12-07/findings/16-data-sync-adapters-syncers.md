I've completed the audit. Here is the report.

## Files read

All 15 files in scope, read in full, line by line:

| File | Lines | Read |
|---|---|---|
| `data-sync/src/adapters/chainalysisAdapter.js` | 149 | full |
| `data-sync/src/adapters/etherscanAdapter.js` | 212 | full |
| `data-sync/src/adapters/ofacAdapter.js` | 637 | full |
| `data-sync/src/adapters/ofacSimpleAdapter.js` | 174 | full |
| `data-sync/src/adapters/openSourceAdapter.js` | 203 | full |
| `data-sync/src/adapters/openSourceEnhancedAdapter.js` | 311 | full |
| `data-sync/src/chainSyncer.js` | 465 | full |
| `data-sync/src/chainProfileSync.js` | 372 | full |
| `data-sync/src/provenance.js` | 307 | full |
| `data-sync/src/riskGrading.js` | 181 | full |
| `data-sync/src/syncService.js` | 128 | full |
| `data-sync/src/index.js` | 177 | full |
| `data-sync/src/dailySchedule.js` | 63 | full |
| `data-sync/src/alertManager.js` | 51 | full |
| `data-sync/src/validators.js` | 52 | full |

Supporting reads (verification only, outside the audited file list): `data-sync/src/merkleBuilder.js`, `data-sync/src/services/databaseService.js`, `data-sync/scripts/daily-sync.js` (lines 600-1120), `data-sync/scripts/daily-sync-scheduler.js`, `data-sync/package.json`, `data-sync/package-lock.json`, `packages/shared/src/constants/index.ts:150-165`, `data-sync/node_modules/ethers/lib.commonjs/address/address.js`, `.../transaction/transaction.js`, `.../transaction/signature.js` (via grep), `pnpm-workspace.yaml`.

---

## Findings

### [P1] Provenance EIP-55 checksum validation is unreachable — the claimed tamper check can never fire
- Location: `data-sync/src/provenance.js:144-152`
- Code:
```js
  if (address && /[A-F]/.test(rawAddr) && /[a-f]/.test(rawAddr)) {
    try {
      if (ethers.getAddress(rawAddr) !== ethers.getAddress(address)) {
        warnings.push(`address checksum mismatch: ${rawAddr}`);
      }
    } catch {
      /* 非混合大小写则跳过 */
    }
  }
```
- Root cause: ethers v6 `getAddress` **throws** `"bad address checksum"` for a mixed-case address whose checksum is wrong (`data-sync/node_modules/ethers/lib.commonjs/address/address.js:118`: `assertArgument(!address.match(/([A-F].*[a-f])|([a-f].*[A-F])/) || result === address, "bad address checksum", ...)`). The `catch {}` swallows that throw, so the invalid-checksum case produces no warning. For a *valid* mixed-case address, `getAddress(rawAddr)` and `getAddress(lowercased)` both return the same canonical checksummed string, so the comparison is always false. Both branches are dead: `address checksum mismatch` is never emitted.
- Impact: A corrupted or tampered mixed-case address (wrong case on one hex digit) passes provenance validation silently and flows into the local DB, the backend DB and the on-chain Merkle leaf / RiskRegistry profile. The audit's "EIP-55 校验和一致性" claim is not implemented in any behavioural sense.
- Fix:
```js
  if (address && /[A-F]/.test(rawAddr) && /[a-f]/.test(rawAddr)) {
    try {
      if (ethers.getAddress(rawAddr) !== ethers.getAddress(rawAddr.toLowerCase())) {
        warnings.push(`address checksum mismatch: ${rawAddr}`);
      }
    } catch {
      warnings.push(`address checksum invalid: ${rawAddr}`);   // ethers throws on bad checksum
    }
  }
```
(compare against `rawAddr.toLowerCase()`, not the pre-lowered variable, and turn the throw into a warning.)
- Confidence: confirmed

### [P1] `[Audit-Fix #2]` low-confidence flag in `ofacSimpleAdapter` is a no-op — every regex-scraped address is marked high-confidence
- Location: `data-sync/src/adapters/ofacSimpleAdapter.js:78, 83-90, 110`
- Code:
```js
    const uniqueEth = [...new Set(ethMatches.map(a => a.toLowerCase()))];   // :78
    for (const addr of uniqueEth) {
      ...
      const hasValidChecksum = (() => {
        try {
          if (addr !== addr.toLowerCase() && addr !== addr.toUpperCase()) {   // never true
            const checksummed = ethersGetChecksumAddress(addr);
            return addr === checksummed;
          }
          return true;   // :90
```
```js
          low_confidence: !hasValidChecksum,      // :110  → always false
          extraction_method: 'regex_text_scan',
```
- Root cause: the address is lowercased at line 78 *before* the mixed-case test at line 86, so `addr !== addr.toLowerCase()` is always false, the EIP-55 branch is never entered, `hasValidChecksum` is always `true`, and `low_confidence` is always `false`.
- Impact: The exact defect the fix was meant to address — "the broad regex may match non-address hex strings in OFAC free text" — is not flagged at all. Every `0x`+40hex token scraped from free text is written to the DB as a verified OFAC sanction (riskScore 100, BLACKLIST). No consumer can filter on `low_confidence` because it is never true.
- Fix: keep the original case for the checksum test and compare against the canonical form:
```js
    const uniqueEth = [...new Set(ethMatches)];                 // keep original case
    for (const raw of uniqueEth) {
      const addr = raw.toLowerCase();
      let hasValidChecksum = true;
      if (raw !== raw.toLowerCase() && raw !== raw.toUpperCase()) {
        try { hasValidChecksum = ethers.getAddress(raw) === raw; }
        catch { hasValidChecksum = false; }
      }
```
and mark every regex-scraped row `low_confidence: true` unless it was cross-verified against the structured XML (`idType="Digital Currency Address"`).
- Confidence: confirmed

### [P1] `ofacSimpleAdapter` silently replaces a failed OFAC fetch with an 11-address hardcoded list, labelled as live OFAC data
- Location: `data-sync/src/adapters/ofacSimpleAdapter.js:38-44`
- Code:
```js
    } catch (error) {
      console.error(`[${this.name}] 获取失败:`, error.message);
      // 返回已知的OFAC制裁地址作为备选
      return this.getKnownAddresses();
    }
```
- Root cause: any transport/parse error (endpoint migration, 404, TLS failure, empty body) is converted into a successful-looking return value. `getKnownAddresses()` (`:158-186`) returns 11 hardcoded rows whose `metadata.source` is `'OFAC_SDN_Known'` but whose `sources` tag is `['OFAC_SDN','SDN','Sanctioned']` and `label` is `ofac_sanctioned` — indistinguishable from a live official fetch at the schema level.
- Impact: The production import path (`syncService.js:41` → `db.saveAddresses`) writes 11 stale addresses and reports `success: true` with `newCount/updatedCount` as if a full sanctions list had been retrieved. Screening coverage silently collapses from ~140 EVM sanctions to 11, with no error surfaced to the caller and no provenance record of the substitution.
- Fix: distinguish "no sanctions" from "could not fetch":
```js
    } catch (error) {
      logger.error(`[${this.name}] 获取失败:`, error.message);
      throw new Error(`OFAC SDN fetch failed (${error.message}); refusing to substitute a stale local list`);
    }
```
and, if a fallback is required, return it under a distinct source id (`OFAC_SDN_FALLBACK`) that is excluded from `mergeIntoChain` in `SOURCE_REGISTRY`, plus a `degraded: true` flag the caller must propagate.
- Confidence: confirmed

### [P1] `ChainalysisAdapter` converts a total API failure into an empty, "successful" sanctions list
- Location: `data-sync/src/adapters/chainalysisAdapter.js:53-63`
- Code:
```js
      for (const addr of this.knownSanctionedAddresses) {
        try {
          const result = await this.checkAddress(addr);
          if (result && result.isSanctioned) {
            addresses.push(result);
          }
        } catch (err) {
          // 查询失败或地址未被制裁
          continue;
        }
      }
```
- Root cause: 401/403/429/5xx and network errors are caught per address and discarded; the loop completes and `fetchSanctions()` returns `[]`. `checkAddress` re-throws everything except 404 (` :121-127`), so a total outage and a genuine "not sanctioned" outcome produce the same value.
- Impact: The caller cannot distinguish "Chainalysis says these 5 addresses are clean" from "the Chainalysis API is down / the key is wrong / the endpoint changed". Because the empty array is also what the provenance path records, it writes `accepted: 0` and (see the next finding) destroys the historical baseline used for outage detection.
- Fix: count failures and fail loudly when every lookup errored:
```js
      let failures = 0;
      for (const addr of this.knownSanctionedAddresses) {
        try { ... } catch (err) { failures++; logger.warn(`check failed ${addr}: ${err.message}`); }
      }
      if (failures === this.knownSanctionedAddresses.length) {
        throw new Error('Chainalysis: all address lookups failed — refusing to report an empty sanctions list');
      }
```
- Confidence: confirmed

### [P1] A failed/empty round writes `accepted: 0` into the provenance baseline and permanently disables the cross-round drop detection
- Location: `data-sync/src/provenance.js:319-341` (read) and `data-sync/src/provenance.js:354-363` (write)
- Code:
```js
        const base = Number.isFinite(hist.accepted) ? hist.accepted : hist.count;   // :325
        previous = Number.isFinite(base) ? Number(base) : null;
...
  if (previous !== null && previous > 0) {                                        // :339
    const dropRatio = (previous - currentCount) / previous;
    if (dropRatio >= dropRatioThreshold) { warnings.push(...); }
  }
```
```js
function writeProvenance(sourceId, stats, snapshotDir) {
  ...
    fs.writeFileSync(file, JSON.stringify({ ...stats, writtenAt: new Date().toISOString() }, null, 2));  // :359
```
- Root cause: `compareWithPrevious` only arms the drop check when `previous > 0`, but `writeProvenance` unconditionally overwrites the baseline with the current round's `accepted`. The caller (`data-sync/scripts/daily-sync.js:1044-1055`) calls `validateSource(src.id, raw)` for every registry entry **even when the fetch threw** (`raw = []`), so one outage writes `accepted: 0`. The next round then reads `previous = 0` and the `previous > 0` guard skips the drop check — permanently.
- Impact: The guard added specifically to detect "OFAC 124 → 3" parser regressions is armed for exactly one round and then silently disabled for that source. A subsequent real outage (124 → 3) produces no warning, and the delisting-protection logic that depends on this signal can act on a truncated list.
- Fix: keep the last known-good baseline and never overwrite it with a zero:
```js
  const base = Number.isFinite(hist.accepted) && hist.accepted > 0 ? hist.accepted
             : (Number.isFinite(hist.count) && hist.count > 0 ? hist.count : null);
```
and/or have `writeProvenance` refuse to overwrite a non-empty baseline with 0 (`if (stats.accepted === 0 && previous > 0) keep previous`), plus skip `writeProvenance` entirely when the source fetch failed (pass a `fetchOk` flag from the caller).
- Confidence: confirmed

### [P1] The ORACLE_ROLE pre-flight check in `chainSyncer` can never run — `hasRole` is missing from the ABI it uses
- Location: `data-sync/src/chainSyncer.js:32-40` (ABI) and `data-sync/src/chainSyncer.js:422-436` (check)
- Code:
```js
const RISK_REGISTRY_ABI = [
  'function updateMerkleRootFromOracle(bytes32 newRoot) external',
  'function updateMerkleRoot(bytes32 newRoot) external',
  'function merkleRoot() external view returns (bytes32)',
  'function merkleRootHistory(uint256) external view returns (bytes32)',
  'function lastOracleRootUpdate() external view returns (uint256)',
  'function owner() external view returns (address)',
```
```js
  // [Cross-check fix] Verify ORACLE_ROLE in addition to owner check
  try {
    const ORACLE_ROLE = '0x68e79a7bf1e0bc45d0a330c573bc367f9cf464fd326078812f301165fbda4ef1';
    const hasRole = await contract.hasRole(ORACLE_ROLE, signer.address);   // :425
```
- Root cause: ethers v6 `Contract` only exposes ABI-declared functions; `hasRole` is not in `RISK_REGISTRY_ABI`, so `contract.hasRole(...)` throws `TypeError: contract.hasRole is not a function`. The `catch` at `:430` only rethrows when the message contains `没有 ORACLE_ROLE`, so the TypeError falls through to the warning branch at `:435`.
- Impact: The authorisation pre-flight is inert. The operator never learns before broadcasting that the signer lacks `ORACLE_ROLE`; the failure surfaces only as a reverted transaction. The log line `[Blockchain] 签名者已确认拥有 ORACLE_ROLE` can never be printed, so operators may believe the check passed.
- Fix: declare the AccessControl surface in the ABI and let a genuine "no role" abort the run:
```js
  'function hasRole(bytes32 role, address account) external view returns (bool)',
```
```js
    const hasRole = await contract.hasRole(ORACLE_ROLE, signer.address);
    if (!hasRole) throw new Error(`签名者 ${signer.address} 没有 ORACLE_ROLE`);
```
and distinguish "contract has no AccessControl" (missing ABI → explicit `contract.hasRole === undefined` guard) from "role missing" (must abort).
- Confidence: confirmed

### [P1] Malformed 39-hex address literal in three adapters — the Tornado Cash router entry can never match or be stored
- Location: `data-sync/src/adapters/chainalysisAdapter.js:33-35`, `data-sync/src/adapters/etherscanAdapter.js:23-24`, `data-sync/src/adapters/openSourceEnhancedAdapter.js:90-92`
- Code:
```js
    this.knownSanctionedAddresses = [
      // Tornado Cash相关地址 (OFAC 2022-08-08)
      '0x722122df12d4e14e13ac3b6895a86e84145b6967',
      '0xdd4c48c0b24039969fc16d1cdf626eab821d3384',
      '0xd90e2f925da8c4f35b3c9f9b8b0e4f8a5f5f5f5',      // 39 hex chars
```
- Root cause: the literal has 39 hex characters (verified programmatically against the file contents: `hexLen: 39`, `valid40: false`); the other entries in the same list are 40. The canonical Tornado Cash router is `0xd90e2f925da8c4f35b3c9f9b8b0e4f8a5f5f5f5` (40 chars) — the code has an extra `5f`. Downstream, `databaseService.assertAddress` enforces `/^0x[a-fA-F0-9]{40}$/` and throws `invalid address format`, and the per-row `catch` in `saveAddresses` converts that into a logged error and a dropped row.
- Impact: One sanctioned address is silently missing from the imported list (the sync log only shows `status: 'PARTIAL'`), and `etherscanAdapter.screenAddress`'s `knownRiskAddresses.includes(...)` can never match it. Three independent "sanctioned" lists carry the same broken literal, so no cross-source comparison can flag it.
- Fix: correct the literal to the 40-char form in all three files and add a startup guard that rejects malformed literals:
```js
const ETH_RE = /^0x[0-9a-fA-F]{40}$/;
for (const a of this.knownSanctionedAddresses) {
  if (!ETH_RE.test(a)) throw new Error(`malformed hardcoded address: ${a}`);
}
```
- Confidence: confirmed

### [P1] The hardened OFAC XML adapter (`ofacAdapter.js`) is unreachable — production imports the regex scraper instead
- Location: `data-sync/src/adapters/ofacAdapter.js:1-20` (module) and `data-sync/src/syncService.js:19-24` (the only runtime importer)
- Code:
```js
// data-sync/src/syncService.js:19-24
    this.adapters = {
      ofac: new OFACSimpleAdapter(),
      chainalysis: new ChainalysisAdapter(process.env.CHAINALYSIS_API_KEY),
      opensource: new OpenSourceEnhancedAdapter(),
      etherscan: new EtherscanAdapter(),
    };
```
```js
// data-sync/src/adapters/ofacAdapter.js:5-17 (header of the hardened adapter)
 * 安全修复：
 *  - 使用成熟 SAX 解析器替代自研正则（修复跨 chunk 边界 / 子标签解析失败）
 *  - SSRF 防护：禁重定向、禁内网 IP、强制 HTTPS、TLS1.2+
```
- Root cause: a repo-wide search for `OFACAdapter|ofacAdapter` finds no `require` of `src/adapters/ofacAdapter.js` anywhere in `data-sync/` — only `data-sync/P0_FIX_REPORT.md:16` (`OFAC XML 全量加载内存 | P0 | src/adapters/ofacAdapter.js | ✅ 已修复`), the file itself, and an unrelated class of the same name in `sanctions-sync.js:606`. The only runtime OFAC importer is `OFACSimpleAdapter`, which scrapes free text with regexes and has the dead `low_confidence` flag.
- Impact: Every OFAC-specific fix claimed in the audit — SAX parsing, chain-aware dedup, SSRF/DNS guards, `maxXmlSize` bounds, per-source fault isolation — protects a code path that no production job executes. The path that *does* run keeps the weaknesses listed above.
- Fix: either wire the hardened adapter into `syncService` (`ofac: new OFACAdapter()`) and delete/rename the simple one, or move the hardening into the adapter that is actually used; then re-run the audit claims against the live path.
- Confidence: confirmed

### [P2] `syncSingleSource` calls `fetchSanctions()` on adapters that do not implement it — two of four sources crash
- Location: `data-sync/src/syncService.js:103-112` (call) and `data-sync/src/syncService.js:19-24` (registry)
- Code:
```js
    console.log(`\n【同步】${sourceName}`);
    const addresses = await adapter.fetchSanctions();
```
- Root cause: the registry maps `etherscan → EtherscanAdapter` (exposes `screenAddresses` / `fetchKnownRiskAddresses`, no `fetchSanctions`) and `opensource → OpenSourceEnhancedAdapter` (exposes `fetchAllRiskAddresses`, no `fetchSanctions`). `scripts/importHistoricalData.js:24-26` calls `service.syncSingleSource(source)`.
- Impact: `importHistoricalData --source=etherscan` (or `opensource`) throws `TypeError: adapter.fetchSanctions is not a function` after the DB connection is opened; the caller sees a stack trace instead of a data import, and the two sources are the only ones reachable through this CLI path.
- Fix: normalise the adapter contract — give every adapter a `fetchSanctions()` (Etherscan: `return this.fetchKnownRiskAddresses()`; Enhanced: `return this.fetchAllRiskAddresses()`), or dispatch by capability in `syncSingleSource`:
```js
    const addresses = typeof adapter.fetchSanctions === 'function' ? await adapter.fetchSanctions()
                   : typeof adapter.fetchAllRiskAddresses === 'function' ? await adapter.fetchAllRiskAddresses()
                   : await adapter.fetchKnownRiskAddresses();
```
- Confidence: confirmed

### [P2] Provenance `category` is derived from the first source only, while `tagsForEntry` uses "sanction wins" — one record gets two different classifications
- Location: `data-sync/src/provenance.js:192-194` and `data-sync/src/riskGrading.js:210-214`
- Code:
```js
  const provenance = {
    fetchedAt,
    sourceId,
    category: srcs.length ? categoryOfSource(srcs[0]) : (item.category || null),   // :194
```
```js
  for (const s of srcs) {
    const tag = String(s);
    set.add(tag);
    if (!category) category = categoryOfSource(tag);
    else if (categoryOfSource(tag) === 'sanction') category = 'sanction';   // riskGrading:213
```
- Root cause: `validateRecord` classifies by `srcs[0]`; `tagsForEntry` classifies by "any sanction source wins". For a merged record with `sources: ['SCAM_SNIFFER','OFAC_SDN_ADVANCED']` the stored `category` is `risk` while the stored `tags` are `['OFAC_SDN_ADVANCED','sanctioned']`.
- Impact: The backend engines key off different fields: `SanctionedListStrategy` matches the `sanctioned` marker (100 points, hard block) while `RiskListStrategy` matches `scam`/source markers (75 points, softer). The same record therefore produces a different score/block decision depending on which field the consumer reads, and the D-2 decision "risk intelligence must never be written on-chain as a sanction" is enforced in one place but not the other.
- Fix: use the same derivation in both places — export a single helper from `riskGrading` and call it from `provenance`:
```js
// riskGrading.js
function categoryOfSources(sources = []) {
  return sources.some((s) => categoryOfSource(s) === 'sanction') ? 'sanction' : 'risk';
}
// provenance.js:194
    category: srcs.length ? categoryOfSources(srcs) : (item.category || null),
```
- Confidence: confirmed

### [P2] Provenance stamps fallback/static data as a live official fetch — `authority`, `sourceId` and `fetchedAt` ignore the record's own attribution
- Location: `data-sync/src/provenance.js:189-197`
- Code:
```js
  const provenance = {
    fetchedAt,
    sourceId,
    authority: sourceId ? (getSource(sourceId) || {}).authority || null : null,   // :193
    category: srcs.length ? categoryOfSource(srcs[0]) : (item.category || null),
  };
```
- Root cause: `ctx.fetchedAt` is the *validation* timestamp and `ctx.sourceId` is the *fetching pipeline*, not the record's actual origin. When `fetchOFAC` falls back to the local cache it emits rows with `source: 'STATIC_CACHE'` (see `data-sync/scripts/daily-sync.js` static-cache branch) — those rows pass validation and are written with `provenance.authority = 'official'`, `provenance.sourceId = 'ofac'`, `provenance.fetchedAt = now`.
- Impact: The audit trail states that a locally cached snapshot was retrieved live from the US Treasury at the current time. Any downstream consumer that reasons about freshness (e.g. "was this fetched within N hours?") or authority ("is this an official list?") is given a false answer for exactly the records that are most stale.
- Fix: derive the provenance stamp from the record's own sources and carry the real fetch time:
```js
  const realSource = srcs.find((s) => !/STATIC|CACHE|LOCAL/i.test(String(s))) || srcs[0];
  const provenance = {
    fetchedAt: item.fetchedAt || ctx.fetchedAt,          // upstream-stamped time wins
    sourceId: realSource || sourceId,
    authority: TAG_BY_STRING[String(realSource)]?.authority ?? (sourceId ? getSource(sourceId)?.authority : null),
    degraded: srcs.some((s) => /STATIC|CACHE|LOCAL/i.test(String(s))),
  };
```
and add `degraded` to the controlled vocabulary so downstream code can refuse stale rows.
- Confidence: confirmed

### [P2] Provenance rounds the stored `riskScore` but derives `tier` from the unrounded score — score and tier can disagree at a boundary
- Location: `data-sync/src/provenance.js:213-216` and `data-sync/src/provenance.js:233-237`
- Code:
```js
  // --- ⑥ 分级一致性：tier 必须由 score 推导（防三方漂移） ---
  const g = grade(score);                 // :215  (unrounded)
```
```js
        riskScore: Number.isFinite(score) ? Math.round(score) : 0,   // :235  (rounded)
        tier: g.tier,
        tierName: g.tierName,
```
- Root cause: `grade(score)` is computed from the raw value while `riskScore` is rounded. At a threshold (29.5 → score 30, tier 0/UNKNOWN; 79.5 → score 80, tier 2/MEDIUM) the persisted score and the persisted tier describe different bands. `merkleBuilder.scoreToTier` (the chain-side authority, `data-sync/src/merkleBuilder.js:36-45`) uses `>= 30 / 50 / 80 / 95`, so the on-chain leaf encodes `tier=2` while carrying `riskScore=80`.
- Impact: `PolicyEngine` blocks on `tier == HIGH` (`tier` from the leaf) while other consumers block on `riskScore >= 80`; a rounded record straddles the boundary and is treated differently by the two paths. The chain's own `scoreToTier` disagrees with the stored `tier` at exactly these points.
- Fix: round once, then derive everything from the rounded value:
```js
  const score = Number.isFinite(rawScore) ? Math.round(rawScore) : 0;
  const g = grade(score);
  ...
  riskScore: score,
  tier: g.tier,
```
and add a boundary test for 29.5/49.5/79.5/94.5.
- Confidence: confirmed (the code path is deterministic; whether a non-integer `riskScore` reaches it depends on the upstream fetcher — all in-repo producers currently emit integers)

### [P2] `etherscanAdapter` treats every API error as "address is clean"
- Location: `data-sync/src/adapters/etherscanAdapter.js:66-74` and `:105-113`
- Code:
```js
    } catch (error) {
      console.error(`[${this.name}] 获取合约信息失败:`, error.message);
      return null;            // :73
    }
```
```js
    } catch (error) {
      console.error(`[${this.name}] 获取交易历史失败:`, error.message);
      return null;            // :111
    }
```
- Root cause: `screenAddress` (`:177-185`) treats a `null` contract-info result as "not a contract" and returns `null` = "no risk". Network error, 429 rate-limit, expired API key and "EOA" are the same value. `screenAddresses` (`:118-150`) additionally returns `[]` when no API key is configured (`:120-123`), and per-address failures are logged as `✗ 检查失败` but not surfaced in the return value.
- Impact: A transient Etherscan outage produces a clean bill of health for every screened address: risk addresses are missed and the caller sees "0 risk addresses found" with `success` semantics. The check is also asymmetric — a contract that *is* risky currently returns `null` too (`:179-182`), so the only positive signal is the hardcoded list.
- Fix: return a tri-state and let the caller fail closed:
```js
    } catch (error) {
      logger.error(`[${this.name}] 获取合约信息失败:`, error.message);
      return { isContract: null, error: error.message };   // unknown, not "clean"
    }
```
and in `screenAddresses` aggregate `failed` addresses and return `{ riskAddresses, failed, total }`, with the caller refusing to treat a failed screen as a clean result.
- Confidence: confirmed

### [P2] `openSourceAdapter`'s MetaMask phishing source contributes nothing — the blacklist domains are parsed and discarded
- Location: `data-sync/src/adapters/openSourceAdapter.js:158-170`
- Code:
```js
  parseMetaMaskConfig(data, source) {
    const addresses = [];

    // MetaMask配置主要包含域名黑名单，不直接包含地址
    // 但我们可以记录这些域名用于前端拦截
    if (data.blacklist) {
      console.log(`[${this.name}] MetaMask: ${data.blacklist.length} 个黑名单域名`);
    }

    return addresses;      // :169  — domains dropped
  }
```
- Root cause: the source is registered and fetched, but its payload (phishing domains) is only counted and thrown away. The adapter can only emit address records, so a domain blacklist cannot be represented.
- Impact: The pipeline logs `MetaMask: N 个黑名单域名` and stores nothing — an operator reading the logs believes phishing domains are covered. Half of this adapter's declared upstream sources contributes zero records, and the loss is invisible in the output.
- Fix: either store the domains (a `domain` record type / a `PhishingDomain` model) or remove the source from `this.sources` so the coverage claim matches reality; at minimum surface it as a rejected/skipped source in the sync summary instead of a count on stdout.
- Confidence: confirmed

### [P2] `openSourceEnhancedAdapter` performs no I/O at all — `this.sources` is declared and never used, and it publishes near-miss and WHITELIST rows as risk data
- Location: `data-sync/src/adapters/openSourceEnhancedAdapter.js:9-20`, `:195-225`, `:274-292`
- Code:
```js
    this.sources = {
      ethereumLists: 'https://raw.githubusercontent.com/ethereum-lists/addresses/main/',
      klerosCurate: 'https://curate.kleros.io/',
      samczsun: 'https://raw.githubusercontent.com/samczsun/ethereum-security-database/main/',
    };
```
```js
        address: '0x910cbd523d972eb0a6f4cae4618ad62622b39dbf',    // :197  (vs ...b39db2 elsewhere)
        address: '0xa160cdab225685da1d56aa342ad8841c3b53f291',    // :209  (vs ...b7840210e4115505)
        address: '0xdf231d99ff8b6c6cbf4e9b9e9c4b5b9c9b9b9b9b',    // :221
```
- Root cause: `axios` is imported at `:6` and never used; `this.sources` is never read. `fetchAllRiskAddresses()` returns 18 hardcoded rows. Three of them disagree with the same entities elsewhere in the repo (`ofacSimpleAdapter.getKnownAddresses` lists `0x910cbd…b39db2` and `0xa160cdab…e4115505`), and `:221` has the shape of a fabricated address. `getExchangeAddresses()` (`:274-292`) returns two rows with `category: 'WHITELIST'` inside a collection that `syncService.runHistoricalImport` saves as "OpenSource" risk data.
- Impact: The "enhanced" adapter provides no upstream coverage at all, while publishing near-duplicate entities under wrong addresses (dedup is by exact address, so both variants are stored and the true address may never be screened) and mixing whitelist entries into a risk feed (`getStats().blacklist/graylist/whitelist` counts in `syncService` are then skewed).
- Fix: implement the fetch (or delete the adapter), reconcile the address literals against the single canonical list in `ofacSimpleAdapter`/OFAC, and move WHITELIST rows into a separate collection that is never persisted as risk data.
- Confidence: confirmed

### [P2] BTC/TRON regexes in `ofacSimpleAdapter` are unanchored and accept non-base58 characters — arbitrary text is stored as a sanctioned address
- Location: `data-sync/src/adapters/ofacSimpleAdapter.js:70-75`
- Code:
```js
    const btcRegex = /[13][a-km-zA-HJ-NP-Z1-9]{25,34}/g;
    const btcMatches = text.match(btcRegex) || [];

    // TRON地址正则
    const tronRegex = /T[a-zA-Z0-9]{33}/g;
    const tronMatches = text.match(tronRegex) || [];
```
- Root cause: neither pattern is anchored, so any 26-35 character token starting with `1`/`3` in OFAC free text (reference numbers, identifiers, base64 fragments) matches as a "Bitcoin address"; the TRON pattern additionally admits `0`, `O`, `I`, `l`, which base58 excludes, so ordinary words of 34 characters beginning with `T` match. Results are truncated silently (`.slice(0, 50)`).
- Impact: Bogus entries are written to the sanctions DB with `riskScore: 100`, `category: 'BLACKLIST'`, `chain: 'bitcoin'`/`'tron'`. Unlike the ETH path, these rows carry no `low_confidence` marker at all, so there is no way for a consumer to filter them.
- Fix: anchor the patterns and validate base58 properly (checksum for BTC legacy/P2SH, base58check + length for TRON), and tag unmatched extractions as low confidence instead of dropping them silently:
```js
    const btcRegex = /\b[13][1-9A-HJ-NP-Za-km-z]{25,34}\b/g;
    const tronRegex = /\bT[1-9A-HJ-NP-Za-km-z]{33}\b/g;
```
plus a base58check verification step and an explicit `extraction_method`/`low_confidence` marker on every regex-derived row.
- Confidence: confirmed

### [P2] `chainSyncer` leaves the nonce unsynchronised on confirmation timeout, and never alerts on chain-write failure
- Location: `data-sync/src/chainSyncer.js:502-518` and `data-sync/src/chainSyncer.js:17`
- Code:
```js
  const receipt = await Promise.race([
    tx.wait(MIN_CONFIRMATIONS),
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error(`Transaction confirmation timeout after 5 minutes (waiting for ${MIN_CONFIRMATIONS} confirmations)`)), 300000)
    ),
  ]);

  if (receipt === null || receipt.status !== 1) {
    await nonceManager.syncFromChain(); // Re-sync nonce from chain
    throw new Error(`交易回滚: ${tx.hash}`);
  }

  nonceManager.confirmNonce(nonce);
```
- Root cause: the timeout branch rejects without calling `nonceManager.syncFromChain()` (only the rollback branch does) and without `confirmNonce`, while the broadcast transaction may still confirm later. `sendAlert` is imported at `:17` but never invoked anywhere in the file, so a failed Merkle-root push produces no notification.
- Impact: After a 5-minute confirmation timeout the in-memory nonce counter is left behind the chain, so the next sync re-uses a nonce that may already be consumed → `nonce too low` / `replacement transaction underpriced` and a stalled write path; and because nothing alerts, the stall is only visible in the scheduler's own logs. The hardcoded "5 minutes" string is also wrong whenever `MIN_CONFIRMATIONS` is changed from the default 6.
- Fix: treat the timeout like the rollback path and alert:
```js
  let receipt;
  try {
    receipt = await Promise.race([...]);
  } catch (e) {
    await nonceManager.syncFromChain();
    await sendAlert(`[CRITICAL] Merkle root tx confirmation timeout: ${e.message}`);
    throw e;
  }
```
and derive the timeout from `MIN_CONFIRMATIONS` rather than a fixed 300000.
- Confidence: confirmed (the nonce-manager side effect depends on `data-sync/src/utils/nonceManager.js`, which is outside this audit's scope)

### [P2] The streaming OFAC parser buffers the entire document in an unused variable — O(n²) copying and up to 80 MB of dead memory
- Location: `data-sync/src/adapters/ofacAdapter.js:327, 338-347`
- Code:
```js
    let buf = Buffer.alloc(0);          // :327
...
      stream.on('data', (chunk) => {
        totalBytes += chunk.length;      // :338
        if (totalBytes > this.maxXmlSize) { return fail(...); }
        // Buffer 拼接，避免 UTF-8 多字节边界切割问题
        buf = Buffer.concat([buf, chunk]);   // :346
```
- Root cause: `buf` is never read — the parser consumes `chunk` directly (`parser.parseChunk(chunk.toString('utf8'))`). The concatenation only exists to "avoid splitting UTF-8 boundaries", but the actual parse uses a raw chunk string, so the stated purpose is not achieved either; the buffer is pure overhead that grows to the full document size.
- Impact: For the default 80 MB limit the process holds a second full copy of the document and performs a full re-copy per chunk (O(n²) byte movement) — the opposite of the "OFAC XML 全量加载内存 P0 已修复" claim in `data-sync/P0_FIX_REPORT.md:16`.
- Fix: delete the buffer and decode chunks safely with a `StringDecoder`:
```js
    const { StringDecoder } = require('string_decoder');
    const decoder = new StringDecoder('utf8');
    ...
      parser.parseChunk(decoder.write(chunk));
    // on end: parser.parseChunk(decoder.end()); parser.finish();
```
- Confidence: confirmed

### [P2] The OFAC SSRF guard misses IPv4-mapped IPv6 and CGNAT/benchmark ranges
- Location: `data-sync/src/adapters/ofacAdapter.js:679-706`
- Code:
```js
    if (family === 6) {
      const lower = ip.toLowerCase();
      // loopback ::1, ULA fc00::/7, link-local fe80::/10
      return (
        lower === '::1' ||
        /^fc/.test(lower) ||
        /^fd/.test(lower) ||
        /^fe[89ab]/.test(lower)          // :703
      );
    }
```
- Root cause: IPv4-mapped/compatible forms (`::ffff:127.0.0.1`, `::ffff:a9fe:a9fe`) match none of the patterns and are classified as public; the IPv4 branch omits `100.64.0.0/10` (CGNAT), `192.0.0.0/24`, `198.18.0.0/15` and `255.255.255.255`. The guard is also purely lexical — it never checks the resolved address family the same way for the DNS callback path.
- Impact: A hostname whose A/AAAA record points at an internal address in these ranges passes the DNS `lookup` hook and the request proceeds. The concrete exposure is limited because the two hostnames are hardcoded (`treasury.gov`), so exploitation requires DNS control of the upstream or an env-var override of `OFAC_ADVANCED_URL`/the adapter URLs.
- Fix: normalise IPv4-mapped IPv6 to IPv4 before classification and cover the remaining ranges:
```js
    if (family === 6) {
      const m = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(lower);
      if (m) return this._isPrivateIp(m[1]);
      return lower === '::1' || /^f[cd]/.test(lower) || /^fe[89ab]/.test(lower);
    }
```
plus, in the IPv4 branch, add `a === 100 && b >= 64 && b <= 127` (CGNAT) and `a === 198 && (b === 18 || b === 19)`.
- Confidence: confirmed (code fact); real-world exploitability is limited to upstream DNS control

### [P2] The process guardian swallows fatal exceptions and keeps the sync daemon running
- Location: `data-sync/src/index.js:150-162`
- Code:
```js
  process.on('uncaughtException', (error) => {
    secureLog.error('[Guardian] 未捕获异常:', error.message);
    sendAlert(`[CRITICAL] 未捕获异常: ${error.message}`).catch(() => {});
  });
  process.on('unhandledRejection', (reason) => {
    secureLog.error('[Guardian] 未处理的 Promise 拒绝:', reason);
    sendAlert(`[CRITICAL] Promise 拒绝: ${reason}`).catch(() => {});
  });
```
- Root cause: neither handler terminates the process, so the long-running scheduler continues after an uncaught exception with potentially corrupted in-memory state (partial Merkle tree, half-written nonce, buffered audit records).
- Impact: A fatal bug inside a sync cycle (e.g. an exception thrown from within the audit logger itself, which is used by the handler) leaves the daemon alive and it will happily schedule the next run over inconsistent state; the operator sees only a log line, and the exit code stays 0 for the scheduler wrapper.
- Fix: exit after alerting, with a short delay so the alert is delivered:
```js
  process.on('uncaughtException', (error) => {
    secureLog.error('[Guardian] 未捕获异常:', error.stack || error.message);
    void sendAlert(`[CRITICAL] 未捕获异常: ${error.message}`).finally(() => process.exit(1));
  });
```
and apply the same to `unhandledRejection`.
- Confidence: confirmed

### [P3] `writeProvenance` swallows write failures and the caller ignores the result — a missing audit record is silent
- Location: `data-sync/src/provenance.js:354-364`
- Code:
```js
function writeProvenance(sourceId, stats, snapshotDir) {
  if (!snapshotDir) return null;
  try {
    ...
    fs.writeFileSync(file, JSON.stringify({ ...stats, writtenAt: new Date().toISOString() }, null, 2));
    return file;
  } catch (e) {
    return { error: e.message };     // :362 — no log, no throw
  }
}
```
- Root cause: the failure is converted into a return value; `data-sync/scripts/daily-sync.js:635-640` ignores that return value, so a permission error or a full disk produces no log line and no alert.
- Impact: The round's provenance/audit record can be missing without any trace, and the previous baseline stays stale — which weakens the cross-round comparison that depends on it.
- Fix: log and surface the failure, and keep the last good baseline:
```js
  } catch (e) {
    logger.error(`[Provenance] 写入失败 ${file}: ${e.message}`);
    return { error: e.message };
  }
```
and have the caller check the result and alert on `result?.error`.
- Confidence: confirmed

### [P3] `riskGrading`'s "逐值一致" claim is false — `packages/shared` still splits `unknown`/`low` at 30
- Location: `data-sync/src/riskGrading.js:65-83`
- Code:
```js
 * 全站展示分级阈值 —— 与 packages/shared/src/constants RISK_THRESHOLDS 逐值一致。
...
 * ⚠️ 本表必须与 packages/shared RISK_THRESHOLDS 逐值一致
const SHARED_RISK_THRESHOLDS = Object.freeze({
  LOW:      Object.freeze({ min: 0,  max: 49 }),      // :76
```
- Root cause: `packages/shared/src/constants/index.ts:157-163` defines `unknown: {min:0,max:29}`, `low: {min:30,max:49}` — so `low.min` is 30 there, not 0, and the shared table has an extra `unknown` bucket. The test that supposedly locks this (`data-sync/test/provenance.test.js:86-103`) asserts only the data-sync table while its comment claims the shared file says `low 0-49`.
- Impact: Two "single sources of truth" disagree for scores 0-29: data-sync writes `risk_level = 'LOW'`, a consumer using the shared constant computes `'unknown'`. Records with score 0 exist today (the WHITELIST rows in `openSourceEnhancedAdapter` use `riskScore: 0`).
- Fix: pick one representation and generate the other from it — e.g. keep `unknown` in the shared table and define `SHARED_RISK_THRESHOLDS.LOW = {min:0,max:49}` *derived* from it, or add `unknown` to data-sync and change `sharedRiskLevel` to return `'UNKNOWN'` for 0-29; then assert both files in the test.
- Confidence: confirmed

### [P3] `resolveSchedule` can suppress the current occurrence's run when the previous (catch-up) run finishes after the boundary
- Location: `data-sync/src/dailySchedule.js:22-29`
- Code:
```js
  const lastFor = last && last.scheduledFor;
  const lastFinished = last && last.finishedAt ? new Date(last.finishedAt) : null;
  const hasFinished = lastFinished && !Number.isNaN(lastFinished.getTime());
  const sameOccurrence = lastFor === scheduledIso || (hasFinished && lastFinished >= scheduledFor);

  if (!sameOccurrence) return { runNow: true, scheduledFor, nextRun: scheduledFor };
```
- Root cause: the second disjunct ignores *which* occurrence the previous run belonged to. `getScheduledFor(now)` (`:5-11`) returns the most recent 03:37 boundary, so a run started before 03:37 targets *yesterday's* window; if it completes after today's 03:37 boundary, `lastFinished >= scheduledFor` is true and `exitCode === 0` short-circuits to `runNow: false`, with `nextRun = getNextRun(...)` = tomorrow.
- Impact: With a run duration longer than the gap to 03:37 (the default timeout is 30 min, the gap can be shorter), today's window is skipped entirely: no new sanctions are published that day and the scheduler's next attempt is 24 h later.
- Fix: compare occurrences by identity, not by completion time:
```js
  const sameOccurrence = lastFor === scheduledIso;
```
and treat "previous run finished after the current boundary" as a separate condition that still schedules the current occurrence.
- Confidence: confirmed (code path); the timing window was not exercised dynamically

### [P3] `validateUrl`'s SSRF blacklist is regex-only and bypassable
- Location: `data-sync/src/validators.js:40-50`
- Code:
```js
  const blocked = [
    /^localhost$/i, /^127\./, /^10\./, /^172\.(1[6-9]|2[0-9]|3[01])\./,
    /^192\.168\./, /^169\.254\./, /^0\./, /^::1$/, /^fc00:/i,
    /^fd[0-9a-f]{2}:/i, /^fe80:/i, /^0:0:0:0:0:0:0:1$/, /^metadata$/i,
    /^metadata\.google\.internal$/i,
```
- Root cause: the guard matches the *hostname string* only. A hostname that resolves to a private address passes; so do IPv4-mapped IPv6 literals (`::ffff:127.0.0.1`), decimal (`http://2130706433/`) and hex (`http://0x7f000001/`) IP literals, and `0.0.0.0`/`[::]`.
- Impact: low in practice — the only caller is `chainSyncer.initBlockchain` for the operator-supplied `RPC_URL`/`ETHEREUM_RPC_URL`, not upstream-controlled data — but a mis-set or attacker-influenced env var yields an SSRF from the signing process.
- Fix: resolve the hostname and check the resolved address (reusing `ofacAdapter._isPrivateIp`), and reject numeric-literal hosts:
```js
  if (/^\d+$|^\d+\.\d+$|^0x[0-9a-f]+$/i.test(hostname)) throw new ValidationError('numeric host not allowed');
  const addrs = await dns.lookup(hostname, { all: true });
  for (const a of addrs) if (isPrivateIp(a.address)) throw new ValidationError('resolved to a private address');
```
- Confidence: confirmed

### [P3] `chainProfileSync` documents a `sanctionedDefault` option that does not exist, and silently defaults every entry to `sanctioned = true`
- Location: `data-sync/src/chainProfileSync.js:95-98` and `:153`
- Code:
```js
  return {
    riskScore: Number(entry.riskScore) || 0,
    tier: Number(entry.tier) || 0,
    sanctioned: entry.sanctioned !== undefined ? Boolean(entry.sanctioned) : true,   // :97
```
```js
 * @param {object} opts { onLog, sanctionedDefault }
```
- Root cause: the JSDoc advertises `opts.sanctionedDefault`; no code reads it. The hardcoded default `true` is applied to any entry without an explicit `sanctioned` field, so a non-sanction entry (e.g. a risk-intelligence row) would be written on-chain as `sanctioned = true`.
- Impact: the on-chain `sanctioned` flag is effectively constant; the documented way to influence it does not exist, so a caller that tries to use it gets silently ignored.
- Fix: implement the option and require an explicit decision for non-sanction sources:
```js
    sanctioned: entry.sanctioned !== undefined
      ? Boolean(entry.sanctioned)
      : Boolean(opts.sanctionedDefault),
```
and pass `sanctionedDefault` through `diffAgainstChain` → `normalizeTarget`, defaulting to `true` only for `mergeIntoChain` sanction sources.
- Confidence: confirmed

---

## Cross-module notes

- `data-sync/scripts/daily-sync.js:1044-1055` — the fetch loop assigns `raw = []` when a source throws and then *still* calls `this.validateSource(src.id, raw)`, which writes a provenance file with `accepted: 0`. This is the trigger for the P1 baseline-wiping finding; the fix belongs in `provenance.js`/`writeProvenance` (keep a non-zero baseline) plus a `fetchOk` flag at the call site.
- `data-sync/scripts/importComprehensive.js:9` — `const { OpenSourceAdapter } = require('../src/adapters/openSourceEnhancedAdapter');` but that module exports only `OpenSourceEnhancedAdapter` → `OpenSourceAdapter` is `undefined` and `new OpenSourceAdapter()` at `:20` throws `TypeError: OpenSourceAdapter is not a constructor`. Out of my file list, but it confirms the enhanced adapter was never actually exercised.
- `data-sync/scripts/daily-sync-scheduler.js:66-72` — persists `state.lastResult.scheduledFor = scheduledFor.toISOString()`, which matches the `lastFor === scheduledIso` comparison in `dailySchedule.resolveSchedule`, so the string-format leg of that check is sound; only the time-based disjunct is problematic.
- `packages/shared/src/constants/index.ts:157-163` — `RISK_THRESHOLDS` still has `unknown {0-29}` / `low {30-49}` while `data-sync/src/riskGrading.js:76` claims `LOW {0-49}`; `data-sync/test/provenance.test.js:86-103` asserts only the data-sync copy, so the divergence is untested.
- `data-sync/src/services/databaseService.js` (`assertAddress`, `saveAddresses`) — rejects the malformed 39-hex address and swallows the per-row error (only a `syncLog` row with `status:'PARTIAL'` records it), which is why the malformed literal in three adapters produces silent data loss rather than a visible failure.
- `data-sync/P0_FIX_REPORT.md:16` claims “OFAC XML 全量加载内存 | P0 | `src/adapters/ofacAdapter.js` | ✅ 已修复”, and `FULL_CODE_AUDIT_2026-12-06.md` treats data-sync as verified — but the hardened adapter is not imported by any runtime module (see the P1 finding), so the claim does not describe the executing path.
- `data-sync/package.json` declares no `sax` dependency, yet `data-sync/src/adapters/ofacAdapter.js:23` does `require('sax')`; it resolves today only because npm hoists `xml2js`'s transitive `sax@1.6.1` (`data-sync/package-lock.json:1015`). A dependency change or a switch to pnpm's strict layout would break the module at require time.
- `data-sync/src/chainSyncer.js:17` imports `sendAlert` but never calls it, and `data-sync/src/chainSyncer.js:16` imports `withErrorHandling` which is likewise unused — the chain-write path has no notification path.
- `data-sync/src/alertManager.js` posts the alert body to `process.env.SLACK_WEBHOOK_URL` with no scheme/host validation (` :27-38`); the URL is operator-controlled, but a misconfigured value sends operational detail to an arbitrary endpoint.

## Not covered

- **No execution.** Per the assignment I ran no installs, test suites, builds, container images or network calls. Every finding above is derived from source reading plus static library-source verification (ethers v6 `getAddress`/`_serializeLegacy`/`Signature`, `databaseService.assertAddress`, `packages/shared` constants). The failure paths (adapter outage, scheduler timing, RPC errors) were analysed as code paths, not executed.
- **Out of my assigned file list, read only where needed for impact:** `data-sync/src/merkleBuilder.js`, `data-sync/src/services/databaseService.js`, `data-sync/scripts/daily-sync.js`, `data-sync/scripts/daily-sync-scheduler.js`, `data-sync/scripts/importComprehensive.js` (grep only), `data-sync/P0_FIX_REPORT.md`, `data-sync/package.json`, `data-sync/package-lock.json`, `packages/shared/src/constants/index.ts`, `pnpm-workspace.yaml`, ethers internals under `data-sync/node_modules/`.
- **Not audited (assigned to other scopes):** `data-sync/src/scheduler.js`, `data-sync/src/services/scheduler.js`, `data-sync/src/utils/*` (`nonceManager.js`, `lock.js`, `logger.js`, `healthCheck.js`, `gracefulShutdown.js`, `errors.js`, `config.js`), `data-sync/src/services/*` (`resilientDownload.js`, `dlq.js`, `chainWriteLock.js`, `blockchainService.js`), `data-sync/src/backup.js`, `data-sync/src/merkleBuilder.js`, `data-sync/sanctions-sync.js`, `data-sync/chainlink-automation.js`, `data-sync/scripts/*` (remaining), `data-sync/test/*`.
- **Excluded by the assignment:** `apps/web`, `packages/ui`.
- **Unverifiable in this environment:** on-chain contract behaviour (`RiskRegistry.sol` / `MerkleRiskRegistry.sol` semantics for `batchUpdateRiskProfiles`, `BatchUpdateSkipped`, `MIN_UPDATE_INTERVAL`), the live availability/shape of the OFAC, HMT, OpenSanctions, ScamSniffer, Etherscan and Chainalysis endpoints, and the `utils/nonceManager.js` behaviour that determines the severity of the nonce findings.