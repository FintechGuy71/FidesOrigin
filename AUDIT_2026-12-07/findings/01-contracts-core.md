I have completed the audit. Here is my report.

## Files read

All 13 files in scope, read in full (line by line, in chunks to avoid output truncation):

| File | Actual lines read |
|---|---|
| `apps/contracts/contracts/ComplianceEngine.sol` | 584 (brief said 464) |
| `apps/contracts/contracts/ComplianceViews.sol` | 404 (brief said 373) |
| `apps/contracts/contracts/FidesCompliance.sol` | 1088 (brief said 922) |
| `apps/contracts/contracts/DiamondComplianceEngine.sol` | 47 |
| `apps/contracts/contracts/RiskRegistry.sol` | 713 (brief said 565) |
| `apps/contracts/contracts/RiskRegistryV2.sol` | 759 (brief said 617) |
| `apps/contracts/contracts/RiskRegistryReader.sol` | 190 |
| `apps/contracts/contracts/MerkleRiskRegistry.sol` | 336 |
| `apps/contracts/contracts/PolicyEngine.sol` | 871 (brief said 685) |
| `apps/contracts/contracts/QuarantineVault.sol` | 781 (brief said 624) |
| `apps/contracts/contracts/FidesOriginTimelock.sol` | 367 (brief said 296) |
| `apps/contracts/contracts/TestUSD.sol` | 424 (brief said 399) |
| `apps/contracts/contracts/MinimalRiskOracle.sol` | 78 (brief said 64) |

Supporting files read for verification only: `interfaces/IComplianceHistory.sol`, `IAssetCompliance.sol`, `IWalletCompliance.sol`, `IComplianceEngine.sol`, `utils/ReentrancyGuardUpgradeable.sol`, `facets/AdminFacet.sol` (360–420), `facets/ComplianceCoreFacet.sol` (160–210), `facets/AssetComplianceFacet.sol`, `examples/CompliantStableCoin.sol` (360–390), `scripts/deploy-full.js`, `scripts/deploy-v3.0.4-sepolia.js`, `test/shared/fixtures.js`, `deployments/hardhat-latest.json`, compiled ABIs under `artifacts/contracts/`, OZ v5.6.0 `TimelockController.sol` (from `artifacts/build-info`), `FULL_CODE_AUDIT_2026-12-06.md`.

## Findings

### [P0] `FidesCompliance` → engine calls always revert in the deployed system (production deploy script omits the required `OPERATOR_ROLE` grant)

- Location: `apps/contracts/contracts/FidesCompliance.sol:612`
- Code:
```solidity
        (IAssetCompliance.Decision decision, string memory reason) = complianceEngine.checkTransferWithDeadline(
            from, to, amount, token, deadline
        );
```
- Root cause: The engine authorizes by caller identity. `ComplianceEngine.sol:246-247` (and the Diamond equivalent `facets/ComplianceCoreFacet.sol:192-194`) require `msg.sender == from || hasRole(OPERATOR_ROLE, msg.sender)`. When `FidesCompliance` calls the engine, `msg.sender` is the `FidesCompliance` contract, which is neither `from` (the user's EOA) nor an `OPERATOR_ROLE` holder. The test fixture grants this role (`test/shared/fixtures.js:143-144`: *"10-1. C-01 FIX: Grant FidesCompliance the OPERATOR_ROLE on ComplianceEngine"*), but the production script does not — `scripts/deploy-full.js:236-239` grants `OPERATOR_ROLE` only to the deployer, and the recorded deployment artifact `apps/contracts/deployments/hardhat-latest.json` confirms `"ComplianceEngine.OPERATOR_ROLE": ["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266"]` (deployer only; `FidesCompliance` = `0xA51c1fc2f0D1a1b8494Ed1FE312d7C3a78Ed91C0` is absent). The same pattern exists at `FidesCompliance.sol:418` and `:506`.
- Impact: Every non-whitelisted transaction through the primary compliance entry point (`checkAndExecuteTransaction`) and the preview/evaluate paths (`previewTransaction`, `evaluateTransaction`) reverts with `UnauthorizedCaller`. The whitelisted short-circuit at `FidesCompliance.sol:606` returns before the engine call, so demos using a whitelisted address hide the failure while real users cannot transact. The project itself documents the root cause elsewhere — `examples/CompliantStableCoin.sol:367-369`: *"引擎 validateTransfer 要求 msg.sender==from 或 OPERATOR_ROLE，代币合约调用必然 Unauthorized"*.
- Fix: In `scripts/deploy-full.js` role wiring, add `await grantWithReason('ComplianceEngine(Diamond).OPERATOR_ROLE → FidesCompliance', OPERATOR_ROLE, fidesCompliance, 'ComplianceEngine.OPERATOR_ROLE');` and assert it in the Phase-5 smoke test (`if (!await engine.hasRole(OPERATOR_ROLE, fidesCompliance)) throw ...`). Structurally, prefer removing caller-identity checks from the engine's `view` paths (`validateTransfer`/`checkTransferWithDeadline`) and letting the *token* authenticate, since the engine is called by contracts on behalf of users.
- Confidence: confirmed

### [P1] `ComplianceEngine.getCheckHistoryPaginated` always reverts — public getter and `IComplianceHistory` declare different return encodings for the same selector

- Location: `apps/contracts/contracts/ComplianceViews.sol:183`
- Code:
```solidity
        if (total < 10000) {
            for (uint256 i = 0; i < page.length; i++) {
                page[i] = IComplianceHistory(engine).checkHistory(offset + i);
            }
        } else {
            uint256 oldest = totalChecks % 10000;
            for (uint256 i = 0; i < page.length; i++) {
                page[i] = IComplianceHistory(engine).checkHistory((oldest + offset + i) % 10000);
            }
        }
```
- Root cause: `ComplianceEngine.sol:36` declares `CheckRecord[] public checkHistory;`, so the auto-generated getter `checkHistory(uint256)` returns the struct **flattened** into 7 separate values, while `interfaces/IComplianceHistory.sol:37` declares `returns (CheckRecord memory)` — a **single dynamic tuple** whose ABI encoding is `[0x20][members...]`. Confirmed from the repo's own compiled artifacts: `artifacts/contracts/ComplianceEngine.sol/ComplianceEngine.json` → `NAME=checkHistory IN=uint256 OUT=address,uint256,bool,uint256,uint256,bytes32,string`, versus `artifacts/contracts/interfaces/IComplianceHistory.sol/IComplianceHistory.json` → `NAME=checkHistory(uint256) OUT=tuple`. The decoder reads word 0 (the `addr` value) as the tuple offset; for any non-zero address this is far beyond the returndata length → ABI decoding failure → revert. `checkAddressCompliance` rejects `address(0)`, so every stored record has a non-zero address.
- Impact: `ComplianceEngine.getCheckHistoryPaginated(offset, limit)` (`ComplianceEngine.sol:304-308`) reverts for every non-empty page; the history pagination API is unusable in the UUPS deployment. The same ABI mismatch affects `IComplianceHistory.quarantinedTxs(bytes32)` (interface `OUT=tuple` vs getter `OUT=address,address,uint256,address,uint256,bool,address,string`), making `ComplianceViews.getQuarantineRecord` dead-on-arrival code. The Diamond path is unaffected because `facets/AdminFacet.sol:397-403` defines an explicit `checkHistory(uint256) returns (CheckRecord memory)` — the two production paths have diverged. This contradicts the audit report's U-01 claim of preserved "返回语义".
- Fix: In `ComplianceEngine`, rename the storage array to `_checkHistory` (keeping slot order) and add explicit getters `function checkHistory(uint256 index) external view returns (CheckRecord memory)` and `function quarantinedTxs(bytes32 id) external view returns (QuarantineRecord memory)`, mirroring `AdminFacet`. Alternatively change `IComplianceHistory` to declare the flattened member lists.
- Confidence: confirmed

### [P1] The PolicyEngine rule set is never evaluated by any enforcement path — `createRule`/`activateRule`/`rulesHash` are inert

- Location: `apps/contracts/contracts/PolicyEngine.sol:651`
- Code:
```solidity
    function evaluateTransaction(
        address from, address to, uint256 amount, address issuer
    ) external view returns (
        IAssetCompliance.RiskTier tier, uint256 riskScore,
        ActionType decision, string memory reason
    ) {
        ...
        (decision, reason) = _evaluateTransfer(from, to, amount, issuer);
    }
```
- Root cause: `evaluateTransaction` is the only entry point the compliance engine calls (`ComplianceViews.sol:147-163`), and `_evaluateTransfer` (`PolicyEngine.sol:536-597`) reads only `riskRegistry`, `knownMixers`, `issuerPolicies` and `riskTierThresholds` — never `rules`/`ruleIds`. The rule evaluator `evaluatePolicy` (`PolicyEngine.sol:420-469`) is a `view` function called by **no contract in the repository** (repo-wide grep for `evaluatePolicy` matches only the definition, an audit markdown file, and a generated ABI list). `priority` and `riskTierThresholds` are likewise documented as unused (`PolicyEngine.sol:51-53`, `:82-83`).
- Impact: A `BLOCK` rule created by `RULE_MANAGER_ROLE` (or by `ADMIN_ROLE` via `grantRoleWithReason`) never blocks anything. `createPolicyVersion(rulesHash, ...)` records a hash of rules that are never evaluated, so the versioned policy history (`PolicyVersionCreated` events, `rulesHash`) attests to a configuration with no enforcement effect — a compliance control that appears active but is not.
- Fix: Inside `_evaluateTransfer` (or `evaluateTransaction`), call `evaluatePolicy(from, riskScore, tier, 0)` and map any returned `ActionType.BLOCK` to `ActionType.BLOCK` before the ALLOW return; treat `QUARANTINE/REQUIRE_KYC/REQUIRE_AML` as non-ALLOW. Then have `ComplianceViews.evaluateTransfer` surface the rule verdict instead of only the issuer-policy verdict.
- Confidence: confirmed

### [P1] Policy-engine hook fails open: any revert of `PolicyEngine.evaluateTransaction` silently disables enforcement

- Location: `apps/contracts/contracts/ComplianceViews.sol:147`
- Code:
```solidity
        if (policyHooks && address(policyEngine) != address(0)) {
            try policyEngine.evaluateTransaction(from, to, amount, token) returns (
                IAssetCompliance.RiskTier, uint256, PolicyEngine.ActionType action, string memory policyReason
            ) {
                ...
            } catch {
                // Preserve the existing fail-open behavior for an unavailable policy engine.
            }
        }
```
- Root cause: The `catch` block is unconditional and swallows *every* failure mode — decode mismatch, out-of-gas, a reverting risk registry, a mis-set `policyEngine` address, or a genuine `BLOCK` decision that the engine encoded as a revert. Control then falls through to `return (IAssetCompliance.Decision.ALLOW, "Transfer allowed", false)` at line 167.
- Impact: With `policyEngineHooksEnabled == true` (`ComplianceEngine.sol:377-380`), a single transient failure of the policy engine converts the compliance decision for **all** subsequent transactions into ALLOW until the engine recovers. The fail-open is silent — no event, no counter — so operators have no signal that enforcement is off. This is the opposite of the fail-closed direction used elsewhere in the same file (`RiskRegistryReader.sol` was hardened to fail-closed, `FidesCompliance.isBlacklisted` reverts when the registry is unset).
- Fix: Distinguish "engine reachable and returned no matching rule" from "engine failed". On failure, revert with a dedicated error (e.g. `error PolicyEngineUnavailable();`) or return `Decision.BLOCK`, so the caller can decide; do not silently continue to ALLOW.
- Confidence: confirmed

### [P1] `RiskRegistry`, `PolicyEngine` and `RiskRegistryV2` allow upgrading the UUPS proxy to a codeless address, permanently bricking it

- Location: `apps/contracts/contracts/RiskRegistry.sol:527`
- Code:
```solidity
    function proposeUpgrade(address newImplementation)
        external
        onlyRole(ADMIN_ROLE)
        validAddress(newImplementation)
        returns (bytes32 proposalId)
    {
        // D1-AUDIT1-022 fix: include msg.sender and nonce for uniqueness
        proposalId = keccak256(abi.encodePacked(newImplementation, block.timestamp, msg.sender, block.number));
```
- Root cause: The `validAddress` modifier (`RiskRegistry.sol:158-164`) only rejects `address(0)`; it does not check `code.length`. `ComplianceEngine.sol:153-154` has exactly this guard (`if (newImpl.code.length == 0) revert InvalidAddress();`, labelled *"R3-L1 防升级到 EOA/无代码地址永久锁死代理"*), but the fix was never propagated to `RiskRegistry.sol:527-534`, `PolicyEngine.sol:283-291` (`require(newImplementation != address(0), "Zero address");`) or `RiskRegistryV2.sol:211-216`. OpenZeppelin's `Address.functionDelegateCall` performs no `extcodesize` check, so `ERC1967Utils.upgradeToAndCall` succeeds against an EOA; afterwards the proxy's fallback delegatecalls an empty address, returns empty data, and every function becomes uncallable.
- Impact: A single mistyped or malicious `proposeUpgrade`/`upgradeToAndCall` permanently bricks the risk registry or policy engine (and with it the entire compliance decision path). The risk registry is the source of truth for sanctions; bricking it halts all on-chain compliance. The admin-triggered variant also removes the timelock's protective value, since the irreversible step happens in one transaction.
- Fix: Add `if (newImplementation.code.length == 0) revert InvalidAddress();` (or `NotAContract()`) to `RiskRegistry.proposeUpgrade`, `PolicyEngine.proposeUpgrade`, and `RiskRegistryV2.proposeUpgrade`, and re-validate inside `_authorizeUpgrade` (the address can be self-destructed between proposal and execution).
- Confidence: confirmed

### [P2] Unauthenticated callers can grow the unbounded quarantine list through the cooldown path

- Location: `apps/contracts/contracts/ComplianceViews.sol:285`
- Code:
```solidity
        if (cooldown) {
            createQuarantine(state, records, list, from, to, amount, token, reason);
            return (decision, reason);
        }
```
- Root cause: `ComplianceEngine.checkTransferWithDeadline` (`ComplianceEngine.sol:243-269`) is `public` and authorises `msg.sender == from`, so any EOA may call it with itself as `from`. The first call sets `lastTransfer[from]` (`ComplianceViews.sol:291`); a second call inside the cooldown window takes the `cooldown` branch above and writes a quarantine record, which `createQuarantine` pushes onto `quarantineList` (`ComplianceViews.sol:245`). `quarantineList` (`ComplianceEngine.sol:44`) is never capped — `MAX_HISTORY_SIZE` (`ComplianceEngine.sol:32`) is declared but never applied to it (verified by grep: the only writers are `ComplianceViews.sol:245` and the Diamond's `ComplianceCoreFacet.sol:252/314`).
- Impact: With a cooldown policy configured for a token, any unprivileged EOA can create arbitrarily many quarantine records at two calls each, inflating the engine's storage, polluting the operator's quarantine queue with bogus entries, and spamming `TransactionQuarantined` events. Storage growth is permanent, and `getQuarantineListPaginated` must page over attacker-controlled data. The role-gated `quarantineTransaction` entry point is bypassed entirely.
- Fix: Do not create quarantine records from the per-user cooldown path — return `Decision.HOLD` and let the token halt the transfer; keep record creation in role-gated entry points. Additionally convert `quarantineList` to a ring buffer bounded by `MAX_HISTORY_SIZE`.
- Confidence: confirmed

### [P2] Ring-buffer write index is off by one in `PolicyEngine.createPolicyVersion` and `MerkleRiskRegistry.updateMerkleRoot*` — the newest entry is evicted instead of the oldest

- Location: `apps/contracts/contracts/PolicyEngine.sol:806`
- Code:
```solidity
        } else {
            // Buffer full: overwrite oldest entry (circular)
            uint256 writeIdx = versionHistoryHead % MAX_HISTORY_VERSIONS;
            versionHistory[writeIdx] = PolicyVersion({ ... });
        }
        versionHistoryHead++;
```
- Root cause: `versionHistoryHead` is incremented on **every** call (line 816), including the fill phase, but it is only *used* in the wrap branch. After the buffer fills (49 push calls → `head = 49`, `length = 50`), the first overwrite uses `writeIdx = 49 % 50 = 49` — index 49 holds the **newest** version, while the **oldest** sits at index 0. The same off-by-one exists in `MerkleRiskRegistry.sol:155-160` and `:193-198` (`merkleRootHistory[historyIndex % MAX_HISTORY]` with `historyIndex` incremented in both branches): after 255 pushes (`historyIndex = 255`, `length = 256`) the first overwrite targets index 255, not index 0.
- Impact: In both contracts exactly one history record is permanently destroyed at the wrap boundary (PolicyEngine `v50` in the trace; MerkleRiskRegistry the 256th root) and a stale record is retained for a further full cycle, so the buffer permanently holds one version behind its intended window. The Merkle case is the worse of the two: a published root can be dropped from the on-chain root history, weakening the audit trail for root provenance. The PolicyEngine comment asserts *"correct circular buffer logic — no double-write"*, which is not what the code does.
- Fix: Increment the head pointer only when overwriting, so it counts overwrites rather than total writes. E.g. move `versionHistoryHead++` inside the `else` branch (`writeIdx = versionHistoryHead % MAX; versionHistoryHead++;`), and do the same for `merkleRootHistory`/`historyIndex`.
- Confidence: confirmed

### [P2] `FidesCompliance`'s two-step threshold setters can end with `minRiskScoreForQuarantine > maxRiskScoreForBlock`

- Location: `apps/contracts/contracts/FidesCompliance.sol:815`
- Code:
```solidity
    function proposeMinRiskScoreForQuarantine(uint256 _value) external onlyRole(ADMIN_ROLE) {
        require(_value <= 100, "Invalid value");
        require(_value < maxRiskScoreForBlock, "Must be less than maxRiskScoreForBlock");
        pendingMinRiskScoreForQuarantine = _value;
        pendingSetTime["minRiskScoreForQuarantine"] = block.timestamp;
```
- Root cause: Each `propose` validates the new value against the **current** value of the other threshold, not against its **pending** value, and the two pairs are independent. Sequence: `min=80, max=95` → `proposeMin(90)` passes (`90 < 95`) → `proposeMax(85)` passes (`85 > 80`, the *current* min) → `executeMinRiskScoreForQuarantine()` sets `min = 90` → `executeMaxRiskScoreForBlock()` sets `max = 85`. The result is `min (90) > max (85)`. `executeMinRiskScoreForQuarantine` (`:823-834`) and `executeMaxRiskScoreForBlock` (`:847-858`) perform no cross-check at execution time.
- Impact: Contradictory thresholds. `isBlacklisted` (`:328`) blocks at `score >= maxRiskScoreForBlock` (85) while `previewTransaction`/`evaluateTransaction` allow at `riskScore < minRiskScoreForQuarantine` (90) — every score in `[85, 90)` is simultaneously "blocked" and "allowed". The 48-hour timelock does not help: both proposals are individually well-formed at the time they are made.
- Fix: Enforce the invariant at execute time, e.g. in `executeMinRiskScoreForQuarantine`: `require(pendingMinRiskScoreForQuarantine < maxRiskScoreForBlock, ...)` and symmetrically in `executeMaxRiskScoreForBlock`: `require(pendingMaxRiskScoreForBlock > minRiskScoreForQuarantine, ...)`; also validate against the pending counterpart at propose time.
- Confidence: confirmed

### [P2] `TestUSD.batchTransfer` charges the full daily quota for transfers that were skipped

- Location: `apps/contracts/contracts/TestUSD.sol:329`
- Code:
```solidity
        // 5. 一次性更新日使用额度
        _updateDailyUsed(sender, totalAmount);

        // 6. 循环执行转账，每次调用合规引擎钩子
        for (uint256 i = 0; i < recipients.length; i++) {
            try complianceEngine.preTransferHook(sender, recipients[i], amounts[i]) {
                super._update(sender, recipients[i], amounts[i]);
                try complianceEngine.postTransferHook(sender, recipients[i], amounts[i], true) {} catch {}
            } catch {
                emit TransferBlocked(sender, recipients[i], amounts[i], "Compliance hook failed");
                continue;
            }
        }
```
- Root cause: The quota is debited for `totalAmount` *before* the transfer loop, but recipients whose `preTransferHook` reverts are skipped with `continue` and never refunded. `dailyUsage[account].used` therefore counts funds that were never received.
- Impact: A user's daily allowance is silently consumed by failed transfers. After enough hook rejections (e.g. a counterparty entering quarantine), `used` reaches the daily limit and the user can no longer transfer at all — a self-inflicted, unrecoverable denial of service (the only remedy is waiting for the UTC day rollover). The mismatch is invisible to the user because the skipped transfers emit `TransferBlocked` rather than a quota event.
- Fix: Debit only the amounts actually transferred — accumulate `transferredTotal` inside the loop and call `_updateDailyUsed(sender, transferredTotal)` after it (and check the limit against `transferredTotal + alreadyTransferred`).
- Confidence: confirmed

### [P2] `ComplianceEngine.postTransferHook` is unreachable in the UUPS deployment — `registeredIssuers` is never populated

- Location: `apps/contracts/contracts/ComplianceEngine.sol:463`
- Code:
```solidity
    function postTransferHook(address from, address to, uint256 amount, bool success)
        external
    {
        // [F-14 FIX R2] 独立授权登记判据（原实现用 maxTxAmount==0 判定，
        // 管理员将 maxTxAmount 调 0 即误锁代币的 hook 调用）
        if (!registeredIssuers[msg.sender]) revert UnauthorizedCaller(msg.sender);
        emit TransferRecorded(msg.sender, from, to, amount, success);
    }
```
- Root cause: `registeredIssuers[token]` is only set by `setIssuerPolicy` (`ComplianceEngine.sol:342`) or `setRegisteredIssuer` (`:351-355`). No deployment script calls either (grep across `apps/contracts/scripts` finds `setRegisteredIssuer` only in `test/R2AuditFixes.test.js`). The Diamond path (`facets/AssetComplianceFacet.sol:135`) has no such requirement, so the two engines behave differently.
- Impact: In the non-Diamond deployment, every `postTransferHook` call reverts `UnauthorizedCaller`. The caller swallows it (`examples/CompliantStableCoin.sol:249` wraps the call in `try/catch`), so `TransferRecorded` is never emitted and the transfer audit trail stays empty — precisely the defect the R3-H1/R3-M8 "event declared but never emitted" fixes were meant to close. `DEPLOYED.md:15` still lists `ComplianceEngine.sol` as the "非 Diamond 部署的等价实现", so this is a live divergence.
- Fix: Register the issuer tokens during deployment (`setRegisteredIssuer(token, true)` for every deployed token) and assert it in the smoke test; or accept `hasRole(OPERATOR_ROLE, msg.sender)` as an alternative authorization path.
- Confidence: confirmed

### [P3] `QuarantineVault.batchReleaseFunds` uses a raw `call` where `SafeERC20` is used everywhere else, so a malformed return value reverts the whole batch

- Location: `apps/contracts/contracts/QuarantineVault.sol:512`
- Code:
```solidity
            (bool ok, bytes memory retData) = record.token.call(
                abi.encodeCall(IERC20.transfer, (record.originalOwner, record.amount))
            );
            if (!ok || (retData.length > 0 && !abi.decode(retData, (bool)))) {
                emit BatchReleaseFailed(recordId, "TransferFailed");
                continue;
            }
```
- Root cause: The batch path deliberately bypasses `SafeERC20` (which the comment acknowledges) to implement per-item skip semantics, but the return-data check is not equivalent. `abi.decode(retData, (bool))` reverts (rather than evaluating false) when `retData.length` is non-zero and not a multiple of 32 — e.g. a token returning a single byte `0x01`. The revert escapes the `try`-less low-level call and aborts the entire `batchReleaseFunds` transaction.
- Impact: One malformed/non-standard token in the batch blocks the release of all other records in that batch — the opposite of the intended per-item isolation. Funds stay locked until the offending record is removed from the batch. `_releaseFunds` (`:463`) uses `safeTransfer` and does not have this failure mode, so the two release paths diverge.
- Fix: Replace the decode with a length-tolerant check, e.g. `if (!ok || (retData.length >= 32 && !abi.decode(retData, (bool))))` combined with `retData.length == 0 || retData.length >= 32` validation, or use `SafeERC20.safeTransfer` inside a `try/catch` per item.
- Confidence: confirmed

### [P3] `MinimalRiskOracle.transferOwnership` leaves `OPERATOR_ROLE` with the previous owner

- Location: `apps/contracts/contracts/MinimalRiskOracle.sol:68`
- Code:
```solidity
    function transferOwnership(address _newAdmin) external onlyRole(DEFAULT_ADMIN_ROLE) {
        require(_newAdmin != address(0), "Invalid address");
        address previousOwner = msg.sender;
        _grantRole(DEFAULT_ADMIN_ROLE, _newAdmin);
        _grantRole(ADMIN_ROLE, _newAdmin);
        _grantRole(OPERATOR_ROLE, _newAdmin);
        _revokeRole(ADMIN_ROLE, previousOwner);
        _revokeRole(DEFAULT_ADMIN_ROLE, previousOwner);
        emit OwnershipTransferred(previousOwner, _newAdmin);
    }
```
- Root cause: `OPERATOR_ROLE` is granted to the new admin but never revoked from the previous owner, unlike `ADMIN_ROLE` and `DEFAULT_ADMIN_ROLE`.
- Impact: After an ownership transfer, the former owner retains `increaseDeferredCount`/`decreaseDeferredCount` rights (`MinimalRiskOracle.sol:42-62`), so the "transferred" admin can still mutate the monitor's deferred-queue metric. The contract is marked DEPRECATED, which limits the impact, but the asymmetry is a defect in the transfer itself.
- Fix: Add `_revokeRole(OPERATOR_ROLE, previousOwner);` before granting roles to `_newAdmin` (and revoke `OPERATOR_ROLE` from every prior holder, not only `msg.sender`).
- Confidence: confirmed

### [P3] `FidesOriginTimelock.getEffectiveDelay()` reports a delay that is never enforced, and `executeEmergencyModeChange` ignores the open-role executor configuration

- Location: `apps/contracts/contracts/FidesOriginTimelock.sol:357`
- Code:
```solidity
    function getEffectiveDelay() external view returns (uint256) {
        return emergencyMode ? EMERGENCY_DELAY : MIN_DELAY;
    }
```
- Root cause: The `getMinDelay()` override was deliberately removed (`:191-199`) so that emergency mode does not shorten already-scheduled operations, and `scheduleEmergency` bypasses OZ's `_schedule` entirely (`:247-248`). `getEffectiveDelay()` therefore reports 4 hours in emergency mode while the enforced minimum delay for `schedule`/`scheduleBatch` remains 2 days. Separately, `executeEmergencyModeChange` (`:140`) uses a strict `onlyRole(EXECUTOR_ROLE)`, whereas OZ's `execute`/`executeBatch` use `onlyRoleOrOpenRole(EXECUTOR_ROLE)` — the standard way to make execution permissionless (`EXECUTOR_ROLE` granted to `address(0)`).
- Impact: Monitoring/automation that reads `getEffectiveDelay()` to compute safe operation timing is told the wrong value (it will believe operations become executable after 4 h when the contract requires 48 h). In an "open executor" deployment, emergency-mode switching can never be executed at all, because `hasRole(EXECUTOR_ROLE, address(0))` is not satisfied by the strict modifier.
- Fix: Either delete `getEffectiveDelay()` or redefine it as `getMinDelay()`; and change `executeEmergencyModeChange` to `onlyRoleOrOpenRole(EXECUTOR_ROLE)` so it matches the rest of the timelock's executor semantics.
- Confidence: confirmed

### [P3] `RiskRegistryV2` header documents a storage layout that the code does not implement

- Location: `apps/contracts/contracts/RiskRegistryV2.sol:27`
- Code:
```solidity
 * 存储兼容性说明:
 * - Slot 0-7: 与 v0.2.1 完全一致(_packedProfiles, _lastUpdateTime, _profileTags,
 *   sanctionedAddresses, _addressTags, _addressTagList, contractRegistry, entityAddresses)
 * - Slot 8+: 新增变量(totalProfiles, totalHighRisk 等)
 * - __gap: 39(未改变)
```
- Root cause: The implementation declares `uint256[50] private __gap;` (`:758`, with the comment *"P2 FIX: 统一 __gap 大小为 50"*), contradicting "39(未改变)". The "Slot 0-7 与 v0.2.1 完全一致" claim is also not reconcilable with the contract's own inheritance (`AccessControlUpgradeable` + `PausableUpgradeable` + `UUPSUpgradeable`, each contributing a storage slot plus a 49-slot gap ahead of the contract's own variables), unless v0.2.1 had identical inheritance. The contract also adds `_reentrancyStatus` (`:152`) inside the declared "Slot 8+" region.
- Impact: The migration guidance at the top of the file ("✅ 可从 v0.2.1 直接升级") is the only documented upgrade path for operators and is not verifiable from the code; following a wrong layout note risks corrupting the packed-profile data. The contract is marked DEPRECATED/non-authoritative, so the practical exposure is limited to operators who still use it.
- Fix: Recompute the layout from the compiler's storage-layout output and correct the header comment, or delete the deprecated contract and point all references to `RiskRegistry`.
- Confidence: suspicious

## Cross-module notes

1. **Two divergent production engines.** `DEPLOYED.md:14-15` lists both the Diamond (`DiamondComplianceEngine` + `facets/*`) and the UUPS `ComplianceEngine` as the "equivalent" implementation, but they are not equivalent: the Diamond's `AdminFacet.checkHistory` returns a proper struct (so pagination works) while the UUPS path's public array getter breaks `IComplianceHistory`; the Diamond's `postTransferHook` has no `registeredIssuers` requirement while the UUPS one does; and the Diamond's `ComplianceCoreFacet` re-implements the risk/policy logic that the UUPS path delegates to `ComplianceViews`. Any fix applied to one path should be applied to the other — this is where the audit's U-01 "preserved return semantics" claim breaks down.
2. **The engine's caller-identity model conflicts with contract callers.** The engine treats `msg.sender == from` as proof of authority, which only holds for EOAs calling on their own behalf. Every contract that integrates it (FidesCompliance, CompliantStableCoin, CompliantSmartWallet) hits this. The project applied a *fail-open* workaround in `examples/CompliantStableCoin.sol:374-377` (`catch { return (true, ALLOW, "engine check skipped (unauthorized or unavailable)"); }`) and a *revert* in `FidesCompliance`. The former silently disables the engine's verdict in production; the latter bricks the flow. A single consistent policy (grant the role, or remove the check from view paths) is needed.
3. **The test fixture is more permissive than production.** `test/shared/fixtures.js:119-123` and `:143-144` grant the stable coin and `FidesCompliance` `OPERATOR_ROLE` on the engine; `scripts/deploy-full.js` grants neither. Any regression test that passes locally will not reproduce the deployed behaviour — the gap should be closed by making the deploy script the source of truth for the role matrix and asserting it in the smoke test (`apps/contracts/scripts/deploy-full.js:270-274`).
4. **Merkle root provenance.** `data-sync/src/chainSyncer.js:462-464` and `data-sync/scripts/daily-sync.js:864-867` both call `updateMerkleRootFromOracle(bytes32)`, which exists (`MerkleRiskRegistry.sol:177`) and matches the ABI. However the 1-hour `MIN_ORACLE_UPDATE_INTERVAL` (`:184-187`) means a faster sync cadence would revert, and the ring-buffer bug above can drop a published root from `merkleRootHistory`. `RiskRegistryReader` (`RiskRegistryReader.sol:124-128`) returns a hard-coded `0` for `totalProfiles()` and relies on `_packedProfiles` semantics that only match `RiskRegistryV2`, not the current `RiskRegistry` — it should not be used against the live registry.
5. **Verified as genuinely fixed** (no findings): `FidesOriginTimelock` emergency-mode teardown (audit H-09) is real — under OZ v5.6.0 `getOperationState` dispatches through the overridden `getTimestamp`, so `isOperationPending` is true for emergency ops and `executeEmergencyModeChange` does cancel them and clear `_emergencyTimestamps`; `QuarantineVault` zero-amount/zero-address rejection (audit L-01) is present at `:373-375`; `ComplianceViews.recordAddressCheck` returns `"Low risk"` as the audit claims; `ComplianceEngine`'s assembly slot aliases (`_executionState` → `blockedTransactions.slot`, `_checkCounter` → `totalChecks.slot`) correctly match `ExecutionState`/`CheckCounter` in `interfaces/IComplianceHistory.sol:25-33` and the variable declaration order, so the U-01 storage-slot split is sound; the Merkle leaf format is now consistent across `MerkleRiskRegistry._leaf`, `ComplianceViews.verifyMerkleRisk` and the facet.

## Not covered

- `apps/web` and `packages/ui` (excluded by the brief).
- `apps/contracts/contracts/facets/*`, `examples/*`, `layer1/*`, `layer2/*`, `layer3/*`, `libraries/*`, `test/*` — read only where cited as corroborating evidence (AdminFacet 355-420, ComplianceCoreFacet 160-210, AssetComplianceFacet, CompliantStableCoin 360-390); not audited line by line.
- `RiskOracle.sol`, `RiskOracleConsensus.sol`, `RiskOracleLite.sol`, `RiskOracleQueue.sol`, `RiskOracleResponse.sol`, `RiskOracleStorage.sol`, `FidesBridgeReceiver.sol` — outside the assigned scope.
- `interfaces/*` other than the four read for verification; `utils/ReentrancyGuardUpgradeable.sol` read in full for layout purposes only.
- Off-chain services (`backend/`, `apps/api/`, `data-sync/`, `data-publisher/`, `forta-agents/`), CI/CD, and Kubernetes manifests.
- No compilation, test suite, build, or on-chain query was executed (the parent session runs those); all conclusions are from source reading plus the repository's own committed compiled ABIs and deployment records. Two findings rest on runtime behaviour I could not execute locally: the ABI decode failure (P1, verified against the committed compiler output for both sides) and the production role wiring (P0, verified against `scripts/deploy-full.js` and the recorded `deployments/hardhat-latest.json`).
- I could not verify the storage layouts of the *currently deployed* on-chain implementations against these sources (no RPC access, no on-chain state), so the UUPS upgrade-safety of `ComplianceEngine`, `PolicyEngine`, `RiskRegistry` and `FidesCompliance` relative to their live proxies remains unverified.

**VERDICT: FAIL** — one P0 launch blocker (production deploy omits a role the compliance flow requires) and four P1 defects (guaranteed-reverting pagination API, inert policy-rule enforcement, fail-open policy hook, brickable UUPS proxies in three contracts) are confirmed in the current code.