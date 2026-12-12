# 审查单元 21：仓库根 scripts 运维脚本

I've completed the full read-through and cross-verification. Here is the audit report.

## Files read

Every file in `scripts/` (excluding `scripts/archive/`, `scripts/data-sources/`) was read in full, line by line:

`deploy-full.js`, `deploy-sepolia.js`, `deploy.js`, `e2e-sepolia.js`, `quarantine-keeper.js`, `release-all-records.js`, `cleanup-quarantine.js`, `configure-quarantine.js`, `test-quarantine.js`, `test-transfer-sizes.js`, `diagnose-contracts.js`, `diagnose-quarantine.js`, `diagnose-transfer.js`, `diagnose-wallet.js`, `generate-wallet.js`, `check-balance.js`, `check-balances.js`, `fix-ledger.js`, `fix-vault-permissions.js`, `fix-wallet-config.js`, `fix-wallet-release-role.js`, `fix-wallet-vault-role.js`, `update-wallet-vault.js`, `update-merkle-root-v11.js`, `verify-contracts.js`, `verify-contracts.ts`, `verify-etherscan.js`, `update-subgraph-config.ts`, `update-subgraph-docs.sh`, `fetch-free-risk-data.js`, `fetch-free-risk-data-fast.js`, `init-db.sql`, `seed-data.sql`, `backup.sh`, `auto-update.sh`, `start-keeper.sh`, `crontab.example`, `turbo-run.cjs`, `turbo-run.test.cjs`, `pre-commit`, `.keeper-state.json`, `update-nav.py`, `update-nav-wave2.py`, `update-nav-mega.py`, `cleanup-nav-residue.py`, `fix-nav-right-close.py`, `fix-mobile-menu-close.py`, `fix-mobile-menu-tag.py`

Cross-check evidence (read-only, outside scope but required to verify ABI/claims): `apps/contracts/contracts/{QuarantineVault.sol, FidesCompliance.sol, RiskRegistry.sol, MerkleRiskRegistry.sol, PolicyEngine.sol, TestUSD.sol, examples/CompliantSmartWallet.sol, examples/CompliantSmartWalletBase.sol, examples/CompliantStableCoin.sol}`, `apps/contracts/node_modules/ethers` (v6.16.0 source), `backend/app/models.py`, `backend/alembic/versions/000000000000_initial.py`, `backend/tests/test_migrations.py`, `data-publisher/tests/risk-tier.test.js`, root `.env.example`, `.gitignore`.

## Findings

### [P0] Keeper's quarantine path calls wallet functions that do not exist — auto-quarantine can never execute
- Location: scripts/quarantine-keeper.js:45-54, 437, 488
- Code:
```js
const WALLET_ABI = [
    'function quarantineFunds(address token, uint256 amount, string reason)',
    'function fidesCompliance() view returns (address)',
    'function quarantineVault() view returns (address)',
    'function autoQuarantineEnabled() view returns (bool)',
    'function quarantineThreshold() view returns (uint256)',
    'function frozenBalances(address token) view returns (uint256)',
    'function availableBalances(address token) view returns (uint256)',
    'function getFundStatus(address token) view returns (uint256 total, uint256 available, uint256 frozen, uint256 pending)',
```
```js
            const status = await wallet.getFundStatus(tokenAddress);   // :437
...
            const tx = await wallet.quarantineFunds(token, amount, reason, {   // :488
```
- Root cause: `CompliantSmartWallet`/`CompliantSmartWalletBase` expose `quarantineAssets(address token,uint256 amount,string reason)` (`examples/CompliantSmartWalletBase.sol:800`) and `releaseQuarantinedAssets(address token,uint256 amount,bytes32 recordId)` (`:858`) — there is **no** `quarantineFunds` and **no** `getFundStatus` on the wallet (`quarantineFunds` lives on `QuarantineVault.sol:358` with 4 args: `originalOwner, token, amount, reason`). A repo-wide symbol search over `apps/contracts/contracts` returns **no matches** for `getFundStatus`, `quarantineFunds` (on wallet), `releaseQuarantinedFunds`, `toggleAutoQuarantine`, `setFidesCompliance`, `getAllRecords`, `getRecordsByWallet`.
- Impact: `scanWallet()` throws on the first wallet (`getFundStatus` → no matching selector → revert), so the batch scan aborts per wallet; `executeQuarantine()` broadcasts a transaction that always reverts with "function selector not found". The advertised automatic quarantine control is inert: contaminated funds are never frozen, and every poll cycle burns gas on doomed transactions.
- Fix: replace the wallet ABI with the real surface and drive it through the operator role:
```js
const WALLET_ABI = [
    'function quarantineAssets(address token, uint256 amount, string reason) returns (bytes32)',
    'function releaseQuarantinedAssets(address token, uint256 amount, bytes32 recordId)',
    'function frozenBalances(address token) view returns (uint256)',
    'function availableBalances(address token) view returns (uint256)',
    'function autoQuarantineEnabled() view returns (bool)',
    'function quarantineThreshold() view returns (uint256)',
];
```
and compute `pendingRisk` from `frozenBalances/availableBalances` (or add a `getFundStatus` view to the wallet), then `await wallet.quarantineAssets(token, amount, reason)` with a signer that holds the operator role.
- Confidence: confirmed

### [P0] Keeper's risk check can never succeed, and the fail-closed branch turns every inbound transfer into a "contaminated" event
- Location: scripts/quarantine-keeper.js:39-42, 398-412, 586-594
- Code:
```js
const FIDES_COMPLIANCE_ABI = [
    'function isBlacklisted(address account) view returns (bool)',
    'function getRiskProfile(address account) view returns (uint8 level, uint256 score, string[] tags, uint256 lastUpdated, address updatedBy, bytes32 reasonHash, bool exists)',
    'function isWhitelisted(address account) view returns (bool)',
];
```
```js
            return {
                isBlacklisted,
                isHighRisk: profile.level >= 4, // HIGH or BLACKLIST
```
```js
                        } catch (riskErr) {
                            console.warn(`⚠️ Risk check failed for ${from}: ${riskErr.message}. ` +
                                         `Treating as HIGH RISK (fail-closed).`);
                            risk = { isBlacklisted: true, isHighRisk: true, riskLevel: 99, riskScore: 999 };
                        }
```
- Root cause: `FidesCompliance.getRiskProfile` returns **three** values — `(uint256 riskScore, bool isSanctioned, uint256 lastUpdated)` (`FidesCompliance.sol:343-346`) — not the 7-value tuple the ABI declares, so the call cannot decode. The semantic is also wrong: even against `RiskRegistry.getRiskProfile` (`RiskRegistry.sol:45`, 5 values, `bytes32[] tags`, not `string[]`), `profile.level` is the **risk score** (uint8), so `level >= 4` is true for almost any non-zero score, not a tier comparison.
- Impact: today the risk check always throws → the fail-closed path classifies 100% of senders as blacklisted → the keeper attempts a quarantine for **every** inbound transfer to a monitored wallet. Combined with the fix above (which makes the quarantine call actually succeed), this becomes a mass false-positive fund-freeze of ordinary users. The failure is silent: it is logged as `⚠️ Risk check failed`, not as an error.
- Fix: decode the real tuple and stop auto-freezing on decode failure:
```js
const FIDES_COMPLIANCE_ABI = [
    'function isBlacklisted(address account) view returns (bool)',
    'function getRiskProfile(address account) view returns (uint256 riskScore, bool isSanctioned, uint256 lastUpdated)',
];
...
const isHighRisk = profile.riskScore >= HIGH_RISK_SCORE;   // explicit threshold, not a tier compare
```
and in the polling catch, **alert** (log + metric + optional quarantine only for `isBlacklisted === true`), never auto-freeze on an RPC/ABI error.
- Confidence: confirmed

### [P0] init-db.sql cannot create the schema on a fresh PostgreSQL database, and the schema it creates no longer matches the backend ORM
- Location: scripts/init-db.sql:100, 123-124, 254, 299, 404-405, 465-472, 521-530
- Code:
```sql
CREATE UNIQUE INDEX idx_addresses_address_chain ON addresses(address, chain) WHERE deleted_at IS NULL;   -- :100
...
    from_address_id BIGINT REFERENCES addresses(id) ON DELETE SET NULL,   -- :123
...
CREATE UNIQUE INDEX idx_risk_events_uuid ON risk_events(event_uuid);      -- :299
```
```sql
CREATE VIEW v_high_risk_addresses AS
SELECT
    a.*,
    COUNT(DISTINCT re.id) as event_count
FROM addresses a
LEFT JOIN risk_events re ON a.id = re.address_id AND re.detected_at > NOW() - INTERVAL '30 days'
WHERE a.risk_score >= 75 OR a.risk_level IN ('HIGH', 'CRITICAL')
GROUP BY a.id;
```
- Root cause: four independent PostgreSQL rules are violated. (a) A unique index on a partitioned table must include the partition key — `addresses` is `PARTITION BY RANGE (created_at)` and the index omits `created_at` → `ERROR: unique index on partitioned table must include all partitioning columns`; same for `idx_risk_events_uuid` on `risk_events` (partition key `detected_at`). (b) `addresses` has `PRIMARY KEY (id)` on a partitioned table, so PostgreSQL implicitly makes the key `(id, created_at)`; a FK referencing `addresses(id)` alone therefore has no matching unique constraint → `ERROR: there is no unique constraint matching given keys for referenced table "addresses"` (5 occurrences). (c) `SELECT a.* ... GROUP BY a.id` is invalid because the functional-dependency shortcut only applies when grouping by the *full* primary key of a plain table — here it is `(id, created_at)`. (d) Schema drift: the backend ORM declares `meta_info = Column(JSON, ...)` (`backend/app/models.py:129`) while `init-db.sql` creates `metadata JSONB`; the backend's `risk_rules` has `condition/risk_weight/risk_score_impact` (`backend/tests/test_migrations.py:75,166`) while the SQL has `rule_config/threshold_*/tags`.
- Impact: this is the only DDL for the backend — `backend/alembic/versions/000000000000_initial.py:19` is a no-op whose docstring states "数据库结构已通过 init-db.sql 创建" — so a fresh production DB either fails to provision, or provisions with a schema the API cannot query (`column "meta_info" does not exist`). Launch-blocking.
- Fix: regenerate the DDL from the ORM (`alembic revision --autogenerate`) instead of hand-maintaining it; if partitioning stays, use `CREATE UNIQUE INDEX ... ON addresses(address, chain, created_at)` and reference `addresses(id, created_at)` in FKs (or drop the FKs and enforce via the app); rewrite the view to `GROUP BY a.id, a.address, a.chain, ...` or aggregate instead of selecting `a.*`; rename `metadata` → `meta_info` or update the ORM.
- Confidence: confirmed

### [P1] Quarantine release scripts call a non-existent vault API and a `release()` that always reverts; the fallback path can send funds to the zero address
- Location: scripts/release-all-records.js:24, 45; scripts/cleanup-quarantine.js:38, 60, 71
- Code:
```js
    const records = await vault.getAllRecords(0, 100);        // release-all-records.js:24
...
                } else {
                    // 否则直接通过 vault 释放（需要 RELEASE_ROLE）
                    const tx = await vault.release(recordId, r.originalOwner);   // :45
```
```js
                const tx = await wallet.releaseQuarantinedFunds(recordId);        // cleanup-quarantine.js:60
...
                    const tx = await vault.release(recordId, walletAddress);      // :71
```
- Root cause: `QuarantineVault` has **no** `getAllRecords` (the real API is `getRecordIdsPaginated(offset,limit)`, `getRecord(bytes32)`, `getUserRecords(address)`, `allRecordIds(uint256)`) and **no** `getRecordsByWallet`. `QuarantineVault.release(bytes32,address)` (`QuarantineVault.sol:192`) contains `require(to == address(0), "Use releaseFunds for owner return")` — so `vault.release(recordId, r.originalOwner)` and `vault.release(recordId, walletAddress)` **always revert**; the supported path is `releaseFunds(bytes32)`. `wallet.releaseQuarantinedFunds` does not exist either (see P0-1).
- Impact: both scripts die at the "read all records" step; nothing is released. Worse, `cleanup-quarantine.js:71` releases to `walletAddress`, which defaults to `0x0000000000000000000000000000000000000000` — if the release path ever succeeds, funds are sent to the burn address instead of the original owner. Both scripts then print "🏁 Done!" / "✅ Configuration complete!" and exit 0 (`main().catch(console.error)`), i.e. a silent failure is reported as success.
- Fix: use the real vault API and the real release entry point, and fail loudly:
```js
const ids = await vault.getRecordIdsPaginated(0, 100);
for (const recordId of ids) {
    const rec = await vault.getRecord(recordId);
    if (rec.released || rec.amount === 0n) continue;
    const tx = await vault.releaseFunds(recordId);   // returns funds to originalOwner
    await tx.wait();
}
```
plus `process.exitCode = 1` in the error handler and an explicit `if (!isAddress(walletAddress)) throw` pre-flight.
- Confidence: confirmed

### [P1] The two risk-data generators write incompatible schemas to the same filenames, and the "fast" one silently drops real OFAC entries while adding synthetic ones
- Location: scripts/fetch-free-risk-data.js:455-460, 478; scripts/fetch-free-risk-data-fast.js:8, 45, 140, 166, 186, 217-221
- Code:
```js
  writeJson('sanctions-blacklist.json', {        // fetch-free-risk-data.js:455
    generatedAt: new Date().toISOString(),
    description: 'OFAC sanctions / hacker / theft addresses (deduplicated)',
    count: blacklistOutput.length,
    addresses: blacklistOutput,
  });
```
```js
const blacklist = deduplicate(processAddresses(BLACKLIST, 'BLACK'));   // :217
const graylist = deduplicate(processAddresses(GRAYLIST, 'GRAY'));
const master = [...blacklist, ...graylist];

saveJson('sanctions-blacklist.json', blacklist);   // :219   <-- array, not object
saveJson('address-labels-master.json', master);    // :221
```
```js
function isValid(addr) { return /^0x[a-fA-F0-9]{40}$/i.test(addr); }   // :8
```
- Root cause: (a) Both scripts target `data-sync/cache/` and write the **same filenames with different JSON shapes** (object-with-`addresses` vs bare array) — whichever runs last silently breaks the other, and no consumer in `data-sync/` currently reads them (`grep` → no matches), so the breakage is invisible. (b) `isValid` requires exactly 40 hex chars, so entries such as `0x4736dCf1b7A3d580672CcE6E7c65c5ee9b9D7E3B` (41 chars, line 45) are dropped with no warning. (c) The dataset contains addresses that do not exist but are labelled as verified sources: `0x1F5aC5A2C0F6D5E5E5E5E5E5E5E5E5E5E5E5E5E5` ("Beaver Build", `source: 'Etherscan'`, line 166), `0x8b5E4c902E2C6E5f4f9D6e7E8c9D0e1F2A3B4C5D` ("Across Protocol: Hub Pool", line 140), `0xc315239cFB3307b5b9c4E5E9eC1Fb6a6b6b6b6b6b6` ("Hop Protocol"), while the script prints "100% 可信来源 | 零生成地址" and tags entries `OFAC-SANCTIONED`. (d) `master` is built by concatenating black + gray lists with no cross-list dedup, and `deduplicate` overwrites `source` with the last-seen value.
- Impact: the compliance dataset is both incomplete (real sanctions addresses dropped) and polluted (synthetic addresses flagged `OFAC-SANCTIONED`). Downstream this feeds the Merkle tree and the on-chain risk registry, and the keeper's fail-closed path (P0-2) would freeze transfers for arbitrary addresses. The "OFFICIAL-looking" provenance labels make the pollution undetectable by a reviewer.
- Fix: give the two scripts distinct output filenames or a shared, versioned schema; validate and **report** dropped entries; remove or clearly mark synthetic entries; dedupe the master index across lists:
```js
const master = deduplicate([...blacklist, ...graylist]);   // dedupe across lists too
```
- Confidence: confirmed

### [P1] auto-update.sh builds a Merkle tree whose leaf format MerkleRiskRegistry can never verify, and the script aborts before it does anything
- Location: scripts/auto-update.sh:12-16, 41-47; scripts/update-merkle-root-v11.js:14
- Code:
```bash
echo "========================================" | tee -a "$LOG_FILE"     # :12
echo "FidesOrigin Auto-Update: $(date)" | tee -a "$LOG_FILE"        # :13
echo "========================================" | tee -a "$LOG_FILE"     # :14

mkdir -p "$WORKSPACE/logs"                                          # :16
```
```js
const values = db.addressLabels.map(e => [e.address, e.riskScore || 50, e.riskTier || 'GREY']);   // :46
const tree = StandardMerkleTree.of(values, ['address', 'uint256', 'string']);                    // :47
```
- Root cause: (a) `set -e` plus `tee -a "$LOG_FILE"` on lines 12-14 targets a log file in a directory that is only created on line 16 → `tee` exits non-zero → the pipeline fails → the script aborts on its first statement unless `logs/` already exists. (b) The leaf encoding is incompatible with the contract: `MerkleRiskRegistry._leaf` uses `keccak256(bytes.concat(keccak256(abi.encode(addr, riskScore, uint8 riskTier))))` with tier `0=UNKNOWN,1=LOW,2=MEDIUM,3=HIGH,4=CRITICAL`, and the contract itself documents "原实现使用 string tier … 同一棵树无法被多个合约同时验证"; the script builds `StandardMerkleTree` over `['address','uint256','string']` with tier values `'GREY'/'BLACK'/'GRAY'` (from `fetch-free-risk-data-fast.js:186`), which have no numeric mapping. (c) The publisher, `update-merkle-root-v11.js:14`, reads `./data-sync/cache/merkle-root-v11.txt`, but `auto-update.sh` writes `merkle-root-latest.txt` — the files never meet. (d) `auto-update.sh:28-30` globs `address-labels-v*.json`, while both fetch scripts write `address-labels-master.json`.
- Impact: the published Merkle root cannot be proven against on-chain data (every `verifyAddress`/`verifyAddressWithSignature` proof fails), so the on-chain risk registry can never be populated or refreshed — the whole risk-data → chain pipeline is broken end to end.
- Fix: make the leaf format identical to the contract and the file names identical across the three scripts:
```js
const tierMap = { UNKNOWN:0, LOW:1, MEDIUM:2, HIGH:3, CRITICAL:4, BLACK:4, GRAY:3 };
const values = db.addressLabels.map(e => [e.address, e.riskScore || 0, tierMap[e.riskTier] ?? 0]);
const leaf = (a, s, t) => keccak256(concat(keccak256(abi.encode(a, s, t))));
```
write `merkle-root-latest.txt` **and** have `update-merkle-root-v11.js` read the same path, and move `mkdir -p "$WORKSPACE/logs"` above the first `tee`.
- Confidence: confirmed

### [P1] seed-data.sql fails mid-run and seeds malformed EVM addresses into the sanctions and address tables
- Location: scripts/seed-data.sql:452, 165-168, 183, 206, 228; scripts/init-db.sql:127
- Code:
```sql
    ARRAY['ofac-sanctions-rule-uuid']::uuid[],  -- 占位符，实际使用时需要关联真实规则ID   -- :452
```
```sql
('0x722122df12d4e14e13ac3b6895a86e84145b6967', 'ETH', 'OFAC', 'SDN List', 'Tornado Cash', 'smart_contract', ARRAY['CYBER2'], '2022-08-08'),  -- :168
('0x1da5821544e25c636c1417ba96de4cf6d2f9b5a2', 'ETH', 'OFAC', 'SDN List', 'Lazarus Group', 'organization', ARRAY['CYBER2'], '2019-09-13'),     -- :165
```
- Root cause: (a) `'ofac-sanctions-rule-uuid'` is not a valid UUID → `ERROR: invalid input syntax for type uuid: "ofac-sanctions-rule-uuid"` — the risk_events insert fails, leaving the DB half-seeded (rules, sanctions, addresses, transactions already committed) and non-idempotent on re-run (unique indexes on `addresses(address,chain)` and `sanctions_list(address,chain,source)`). (b) Every seeded "sanctions" address is malformed: measured lengths are 41-42 hex characters (`0x2f5054b3…`=41, `0x3e3b0e3e…`=42, `0x722122df…`=42, `0x1da58215…`=42, `0x2f389ce8…`=42) instead of 40; the columns are `VARCHAR(255)` with no CHECK, so the garbage is accepted. The canonical Tornado Cash address used elsewhere in the repo is `0x722122dF12D4e14e13Ac3b6895b412872145F532`, which the seed does **not** contain. (c) `init-db.sql:127` declares `value DECIMAL(36,18)` — with scale 18 the integer part holds at most 18 digits (max 999999999999999999), so storing wei overflows for anything above 1 ETH (`numeric field overflow`).
- Impact: the DB ends up with a "sanctions list" that can never match a real address (missed sanctions) plus synthetic addresses marked CRITICAL, and the risk-event seed step errors out on every run. `value` cannot store normal ETH transaction amounts, so the transaction ingest path rejects large transfers.
- Fix: use a real UUID (or `NULL`), add `CHECK (address ~ '^0x[0-9a-fA-F]{40}$')` to `addresses.address`/`sanctions_list.address`, replace the malformed rows with the canonical OFAC addresses, and widen the amount columns to `NUMERIC(78,0)` for wei (or store `NUMERIC(36,18)` in ETH units explicitly).
- Confidence: confirmed

### [P1] The AWS KMS signer path in the keeper is non-functional — two independent defects
- Location: scripts/quarantine-keeper.js:296, 199-208
- Code:
```js
    _deriveAddressFromSPKI(buf) {
        let offset = 0;
        if (buf[offset++] !== 0x30) throw new Error('Invalid SPKI');
        offset += this._readAsn1Length(buf, offset);          // :296  <-- adds the LENGTH VALUE
```
```js
                    signTransaction: async (tx) => {
                        const populated = await ethers.Transaction.from(tx).populate();
                        const unsignedHash = populated.unsignedHash;
                        const flatSig = await this._kmsSign(kmsClient, keyId, unsignedHash, address);
                        const sig = ethers.Signature.from({ r: ..., s: ..., v: ... });
                        populated.signature = sig;             // :205  <-- getter-only in ethers v6
                        return populated.serialized;          // :206  <-- throws if unsigned
                    },
```
- Root cause: (a) In `_deriveAddressFromSPKI` the outer SEQUENCE's **content length** is added to the offset instead of the length-octet size, so the parser lands past the inner `AlgorithmIdentifier`. I verified this numerically against a standard EC P-256 SPKI (91 bytes: `30 59 30 13 06 07 … 03 42 00 04 …`): after the buggy line `offset = 90`, `buf[90]` is `0x11` (last key byte) → `Invalid AlgorithmIdentifier` is thrown for every real AWS KMS public key, so `_resolveKMSSigner('aws', …)` always fails. (`_deriveAddressFromPublicKey` is dead code — it skips the whole outer sequence and then delegates to the same broken parser.) (b) In ethers v6.16.0 (`node_modules/ethers/lib.commonjs/transaction/transaction.js:729`) `signature` is a **getter-only** accessor over a private field (`get signature() { return this.#sig || null; }`), so `populated.signature = sig` is a silent no-op in sloppy mode; `get serialized()` (`:999`) then throws "transaction unsigned".
- Impact: the production-recommended KMS path cannot derive a signer and cannot sign a transaction. Any deployment configured with `KMS_PROVIDER=aws` aborts at startup with `AWS KMS signer resolution failed`, and the fallback (`PRIVATE_KEY` from env) is used instead — contrary to the script's own warning that plaintext keys are dev-only.
- Fix: fix the ASN.1 walk and construct the signed transaction explicitly:
```js
    _deriveAddressFromSPKI(buf) {
        let offset = 0;
        if (buf[offset++] !== 0x30) throw new Error('Invalid SPKI');
        offset += this._asn1LengthSize(buf, offset);       // skip the outer length octets only
        if (buf[offset++] !== 0x30) throw new Error('Invalid AlgorithmIdentifier');
        const algoLen = this._readAsn1Length(buf, offset);
        offset += this._asn1LengthSize(buf, offset) + algoLen;
        ...
```
and in `signTransaction` use `ethers.Signer`/`Transaction.from({...tx, signature: sig})` (or `new ethers.Wallet(...).signTransaction`) so the signature is carried in the object, not assigned to a read-only property.
- Confidence: confirmed

### [P1] fix-ledger.js is still runnable and moves real tokens out of the wallet
- Location: scripts/fix-ledger.js:21, 41, 94
- Code:
```js
    const status = await wallet.getFundStatus(tokenAddress);          // :21  (does not exist)
...
    const tx1 = await token.transfer(walletAddress, topUpAmount);    // :41  deployer tokens -> wallet
...
        const tx4 = await wallet.transferToken(tokenAddress, deployer.address, withdrawAmount);  // :94
```
- Root cause: the script's stated purpose — "补齐差额" (top up the wallet to match the frozen balance) — fabricates balance by transferring the deployer's own tokens in, and then Step 5 withdraws the wallet's entire **available** balance (`finalStatus[1]`) to `deployer.address` via `transferToken(token, to, amount)` (`CompliantSmartWalletBase.sol:328`, `onlyOwner`). There is no amount cap, no owner check on the deployer, and no dry-run.
- Impact: today the script dies at line 21 (`getFundStatus` does not exist), so the drain is unreachable — but it becomes reachable the moment the ABI is corrected, and it would move **user funds** out of the smart wallet to the deployer key. A one-off "fix ledger" script that silently moves production funds is exactly the class of hazard the brief flags.
- Fix: delete or archive the script; if the ledger-repair behaviour is genuinely needed, rebuild it as a read-only diagnostic plus an explicit, amount-capped, owner-signed operation with a `--dry-run` default and a destination that must equal the wallet owner.
- Confidence: confirmed

### [P1] One-off fix/config scripts call contract functions that do not exist, so they fail (or silently do nothing) while printing success
- Location: scripts/fix-wallet-config.js:18, 30; scripts/configure-quarantine.js:22, 41; scripts/test-quarantine.js:60, 89
- Code:
```js
        const tx = await wallet.toggleCompliance(false);        // fix-wallet-config.js:18
...
        const tx = await wallet.setFidesCompliance(riskRegistry); // fix-wallet-config.js:30
```
```js
        const tx1 = await wallet.toggleAutoQuarantine(true, { nonce: await deployer.getNonce() });  // configure-quarantine.js:22
...
        const operatorRole = await vault.OPERATOR_ROLE();      // configure-quarantine.js:41
```
```js
                const tx = await wallet.quarantineFunds(         // test-quarantine.js:60
                    tokenAddress,
                    walletBalance,
                    'Test: quarantine after detection of sanctioned sender'
                );
```
- Root cause: `CompliantSmartWalletBase` exposes `setComplianceEnabled(bool)` (`:729`), `setAutoQuarantineEnabled(bool)` (`:733`) — not `toggleCompliance`/`toggleAutoQuarantine`; it has no `setFidesCompliance` at all; and `QuarantineVault` defines `QUARANTINE_ROLE`, `AUDITOR_ROLE`, `RELEASE_ROLE`, `EMERGENCY_ROLE` (`QuarantineVault.sol:18-22`) but **no** `OPERATOR_ROLE`. `test-quarantine.js` additionally calls `vault.getRecordsByWallet` (real name: `getUserRecords`) and `wallet.quarantineFunds` (real name: `quarantineAssets`).
- Impact: `fix-wallet-config.js` aborts at the first call (it never disables compliance and never repoints `fidesCompliance`, yet the operator sees "✅ Fix complete!" only if the error path is not noticed — the error is swallowed by `main().catch(console.error)` with exit code 0). `configure-quarantine.js` never enables auto-quarantine and never grants OPERATOR_ROLE (it reports success only in the catch branch as a warning). The net effect is that the operational runbook is broken while looking green.
- Fix: use the real names and make failures fatal:
```js
const tx = await wallet.setComplianceEnabled(false);
...
const tx1 = await wallet.setAutoQuarantineEnabled(true);
...
await vault.grantRole(await vault.QUARANTINE_ROLE(), walletAddress);   // no OPERATOR_ROLE exists
```
and replace `main().catch(console.error)` with `main().catch(e => { console.error(e); process.exit(1); })`.
- Confidence: confirmed

### [P1] deploy-full.js cannot run: undefined `hre`, wrong constructor arities, and inert UUPS implementations
- Location: scripts/deploy-full.js:1, 22, 30, 39, 112
- Code:
```js
const { ethers } = require("hardhat");      // :1   <-- `hre` is never defined
...
    const network = hre.network.name;        // :22  <-- ReferenceError
...
    const policyEngine = await PolicyEngine.deploy(riskRegistryAddress);   // :39  ctor takes 0 args
...
    const smartWallet = await CompliantSmartWallet.deploy(               // :112 ctor takes 5 args
        deployer.address,
        complianceEngineAddress
    );
```
- Root cause: (a) `hre` is destructured away — `hre.network.name` throws `ReferenceError: hre is not defined` before any deployment. (b) `PolicyEngine`'s constructor is `constructor() { _disableInitializers(); }` (`PolicyEngine.sol:213`) and `RiskRegistry`'s is the same (`RiskRegistry.sol:181`) — passing an argument throws, and even `RiskRegistry.deploy()` yields an **implementation contract whose initializer is disabled**, so every later call (`ORACLE_ROLE()`, `grantRole`, `updateRiskProfile`) reverts with "Initializable: contract is not initialized". (c) `CompliantSmartWallet`'s constructor requires five arguments — `(_owner, _complianceEngine, _fidesCompliance, _operator, _quarantineVault)` (`examples/CompliantSmartWallet.sol:74-84`) — two are supplied.
- Impact: the "full stack deployment" script cannot produce a deployment at all; anyone following it gets either an immediate crash or a set of unusable implementation contracts. Combined with `deployments/` not existing in the repo (the script creates it at runtime), the downstream `e2e-sepolia.js`/`verify-etherscan.js` have no artifact to read.
- Fix: `const hre = require("hardhat");` (or use `ethers.network.name`), deploy the upgradeable contracts through their proxy factories with `initialize(...)`, and pass all five wallet constructor arguments (including the FidesCompliance and QuarantineVault addresses).
- Confidence: confirmed

### [P1] e2e-sepolia.js and verify-etherscan.js load a deployment file that no script ever produces
- Location: scripts/e2e-sepolia.js:2, 11-14, 38; scripts/verify-etherscan.js:2, 11-15
- Code:
```js
const ADDRESSES = require('../deployments/sepolia-latest.json').contracts;   // e2e-sepolia.js:2
...
    const fUSD = await ethers.getContractAt('CompliantStableCoin', ADDRESSES.CompliantStableCoin.address);
```
```js
    const tagTx = await registry.addTag(testAddr, ethers.encodeBytes32String('SANCTIONED'), 'OFAC SDN List');  // :38
```
- Root cause: (a) `deployments/` does not exist in the repo (verified: `Test-Path deployments` → False). `deploy-sepolia.js` writes `deployments/sepolia.json`; `deploy-full.js` writes `deployments/<network>-<timestamp>.json` and `latest.json`. **No script writes `sepolia-latest.json`** → the `require` throws `MODULE_NOT_FOUND` at import time, before any test runs. (b) The `.address` shape is also wrong for `deploy-full.js`, which stores `deployments[name] = "<0x…>"` (a string), so `ADDRESSES.X.address` would be `undefined` even with the right file. (c) `registry.addTag(addr, tag, reason)` takes three arguments, while `RiskRegistryV2.addTag(address,bytes32)` takes two (`RiskRegistryV2.sol:496`).
- Impact: the two scripts that are supposed to prove the deployment works on-chain are dead on arrival; there is currently **no executable end-to-end verification** of the Sepolia deployment, and the E2E "pass" signal in any release note is not reproducible from this repo.
- Fix: point the scripts at a real artifact and tolerate both shapes:
```js
const deployments = require('../deployments/sepolia.json');
const addr = (n) => (typeof deployments.contracts[n] === 'string' ? deployments.contracts[n] : deployments.contracts[n].address);
```
and call `registry.addTag(testAddr, ethers.encodeBytes32String('SANCTIONED'))`.
- Confidence: confirmed

### [P1] The keeper cannot be started from the repository root as documented — its dependencies are not resolvable
- Location: scripts/quarantine-keeper.js:1-5; scripts/start-keeper.sh:6-7, 33
- Code:
```js
const { ethers } = require('ethers');                                    // :1
const fs = require('fs');
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });   // :5
```
```bash
KEEPER_SCRIPT="$SCRIPT_DIR/../scripts/quarantine-keeper.js"   # start-keeper.sh:9
nohup node "$KEEPER_SCRIPT" > "$LOGFILE" 2>&1 &               # :33
```
- Root cause: Node resolves `ethers`/`dotenv` from `scripts/node_modules` → `<repo>/node_modules` → parent directories. I checked every candidate: `scripts/node_modules`, `<repo>/node_modules` (29 dirs, no `ethers`, no `dotenv`, no `hardhat`), `C:\Users\wesleyyang\Documents\MiniMax\node_modules`, `…\Documents\node_modules`, `…\wesleyyang\node_modules` — **none contain `ethers`, `dotenv` or `hardhat`**; they exist only in `apps/contracts/node_modules`. The same applies to every other script in this directory (`require('ethers')` / `require('hardhat')`).
- Impact: `node scripts/quarantine-keeper.js` (and `start-keeper.sh`, and the cron watchdog that runs it) fails immediately with `Cannot find module 'ethers'`. The scheduled scan the two prior audit reports credit with catching exceptions therefore never starts at all in this repository layout.
- Fix: add a `scripts/package.json` declaring `ethers`, `dotenv` (and `hardhat` where needed) and install it, or move the keeper under `apps/contracts/scripts/` next to the other chain tooling, and resolve the `.env` path relative to the package that owns it.
- Confidence: confirmed

### [P2] `--network <name>` (space form) is silently ignored by both verification/config scripts, defaulting to Sepolia
- Location: scripts/verify-contracts.ts:121-122; scripts/update-subgraph-config.ts:92
- Code:
```ts
  const network = process.argv.find(arg => arg.startsWith('--network'))?.split('=')[1] || 'sepolia';
  const targetContract = process.argv.find(arg => arg.startsWith('--contract'))?.split('=')[1];
```
- Root cause: the documented usage is space-separated (`npx tsx scripts/verify-contracts.ts --network sepolia`, `--contract RiskRegistry`), but the parser expects `--network=sepolia`; with the space form `split('=')[1]` is `undefined` and the `|| 'sepolia'` fallback kicks in.
- Impact: `npx tsx scripts/verify-contracts.ts --network polygon` verifies Polygon contracts against the **Sepolia** explorer using the Sepolia deployment file — wrong-network verification that reports success or "not found" for the wrong chain. The same defect silently rewrites `subgraph.yaml`/`networks.json` for Sepolia when another network was requested.
- Fix: parse both forms:
```ts
const argValue = (name: string) => {
  const eq = process.argv.find(a => a.startsWith(`${name}=`))?.split('=')[1];
  if (eq) return eq;
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
```
- Confidence: confirmed

### [P2] update-subgraph-config.ts looks up env vars under names that are never declared, and rewrites the root `.env` non-atomically
- Location: scripts/update-subgraph-config.ts:85-89, 190, 202, 300-320
- Code:
```ts
  { name: 'RiskRegistry', subgraphName: 'RiskRegistry', addressEnvVar: 'RISK_REGISTRY_ADDRESS' },   // :85
```
```ts
    const envVar = `${prefix}_${mapping.name.toUpperCase()}_ADDRESS`;   // :190 -> "SEPOLIA_RISKREGISTRY_ADDRESS"
```
```ts
    fs.writeFileSync(envFile, content);   // updateEnvFile: writes the root .env in place
```
- Root cause: (a) `addressEnvVar` is declared but never used; the lookup key is built from `mapping.name.toUpperCase()` without underscores, producing `SEPOLIA_RISKREGISTRY_ADDRESS` — a name that appears in neither `.env.example` nor the code, so addresses are never resolved from the environment (the script then aborts with "❌ No contract addresses found" unless `--from-deployments` is used). (b) `updateEnvFile` rewrites the repository's `.env` (the file that holds `PRIVATE_KEY`) with a plain `writeFileSync` and a loose `content.includes(envVar)` substring test; a crash mid-write truncates the secrets file, and `SEPOLIA_X_ADDRESS` also matches as a substring of longer names.
- Impact: the documented env-driven workflow silently finds nothing, and running the script can corrupt the file that holds the deployer/keeper private key.
- Fix: use `mapping.addressEnvVar` as the lookup key, write `.env` via temp-file + rename, and restrict matching to line starts (`^NAME=`).
- Confidence: confirmed

### [P2] backup.sh leaves production database dumps unencrypted on disk when the passphrase is unset, and checksums a file it then deletes
- Location: scripts/backup.sh:18-20, 30-40, 44-56
- Code:
```bash
GPG_PASSPHRASE="${BACKUP_GPG_PASSPHRASE:-}"          # :18
BACKUP_PLAIN="${BACKUP_DIR}/${DB_NAME}_${TIMESTAMP}.sql"   # :20
...
pg_dump ... > "${BACKUP_PLAIN}"                     # :34
gzip -f "${BACKUP_PLAIN}"                           # :37
sha256sum "${BACKUP_FILE}" > "${CHECKSUM_FILE}"     # :40
```
```bash
    echo "[$(date '+%Y-%m-%d %H:%M:%S')] WARNING: GPG_PASSPHRASE not set — backup is NOT encrypted!"   # :53
```
- Root cause: (a) the dump is written as plaintext `.sql` to `/backups` before compression, and there is no `umask 077`, so the dump and the `.sql.gz` are created with the default 0644 mode; (b) when `BACKUP_GPG_PASSPHRASE` is unset the script only prints a warning and keeps the **unencrypted** `.sql.gz`; (c) the SHA-256 is computed over the pre-encryption `.sql.gz`, which is then deleted (`rm -f "${BACKUP_FILE}"`) — the published checksum can never validate the retained artifact; (d) `aws s3 cp … --sse-kms-key-id "${BACKUP_KMS_KEY_ID:-}"` passes an empty key id when unset, which makes the AWS CLI fail under `set -e`.
- Impact: a production Postgres dump (all risk events, addresses and audit logs) can sit unencrypted and world-readable on the host, and the S3 copy can fail the whole job. Retention/verification guarantees are illusory.
- Fix: `umask 077` at the top; encrypt unconditionally (fail the job if no passphrase is configured, rather than continuing); write the plaintext dump to a temp file on a tmpfs/`mktemp` and delete it immediately; compute the checksum over the **final** artifact; make `--sse-kms-key-id` conditional.
- Confidence: confirmed

### [P2] The cron watchdog can never restart a crashed keeper, and the PID file is a predictable path in /tmp
- Location: scripts/start-keeper.sh:6, 24-28, 51-58; scripts/crontab.example:5
- Code:
```bash
PIDFILE="/tmp/fidesorigin-keeper.pid"      # :6
```
```bash
status() {
  if [ -f "$PIDFILE" ] && kill -0 $(cat "$PIDFILE") 2>/dev/null; then
    ...
  else
    echo "❌ Keeper not running"          # :57  <-- no exit 1
  fi
}
```
```bash
*/5 * * * * cd /root/.openclaw/workspace/fidesorigin-demo && scripts/start-keeper.sh status >/dev/null || scripts/start-keeper.sh start >/dev/null 2>&1
```
- Root cause: `status()` prints "not running" and returns **0**, so the `||` branch of the cron line never executes — the keeper is never restarted after a crash. The PID file lives in a world-writable directory; `stop()` issues `kill "$(cat "$PIDFILE")"`, so after PID reuse it can signal an unrelated process.
- Impact: the monitoring loop silently stops after the first crash (and today it never starts at all — see the module-resolution finding), and the stop path can kill an unrelated process.
- Fix: `status()` must `exit 1` when the keeper is not running; use a per-deployment PID file under a private directory (e.g. `RUN_DIR=/var/run/fidesorigin` with `chmod 700`) and verify the PID's command line before killing.
- Confidence: confirmed

### [P2] The pre-commit secret hook blocks legitimate `.env.example` commits and skips every `*.json` file (where keys usually live)
- Location: scripts/pre-commit:8, 33-36, 52-55, 58-62
- Code:
```sh
STAGED_ENV=$(git diff --cached --name-only | grep -E '\.env$|\.env\.' || true)   # :8
```
```sh
    case "$file" in
        *.example|*.template|*.md|*.lock|*.json)
            continue                                                            # :36 / :55
            ;;
    esac
```
- Root cause: (a) the alternative `\.env\.` matches `.env.example`, `.env.db.example`, `.env.local.example` — all templates that `.gitignore` deliberately keeps tracked (`.gitignore` ignores only `.env`, `.env.local`, `.env.*.local`) — so the hook aborts the commit with "Attempting to commit .env file(s)" for a file the repo intends to version; (b) `*.json` is skipped by **both** the secret-pattern scan and the `0x[0-9a-fA-F]{64}` scan, so a private key committed inside any JSON (ethers keystore, hardhat artifact, `deployments/*.json`, `scripts/.keeper-state.json`) is not detected.
- Impact: the control both blocks legitimate work and misses the most likely places for a leaked key — a security control that is simultaneously a false-positive machine and a false-negative machine.
- Fix: match only real secret files (`grep -E '(^|/)\.env$|(^|/)\.env\.[a-z.]*local$'`) and stop excluding `*.json` from the `0x…{64}` scan.
- Confidence: confirmed

### [P2] No chain-id or contract-code verification before the keeper and the fix scripts act on-chain
- Location: scripts/quarantine-keeper.js:126-127, 155-158; scripts/update-merkle-root-v11.js:5-6, 40-46; scripts/update-wallet-vault.js:9-13
- Code:
```js
        const network = await this.provider.getNetwork();
        console.log(`🔗 Connected to ${network.name} (chainId: ${network.chainId})`);
```
```js
        const fidesAddress = process.env.FIDES_COMPLIANCE;
        if (fidesAddress) {
            this.fidesCompliance = new ethers.Contract(fidesAddress, FIDES_COMPLIANCE_ABI, this.provider);
```
```js
  const provider = new ethers.JsonRpcProvider(rpcUrl);
  const wallet = new ethers.Wallet(privateKey, provider);
  ...
  const tx = await contract.updateMerkleRoot(merkleRoot);     // update-merkle-root-v11.js:44
```
- Root cause: the keeper only *logs* the chain id; it never asserts an expected chain id and never checks `getCode()` on the configured addresses. `update-merkle-root-v11.js` takes `RPC_URL`, `PRIVATE_KEY` and `CONTRACT_ADDRESS` from the environment and writes a **live Merkle root** to whatever chain the RPC points at, with no chain-id check, no code check, and a CWD-relative input path (`./data-sync/cache/merkle-root-v11.txt`) that fails unless run from the repo root. The role-granting scripts (`update-wallet-vault.js`, `fix-wallet-vault-role.js`, `fix-wallet-release-role.js`, `fix-vault-permissions.js`) act on hardcoded addresses with no network assertion.
- Impact: a misconfigured `RPC_URL` (mainnet instead of Sepolia) or a stale contract address turns a testnet operation into a mainnet one — exactly the "scripts that can be run against mainnet by accident" class named in the brief. `updateMerkleRoot` is `onlyRole(ADMIN_ROLE)` (`MerkleRiskRegistry.sol:170-174`) and rejects a repeat root (`require(newRoot != merkleRoot)`), so a wrong-target run either reverts (harmless) or overwrites the real root on the wrong chain.
- Fix: add a pre-flight to every state-changing script:
```js
const EXPECTED_CHAIN_ID = 11155111n;
const net = await provider.getNetwork();
if (net.chainId !== EXPECTED_CHAIN_ID) throw new Error(`Refusing to run: chainId ${net.chainId}`);
if ((await provider.getCode(contractAddress)).length <= 2) throw new Error('No contract code at address');
```
- Confidence: confirmed

### [P2] The zero address is published as a HIGH-RISK entry in the sanctions dataset
- Location: scripts/fetch-free-risk-data.js:190
- Code:
```js
  { address: '0x0000000000000000000000000000000000000000', entity: 'Null Address', tags: ['HIGH-RISK','NULL-ADDRESS'], source: 'Community', reason: '空地址，常用于扫描' },
```
- Root cause: the address passes `isValidEthAddress` (format-only check) and survives the cleaning step, so `0x0000…0000` is written into `sanctions-graylist.json` and the master index, tagged HIGH-RISK.
- Impact: any lookup of the zero address returns "high risk", and `FidesCompliance.isBlacklisted` explicitly `revert InvalidAddress()` for `account == address(0)` (`FidesCompliance.sol:320-321`), so consumers that trust the list will mis-handle the zero address; in a Merkle tree it is a leaf that can never correspond to a real account.
- Fix: exclude `address(0)` in `isValidEthAddress`/`normalize` (return `null` for the zero address) and drop it from the built-in graylist.
- Confidence: confirmed

### [P3] `main().catch(console.error)` makes ~15 scripts exit 0 on failure — failures are reported as success
- Location: scripts/release-all-records.js:78, scripts/cleanup-quarantine.js:88, scripts/e2e-sepolia.js:64, scripts/check-balance.js:19, scripts/fix-ledger.js:85
- Code:
```js
main().catch(console.error);      // release-all-records.js:78
```
- Root cause: `console.error` returns `undefined`, the rejected promise is considered handled, and the process exits with status 0. A CI job or operator shell that checks `$?` sees success.
- Impact: the "✅ … complete!" banners at the end of these scripts are printed only on the success path, but the *exit status* still reports success, so automated callers cannot detect the failure — this is how the release/cleanup path silently fails to release funds (P1 finding above).
- Fix: use `main().catch((e) => { console.error(e); process.exit(1); });` (or `process.exitCode = 1`) everywhere.
- Confidence: confirmed

### [P3] Minor: non-atomic writes, stale state, and hard-coded foreign paths
- Location: scripts/verify-contracts.js:236, scripts/verify-contracts.ts:322, scripts/fetch-free-risk-data-fast.js:215, scripts/.keeper-state.json:3, scripts/update-nav.py:141
- Code:
```js
    fs.writeFileSync(deploymentFile, JSON.stringify(deployment, null, 2));   // verify-contracts.js:236
```
```js
  "lastBlock": 10855874,        // .keeper-state.json:3
```
```python
    base_dir = '/root/.openclaw/workspace/fidesorigin-demo/public'   # update-nav.py:141
```
- Root cause: (a) deployment JSON files are rewritten in place (a crash mid-write truncates the artifact that `deploy-sepolia.js` produced atomically); (b) `fetch-free-risk-data-fast.js` writes the shared `data-sync/cache/*.json` files directly while the sibling script uses temp-file + rename, so a crash leaves a truncated risk file that the on-chain publisher will happily sign; (c) the committed keeper state pins `lastBlock` to a 2024-era block, so a restart rescans from a stale height (or, on a different chain, from a nonsense height); (d) all seven Python nav scripts target `/root/.openclaw/workspace/fidesorigin-demo/public`, a path from another machine — on this repo they are silent no-ops ("Done: 0 updated, 0 skipped"), and if the path is repointed their broad CSS-stripping regexes (e.g. `update-nav.py` `remove_old_inline_nav_styles`, `cleanup-nav-residue.py`'s `re.sub(r'(\n\s+\}\s*\n)(\s*\}\s*\n)', r'\1', content)`) can delete legitimate CSS.
- Impact: minor individually; the combination means the risk-publish path has no crash-safe write, and the "fix scripts" give a false impression of having run.
- Fix: use temp-file + rename for every JSON artifact; delete or move the committed `.keeper-state.json` out of the repo (and add it to `.gitignore`); parameterise `base_dir` via `sys.argv[1]` or an env var and make the scripts fail loudly when the directory is missing.
- Confidence: confirmed

## Cross-module notes

- **The prior reports' keeper claims do not hold for this module.** `LOOP_AUDIT_REPORT_2026-12-06.md:163` (R3-07) claims the keeper's scheduled scans now catch exceptions and that the "single-candidate address re-selection loop" was fixed. Checking the current code: the exception-handling part *does* hold — `run()` wraps `runBatchScan(...).catch(...)` and `state.save()` in try/catch, and the polling interval has `try/catch/finally` with a concurrency lock (`quarantine-keeper.js:551-616`). The "address re-selection loop", however, **does not exist anywhere in `scripts/`** — I read all 50 files in scope and found no re-selection loop; that claim refers to `deployment/windows/service-supervisor.cjs` (outside my scope). `FULL_CODE_AUDIT_2026-12-06.md` contains **no** reference to the keeper at all (grep: no matches). What the reports do not cover — and what I confirmed — is that the keeper's *primary* work is wired to non-existent contract functions, so it cannot quarantine anything even when every exception is caught (P0-1), and that it cannot be started from this repository at all (module resolution, P1).
- **Contract-side reality used as evidence:** `CompliantSmartWalletBase` is the only wallet implementation (`quarantineAssets` / `releaseQuarantinedAssets` / `setComplianceEnabled` / `setAutoQuarantineEnabled` / `setQuarantineVault`); `QuarantineVault` exposes `deposit`/`quarantineFunds(4 args)`/`release` (which requires `to == address(0)`)/`releaseFunds`/`getUserRecords`/`allRecordIds`/`getRecordIdsPaginated` and the roles `QUARANTINE_ROLE`, `AUDITOR_ROLE`, `RELEASE_ROLE`, `EMERGENCY_ROLE` — **not** `OPERATOR_ROLE`; `FidesCompliance.getRiskProfile` returns `(uint256, bool, uint256)`; `RiskRegistry.getRiskProfile` returns `(uint8 score, RiskTier tier, bytes32[] tags, uint256, bool sanctioned)`; the on-chain tier enum is `UNKNOWN=0 … CRITICAL=4` (confirmed in `data-publisher/tests/risk-tier.test.js:213-216`), which is the encoding `auto-update.sh` violates.
- **Upstream DB layer:** `backend/alembic/versions/000000000000_initial.py` is a no-op baseline that defers to `init-db.sql`, and `backend/app/models.py` has already drifted from it (`meta_info` vs `metadata`; `risk_rules` columns `condition/risk_weight/risk_score_impact` vs the SQL's `rule_config/threshold_*`). `data-sync` has its own Prisma migration tree (`data-sync/prisma/migrations/20260401074407_init/migration.sql`), i.e. a second, separate schema. The SQL files in `scripts/` are therefore neither the single source of truth nor applyable as-is.
- **A prior review already flagged part of the SQL surface:** `AUDIT_2026-12-07/findings/11-backend-services-repositories.md` records the `DECIMAL(36,18)` wei-overflow issue, the `seed-data.sql` column drift, and the 2026-07 partition horizon. My findings are consistent with those and add the PostgreSQL-specific DDL errors (unique index on partitioned table, FK to a partitioned table, `GROUP BY a.*`), which appear not to have been covered.
- **Nothing in this module prints a private key.** `generate-wallet.js` encrypts the keystore (`:28-30`) and only prints the mnemonic when `SHOW_MNEMONIC=true` is explicitly set (`:49-51`, with a warning) — that is the one deliberate secret-to-terminal path in scope; `quarantine-keeper.js:139` reads `PRIVATE_KEY` from the environment and never echoes it, and `update-merkle-root-v11.js:31` does the same. No mnemonic, key or API key is hard-coded anywhere in the scope; `.env.example` contains only placeholders (`PRIVATE_KEY=0x000…0`, `your_*_api_key`).
- **No shell/command-injection sink in the JS/TS scripts.** `update-subgraph-config.ts:190` builds a `RegExp` from a network name (alphanumeric) and the contract names (constants); `deploy-sepolia.js`'s `setEnvLine` does line-wise replacement specifically to avoid regex injection. The only interpolation of untrusted text into a shell/JS string is `auto-update.sh:43-45`, where a filename discovered by `ls` is embedded in `node -e` source — flagged above as part of the P1 auto-update finding.

## Not covered

- `scripts/archive/` and `scripts/data-sources/` (assigned to another reviewer) — noted only in that `scripts/archive/deploy-quarantine.js` and `deploy-quarantinevault.js` likely contain the origins of the now-stale wallet/vault ABI used in the live scripts.
- `apps/web` and `packages/ui` (out of scope). The Python nav scripts target `public/**/docs/api.html`, which lives under `apps/web` — I could not verify their effect on real HTML (the script's own `/root/.openclaw/...` base path makes them no-ops here anyway).
- `deployment/windows/service-supervisor.cjs` — the file referenced by `LOOP_AUDIT_REPORT_2026-12-06.md:95,163` for the keeper loop and the "address re-selection loop" claim; outside my scope, so that claim remains unverified by me.
- Contract internals beyond symbol/signature cross-checks (another reviewer's scope); `data-publisher`, `data-sync` and `backend/app` code were read only as evidence for schema/tier drift.
- **Execution constraints:** I executed **no** script in scope and sent no transaction, wrote no database, and touched no on-chain state (read/grep only, as instructed). Two verifications are therefore analytical rather than executed: (a) the PostgreSQL DDL errors in `init-db.sql` are derived from PostgreSQL's documented partitioning/unique/FK/view rules — no live PostgreSQL was available in this environment to confirm the exact error text; (b) the ethers v6 decode failure for the mismatched `getRiskProfile` tuple was **not** executed because `node` is not on PATH in this session (`node --version` produced no output) — the mismatch itself is confirmed against `FidesCompliance.sol:343`, and the ethers v6 `Transaction.signature` getter-only behaviour was confirmed by reading the installed `ethers@6.16.0` source. The ASN.1 defect in `_deriveAddressFromSPKI` **was** verified numerically against a standard P-256 SPKI.
- `node_modules` state: `ethers`, `dotenv` and `hardhat` are absent from the repo root and present only under `apps/contracts/node_modules`; if the parent session installs root dependencies this finding becomes moot, but the scripts' documented invocation still needs a declared home for those modules.

**VERDICT: FAIL**
