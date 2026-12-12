I have enough evidence. Writing the final report.

## Files read

**In scope — read in full, line by line (29 files):**

| Path | Lines |
|---|---|
| `apps/contracts/contracts/RiskOracle.sol` | 395 |
| `apps/contracts/contracts/RiskOracleConsensus.sol` | 315 |
| `apps/contracts/contracts/RiskOracleLite.sol` | 404 |
| `apps/contracts/contracts/RiskOracleQueue.sol` | 21 |
| `apps/contracts/contracts/RiskOracleResponse.sol` | 243 |
| `apps/contracts/contracts/RiskOracleStorage.sol` | 351 |
| `apps/contracts/contracts/FidesBridgeReceiver.sol` | 315 |
| `apps/contracts/contracts/layer1/GuardedComplianceEngine.sol` | 244 |
| `apps/contracts/contracts/layer1/PreTransactionGuard.sol` | 66 |
| `apps/contracts/contracts/layer3/PolicyEngineV2.sol` | 71 |
| `apps/contracts/contracts/layer3/RiskRegistryV3.sol` | 74 |
| `apps/contracts/contracts/facets/AdminFacet.sol` | 421 |
| `apps/contracts/contracts/facets/AssetComplianceFacet.sol` | 192 |
| `apps/contracts/contracts/facets/BaseFacet.sol` | 125 |
| `apps/contracts/contracts/facets/ComplianceCoreFacet.sol` | 378 |
| `apps/contracts/contracts/facets/DiamondCutFacet.sol` | 99 |
| `apps/contracts/contracts/facets/DiamondLoupeFacet.sol` | 162 |
| `apps/contracts/contracts/facets/MerkleRiskRegistryFacet.sol` | 262 |
| `apps/contracts/contracts/facets/WalletComplianceFacet.sol` | 209 |
| `apps/contracts/contracts/libraries/LibComplianceStorage.sol` | 73 |
| `apps/contracts/contracts/libraries/LibDiamond.sol` | 243 |
| `apps/contracts/contracts/utils/ReentrancyGuardUpgradeable.sol` | 50 |
| `apps/contracts/contracts/interfaces/` — `IAssetCompliance`, `IComplianceEngine`, `IComplianceErrors`, `IComplianceHistory`, `IDiamond`, `IDiamondCut`, `IDiamondLoupe`, `IFidesCompliance`, `IPreTransactionGuard`, `IWalletCompliance` | 10 files |

**Supporting reads (outside scope, used to verify ABI/dependency claims):** `node_modules/@chainlink/contracts/.../FunctionsClient.sol` (v1.5.0), `.../libraries/FunctionsRequest.sol`, `node_modules/@openzeppelin/contracts/utils/cryptography/MerkleProof.sol` (v5.6.1), `contracts/RiskRegistry.sol` (`getProfile`/`updateRiskProfile`/`updateRiskProfileWithConfidence`), `contracts/MerkleRiskRegistry.sol` (`updateMerkleRoot`), `scripts/deploy-riskoracle-sepolia.js`, `scripts/deploy-riskoracle-lite-sepolia.js`, `scripts/deploy-diamond-sepolia.js`, `scripts/lib/chainlink-config.cjs`, plus both audit reports.

## Findings

### [P1] Production `RiskOracle` still discards Chainlink RISK_SCORING / TRANSACTION_CHECK results — audit R-01 "fix" was applied only to the deprecated Lite contract
- Location: `apps/contracts/contracts/RiskOracle.sol:327`
- Code:
```solidity
        if ((decoded.kind == 1 || decoded.kind == 3) && fulfillmentHistory.length < MAX_FULFILLMENT_HISTORY) {
            fulfillmentHistory.push(FulfillmentRecord({
                requestId: bytes32(0),
                targetAddress: address(0),
                riskScore: decoded.score,
                tier: 0,
                isSanctioned: decoded.sanctioned,
                fulfilledAt: block.timestamp
            }));
        }
```
- Root cause: the Chainlink branch of `_processRiskResponse` only appends a history row with `requestId = 0` and `targetAddress = 0`; it never calls `riskRegistry.updateRiskProfile*` and never enqueues an update. `requestRiskUpdate` (`RiskOracle.sol:230`) carries no target address, so a decoded score has nowhere to go. The authoritative contract therefore has exactly the defect the audit filed as **R-01** against `RiskOracleLite.sol:279`; the accepted "fix" there was to mark Lite `DEPRECATED` and reject non-`SANCTIONS_SYNC` requests (`RiskOracleLite.sol:219`), leaving the same gap in the contract that is actually the production one.
- Impact: the DON pipeline can never update an on-chain risk profile for a scored address; the only write path from Chainlink is the sanctions queue. The `fulfillmentHistory` array is also unusable for reconciliation (every row claims requestId/target = 0). The audit's R-01 status ("遗留限制：不用于新部署") does not hold for `RiskOracle`.
- Fix: extend `RequestInfo`/`requestRiskUpdate` with a target address, echo it to the DON via `req.addArgs(...)`, and on fulfillment write `riskRegistry.updateRiskProfileWithConfidence(target, score, tier, tags, sanctioned, confidence)` (or enqueue a `PendingRiskUpdate` for it). At minimum, persist the real `requestId` and target into `FulfillmentRecord`.
- Confidence: confirmed

### [P1] The shipped Chainlink sanctions pipeline is inert: no request args are ever attached, and the default source's return encoding is rejected by the decoder
- Location: `apps/contracts/contracts/RiskOracle.sol:246`; `apps/contracts/contracts/RiskOracleResponse.sol:179` and `:226`
- Code:
```solidity
        req.initializeRequestForInlineJavaScript(jsSource);

        if (encryptedSecretsRef.length > 0) {
            req.addSecretsReference(encryptedSecretsRef);
        }
```
```solidity
            return "const apiResponse = await Functions.makeHttpRequest({url: args[0]});"
                   "if (apiResponse.error) return Functions.encodeString('error');"
                   "return Functions.encodeString(JSON.stringify(apiResponse.data));";
```
```solidity
        if (offset != 0x20 || length > 10000 || data.length < 64 + length * 32) {
            return (false, new address[](0));
        }
```
- Root cause: two independent breaks. (1) `req.addArgs(...)` is never called anywhere in `apps/contracts/contracts` (grep over the whole tree returns only `addSecretsReference`), so the DON's `args` array is empty and the default source's `args[0]` is `undefined` — `makeHttpRequest({url: undefined})` fails and the source returns `Functions.encodeString('error')`. (2) The default source returns `Functions.encodeString(JSON.stringify(...))`, whose ABI encoding is `(offset=0x20, byteLength, bytes...)`; the decoder reads `length` as an **element count** and requires `data.length >= 64 + length*32`, so a JSON string always fails the bounds check and returns `false`. The decoder only accepts a raw `abi.encode(address[])`, which the DON's `encodeString/encodeUint256/encodeBytes/encodeAddress` helpers cannot emit.
- Impact: `RiskOracleResponse.process` never reaches `kind == 2`, so `RiskOracle._processRiskResponse` never enqueues a single sanctions address. Combined with the previous finding, **no Chainlink Functions response can ever change any on-chain risk state** — the headline feature of the oracle is dead in the current code, while all 468-test claims of "response decode / boundary" coverage exercise the library directly rather than the end-to-end path.
- Fix: attach the request arguments (`req.addArgs([...])`, e.g. the sanctions API URL and the target address), make the default source return an encoding the decoder actually accepts (or change the decoder to parse the JSON/string payload it is given), and add an end-to-end test that feeds a realistic DON response through `fulfillRequest` and asserts that the queue receives an entry.
- Confidence: confirmed

### [P1] Oracle staking can be withdrawn instantly, so the governance slash introduced by audit fix "L-13" is unenforceable
- Location: `apps/contracts/contracts/RiskOracleConsensus.sol:157`
- Code:
```solidity
    function unstake(uint256 amount) external nonReentrant {
        require(oracleStakes[msg.sender] >= amount, "Insufficient stake balance");
        oracleStakes[msg.sender] -= amount;
        (bool success, ) = payable(msg.sender).call{value: amount}("");
        require(success, "ETH transfer failed");
        emit OracleUnstaked(msg.sender, amount);
    }
```
- Root cause: `MIN_STAKE_DURATION` (`:40`) is checked only at vote time (`:220`); `unstake` has no lock, no minimum remaining stake, and no check for outstanding votes. `_slashOracleStake` (`:178`) slashes only the *current* balance: `uint256 slashAmount = amount > stakeBalance ? stakeBalance : amount; if (slashAmount == 0) revert InvalidAddress();`.
- Impact: an oracle that submitted malicious votes can unstake its whole balance before governance slashes it; the slash then computes `slashAmount == 0` and reverts. The economic deterrent and the audit's stated goal ("设置金库后治理可罚没作恶节点质押") are void. The stake is also not held across the consensus window, so "staked ≥ 1 ETH" is not true at the moment the risk profile is written.
- Fix: enforce a withdrawal lock (e.g. `require(block.timestamp >= stakeTime[msg.sender] + MIN_STAKE_DURATION)` and/or a cooldown measured from the oracle's last vote), and make `_slashOracleStake` record a debt (negative balance) instead of reverting when the balance is 0, so a pre-emptive unstake cannot erase the penalty.
- Confidence: confirmed

### [P1] `ComplianceCoreFacet` check APIs mutate state, so pre-flight checks double-spend the daily limit and can self-quarantine the sender
- Location: `apps/contracts/contracts/facets/ComplianceCoreFacet.sol:268`
- Code:
```solidity
        if (policy.dailyLimit > 0) {
            s.dailySpent[from][block.timestamp / 1 days] += amount;
        }
        s.lastTransferTime[from] = block.timestamp;

        return (IAssetCompliance.Decision.ALLOW, "Transfer allowed");
```
- Root cause: `checkTransfer` (`:161`) and `checkTransferWithDeadline` (`:180`) are assessment entry points, but they perform the settlement accounting of an actual transfer (daily-limit consumption and cooldown clock refresh) and can create a quarantine record (`:230-265`). Every call — including a pure UI pre-check — consumes allowance, and `checkTransferWithDeadline` is `nonReentrant` but not idempotent.
- Impact: one real transfer performed after one pre-check consumes the daily limit twice, so legitimate transfers are rejected with "Daily limit exceeded"; a second check inside the cooldown window returns `HOLD` and writes a quarantine record, silently freezing the user's transfer path. The `IComplianceEngine.checkTransactionCompliance` surface (`:347`) inherits this and additionally reports `isCompliant = d != Decision.BLOCK` (`:361`), i.e. **HOLD is returned as compliant** — the exact "HOLD treated as success" class the audit closed on the SDK side (H-15) but left open on-chain.
- Fix: separate assessment from commit — a read-only `assessTransfer` and a state-changing `commitTransfer` invoked by the settlement path; make `dailySpent`/`lastTransferTime` update only in `commit`; and change `isCompliant` to `d == Decision.ALLOW || d == Decision.FLAG`.
- Confidence: confirmed

### [P1] `GuardedComplianceEngine.isSanctioned()` reports sanctioned addresses as not sanctioned
- Location: `apps/contracts/contracts/layer1/GuardedComplianceEngine.sol:222`
- Code:
```solidity
    function isSanctioned(address account) external view override returns (bool) {
        IPreTransactionGuard.RiskAssessment memory r = guard.assessAddress(account);
        return r.riskScore >= 100;
    }
```
- Root cause: `IPreTransactionGuard.RiskAssessment` (`interfaces/IPreTransactionGuard.sol:7`) carries no `sanctioned` flag. `PreTransactionGuard.assessAddress` (`layer1/PreTransactionGuard.sol:30-36`) returns score **100** only for the locally cached sanctioned path, while a registry-sanctioned address returns its real score (e.g. 85) with action `BLOCK`. The engine therefore reconstructs "sanctioned" from the score, which is not equivalent.
- Impact: an address sanctioned in the RiskRegistry with a score below 100 is reported as `isSanctioned == false` through the `IAssetCompliance` surface. Wallets and integrators that gate transfers on `isSanctioned()` allow a sanctioned counterparty, while the same address is blocked by the `BLOCK` action path — two contradictory answers from the same product.
- Fix: add `bool sanctioned` to `IPreTransactionGuard.RiskAssessment`, populate it from `riskRegistry.getProfile(...).sanctioned` in `PreTransactionGuard.assessAddress`, and have `isSanctioned`/`getAddressRisk` return that flag instead of `riskScore >= 100`.
- Confidence: confirmed

### [P2] `RequestLedger` is aliased onto storage whose field order does not match the struct, corrupting `lastRequestId`
- Location: `apps/contracts/contracts/RiskOracleStorage.sol:49` and `:66`
- Code:
```solidity
    bytes32[] public allRequestIds;
    bytes32 public lastRequestId;
    uint256 internal allRequestIdsHead;
    uint256 public requestCount;
    uint256 public deferredCount;
    ...
    function _requestLedger() internal view returns (RequestLedger storage ledger) {
        assembly { ledger.slot := allRequestIds.slot }
    }
```
with `struct RequestLedger { bytes32[] ids; uint256 head; bytes32 last; uint256 count; uint256 deferred; }`
- Root cause: the struct is aliased onto the flat storage starting at `allRequestIds`, but `head` lands on `lastRequestId`'s slot and `last` lands on `allRequestIdsHead`'s slot (only `ids`, `count`, `deferred` line up).
- Impact: `RiskOracleResponse.recordRequest` writes `ledger.last = id` into the `allRequestIdsHead` slot and `ledger.head++` into the `lastRequestId` slot (`:23-27`). Once 10,000 requests exist (the ring-buffer threshold), the public `lastRequestId()` getter stops returning the last request id and returns an incrementing counter (1, 2, 3 …), and `allRequestIdsHead` holds a truncated request id. Off-chain indexers/subgraphs reading `lastRequestId` get wrong data. The same refactor correctly fixed the analogous queue alias (`RiskOracleQueue.sol:10` → `queueHead.slot`, verified correct) but left the ledger alias broken.
- Fix: reorder the struct to `ids, bytes32 last, uint256 head, uint256 count, uint256 deferred`, or give the ledger its own dedicated storage struct instead of aliasing existing variables.
- Confidence: confirmed

### [P2] Stale oracle votes survive `resetConfirmations` and make `responseConfirmations` underflow, permanently blocking that oracle's votes
- Location: `apps/contracts/contracts/RiskOracleConsensus.sol:237`
- Code:
```solidity
        bytes32 prevHash = oracleResponses[account][msg.sender];
        if (prevHash != bytes32(0)) {
            // 撤销旧票计数
            responseConfirmations[account][prevHash]--;
            emit OracleResponseRevoked(msg.sender, account, prevHash);
        }
```
- Root cause: `_removeAuthorizedOracle` (`:96`) drops the oracle from `oracleList` but leaves `oracleResponses[account][oracle]` intact; `_resetConfirmations` (`:299`) only clears entries for oracles still in `oracleList`, yet it deletes the **shared** `responseConfirmations[account][h]` counter:
```solidity
        for (uint256 i = 0; i < oracleList.length; i++) {
            address o = oracleList[i];
            bytes32 h = oracleResponses[account][o];
            if (h != bytes32(0)) {
                delete responseConfirmations[account][h];
            }
            delete oracleResponses[account][o];
        }
```
- Impact: after A and B vote the same hash H, removing B and calling `resetConfirmations` clears the counter for H while B's stale `oracleResponses[account][B] = H` survives. When B is re-authorized and votes a different value, `responseConfirmations[account][H]--` underflows → Panic 0x11 → B can never vote for that address again until an admin performs another reset (which itself requires B to be back in `oracleList`). This directly weakens the C-02 fix, whose `responseConfirmations` counter is now only used for this decrement.
- Fix: delete `oracleResponses[account][oracle]` (and its counter contribution) for every account when an oracle is removed, and/or guard the decrement (`if (responseConfirmations[account][prevHash] > 0)`).
- Confidence: confirmed

### [P2] Queue items are consumed even when the registry write fails — sanctions updates are silently lost
- Location: `apps/contracts/contracts/RiskOracleResponse.sol:69`
- Code:
```solidity
            } catch Error(string memory reason) {
                emit BatchQueueItemSkipped(i, update.account, reason);
            } catch {
                emit BatchQueueItemSkipped(i, update.account, "unknown revert");
            }
            state.head++;
            state.count--;
```
- Root cause: `head`/`count` advance unconditionally. `RiskRegistry.updateRiskProfile` is `onlyRole(ORACLE_ROLE) ... whenNotPaused nonReentrant` (`RiskRegistry.sol:227`), and the registry rejects a zero address and an out-of-range score/tier.
- Impact: any transient failure — registry paused, ORACLE_ROLE not yet granted to the oracle, invalid tier/score — makes the pending risk update disappear permanently: the queue only moves forward, and there is no retry or dead-letter path. The same unconditional advance exists in `RiskOracleLite.sol:363-370`.
- Fix: advance the cursor only for items that were written successfully; keep failures in the queue (or move them to a bounded "failed" list) for operator retry.
- Confidence: confirmed

### [P2] `requestRiskUpdate` ignores the admin-configured `subscriptionId`/`gasLimit` and lets an operator choose the DON subscription and source code
- Location: `apps/contracts/contracts/RiskOracle.sol:252`
- Code:
```solidity
        bytes32 assignedReqId = _sendRequest(
            req.encodeCBOR(),
            subscription,
            gasLimitForRequest,
            donId
        );
```
- Root cause: the stored `subscriptionId` (settable via `setSubscriptionId`, `RiskOracle.sol:126`, with a `SubscriptionIdUpdated` event) and the stored `gasLimit` (`setGasLimit`) are never used; the caller-supplied values are forwarded to the Chainlink router. In addition, the JS source is taken from the caller's `source` argument (`RiskOracle.sol:242`), so `functionsSources` / `setFunctionsSource` (admin-controlled) is bypassable by any `OPERATOR_ROLE` holder.
- Impact: (1) the governance-approved subscription is not the one actually used at runtime — the deploy script's `CHAINLINK_SUBSCRIPTION_ID` validation (`scripts/lib/chainlink-config.cjs`) is bypassed, so an operator can redirect requests to a different subscription/DON; (2) an operator can inject arbitrary JavaScript that the DON executes, including arbitrary outbound HTTP from the DON network and arbitrary fabricated results that the contract then turns into registry writes; (3) `setSubscriptionId`/`setGasLimit`/`setFunctionsSource` are dead configuration.
- Fix: use the stored `subscriptionId`/`gasLimit`/`functionsSources` in `_sendRequest` (reject or ignore caller-supplied overrides), and restrict the inline-source override to `ADMIN_ROLE`.
- Confidence: confirmed

### [P2] `syncOwnerRoles` leaves `OPERATOR_ROLE` and `ORACLE_ROLE` with the previous owner after an ownership handover
- Location: `apps/contracts/contracts/RiskOracle.sol:74`
- Code:
```solidity
            if (previousOwner != address(0) && hasRole(DEFAULT_ADMIN_ROLE, previousOwner)) {
                _revokeRole(DEFAULT_ADMIN_ROLE, previousOwner);
            }
            if (previousOwner != address(0) && hasRole(ADMIN_ROLE, previousOwner)) {
                _revokeRole(ADMIN_ROLE, previousOwner);
            }
```
- Root cause: the constructor grants four roles (`:50-53`: `DEFAULT_ADMIN_ROLE`, `ADMIN_ROLE`, `OPERATOR_ROLE`, `ORACLE_ROLE`) but the handover helper revokes only two.
- Impact: the demoted owner retains `OPERATOR_ROLE` → `processPendingQueue` (writes risk profiles into the registry), `requestRiskUpdate` (spends the Chainlink subscription) and `processDeferredRequests`; plus `ORACLE_ROLE`. Privilege survives the ownership transfer.
- Fix: revoke every role granted at construction from `previousOwner` (keep the role list in one place and iterate it).
- Confidence: confirmed

### [P2] Bridge relayer quorum is keyed by a caller-supplied `timestamp`, so one logical message can be split across approval buckets
- Location: `apps/contracts/contracts/FidesBridgeReceiver.sol:158`
- Code:
```solidity
        bytes32 updateHash = keccak256(abi.encodePacked(
            sourceChainId, sender, newRoot, timestamp, nonce
        ));
        ...
        if (approvalCount[updateHash] < REQUIRED_RELAYER_CONFIRMATIONS) {
            return;
        }
```
- Root cause: the identity of "the same cross-chain message" includes `timestamp`, which every relayer supplies independently, and `newRoot` (the payload being attested). Nothing enforces that the relayers agree on the payload before their approvals are pooled.
- Impact: two relayers that observed the same source-chain event but recorded a different timestamp (or a different root) land in different `updateHash` buckets, each of which then needs 3 approvals — the advertised 3-of-N consensus stalls. Conversely, two buckets with the same `nonce` compete: the first to reach 3 advances `syncNonce`, and the other becomes permanently stranded (its nonce is now stale) while its `approvalCount` entry leaks.
- Fix: key the approval bucket by the message identity only (`keccak256(abi.encode(sourceChainId, sender, nonce))`), store the payload (root/timestamp) in the bucket, and require the payload to match before executing.
- Confidence: confirmed

### [P2] Bridge staleness check compares the source-chain timestamp against the local clock
- Location: `apps/contracts/contracts/FidesBridgeReceiver.sol:144` and `:191`
- Code:
```solidity
        uint256 SYNC_TOLERANCE = 5 minutes;
        if (timestamp + SYNC_TOLERANCE < lastSyncTime) {
            revert StaleUpdate(timestamp, lastSyncTime);
        }
```
```solidity
        syncNonce = nonce;
        lastSyncTime = block.timestamp;
```
- Root cause: `lastSyncTime` stores the **local** execution time of the previous sync but is compared against the **source-chain** timestamp of the next message. The two clocks are not the same quantity.
- Impact: if the end-to-end relay latency (source event → local execution) exceeds the hard-coded 5-minute tolerance, `lastSyncTime` (local, later) permanently exceeds `timestamp + 5min` for every subsequent message and the bridge stops syncing with `StaleUpdate` — a liveness cliff triggered by ordinary relayer congestion. The in-code L-09 NOTE mentions clock drift but not this failure mode.
- Fix: store the accepted source timestamp separately (`lastSourceTimestamp`) and compare like-for-like, with a configurable tolerance and an explicit clock-skew allowance.
- Confidence: confirmed

### [P2] `DiamondCutFacet` keeps its timelock proposals in diamond slot 0, which is also `AdminFacet.pendingWithdrawalTo`
- Location: `apps/contracts/contracts/facets/DiamondCutFacet.sol:27` and `apps/contracts/contracts/facets/AdminFacet.sol:264`
- Code:
```solidity
    mapping(bytes32 => Proposal) public diamondCutProposals;
```
```solidity
    address public pendingWithdrawalTo;
    uint256 public pendingWithdrawalAmount;
    uint256 public pendingWithdrawalExecuteAfter;
```
- Root cause: in a diamond every facet's regular state variables start at slot 0 of the diamond's storage. `DiamondCutFacet` and `AdminFacet` are the only two facets that do not use a dedicated keccak-based storage position (`BaseFacet.sol:16`, `LibComplianceStorage.sol:55`, `MerkleRiskRegistryFacet.sol:30` all do), so both land on slot 0 / 1 / 2 of the same diamond.
- Impact: currently benign only because a mapping's base slot is never written (the proposal values live at `keccak256(key, slot0)`), but the two features share slots by accident, not by design. Any future change — a non-mapping variable in `DiamondCutFacet`, a new facet with regular state, or a library converted from mapping to struct — silently corrupts either the 48h diamond-cut timelock or the 48h ETH-withdrawal timelock.
- Fix: move `diamondCutProposals` into a dedicated keccak-positioned storage struct and give `AdminFacet`'s withdrawal fields their own reserved struct/position, exactly as `BaseFacet` does.
- Confidence: confirmed (aliasing exists; corruption is latent)

### [P2] `PolicyEngineV2.recordTx` is unauthenticated and unbounded; rules can never be changed, disabled, or prioritised
- Location: `apps/contracts/contracts/layer3/PolicyEngineV2.sol:65`
- Code:
```solidity
    function addRule(bytes32 id, uint256 minScore, uint256 maxScore, ActionType action) 
        external onlyRole(RULE_MANAGER_ROLE) 
    {
        require(!temporalRules[id].active, "Rule exists");
        require(minScore <= maxScore && maxScore <= 100, "Invalid score range");
        temporalRules[id] = TemporalRule(minScore, maxScore, action, true, 0, 0, 0, 0);
        ruleIds.push(id);
    }
    ...
    function recordTx(address addr) external {
        txTimestamps[addr].push(block.timestamp);
    }
```
- Root cause: `recordTx` has no access control and no cap; `addRule` refuses to overwrite an existing id and there is no deactivate/remove function, so `startTime`/`endTime` stay `0` (every rule is permanently active) and `maxTxPerHour`/`maxVolumePerDay` are never read by `evaluate`; `evaluate` returns on the first match in `ruleIds` insertion order.
- Impact: (1) anyone can permanently grow `txTimestamps` for arbitrary addresses — unbounded storage bloat with no removal path; (2) a stricter rule can never take effect because an earlier matching `ALLOW` rule always wins, so risk policy silently fails open; (3) the declared temporal and volume limits are dead fields. The score-range validation claimed by audit L-02 is present, but the rest of the rule lifecycle is missing.
- Fix: restrict `recordTx` to an operator role with a bounded retention window, add rule deactivation/removal, and evaluate by explicit priority instead of insertion order.
- Confidence: confirmed

### [P2] `AssetComplianceFacet.getDailySpent` ignores its `asset` argument and the requested day
- Location: `apps/contracts/contracts/facets/AssetComplianceFacet.sol:183`
- Code:
```solidity
    function getDailySpent(
        address account,
        address
    ) external view returns (uint256) {
        return LibComplianceStorage
            .diamondStorage()
            .dailySpent[account][block.timestamp / 1 days];
    }
```
- Root cause: the storage is `mapping(address => mapping(uint256 => uint256))` keyed by (account, dayKey) (`LibComplianceStorage.sol:52`), but the interface declares the second parameter as `address asset` (`interfaces/IAssetCompliance.sol:85`). The implementation discards it and always returns the account-wide total for **today**.
- Impact: an integrator calling `getDailySpent(account, asset)` receives the sum over all assets for the current day — not the asset's spend, and not any requested historical day. Two different assets return the same value, and historical days are unreachable through the API.
- Fix: either key the storage by (account, asset, dayKey), or change the interface to `getDailySpent(address account, uint256 dayKey)` and document the value as account-wide.
- Confidence: confirmed

### [P2] `WalletComplianceFacet.getWalletPolicy` returns a hard-coded empty policy instead of the wallet's real limits
- Location: `apps/contracts/contracts/facets/WalletComplianceFacet.sol:168`
- Code:
```solidity
    function getWalletPolicy(
        address
    ) external pure returns (WalletPolicy memory) {
        return
            WalletPolicy(
                0,
                0,
                0,
                0,
                false,
                false,
                false,
                new address[](0),
                new address[](0),
                new bytes32[](0)
            );
    }
```
- Root cause: the function is `pure`, ignores its argument and reads no storage; the diamond has no wallet-policy storage at all.
- Impact: a wallet asking for its policy is told "no limits, no whitelist, no blocked contracts" rather than being told that no policy is configured. Per-wallet limits are silently unenforced and any UI that renders the policy shows a permissive policy.
- Fix: store wallet policies in `LibComplianceStorage` and read them here, or revert explicitly when no policy exists for the address.
- Confidence: confirmed

### [P2] `GuardedComplianceEngine` fails open when the guard or fallback engine is unset
- Location: `apps/contracts/contracts/layer1/GuardedComplianceEngine.sol:66`
- Code:
```solidity
        if (!guardEnabled || address(guard) == address(0)) {
            return (Decision.ALLOW, "Guard disabled");
        }
```
with
```solidity
    constructor(address _guard, address _fallback) {
        admin = msg.sender;
        guard = IPreTransactionGuard(_guard);
        fallbackEngine = _fallback;
        guardEnabled = true;
    }
```
- Root cause: neither the constructor nor `setGuard` (`:174`) rejects the zero address, and the "no guard" branch returns `ALLOW`. `getAddressRisk`/`isSanctioned`/`getRiskTier` (`:202`, `:222`, `:227`) call `guard.assessAddress` unconditionally, so a zeroed guard makes them revert (a call to a codeless address returns empty data and the ABI decode fails).
- Impact: a deployment with a zero/typo'd guard address yields an engine that approves every transfer (`validateTransfer` → `ALLOW` when `fallbackEngine` is also zero), and simultaneously breaks the three risk-query functions with a decode revert rather than a clear error.
- Fix: require non-zero addresses in the constructor and `setGuard`; make the missing-guard path revert (or BLOCK) rather than ALLOW; guard the risk-query functions against a zeroed guard.
- Confidence: confirmed

### [P3] Bridge approval/execution bookkeeping grows without bound
- Location: `apps/contracts/contracts/FidesBridgeReceiver.sol:193`
- Code:
```solidity
        executedUpdates[updateHash] = true;

        // [L-12 FIX] 执行后清理审批存储（原实现永久累积 relayerApprovals/
        // approvalCount，存储无界缓慢增长）
        delete approvalCount[updateHash];
        for (uint256 i = 0; i < _seenRelayers.length; i++) {
            delete relayerApprovals[updateHash][_seenRelayers[i]];
        }
```
- Root cause: the L-12 cleanup only removes the approval data of the hash that was executed. `executedUpdates` is never pruned (one slot per sync, keyed by a hash that includes the nonce), and approvals recorded for hashes that never execute — e.g. a bucket whose nonce was overtaken by a competing message — are never reclaimed.
- Impact: permanent storage growth, proportional to the number of syncs and abandoned approval buckets. Bounded and slow, but the L-12 fix is incomplete for the `executedUpdates` map.
- Fix: prune `executedUpdates` with the same ring/TTL strategy used for `rootHistory`, and delete approval buckets whose nonce is older than `syncNonce`.
- Confidence: confirmed

### [P3] Pagination helpers overflow on an unbounded `limit` instead of returning the full page
- Location: `apps/contracts/contracts/facets/DiamondLoupeFacet.sol:24`; `apps/contracts/contracts/facets/AdminFacet.sol:353`
- Code:
```solidity
        uint256 end = offset + limit;
        if (end > numSelectors) end = numSelectors;
```
- Root cause: `offset + limit` is checked for overflow only by Solidity's panic; a caller passing `limit = type(uint256).max` gets Panic 0x11 instead of the complete page. The same pattern appears in `AdminFacet.getQuarantineListPaginated` (`:353`) and `getCheckHistoryPaginated` (`:374`).
- Impact: view helpers revert instead of returning the remaining page for large `limit` values; a paginating client that doubles its page size can be permanently blocked from reading the tail of the list.
- Fix: compute `end = offset > numSelectors ? numSelectors : (limit > numSelectors - offset ? numSelectors : offset + limit);`.
- Confidence: confirmed

### [P3] `PreTransactionGuard` threshold setters accept arbitrary values, allowing an instant global block or a silent fail-open
- Location: `apps/contracts/contracts/layer1/PreTransactionGuard.sol:63`
- Code:
```solidity
    function setBlockThreshold(uint256 t) external onlyRole(ADMIN_ROLE) { blockThreshold = t; }
    function setWarnThreshold(uint256 t) external onlyRole(ADMIN_ROLE) { warnThreshold = t; }
```
- Root cause: no range check and no invariant between the two thresholds, even though `assessAddress` compares `score >= blockThreshold` / `score >= warnThreshold` against a 0–100 score domain.
- Impact: `blockThreshold = 0` blocks every address (all transfers through the guard revert); `blockThreshold > 100` disables blocking entirely; `warnThreshold > blockThreshold` makes the `WARN` branch unreachable, silently downgrading medium-risk addresses to `ALLOW`.
- Fix: require `0 < warnThreshold <= blockThreshold <= 100` in the setters.
- Confidence: confirmed

### [P3] `BaseFacet` exposes a role-admin hierarchy that is never enforced
- Location: `apps/contracts/contracts/facets/BaseFacet.sol:89`
- Code:
```solidity
    function getRoleAdmin(bytes32 role) public view returns (bytes32) {
        return baseFacetStorage().roleAdmin[role];
    }
    ...
    function _grantRole(bytes32 role, address account) internal {
        if (!hasRole(role, account)) {
            baseFacetStorage().roles[role][account] = true;
            emit RoleGranted(role, account, msg.sender);
        }
    }
```
- Root cause: `roleAdmin` is never written (`_setRoleAdmin` has no caller), so `getRoleAdmin` always returns `0x00` and the OZ semantics "only the role's admin may grant it" are not implemented. `AdminFacet.grantRoleWithReason` is gated on `ADMIN_ROLE` only (`AdminFacet.sol:162`).
- Impact: any `ADMIN_ROLE` holder can grant or revoke `DEFAULT_ADMIN_ROLE` and every other role, with no separation between the "administrator" and "role administrator" roles that the exposed API advertises.
- Fix: either implement the admin hierarchy (`onlyRole(getRoleAdmin(role))` on the grant/revoke entry points and set the admins explicitly) or remove `getRoleAdmin`/`roleAdmin` so the API does not advertise an unenforced model.
- Confidence: confirmed

### [P3] `IComplianceHistory` is not implemented by the diamond
- Location: `apps/contracts/contracts/interfaces/IComplianceHistory.sol:39`
- Code:
```solidity
    function getQuarantineListLength() external view returns (uint256);
    function quarantineList(uint256 index) external view returns (bytes32);
    function quarantinedTxs(bytes32 id) external view returns (QuarantineRecord memory);
```
- Root cause: `AdminFacet` exposes `getQuarantineListLength` and `getQuarantineListPaginated` (`AdminFacet.sol:339`, `:343`) but no `quarantineList(uint256)`, and the diamond deployment does not register any other facet providing it.
- Impact: a consumer typed against `IComplianceHistory` gets "Function does not exist" from the diamond fallback for `quarantineList(index)` — a silent interface drift between the published interface and the deployed diamond.
- Fix: add the index accessor to `AdminFacet` (or drop it from the interface) so the declared interface and the deployed surface agree.
- Confidence: confirmed

### [P3] `RiskOracleLite` can revert on non-canonical address words and drops deferred payloads entirely
- Location: `apps/contracts/contracts/RiskOracleLite.sol:326`
- Code:
```solidity
        // Safe to decode
        address[] memory addrs = abi.decode(data, (address[]));
        return (true, addrs);
```
and `:379`
```solidity
    function processDeferredRequests(bytes32[] calldata requestIds) external onlyOperator {
        for (uint256 i = 0; i < requestIds.length; i++) {
            bytes32 reqId = requestIds[i];
            RequestInfo storage info = requestInfo[reqId];
            if (!info.fulfilled || !info.deferred) continue;

            info.deferred = false;
            if (deferredCount > 0) deferredCount--;
            emit DeferredRequestProcessed(reqId);
        }
    }
```
- Root cause: (1) unlike the current `RiskOracleResponse.decodeAddresses` (`RiskOracleResponse.sol:233`, which rejects dirty high bits explicitly), the Lite helper relies on `abi.decode`, which reverts on non-canonical address words; (2) Lite never stores the response payload, so `processDeferredRequests` can only clear the flag — the deferred result is unrecoverable.
- Impact: a DON response containing a non-canonical address reverts the whole fulfillment (the Chainlink callback cannot be retried → the request is stuck), and a sanctions list fetched while paused is silently discarded. The contract is marked `DEPRECATED` and its deploy script aborts (`scripts/deploy-riskoracle-lite-sepolia.js` throws at the top), so exposure is limited to already-deployed instances; the production `RiskOracle` does not have these two defects.
- Fix: port the hardened decoder (`RiskOracleResponse.decodeAddresses`) into Lite and store the deferred payload before marking `deferred = true`.
- Confidence: confirmed

## Cross-module notes

**Claims verified as actually fixed in the current code (no defect):**
- **C-02** — consensus recount over the current authorized set is present (`RiskOracleConsensus.sol:249-253`) and threshold convergence is present (`:112-116`). The stale-counter underflow above is a distinct defect introduced by the same refactor.
- **U-01 / R-01 (Lite marking)** — `RiskOracleLite.sol:4` carries the `DEPRECATED` banner, `requestRiskUpdate` rejects non-`SANCTIONS_SYNC` (`:219`), and `scripts/deploy-riskoracle-lite-sepolia.js` throws before any deployment. **However R-01's underlying defect persists in the authoritative `RiskOracle`** (finding above).
- **L-02** — `PolicyEngineV2.sol:47` enforces `minScore <= maxScore && maxScore <= 100`. **L-03** — `RiskRegistryV3.sol:45-48` enforces `score <= 100`, `tier <= 4` and the hot-profile cap. Both present.
- **Response decode offset** — `RiskOracleResponse.sol:232` reads the first array element at `0x60` (the audit's claimed fix), with a correct bounds check (`length > 10000` before the multiply, so no overflow). The `uint8` external signature for `process`/`defaultSource` is present (`:177`, `:190`).
- **Queue storage alias** — `RiskOracleQueue.sol:10` aliases `queueHead.slot`; I verified the mapping to `QueueState{head,count,maxSize,batchSize}` lands exactly on `queueHead`/`queueCount`/`maxQueueSize`/`batchSize`. Correct. (The *ledger* alias is not — finding above.)
- **Reentrancy boundaries** — `RiskOracle.submitOracleResponse` (`:147`), `RiskOracle.fulfillRequest` (`:279`), `RiskOracleLite.fulfillRequest` (`:260`), `processPendingQueue` (`:199`, Lite `:343`) all carry the guard; `lastUpdateTime` is written before the registry call (`RiskOracleConsensus.sol:271` before `:280`). Correct.
- **`queueCount` explicit initialisation** — `RiskOracleStorage.sol:107`. Correct.
- **Chainlink router check** — `RiskOracle.fulfillRequest` is `internal override` of `FunctionsClient.fulfillRequest` (v1.5.0), and the router check lives in `handleOracleFulfillment` (`msg.sender != address(i_router)` → `OnlyRouterCanFulfill`), so the override does **not** drop authorization. `RiskOracleResponse.fulfill` additionally requires a known, unfulfilled request id.
- **Merkle proof semantics** — OZ v5.6.1 `MerkleProof.verify` returns `false` (it does not revert) for an invalid proof, so `MerkleRiskRegistryFacet.verifyAddress`/`batchVerify` behave as their `bool` return type advertises. Not a defect.
- **Storage/ABI compatibility** — `RiskRegistry.getProfile` returns exactly 8 values, matching the 8-component destructuring in the facets (the trailing comma in `(uint256 sc, , , , , bool sanctioned, bool exists, )` is the 8th blank slot); `updateRiskProfile`/`updateRiskProfileWithConfidence` signatures match the oracle's calls. `RiskOracle` is deployed non-proxy, so the storage split introduces no upgrade-layout hazard.

**Cross-module observations (outside this module's files):**
- `scripts/deploy-diamond-sepolia.js:107-114` omits `MerkleRiskRegistryFacet` from `facetNames`, so `updateMerkleRoot`/`batchVerify` are not available on the deployed diamond. `FidesBridgeReceiver` (which calls `merkleRegistry.updateMerkleRoot`) can therefore only target the standalone `MerkleRiskRegistry.sol`, whose `updateMerkleRoot` is `onlyRole(ADMIN_ROLE)` (`MerkleRiskRegistry.sol:143`) — the bridge must be granted that role on the registry or every sync reverts.
- `scripts/deploy-diamond-sepolia.js:134-141` still documents "Multiple facets inherit OZ AccessControl / Pausable, producing identical selectors (hasRole, grantRole, supportsInterface, paused, …)". The facets no longer inherit those contracts (they use `BaseFacet`), so the comment contradicts the code; the dedupe logic itself still works, but `DiamondCutFacet`'s selectors are added to the global `seen` set only *after* the facet loop (`:170`), so any future facet exposing `diamondCut`/`proposeDiamondCut`/`cancelDiamondCutProposal` would silently win those selectors over the timelock-gated `DiamondCutFacet`.
- `RiskRegistry.updateRiskProfile*` is `onlyRole(ORACLE_ROLE)`; the oracle and its `processPendingQueue` path depend on the `RiskOracle` holding `ORACLE_ROLE` on the `RiskRegistry` (the deploy script lists this as a manual post-deploy step).
- `FidesBridgeReceiver` has no deployment script in `apps/contracts/scripts`, and being UUPS it only functions behind a proxy (its constructor calls `_disableInitializers()`), so it is not currently deployable as written.

## Not covered

- **Build/test execution** — forbidden by the task; I ran no compiler, test suite, Slither, or bytecode-size check. U-01 (EIP-170 size ≤ 24576 for `RiskOracle`/`ComplianceEngine`) is therefore **unverified**; I could not confirm the claimed `RO = 24500` bytes.
- **Chainlink DON runtime semantics** — I could not execute the DON; the claim in finding #2 that `Functions.encode*` cannot produce a raw `abi.encode(address[])` is derived from the repository's own default source (`encodeString`) plus the decoder's strict bounds check, and from `FunctionsRequest`'s API surface (`addArgs` exists and is unused). The *internal* contradiction (missing args vs. `args[0]`; default source encoding vs. decoder) is confirmed independently of DON behaviour.
- **Storage-layout collision tooling** — I reasoned about diamond slot assignment from the inheritance layout by hand; no `hardhat-storage-layout`/`diamond-storage` checker was run.
- **Files outside the assigned scope** — `RiskRegistry.sol`, `PolicyEngine.sol`, `FidesCompliance.sol`, `ComplianceEngine.sol`, `ComplianceViews.sol`, `QuarantineVault.sol`, `MerkleRiskRegistry.sol`, `RiskRegistryV2.sol`, `examples/`, `test/` and `test/mocks/` were not audited (only quoted where a cross-module ABI claim required it). `apps/web` and `packages/ui` were excluded per instruction.
- **Off-chain consumers** — SDK/API/subgraph behaviour was not exercised, so I could not measure the downstream impact of the `HOLD`-as-compliant, `getDailySpent`, `getWalletPolicy` and `lastRequestId` interface defects.

**VERDICT: FAIL** — the module contains 5 × P1 and 9 × P2 defects. The most consequential are structural rather than stylistic: the Chainlink risk pipeline cannot currently write any on-chain state (two independent breaks), the audit's R-01 fix was applied only to the deprecated contract while the production contract retains the same gap, the oracle slash control is defeatable by unstaking, and two compliance APIs mutate state during read-only checks. All 14 audit claims that touch this module were re-checked against the current code; the queue-alias, response-offset, uint8-enum, L-02/L-03 and reentrancy fixes are genuinely present, but the ledger-alias analogue, the R-01 production variant and the L-13 slash enforcement are not.