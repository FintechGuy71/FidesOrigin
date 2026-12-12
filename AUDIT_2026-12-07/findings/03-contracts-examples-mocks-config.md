Audit complete. All scope files read in full; every finding below was verified against the current source, with build evidence measured from `artifacts/` rather than assumed.

## Files read

**In scope (read in full, line by line):**
- `apps/contracts/contracts/examples/CompliantSmartWallet.sol` (147 lines)
- `apps/contracts/contracts/examples/CompliantSmartWalletBase.sol` (970)
- `apps/contracts/contracts/examples/CompliantStableCoin.sol` (515)
- `apps/contracts/contracts/examples/MockFidesCompliance.sol` (40)
- `apps/contracts/contracts/test/MockChainlinkRouter.sol` (15)
- `apps/contracts/contracts/test/WebsiteDocumentationQuickstart.sol` (12)
- `apps/contracts/contracts/test/mocks/FeeOnTransferToken.sol` (34)
- `apps/contracts/contracts/test/mocks/MockComplianceEngine.sol` (177)
- `apps/contracts/contracts/test/mocks/MockPreTransactionGuard.sol` (71)
- `apps/contracts/contracts/test/mocks/ReentrancyAttacker.sol` (105)
- `apps/contracts/contracts/test/mocks/ReentrancyOracleMocks.sol` (80)
- `apps/contracts/contracts/test/mocks/ReentrancyReleaseReceiver.sol` (21)
- `apps/contracts/hardhat.config.ts` (65), `apps/contracts/hardhat.config.legacy.cjs` (104)
- `apps/contracts/foundry.toml` (21), `apps/contracts/.solhint.json` (8)
- `apps/contracts/verify_v11.js` (58)
- `apps/contracts/scripts/check-bytecode-size.js` (41), `scripts/check-chai.js` (22), `scripts/slither_gate.py` (71)
- `apps/contracts/scripts/lib/chainlink-config.cjs` (15), `scripts/lib/hardhat-runtime.cjs` (89), `scripts/lib/proxy.cjs` (34)
- `apps/contracts/package.json`, `apps/contracts/tsconfig.json`, `apps/contracts/test/package.json`
- `apps/contracts/governance-migration.example.json`, `apps/contracts/deployments/r3-redeploy.json`, `apps/contracts/deployments/r3-upgrade-proposals.json`

**Context / cross-reference reads (to validate findings):**
- `FULL_CODE_AUDIT_2026-12-06.md`, `LOOP_AUDIT_REPORT_2026-12-06.md` (repo root)
- `apps/contracts/contracts/interfaces/{IWalletCompliance,IAssetCompliance,IFidesCompliance,IPreTransactionGuard}.sol`, `apps/contracts/contracts/QuarantineVault.sol`
- Targeted excerpts of `ComplianceEngine.sol`, `ComplianceViews.sol`; `packages/sdk/on-chain/src/compliance.ts` (consumer of `simulateTransfer`)
- Build evidence: `apps/contracts/artifacts/build-info/solc-0_8_26-*.json` (compiler settings), full `artifacts/contracts/**` bytecode census (44 artifacts)

## Findings

### [P1] Auto-quarantined ETH is counted as "frozen" after it already left the wallet — `transferETH` becomes unusable
- Location: `apps/contracts/contracts/examples/CompliantSmartWalletBase.sol:236-241` (counter), `:688-694` (consumer), `:279-280` (gate)
- Code:
```solidity
// receive() — line 236
            uint256 amount = msg.value;
            // 先记账 (CEI)
            frozenBalances[address(0)] += amount;
            // 实际转入隔离仓
            (bool ok, ) = qv.call{value: amount}("");
// _syncAvailableBalance() — line 690
            uint256 frozen = frozenBalances[address(0)];
            if (address(this).balance >= frozen) {
                availableBalances[address(0)] = address(this).balance - frozen;
            } else {
                availableBalances[address(0)] = 0;
            }
```
- Root cause: `frozenBalances[address(0)]` is incremented for ETH that is transferred to the vault in the same transaction, i.e. assets the wallet no longer holds. `_syncAvailableBalance` then computes `balance - frozen`, so the quarantined amount is subtracted from the balance a second time. Nothing ever decreases `frozenBalances[address(0)]` for ETH (`releaseQuarantinedAssets` requires a token record that the ETH path never creates).
- Impact: default `quarantineThreshold = 1000 ether`. With a wallet holding 10 ETH, any deposit ≥ threshold sets `frozen = 1000e18` while the balance returns to 10 ETH. `balance < frozen` ⇒ `availableBalances[address(0)] = 0` ⇒ `transferETH` reverts `InsufficientAvailableBalance` for every amount (line 279-280), and `getAvailableBalance` reports 0. ETH is only movable through the raw-balance paths (`callContract`/`execute`), so the dedicated ETH-transfer path is bricked and the depositor's ETH is stuck in the platform vault. `setQuarantineThreshold(0)` ("quarantine all") turns this on for *every* deposit.
- Fix: do not add to `frozenBalances` for ETH that is already transferred out; track it as a quarantined-to-vault amount, e.g. `quarantinedEth += amount` and compute `availableBalances[address(0)] = address(this).balance` (ETH held is always spendable). If a frozen counter is needed, decrement it in the same call that sends ETH out: `frozenBalances[address(0)] -= amount;` after a successful `qv.call{value: amount}("")`.
- Confidence: confirmed

### [P2] ETH quarantine creates no vault record — quarantined ETH can never be released by the wallet, and the balance check underflow-panics
- Location: `apps/contracts/contracts/examples/CompliantSmartWalletBase.sol:812-826`
- Code:
```solidity
        if (token == address(0)) {
            // ETH: 隔离仓无 ETH 隔离接口，保持直接转账
            recordId = keccak256(abi.encodePacked(
                block.timestamp, block.number, msg.sender, token, amount, operationNonce++
            ));
            uint256 avail = address(this).balance - frozenBalances[address(0)];
            if (avail < amount) revert InsufficientAvailableBalance();
            frozenBalances[address(0)] += amount;
```
- Root cause: unlike the ERC20 branch (which writes `quarantineRecords[recordId]` at line 842 and `quarantineRecordIds[token].push(recordId)`), the ETH branch stores nothing. `releaseQuarantinedAssets` starts with `if (record.recordId == bytes32(0)) revert("Record not found")` (line 866), so ETH records are unreachable. Additionally `address(this).balance - frozenBalances[address(0)]` underflows to `Panic(0x11)` whenever `frozen > balance` — precisely the state produced by the P1 finding above — instead of a clean revert.
- Impact: operator-quarantined ETH is a one-way transfer into `QuarantineVault` with no record and no release route (the vault's `releaseFunds` needs a record; only the vault's `proposeWithdrawETH`/`executeWithdrawETH` EMERGENCY_ROLE path can move ETH out, to an arbitrary address). In the state left by the P1 finding, `quarantineAssets(address(0), …)` panics instead of reverting with `InsufficientAvailableBalance`.
- Fix: create a matching record for ETH (`quarantineRecords[recordId] = QuarantineRecord({...})`, `quarantineRecordIds[address(0)].push(recordId)`) and guard the subtraction: `uint256 bal = address(this).balance; uint256 fr = frozenBalances[address(0)]; uint256 avail = bal > fr ? bal - fr : 0;`. Add an explicit `releaseQuarantinedEth(recordId)` that returns the ETH to the wallet and decrements `frozenBalances[address(0)]`.
- Confidence: confirmed

### [P2] Wallet quarantine accounting uses the requested amount; the vault records the amount actually received — fee-on-transfer tokens drift and stay frozen
- Location: `apps/contracts/contracts/examples/CompliantSmartWalletBase.sol:836-846` (wallet) vs `apps/contracts/contracts/QuarantineVault.sol:411-418` (vault)
- Code:
```solidity
// CompliantSmartWalletBase.sol:836
            recordId = quarantineVault.quarantineFunds(address(this), token, amount, reason);
            frozenBalances[token] += amount;
            availableBalances[token] -= amount;
            quarantineRecordIds[token].push(recordId);
            quarantineRecords[recordId] = QuarantineRecord({
                recordId: recordId, token: token, amount: amount, timestamp: block.timestamp
            });
// QuarantineVault.sol:415
        if (actualAmount != amount) {
            records[recordId].amount = actualAmount;
            totalQuarantinedAmount = totalQuarantinedAmount - amount + actualAmount;
```
- Root cause: `QuarantineVault` was explicitly fixed for fee-on-transfer tokens (`[H-48]`, records the *actual* received amount and releases `record.amount`), but the wallet stores the *requested* amount in its own `quarantineRecords` and adjusts `frozenBalances`/`availableBalances` by the requested amount. The two records disagree whenever the token takes a fee (the repo ships `FeeOnTransferToken` with a 10% fee precisely for this case).
- Impact: `releaseQuarantinedAssets` requires `record.amount == amount` (requested) and calls `quarantineVault.releaseFunds(recordId)`, which returns only the actual amount; the wallet then decrements `frozenBalances` and credits `availableBalances` by the requested amount — a permanent drift equal to the fee. Worse, if the record is released through the vault's own governance path (`releaseFunds`/`governanceUnlock` by a `RELEASE_ROLE` holder) instead of the wallet's function, `frozenBalances[token]` is never decremented, so `_syncAvailableBalance` permanently reports the wallet as holding `balance - frozen` and the affected tokens can never be spent.
- Fix: read the actual amount back from the vault and use it everywhere: `uint256 actual = quarantineVault.getRecord(recordId).amount;` then `frozenBalances[token] += actual; availableBalances[token] -= actual; quarantineRecords[recordId] = QuarantineRecord({... amount: actual ...})`, and in `releaseQuarantinedAssets` compare/decrement against `record.amount` (which is then the actual amount) rather than a separately tracked requested amount.
- Confidence: confirmed

### [P2] `quarantineAssets` reads a stale, never-synced `availableBalances[token]` — the manual quarantine path always reverts for a funded wallet
- Location: `apps/contracts/contracts/examples/CompliantSmartWalletBase.sol:828-831`
- Code:
```solidity
        } else {
            // ERC20: 通过隔离仓 API 创建正式隔离记录
            uint256 avail = availableBalances[token];
            if (avail < amount) revert InsufficientAvailableBalance();
```
- Root cause: `availableBalances[token]` is only written by `_syncAvailableBalance`, which is invoked from `transferETH`/`transferToken`/`_executeOperation`/`_executeOperationRaw`. A wallet that received tokens but never sent one has `availableBalances[token] == 0`, so the check rejects a valid amount. The ETH branch computes `avail` from the live balance — the two branches are inconsistent.
- Impact: the operator's manual ERC20 quarantine path is unusable in the common case (wallet funded by an inbound transfer), so funds cannot be quarantined through the wallet at all; the operator is pushed toward ad-hoc vault calls that bypass the wallet's `frozenBalances` bookkeeping entirely.
- Fix: `_syncAvailableBalance(token);` before reading `availableBalances[token]` (as `transferToken` does at line 344), or compute `avail` directly from `IERC20(token).balanceOf(address(this)) - frozenBalances[token]`.
- Confidence: confirmed

### [P2] `executeEngineChange` accepts a non-contract address — the compliance engine can be swapped to an EOA and all checks silently pass
- Location: `apps/contracts/contracts/examples/CompliantSmartWalletBase.sol:776-781`
- Code:
```solidity
    function executeEngineChange() external onlyOwner {
        if (pendingComplianceEngine == address(0)) revert NoPendingChange();
        if (block.timestamp < pendingEngineChangeTime) revert TimelockNotExpired();
        complianceEngine = IWalletCompliance(pendingComplianceEngine);
        emit ComplianceEngineSet(pendingComplianceEngine);
```
- Root cause: the constructor validates `code.length == 0` for all three dependencies (lines 199-203) and `setQuarantineVault` does the same (line 744), but the timelocked engine-swap path performs no code check. A call to a function on an EOA succeeds with empty return data.
- Impact: after the 2-day delay the owner can install an EOA as `complianceEngine`. `_preComplianceCheck` (line 823) then sees a successful `preExecutionHook` call and every wallet operation passes the compliance gate — a fail-open bypass of the product's core guarantee, available to the wallet owner alone.
- Fix: `if (pendingComplianceEngine.code.length == 0) revert InvalidAddress();` in `executeEngineChange` (and in `proposeEngineChange` so the failure surfaces at proposal time).
- Confidence: confirmed

### [P2] `setComplianceEnabled(false)` bypasses the 2-day engine-change timelock — the timelock is decorative
- Location: `apps/contracts/contracts/examples/CompliantSmartWalletBase.sol:729-731` (switch) vs `:768-774` (timelocked path)
- Code:
```solidity
    function setComplianceEnabled(bool _enabled) external onlyOwner {
        complianceEnabled = _enabled;
    }
```
- Root cause: the engine-swap path enforces `ENGINE_CHANGE_TIMELOCK = 2 days`, but the compliance kill-switch is a single unguarded boolean with no delay, no operator consent and no event. `compliantOp` skips `_preComplianceCheck` entirely when `complianceEnabled == false` (line 176-180).
- Impact: the owner can switch the whole compliance layer off instantly, which defeats the purpose of the timelock the contract itself imposes on the engine change; there is no on-chain trace (no event) of the bypass. For an "integration template" whose value proposition is platform-enforced compliance, this makes the compliance guarantee opt-out by the end user.
- Fix: route the switch through the same timelock used for the engine (`proposeComplianceState(bool)`, effective after `ENGINE_CHANGE_TIMELOCK`), require operator co-signature (`msg.sender == operator || msg.sender == owner` with the operator's approval recorded), and emit `ComplianceToggled(bool)`.
- Confidence: confirmed

### [P2] `CompliantStableCoin` constructor accepts a non-contract compliance engine — every compliance check silently no-ops
- Location: `apps/contracts/contracts/examples/CompliantStableCoin.sol:92-99`
- Code:
```solidity
    constructor(
        string memory name,
        string memory symbol,
        address _complianceEngine
    ) ERC20(name, symbol) {
        if (_complianceEngine == address(0)) revert InvalidAddress();
        complianceEngine = IAssetCompliance(_complianceEngine);
```
- Root cause: the setter performs the code check (`setComplianceEngine`, line 385: `if (_engine.code.length == 0) revert InvalidAddress();`, the `[L-02 FIX]`), but the constructor — the primary deployment path — does not. The compliance calls are made with `try complianceEngine.preTransferHook(...) { } catch { revert … }` (lines 150, 181, 291), and a call to an address with no code *succeeds*, so the `try` branch is taken and the check passes.
- Impact: deploying the "production" stablecoin with an EOA (or a wrong, non-contract address) as the engine disables sanctions/AML screening on mint, burn and every transfer while `complianceEnabled` still reports `true` — a silent fail-open with no revert and no event.
- Fix: add `if (_complianceEngine.code.length == 0) revert InvalidAddress();` to the constructor (same check as `setComplianceEngine`).
- Confidence: confirmed

### [P2] `simulateTransfer` always returns ALLOW — the engine rejects the token's own call, so the compliance simulation is a universal false negative
- Location: `apps/contracts/contracts/examples/CompliantStableCoin.sol:369-377`; authorization rule at `apps/contracts/contracts/ComplianceEngine.sol:416-417`
- Code:
```solidity
// CompliantStableCoin.sol:369
        try complianceEngine.validateTransfer(from, to, amount, address(this)) returns (
            IAssetCompliance.Decision d, string memory r
        ) {
            return (d != IAssetCompliance.Decision.BLOCK, d, r);
        } catch {
            // 引擎不可达/未授权时回退：本地策略已通过则视为成功，并明确标注原因
            return (true, IAssetCompliance.Decision.ALLOW, "engine check skipped (unauthorized or unavailable)");
        }
// ComplianceEngine.sol:416
        if (msg.sender != from && !hasRole(OPERATOR_ROLE, msg.sender))
            revert UnauthorizedCaller(msg.sender);
```
- Root cause: `validateTransfer` authorises only `msg.sender == from` or an `OPERATOR_ROLE` holder. The stablecoin calls it with `msg.sender == address(this)`, which is neither `from` nor an operator, so the call always reverts with `UnauthorizedCaller` and the `catch` branch always runs. The `[F-08 FIX]` converted a hard failure into a silent always-allow.
- Impact: the real transfer path (`_checkCompliance` → `preTransferHook`, which has no caller restriction) *does* block sanctioned addresses, so simulation and execution disagree: `simulateTransfer` reports "allowed" for transfers that will revert. `packages/sdk/on-chain/src/compliance.ts:255` returns this `wouldSucceed` to SDK callers as `TransferValidationResult`, so production clients get a false "transfer will succeed" for every sanctioned counterparty. The audit's H-15 fix (only ALLOW/FLAG count as success) covers `validateTransfer`, not this path.
- Fix: grant the token `OPERATOR_ROLE` on the engine (`engine.grantRole(keccak256("OPERATOR_ROLE"), tokenAddress)`) and make the catch **fail closed**: on engine error return `(false, Decision.BLOCK, reason)` or revert, never `ALLOW`. Additionally mirror the execution path by using an unauthenticated read (`getAddressRisk`/`isSanctioned`) rather than the authorised `validateTransfer`.
- Confidence: confirmed

### [P2] `ReentrancyAttacker.attack()` is an empty stub — the mock that is supposed to prove reentrancy protection performs no attack
- Location: `apps/contracts/contracts/test/mocks/ReentrancyAttacker.sol:22-36`
- Code:
```solidity
contract ReentrancyAttacker {
    IQuarantineVault public vault;
    uint256 public attackCount;
    uint256 public constant MAX_ATTACKS = 3;
    ...
    function attack(address /* originalOwner */, uint256 /* amount */) external {
        attackCount = 0;
        // Trigger deposit which will call transferFrom on this contract,
        // but we need a different approach since deposit uses safeTransferFrom
        // which calls transferFrom on the token, not on this contract.
        // Instead, we'll use a token that calls back into this contract.
    }
```
- Root cause: the body is empty; `attackCount` and `MAX_ATTACKS` are dead state. The real callback logic lives in `ReentrantERC20._transfer` (same file), but nothing wires the two together.
- Impact: any test that uses `ReentrancyAttacker` to assert `QuarantineVault.deposit` is reentrancy-safe proves nothing — false assurance in a security regression suite. (The release path is separately covered by `ReentrancyReleaseReceiver`, which does implement a real callback, and the oracle paths by `ReentrancyOracleRegistry`; the vault *deposit* path has no functioning attacker.)
- Fix: implement `attack()` to actually drive the reentrancy, e.g. `ReentrantERC20 token = new ReentrantERC20(); token.setCallback(address(vault), abi.encodeCall(IQuarantineVault.deposit, (address(this), tokenAddress, amount, bytes32(0)))); token.transfer(address(vault), amount);` with `attacking` guarding recursion, and assert the vault's `totalQuarantined`/`recordNonce` advanced exactly once — or delete the stub and assert that coverage elsewhere.
- Confidence: confirmed

### [P2] `foundry.toml` points at a non-existent Linux workspace, omits `evm_version`, and is not covered by the EIP-170 gate
- Location: `apps/contracts/foundry.toml:10-20`
- Code:
```toml
remappings = [
    "@openzeppelin/contracts/=/root/.openclaw/workspace/fidesorigin-demo/apps/contracts/node_modules/@openzeppelin/contracts/",
    "@openzeppelin/contracts-upgradeable/=/root/.openclaw/workspace/fidesorigin-demo/node_modules/.pnpm/@openzeppelin+contracts-upgradeable@4.5.2/node_modules/@openzeppelin/contracts-upgradeable/",
    "@chainlink/contracts/=/root/.openclaw/workspace/fidesorigin-demo/node_modules/.pnpm/@chainlink+contracts@1.3.0_encoding@0.1.13_ethers@6.16.0/node_modules/@chainlink/contracts/",
]
allow_paths = [
    "/root/.openclaw/workspace/fidesorigin-demo/node_modules/.pnpm",
    "/root/.openclaw/workspace/fidesorigin-demo/apps/contracts/node_modules",
]
```
- Root cause: every remapping and allow-path is an absolute path from another machine's workspace (`/root/.openclaw/workspace/fidesorigin-demo`). Verified absent on this machine (`Test-Path` → False for all three), and `forge` is not installed, so the Foundry path cannot build at all. In addition there is no `evm_version` key (Hardhat pins `cancun`, `hardhat.config.ts:37`), so Foundry would use its own default, and `optimizer_runs = 200` (line 8) diverges from Hardhat's `runs: 1` (`hardhat.config.ts:40`), producing different bytecode than the artifact the size gate inspects.
- Impact: any Foundry-based build/deploy in this repo fails on unresolved imports or produces bytecode that (a) may target a newer EVM than the deployment chain supports (unverifiable here — Foundry is not installed), and (b) is never size-checked, because `scripts/check-bytecode-size.js` only scans `artifacts/contracts` (Hardhat output).
- Fix: replace the absolute paths with relative ones (`@openzeppelin/contracts/=node_modules/@openzeppelin/contracts/`, `@openzeppelin/contracts-upgradeable/=node_modules/@openzeppelin/contracts-upgradeable/`), set `evm_version = "cancun"` and `optimizer_runs = 1` to match `hardhat.config.ts`, and make the size gate consume whichever toolchain actually produced the deployment artifact.
- Confidence: confirmed (broken paths, verified; the EVM-version consequence is inferred — Foundry's default could not be checked because `forge` is not installed)

### [P2] `[HIGH-6 FIX]` puts the wallet nonce inside the signed payload, breaking the documented offline batch-signing feature
- Location: `apps/contracts/contracts/examples/CompliantSmartWallet.sol:99-113` and `:125`
- Code:
```solidity
        uint256 currentNonce = walletNonce;
        bytes32 opHash = keccak256(abi.encode(
            block.chainid,
            address(this),
            op.opType, op.target, op.value, keccak256(op.data), op.token, op.tokenAmount,
            salt, deadline, currentNonce
        ));
...
        executedOps[opHash] = true;
        // [HIGH-6 FIX] 递增钱包 nonce，确保下一次签名的 opHash 必然不同
        walletNonce = currentNonce + 1;
```
- Root cause: the contract's own documentation (lines 22-24, 78-79: "使用 salt 替代全局递增 nonce，支持离线批量签名与并发提交") promises salt-based offline batching, but the fix re-introduced a global monotonic nonce *into the signed hash*. Only a signature produced for the current `walletNonce` is ever valid, so any other op executing first invalidates a pre-signed operation. The stated rationale ("防止同 owner + 同 salt 的跨钱包重放") is already covered by `address(this)` in the hash (line 105).
- Impact: the documented "relayer-submitted, offline-signed, batched" workflow cannot work; operations must be signed and executed strictly sequentially, and a relayer queue or a user preparing several signatures offline will see signatures rejected (`InvalidSignature`).
- Fix: remove `currentNonce` from the hash and rely on `salt` + `executedOps` for uniqueness (`keccak256(abi.encode(block.chainid, address(this), opType, target, value, keccak256(data), token, tokenAmount, salt, deadline))`), keeping `executedOps[opHash] = true` as the replay guard; if a global nonce is wanted, expose it as a separate, user-chosen value that is part of the signed payload but not auto-incremented.
- Confidence: confirmed

### [P3] `dailySpent` conflates mint inflow with transfer outflow — a minted account is charged twice and there is no aggregate issuance cap
- Location: `apps/contracts/contracts/examples/CompliantStableCoin.sol:138-141` and `:242-245`
- Code:
```solidity
// mint() — line 139
            uint256 currentDay = block.timestamp / 1 days;
            if (dailySpent[to][currentDay] + amount > policy.dailyLimit) {
                revert ComplianceCheckFailed("Mint exceeds recipient daily limit");
            }
            dailySpent[to][currentDay] += amount;
// _update() — line 243
            uint256 currentDay = block.timestamp / 1 days;
            dailySpent[from][currentDay] += amount;
```
- Root cause: one bucket per account is charged both for tokens received via mint and for tokens sent. The recipient of a mint therefore loses that amount from its own outgoing allowance, and because the mint limit is evaluated against the *recipient's* bucket, the issuer's cumulative daily issuance is unbounded (the limit can be hit once per recipient).
- Impact: a legitimate account that received a mint can have its outgoing transfers rejected with "Exceeds daily limit" well below the intended per-account throughput, and `policy.dailyLimit` does not bound daily issuance at all — a compliance policy field with no enforceable meaning.
- Fix: separate the counters, e.g. `dailyMinted[to][currentDay]` for the recipient-side mint charge and `dailySpent[from][currentDay]` for outflow only; track issuer-side issuance in `dailyIssued[msg.sender][currentDay]` and check that against `policy.dailyLimit`.
- Confidence: confirmed

### [P3] `op.chainId` is not covered by the signed payload in `executeWithSignature`
- Location: `apps/contracts/contracts/examples/CompliantSmartWallet.sol:100-113`
- Code:
```solidity
        bytes32 opHash = keccak256(abi.encode(
            block.chainid,
            address(this),
            op.opType,
            op.target,
            op.value,
            keccak256(op.data),
            op.token,
            op.tokenAmount,
            salt,
            deadline,
            currentNonce
        ));
```
- Root cause: `IWalletCompliance.Operation` has a `chainId` field documented as "目标链ID (跨链操作)" (`IWalletCompliance.sol:40`), but it is not part of the signed hash. `block.chainid` (the executing chain) is signed, so cross-chain replay of the same wallet is prevented, but the operation's own target-chain field is attacker-mutable.
- Impact: low today (nothing consumes `op.chainId`), but any future cross-chain feature that trusts `op.chainId` would be exploitable — a signature obtained for one target chain could be replayed with a different `chainId`.
- Fix: add `op.chainId` to the `abi.encode(...)` list so it is covered by the signature.
- Confidence: confirmed

### [P3] The bytecode gate checks runtime size only and skips any artifact whose path contains a `test` segment
- Location: `apps/contracts/scripts/check-bytecode-size.js:17-27`
- Code:
```javascript
    if (!entry.name.endsWith('.json') || entry.name.endsWith('.dbg.json')) continue;
    if (location.includes(`${path.sep}test${path.sep}`)) continue;
    const artifact = JSON.parse(fs.readFileSync(location, 'utf8'));
    const bytecode = artifact.deployedBytecode;
    if (typeof bytecode !== 'string' || bytecode === '0x') continue;
    const bytes = (bytecode.length - 2) / 2;
    checked += 1;
    if (bytes > LIMIT) {
```
- Root cause: the gate compares only `deployedBytecode` against `LIMIT = 24_576` (EIP-170) and never checks the EIP-3860 initcode limit (49152). The `test` path skip is intentional, but it is a substring match on the path, so any future production contract under a directory named `test` would be silently excluded from the gate.
- Impact: a contract whose initcode exceeds 49152 bytes fails to deploy even when its runtime passes the EIP-170 gate — an unpoliced deployment failure on the real chain (the local network sets `allowUnlimitedContractSize: true`, so tests never surface it).
- Fix: also read `artifact.bytecode` and fail when `initBytes > 49152`; restrict the skip to an exact relative-path test prefix (`path.relative(sources, location).startsWith('test' + path.sep)`) and print the skipped names so exclusions are auditable.
- Confidence: confirmed

### [P3] `RiskOracle` sits 76 bytes below the EIP-170 limit while the local network allows unlimited contract size
- Location: `apps/contracts/hardhat.config.ts:34-48`, `:55`
- Code:
```typescript
  solidity: {
    version: '0.8.26',
    settings: {
      viaIR: true,
      evmVersion: 'cancun',
      optimizer: {
        enabled: true,
        runs: 1,
        ...
      },
      metadata: { bytecodeHash: 'none' },
    },
  },
  networks: {
    hardhat: { type: 'edr-simulated', chainId: 31337, allowUnlimitedContractSize: true },
```
- Root cause: the profile is tuned for minimum size (`runs: 1`, `viaIR`, `bytecodeHash: none`), and the local network disables the size limit entirely, so nothing but the CI gate protects deployment. Measured from `artifacts/`: `RiskOracle = 24500` bytes (76 bytes of headroom), `ComplianceEngine = 23804` (772 bytes), `FidesCompliance = 23624`. The test mock `ReentrancyOracleHarness`, which inherits `RiskOracle` and adds two functions, measures 24747 bytes — already over the limit, confirming the headroom is effectively gone.
- Impact: any future function added to `RiskOracle` breaks real-network deployment (local tests still pass because of `allowUnlimitedContractSize`), and the failure appears only at deploy time on a live chain.
- Fix: keep `RiskOracle` as a thin proxy/implementation and push logic into an external library (the pattern already used for `ComplianceEngine`/`LibComplianceStorage`), or raise `optimizer_runs` for that contract and re-verify against the gate; add a CI assertion that flags any artifact within 1 KB of the limit.
- Confidence: confirmed

### [P3] `hardhat.config.legacy.cjs` requires an undeclared, uninstalled plugin and carries an invalid `solidity.viaIR` key
- Location: `apps/contracts/hardhat.config.legacy.cjs:2`, `:89`
- Code:
```javascript
require('@nomicfoundation/hardhat-chai-matchers');
...
      viaIR: true,
      metadata: {
        bytecodeHash: 'none',
      },
```
- Root cause: `apps/contracts/package.json` declares `@nomicfoundation/hardhat-ethers-chai-matchers` but **not** `@nomicfoundation/hardhat-chai-matchers`; the package is absent from `apps/contracts/node_modules` (verified) and from the workspace root `node_modules`, so `require('@nomicfoundation/hardhat-chai-matchers')` throws `MODULE_NOT_FOUND` in this pnpm workspace. Separately, `viaIR: true` at line 89 sits at the `solidity` level, not under `solidity.settings`, where Hardhat ignores it (the effective value is the one under `settings`).
- Impact: the fallback config cannot be loaded on this workspace, so any operator falling back to it (e.g. `--config hardhat.config.legacy.cjs`) gets a hard failure rather than a working config.
- Fix: add `"@nomicfoundation/hardhat-chai-matchers": "3.0.13"` to `devDependencies` (or switch the require to `@nomicfoundation/hardhat-ethers-chai-matchers`, already declared), and delete the stray top-level `viaIR` key.
- Confidence: confirmed

### [P3] `verify_v11.js` publishes the on-chain merkle root from a different file than the tree it validated
- Location: `apps/contracts/verify_v11.js:4`, `:26`, `:56`
- Code:
```javascript
const treeDump = JSON.parse(fs.readFileSync('data-sync/cache/merkle-tree-v11.json', 'utf8'));
const tree = StandardMerkleTree.load(treeDump);
console.log('Root:', tree.root);
...
  const merkleRoot = fs.readFileSync('./data-sync/cache/merkle-root-v11.txt', 'utf8').trim();
  console.log('Updating Merkle Root to:', merkleRoot);
...
fs.writeFileSync('scripts/update-merkle-root-v11.js', updateScript);
```
- Root cause: the script validates the tree dump and prints `tree.root`, but the generated updater reads the root from a *separate* text file and writes it on-chain without asserting that the two agree; the root is also not checked for `bytes32(0)`. Both paths are CWD-relative, and the output file is written relative to the current directory.
- Impact: a stale or divergent `merkle-root-v11.txt` would silently publish a root that does not correspond to the verified tree — the watchlist/compliance root on chain would not match the tree the operator believes they published. (Neither cache file is present in the repository — `data-sync/cache/` is empty — so the divergence could not be confirmed here.)
- Fix: derive the root from the tree itself (`const root = tree.root;` and embed that value in the generated script), assert `root !== ethers.ZeroHash`, and resolve both paths relative to the repository root (`path.resolve(__dirname, '..')`) instead of `process.cwd()`.
- Confidence: suspicious

## Cross-module notes

- **The FULL_CODE_AUDIT U-01 claim is verified, not merely asserted.** Measured directly from `apps/contracts/artifacts/`: `ComplianceEngine = 23804` bytes, `RiskOracle = 24500` bytes (the report states exactly 23804 / 24500), and 34 non-test artifacts carry bytecode — matching the report's "34 个部署产物均 ≤24576". No artifact exceeds EIP-170 (24576) or EIP-3860 (49152) initcode. The gate script exists and is wired into `package.json` (`"build": "hardhat build && pnpm check:size"`), and the compiler settings in `hardhat.config.ts` match the last actual build recorded in `artifacts/build-info/` (solc `0.8.26+commit.8a97fa7a`, `viaIR: true`, `evmVersion: cancun`, `optimizer.runs = 1`, `metadata.bytecodeHash: none`).
- **Claimed fixes verified present in this scope** (not regressions): `H-01`/`M-01`/`M-02`/`M-03` chain-id + `abi.encode` + salt in `executeWithSignature`; `M-06` SafeERC20 in `transferToken`; `L-16` per-operation try/catch in `executeBatch`; `H-29` `call` instead of `delegatecall` in `fallback()`; `C-28` vault-API quarantine for ERC20; `F-07` removal of the dead `claimOperatorRole`; `F-08`/`F-11`/`F-12`/`L-03`/`L-04`/`M-10` in `CompliantStableCoin`; `H-2` zero-address `preTransferHook` workaround in mint/burn (the underlying engine rule is real: `ComplianceViews.preTransferHook` reverts `InvalidAddress()` for a zero address — `ComplianceViews.sol:314`); `HIGH-9` private-key validation in both Hardhat configs. **No hardcoded private key, RPC credential or API key exists anywhere in `apps/contracts`** — all keys come from env vars (`ADMIN_PRIVATE_KEY`, `SEPOLIA_RPC`, `PRIVATE_KEY`, `RPC_URL`), and both configs block the well-known Hardhat/Anvil keys.
- **Wallet ↔ vault role dependency:** the wallet's ERC20 quarantine path calls `quarantineVault.quarantineFunds` (`onlyRole(QUARANTINE_ROLE)`) and `quarantineVault.releaseFunds` (`onlyRole(RELEASE_ROLE)`), and the wallet's constructor neither holds nor requests these roles. Both calls revert with `AccessControlUnauthorizedAccount` unless the vault admin grants them to the wallet contract; the deployment runbook must do this explicitly (I did not read the deploy scripts).
- **Engine ↔ stablecoin role dependency:** `ComplianceEngine.postTransferHook` requires `registeredIssuers[msg.sender]` (`ComplianceEngine.sol:508`), so `CompliantStableCoin`'s post-hook silently fails (caught → `PostTransferHookFailed`) unless the token is registered as an issuer; the stablecoin constructor does not require or perform that registration.
- **`ComplianceEngine.validateTransfer` authorisation** (`msg.sender == from || OPERATOR_ROLE`, line 416) is the root cause of the `simulateTransfer` false negative, and it is also why `CompliantStableCoin` cannot rely on `validateTransfer` for its own checks; `preTransferHook` is unauthenticated, which is why the execution path still blocks.
- `MockPreTransactionGuard` was checked for the classic uint8-truncation trap: `RiskAssessment.riskScore` is `uint256` (`IPreTransactionGuard.sol:11`), so echoing `intent.value` there does not truncate — **not** a defect.
- `FeeOnTransferToken` deducts its fee from the sender and credits it to the token contract itself, so the fee is unrecoverable by anyone — relevant context for the wallet's fee-on-transfer accounting finding above.
- `ReentrancyOracleMocks` and `ReentrancyReleaseReceiver` do implement real reentrancy attempts (unlike `ReentrancyAttacker`), so the oracle-path and release-path reentrancy claims in the audit are backed by functioning mocks.

## Not covered

- **Not executed (per instructions):** no test suite, no build, no `forge build`, no `npm`/`pnpm` install. `node` is not on PATH in this shell and `forge` is not installed, so the Foundry path and the Node-based scripts (`check-bytecode-size.js`, `verify_v11.js`, `slither_gate.py`) were verified by reading plus a read-only PowerShell re-implementation of the size gate, not by running them.
- **Read but not line-by-line (generated/report artifacts, outside the named file scope):** `apps/contracts/coverage.json` (158 KB), `apps/contracts/gas-report.txt` (22 KB), `apps/contracts/AUDIT_REPORT_2026-07-23.md`, `apps/contracts/REAUDIT_REPORT_2026-07-26.md`, `apps/contracts/CONTRACT_DOCUMENTATION.md`, `apps/contracts/docs/*`.
- **Other agents' scope, only excerpted for validation:** the core protocol contracts (`ComplianceEngine`, `ComplianceViews`, `RiskOracle*`, `PolicyEngine*`, `RiskRegistry*`, `FidesCompliance`, facets, `layer1/`, `layer3/`, `libraries/`), all `scripts/deploy-*.js` and `scripts/upgrade-*.js`, and the whole `test/` directory. I did not audit the `scripts/deploy-*` role-granting flow, the `test/` assertions behind the audit's "468 passing" claim, or the `packages/sdk`, `packages/on-chain`, `backend`, `apps/api`, `apps/web` trees (`apps/web` and `packages/ui` are excluded by instruction).
- **Unverified claims carried forward:** the FULL_CODE_AUDIT's "468 passing / 34 artifacts" and the LOOP report's 359-test figures were not re-run here; I independently confirmed only the artifact-size portion of the former. The `RiskOracle = 24500` measurement comes from the current `artifacts/` tree, which is consistent with the build-info (all 60+ sources compiled in one job) but was not regenerated, so it reflects the last local build rather than a fresh compile of the current sources.