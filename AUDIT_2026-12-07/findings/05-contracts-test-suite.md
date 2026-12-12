# 审查单元 05：apps/contracts 测试套件

All evidence is in hand. Here is the audit report.

---

# Trustworthiness audit — FidesOrigin contract test suite (`apps/contracts/test/`)

## Files read

Every file in scope was read completely, line by line (33 files). No file in `apps/contracts/test/` was skipped.

```
apps/contracts/test/
  compat-smoke.test.js              layer1/FidesCompliance.guard.test.js
  ComplianceEngine.test.js          layer1/GuardedComplianceEngine.test.js
  CompliantSmartWallet.test.js      layer1/PreTransactionGuard.test.js
  CompliantStableCoin.test.js       layer3/layer3.test.js
  debug_ce.test.js                  shared/fixtures.js
  DeploymentRefactor.test.js        shared/linkedFactories.js
  DeploymentScriptSafety.test.js
  DiamondComplianceEngine.test.js   apps/contracts/test/package.json
  FidesCompliance.extended.test.js  apps/contracts/test/hardhat-v3.cjs
  FidesCompliance.test.js
  FidesOrigin.test.js
  FidesOriginTimelock.test.js
  integration.test.js
  MerkleRiskRegistry.extended.test.js
  PolicyEngine.daily.test.js
  PolicyEngine.test.js
  QuarantineVault.test.js
  R2AuditFixes.test.js
  ReentrancyBoundaries.test.js
  RiskOracle.test.js
  RiskOracleLite.test.js
  RiskRegistry.test.js
  TestUSD.test.js
  upgrade-path.test.js
```

Cross-check sources read (read-only, for evidence): `apps/contracts/contracts/{PolicyEngine,ComplianceEngine,ComplianceViews,FidesCompliance,RiskRegistry,RiskOracle,QuarantineVault,TestUSD,MerkleRiskRegistry,FidesOriginTimelock}.sol`, `contracts/examples/CompliantStableCoin.sol`, `contracts/layer1/GuardedComplianceEngine.sol`, `contracts/layer3/{RiskRegistryV3,PolicyEngineV2}.sol`, `contracts/test/mocks/{MockPreTransactionGuard,ReentrancyOracleMocks}.sol`, `apps/contracts/hardhat.config.ts`, `apps/contracts/package.json`, `node_modules/@nomicfoundation/hardhat-ethers-chai-matchers/src/internal/matchers/{properAddress,reverted/revert,reverted/legacyReverted}.ts`, `node_modules/@openzeppelin/contracts/utils/cryptography/MerkleProof.sol`, `node_modules/ethers/lib.commonjs/contract/contract.js`, `node_modules/hardhat/src/types/hre.ts`, and the repo-root `FULL_CODE_AUDIT_2026-12-06.md` / `LOOP_AUDIT_REPORT_2026-12-06.md` (treated as unverified claims).

Scope honored: `apps/web` and `packages/ui` were not opened. No file was created, modified or deleted; the suite was not executed (read-only mandate), so all judgements below are static.

## Findings

### [P0] Upgrade authorization + timelock are never actually tested, while the test that claims to enforce them asserts only that a timestamp was stored

- Location: `apps/contracts/test/upgrade-path.test.js:381-406` (test); `apps/contracts/contracts/RiskRegistry.sol:558-569` (contract; identical shape at `ComplianceEngine.sol:205`, `FidesCompliance.sol:266`, `PolicyEngine.sol:305`)
- Code:
```js
      // Try to upgrade immediately - should fail due to timelock
      // In UUPS, _authorizeUpgrade is called during upgradeProxy.
      // We can't easily test the revert here without the proxy mechanism,
      // but we verify the timelock is set.
      const executeAfter = await riskRegistry.upgradeProposals(proposalId);
      expect(executeAfter).to.be.gt(0);
```
- Root cause: The only test named "should enforce upgrade timelock" explicitly declines to exercise the rejection. The contract gate is two-part and neither part is asserted anywhere in the suite (`grep` for `"Timelock not expired"` / `"No proposal for implementation"` across the whole test tree returns no match; every `proposeUpgrade`/`upgradeToAndCall` call in the suite is made by `owner`, the admin):
```solidity
    function _authorizeUpgrade(address newImplementation) internal override onlyRole(ADMIN_ROLE) {
        bytes32 proposalId = implementationToProposal[newImplementation];
        require(proposalId != bytes32(0), "No proposal for implementation");
        require(
            block.timestamp >= upgradeProposals[proposalId],
            "Timelock not expired"
        );
```
- Impact: A UUPS proxy whose `_authorizeUpgrade` was weakened (admin role removed, timelock comparison inverted, proposal lookup deleted) would leave this suite fully green. The headline "468 passing" therefore gives no assurance over the single most launch-blocking control in the system: who may replace the implementation, and when.
- Fix: Add three tests per UUPS contract (RiskRegistry, PolicyEngine, ComplianceEngine, FidesCompliance): (a) `upgradeToAndCall` before `upgradeTimelockDelay` elapses must revert with `"Timelock not expired"`; (b) `upgradeToAndCall` with no proposal must revert with `"No proposal for implementation"`; (c) `connect(attacker).upgradeToAndCall(...)` must revert with `AccessControlUnauthorizedAccount`. The comment "we can't easily test the revert here" is incorrect — `upgrades.upgradeProxy`/`upgradeToAndCall` on a UUPS proxy does surface `_authorizeUpgrade` reverts.
- Confidence: confirmed

### [P1] `expectRevert` helper degrades every negative assertion in the file to "did it revert at all?" — 40 call sites

- Location: `apps/contracts/test/QuarantineVault.test.js:7-23` (helper), call sites e.g. `:152-157`, `:245-250`, `:262-269` (41 occurrences of `expectRevert(`, i.e. 40 call sites)
- Code:
```js
    if (error.message.includes('Expected revert') || error.message.includes('transaction succeeded')) {
      throw error;
    }
    // Some errors come from EVM with different formatting
    if (!error.message.includes('reverted') && !error.message.includes(expectedMessage)) {
      expect.fail(`Unexpected error: ${error.message}. Expected: ${expectedMessage}`);
    }
  }
```
- Root cause: The final guard only fails when the message contains **neither** `"reverted"` **nor** the expected text. Every Hardhat/EDR revert message contains `"reverted"`, so a transaction that reverts for an entirely different reason (`InvalidAmount` instead of `InvalidAddress`, `ERC20InsufficientBalance` instead of `AccessControlUnauthorizedAccount`) silently satisfies the helper. The helper never compares the actual revert data to the expected error.
- Impact: All 40 negative assertions in the quarantine suite (role gating on deposit/release/freeze, invalid address, invalid amount, already-frozen) assert only *that* a revert happened, not *which* one. A control whose specific error changed (or a control removed and replaced by an incidental revert) leaves the suite green.
- Fix: Replace the helper with the installed matcher: `await expect(promise).to.be.revertedWithCustomError(vault, 'AccessControlUnauthorizedAccount')` and `await expect(promise).to.be.revertedWith('Some revert string')` (both are provided by `hardhat-ethers-chai-matchers`, already a dependency). If the helper must stay, change the final guard to `expect(error.message, 'wrong revert reason').to.include(expectedMessage)`.
- Confidence: confirmed

### [P1] "should enforce daily limits" passes for the wrong reason — the revert is an insufficient balance, not a limit violation

- Location: `apps/contracts/test/FidesOrigin.test.js:197-202`; mechanism at `apps/contracts/contracts/TestUSD.sol:202` vs `:220`
- Code:
```js
        it('should enforce daily limits', async function () {
            const largeAmount = ethers.parseEther('1000001');
            await expect(
                testUSD.connect(user1).transfer(user2.address, largeAmount)
            ).to.revert(ethers);
        });
```
- Root cause: `TestUSD._update` calls `super._update(from, to, amount)` (the OZ balance check) at `TestUSD.sol:202` **before** `_checkLimits(from, amount)` at `TestUSD.sol:220`. The fixture gives `user1` 10 000e18, so the 1 000 001e18 transfer fails with `ERC20InsufficientBalance` and the daily/single-limit branch is never reached.
- Impact: Deleting the entire `_checkLimits` / daily-limit logic from `TestUSD` leaves this test green. A daily-limit regression on the token is invisible to the suite; the assertion also cannot distinguish `DailyLimitExceeded` from `SingleLimitExceeded`.
- Fix: Transfer an amount that is **within** `user1`'s balance but above the configured limit — e.g. set `setRiskLimits(2, 50e18, 50e18)` and transfer `60e18` — and assert the specific error: `.to.be.revertedWithCustomError(testUSD, 'DailyLimitExceeded')`.
- Confidence: confirmed

### [P1] "should release quarantine" can execute zero assertions

- Location: `apps/contracts/test/ComplianceEngine.test.js:81-89`
- Code:
```js
    it('should release quarantine', async function () {
      await complianceEngine.connect(operator).quarantineTransaction(user1.address, user2.address, 100, issuer.address, 'Test');
      const quarantineId = (await complianceEngine.getQuarantineListLength() > 0) ? await complianceEngine.quarantineList(0) : ethers.ZeroHash;
      if (quarantineId !== ethers.ZeroHash) {
        await complianceEngine.connect(operator).releaseQuarantine(quarantineId);
        const record = await complianceEngine.getQuarantineRecord(quarantineId);
        expect(record.released).to.be.true;
      }
    });
```
- Root cause: The single assertion sits inside a conditional guard. The quarantine was just created one line above, so in practice the branch is taken — but the test is structurally incapable of failing when the list is empty, and it asserts nothing about the release path when it is not.
- Impact: The release path (`releaseQuarantine`, `ComplianceEngine.sol:280`) can be deleted/renamed and the test still passes as long as `getQuarantineListLength()` returns 0. A test that "passes" with no assertions executed also corrupts the pass-count metric used for launch sign-off.
- Fix: Drop the conditional and assert unconditionally: `const quarantineId = await complianceEngine.quarantineList(0);` then `expect(record.released).to.be.true;` — and add a second assertion that `getQuarantineListLength()` no longer grows / the record's `releasedAt` is set.
- Confidence: confirmed

### [P1] "should allow transaction when Guard disabled" contains no assertion

- Location: `apps/contracts/test/layer1/FidesCompliance.guard.test.js:88-101`
- Code:
```js
      // Should allow even sanctioned address when disabled
      const [allowed] = await fidesCompliance.previewTransaction(
        user1.address, sanctioned.address, 100, ethers.ZeroAddress, 0
      );
      // Note: RiskRegistry may still block, but Guard won't
      // This just verifies Guard is not interfering
    });
```
- Root cause: `allowed` is destructured and then discarded. The test asserts only `guardEnabled() === false` (line 93) — the property the title claims (a sanctioned transfer is allowed while the Guard is off) is never checked.
- Impact: A fail-closed regression in `previewTransaction` (i.e. the Guard still blocking, or the sanctioned address wrongly allowed) is not detected by this test. The sibling test "should enable Guard and block sanctioned address" (`FidesCompliance.guard.test.js:76-86`) covers the enabled direction only.
- Fix: `expect(allowed).to.be.true;` and, to make the point meaningful, assert the same call **with** the Guard enabled returns `false` in the same test.
- Confidence: confirmed

### [P1] `debug_ce.test.js` is a leftover debug file with zero assertions that still counts as one "passing" test

- Location: `apps/contracts/test/debug_ce.test.js:6-20` (whole file)
- Code:
```js
describe('Debug CE', function () {
  it('debug', async function () {
    const fixture = await deployFidesOriginFixture();
    const ce = fixture.complianceEngine;
    console.log('typeof riskOracle:', typeof ce.riskOracle);
    console.log('typeof riskRegistry:', typeof ce.riskRegistry);
    console.log('typeof policyEngine:', typeof ce.policyEngine);
```
- Root cause: The only `it()` block contains no `expect(...)`; every risky call is wrapped in `try/catch` that swallows the error (`catch(e) { console.log('riskOracle error:', e.message); }`). It cannot fail for any reason.
- Impact: It inflates the reported "468 passing" figure by one and creates noise in every run (console output). More importantly it signals that debugging scaffolding was never cleaned up, which weakens confidence that other files were reviewed.
- Fix: Delete `apps/contracts/test/debug_ce.test.js` (or convert it into a real smoke assertion, e.g. `expect(await ce.getAddress()).to.properAddress`).
- Confidence: confirmed

### [P1] "should V1 → V2 upgrade be blocked (incompatible storage layout)" never attempts the blocked upgrade

- Location: `apps/contracts/test/upgrade-path.test.js:27-52`
- Code:
```js
      // The upgrade should work at the proxy level but data would be corrupted.
      // In this test we verify the V2 contract can be deployed but warn about the path.
      const riskRegistryV2Impl = await RiskRegistryV2.deploy();
      await riskRegistryV2Impl.waitForDeployment();
      expect(await riskRegistryV2Impl.VERSION()).to.equal('2.0.0');
```
- Root cause: The test deploys the V2 implementation as a **standalone contract** and asserts its `VERSION()`. The proxy is never touched, no upgrade is attempted, and no storage-layout incompatibility is detected. The in-test comment ("We test this by trying to call initializeV2 which would fail on V1 layout") describes an action the body does not perform.
- Impact: The storage-layout upgrade guard is entirely unverified: if the layout guard in `RiskRegistry` were removed or the V2 layout were made compatible, nothing in the suite would notice. The test title asserts a security property ("blocked") that the body never exercises.
- Fix: Attempt the upgrade against the proxy and assert the revert, e.g. `await expect(upgrades.upgradeProxy(riskRegistry, await riskRegistryV2Impl.getAddress())).to.be.rejected` plus an explicit assertion on the emitted revert reason; or rename the test to "deploys RiskRegistryV2 implementation with VERSION 2.0.0" to match what it does.
- Confidence: confirmed

### [P1] "should not allow external modification of history" never modifies anything

- Location: `apps/contracts/test/MerkleRiskRegistry.extended.test.js:439-443`
- Code:
```js
        it('should not allow external modification of history', async function () {
            const history = await registry.getMerkleRootHistory();
            // history is memory copy, modifications don't affect storage
            expect(history.length).to.equal(1);
        });
```
- Root cause: The test reads the history and asserts its length. No mutation is attempted, so the property named by the title (history is not externally mutable) is never exercised. The length assertion is also fragile: the preceding test in the same `describe` pushes two extra roots, so `history.length === 1` depends on test ordering and on the block-scoped `beforeEach` state.
- Impact: If `getMerkleRootHistory()` ever returned a live storage reference, or if the root history became writable, nothing here would catch it. The test also breaks if the sibling test's ordering changes.
- Fix: Mutate a copy and re-read: `const h = await registry.getMerkleRootHistory(); h[0] = ethers.ZeroHash; expect((await registry.getMerkleRootHistory())[0]).to.not.equal(ethers.ZeroHash);` — and assert the length against the value observed in the same test rather than a hard-coded `1`.
- Confidence: confirmed

### [P1] `getWalletPolicy(...)` is a struct — `to.not.be.null` can never fail

- Location: `apps/contracts/test/upgrade-path.test.js:285`; `apps/contracts/test/DeploymentRefactor.test.js:36`
- Code:
```js
      expect(await upgraded.getWalletPolicy(ethers.ZeroAddress)).to.not.be.null;
```
- Root cause: `ComplianceEngine.getWalletPolicy(address)` (`ComplianceEngine.sol:591`) returns a **struct** (`external pure`). A decoded struct is an object and is never `null`; chai's `null` assertion passes for any non-null value. The assertion therefore holds even if every field of the policy were zeroed.
- Impact: Both "upgrade preserves state" tests (data preservation across a UUPS upgrade) claim to verify wallet-policy preservation but assert nothing about the policy's contents.
- Fix: Assert the fields, e.g. `const p = await upgraded.getWalletPolicy(addr); expect(p.maxTxAmount).to.equal(expected); expect(p.allowHighRisk).to.equal(false);` after setting a non-default policy before the upgrade.
- Confidence: confirmed

### [P1] Deposit/release integration assertion is a tautology (`gte` against an untouched 10 000-token balance)

- Location: `apps/contracts/test/integration.test.js:85-87`
- Code:
```js
      await quarantineVault.connect(owner).releaseFunds(recordId);

      expect(await testUSD.balanceOf(user1.address)).to.be.gte(amount);
```
- Root cause: `amount` is `ethers.parseEther('100')` while `user1` holds 10 000e18 from the fixture. `gte(amount)` is true before the deposit, during it, and after the release. The neighbouring assertion at `integration.test.js:81` (`balanceOf(vault) === amount`) is the meaningful one; the user-side assertion adds nothing.
- Impact: A release that paid out nothing, or paid out the wrong amount, would not be detected here. The suite's only end-to-end deposit→release round-trip is effectively unchecked on the receiving side.
- Fix: Capture the balance before the deposit and assert the delta: `const before = await testUSD.balanceOf(user1.address); ... expect(await testUSD.balanceOf(user1.address)).to.equal(before);` (net-zero round trip), or assert `equal(before + amount)` if the fee model pays out.
- Confidence: confirmed

### [P1] "should cancel upgrade proposal by overwriting" only asserts that a new proposal id was minted

- Location: `apps/contracts/test/upgrade-path.test.js:371-378`; contract behaviour at `apps/contracts/contracts/RiskRegistry.sol:537-547`
- Code:
```js
      // After cooldown, can propose again (overwriting old proposal)
      await network.provider.send('evm_increaseTime', [86401]); // 1 day + 1 second
      await network.provider.send('evm_mine');

      const tx2 = await riskRegistry.connect(owner).proposeUpgrade(newImpl);
      const receipt2 = await tx2.wait();
      const event2 = receipt2.logs.find((l) => l.fragment && l.fragment.name === 'UpgradeProposed');
      expect(event2.args[0]).to.not.equal(proposalId); // New proposalId due to different timestamp
```
- Root cause: The proposal id embeds `block.timestamp` and `block.number` (`RiskRegistry.sol:534`), so the assertion `event2.args[0] !== proposalId` holds by construction. The property the title claims — that the **old** proposal is invalidated — is never checked: the contract deletes `upgradeProposals[existingProposalId]` at `RiskRegistry.sol:545`, but the test never reads `upgradeProposals(proposalId)` afterwards. The proposal also targets a random EOA (`ethers.Wallet.createRandom().address`, `validAddress` only rejects the zero address — `RiskRegistry.sol:158-164`), so no real implementation is ever involved.
- Impact: If `proposeUpgrade` stopped deleting the superseded proposal, the old proposal would remain executable and this test would still pass — a stale upgrade window that an admin could execute later.
- Fix: After the overwrite assert `expect(await riskRegistry.upgradeProposals(proposalId)).to.equal(0)` (proposal invalidated) and `expect(await riskRegistry.upgradeProposals(event2.args[0])).to.be.gt(0)`; additionally assert that an upgrade attempt with the *old* proposal is rejected. Use a deployed implementation address instead of a random EOA.
- Confidence: confirmed

### [P2] A test named "revert whole batch atomically" asserts the opposite of atomicity

- Location: `apps/contracts/test/R2AuditFixes.test.js:56-66`; contract at `apps/contracts/contracts/QuarantineVault.sol:480` (`batchReleaseFunds` emits `BatchReleaseFailed` and continues)
- Code:
```js
    it('should revert whole batch atomically on failing ERC20 transfer (no partial state)', async function () {
      // 将 vault 紧急暂停，模拟转账路径异常：批量调用应整体 revert（暂停检查在转账前）
      await vault.emergencyPause();
      // 暂停后 totalQuarantinedAmount 不变
      const before = await vault.totalQuarantinedAmount();
      await expect(vault.batchReleaseFunds([recordId1])).to.not.revert(ethers); // 暂停时逐条 emit failed 并 continue
```
- Root cause: The test pauses the vault and asserts the batch **does not revert** and that state is unchanged — i.e. it verifies per-record skip semantics. The inline Chinese comment even states "暂停时逐条 emit failed 并 continue". No failing ERC20 transfer is ever simulated, so the "failing ERC20 transfer" scenario in the title is never reached.
- Impact: The batch-release accounting semantics (partial releases inside one batch, `totalQuarantinedAmount`/`totalReleased` bookkeeping, `BatchReleaseFailed` reasons) are not covered by the test that claims to cover them. A regression that released funds for a record whose ERC20 transfer failed would not be caught here.
- Fix: Either rename the test to "continues past per-record failures and leaves state unchanged when paused" and assert the `BatchReleaseFailed` event with its reason, or add a real failing-transfer case using a mock token whose `transfer` reverts, then assert the batch's partial-success accounting (`totalReleased`, `tokenQuarantinedAmount[token]`).
- Confidence: confirmed

### [P2] "should use engine decision when engine is set" never consults the PolicyEngine — it passes on the local issuer policy

- Location: `apps/contracts/test/FidesCompliance.extended.test.js:131-155`
- Code:
```js
      const [allowed] = await fidesCompliance.evaluateTransaction.staticCall(
        addr1.address,
        addr2.address,
        ethers.parseEther('1'),
        dummyToken,
        deadline
      );
      expect(allowed).to.be.false;
```
- Root cause: The policy is set on `complianceEngine` for `dummyToken`, and `FidesCompliance.evaluateTransaction` delegates to `ComplianceEngine.validateTransfer(...)`, which calls `ComplianceViews.evaluateTransfer` with `includePolicyHooks = false` (`ComplianceEngine.sol:413`). The PolicyEngine — the component the title calls "the engine" — is therefore never consulted; the block comes from the local issuer policy's `maxTxAmount = 0.5e18` versus the 1e18 transfer.
- Impact: The wiring between `FidesCompliance` and `PolicyEngine` — the part that actually needs an integration test — is unverified. A regression that disables the PolicyEngine path would leave this test green, and the test gives a false impression of engine coverage.
- Fix: Configure the block in the **PolicyEngine** (e.g. `setWalletPolicy` / a rule / a sanctioned address) with `maxTxAmount` left unlimited on `complianceEngine`, then assert `allowed === false`; add the complementary case where the PolicyEngine allows and the local policy blocks, to prove which layer decided.
- Confidence: confirmed

### [P2] Batch execution is only simulated with `staticCall` — no state change is verified

- Location: `apps/contracts/test/CompliantSmartWallet.test.js:121-145`
- Code:
```js
      ];

      const results = await wallet.connect(walletOwner).executeBatch.staticCall(ops);
      expect(results.length).to.equal(2);
```
- Root cause: `staticCall` executes nothing; the only assertion is that two results came back. The batch's actual effects (ETH/token transfers, compliance gating per op, partial-failure behaviour) are never observed.
- Impact: The wallet's multi-operation path — a prime target for a batch exploit — is untested. A batch that silently drops operations, or executes them out of order, or skips compliance for op #2, would still pass.
- Fix: Send the transaction (`await wallet.connect(walletOwner).executeBatch(ops)`) and assert the resulting balances/events, plus a negative case (one op blocked by the guard) asserting that op ordering and the failure semantics are as specified.
- Confidence: confirmed

### [P2] `ComplianceCheckFailed` cannot distinguish which enforcement layer rejected the transfer

- Location: `apps/contracts/test/CompliantStableCoin.test.js:67-72`; contract `apps/contracts/contracts/examples/CompliantStableCoin.sol` (`_checkCompliance` and `mint` both wrap the engine call in `try/catch` and rethrow `ComplianceCheckFailed`)
- Code:
```js
    it('should BLOCK transfer exceeding maxTxAmount', async function () {
      await stableCoin.connect(owner).toggleCompliance(true);
      const maxTx = (await stableCoin.policy()).maxTxAmount;
      await expect(
        stableCoin.connect(user1).transfer(user2.address, maxTx + 1n)
      ).to.be.revertedWithCustomError(stableCoin, 'ComplianceCheckFailed');
    });
```
- Root cause: `CompliantStableCoin` has two enforcement layers — its own local policy (`maxTxAmount`/`dailyLimit`) and the `ComplianceEngine` hook — and both surface as the same `ComplianceCheckFailed` custom error. The test asserts the error name only, so it does not prove which layer blocked the transfer.
- Impact: If the engine hook stopped rejecting (e.g. `preTransferHook` swallowed the failure), this test would still pass as long as the local policy also blocks. Conversely a local-policy bypass would be masked by the engine.
- Fix: Disable the local layer for the engine case (`setLocalPolicyEnabled(false)`) and vice-versa, so each assertion pins one layer; additionally assert the `string` argument of `ComplianceCheckFailed` (the contract passes a message such as `"Exceeds max transaction amount"`).
- Confidence: confirmed

### [P2] `verifyAddressWithSignature` — signature verification with expiry and role gating — is never tested

- Location: `apps/contracts/contracts/MerkleRiskRegistry.sol:213-240` (function under test); no occurrence of `verifyAddressWithSignature` anywhere in `apps/contracts/test/`
- Code:
```solidity
    function verifyAddressWithSignature(
        address addr,
        uint256 riskScore,
        uint8 riskTier,
        bytes32[] calldata proof,
        bytes calldata signature,
        address signer,
        uint256 deadline
    ) external onlyRole(RELAYER_ROLE) nonReentrant whenNotPaused returns (bool) {
```
- Root cause: The merkle-proof suite covers `verifyAddress` and `batchVerify` but not the signature variant, which adds EIP-191 domain separation, a `signer` identity, a `deadline` ("Signature expired") and `RELAYER_ROLE` gating.
- Impact: The merkle path that a relayer would use in production — including its replay/expiry window — has zero coverage. A replayable or ungated signature verifier would ship green.
- Fix: Add: (a) a valid signature verifies true; (b) an expired `deadline` reverts with `"Signature expired"`; (c) a signature from a different signer/`chainId` is rejected; (d) a non-`RELAYER_ROLE` caller is rejected.
- Confidence: confirmed

### [P2] `RiskOracle` admin surface has no negative test, and one deadline test uses wall-clock time

- Location: `apps/contracts/test/RiskOracle.test.js:113-117` and `:185-189`; contract `apps/contracts/contracts/RiskOracle.sol:96` / `:103` (`onlyRole(ADMIN_ROLE)`)
- Code:
```js
    it('should reject expired deadline', async function () {
      const expiredDeadline = Math.floor(Date.now() / 1000) - 1;
      await expect(
        riskOracle.connect(user1).submitOracleResponse(user2.address, 50, 1, false, expiredDeadline)
      ).to.be.revertedWithCustomError(riskOracle, 'DeadlineExpired');
    });
```
- Root cause: Two issues in one file. (1) `setRequiredConfirmations`, `addAuthorizedOracle` and `removeAuthorizedOracle` are `onlyRole(ADMIN_ROLE)`, but every test calls them with the default signer (the deployer/admin) — no test attempts them as a non-admin. (2) The deadline is derived from the host wall clock (`Date.now()`), while the contract compares against `block.timestamp`; the two diverge whenever the local chain's genesis timestamp drifts from the host clock.
- Impact: Removing the admin gate from the oracle-management functions (which controls who can change the consensus threshold and who may vote) would not be detected. The deadline test is time-dependent and can flip between passing and failing depending on machine/chain clock alignment.
- Fix: Add `connect(user2).setRequiredConfirmations(2)` / `addAuthorizedOracle(...)` / `removeAuthorizedOracle(...)` expecting `AccessControlUnauthorizedAccount`, and replace `Math.floor(Date.now()/1000) - 1` with `(await ethers.provider.getBlock('latest')).timestamp - 1`.
- Confidence: confirmed

### [P2] Diamond `proposeDiamondCut` timelock (48 h) has no negative test, and the "owner" test asserts facet count

- Location: `apps/contracts/test/DiamondComplianceEngine.test.js:177-182` (owner test) and the `DiamondCut` describe (propose → `+48h` → cut) with no rejection case
- Code:
```js
    it('should set contract owner correctly', async function () {
      // owner() is not directly exposed, but diamondCut should be restricted
      const loupe = await ethers.getContractAt('DiamondLoupeFacet', await diamond.getAddress());
      const facets = await loupe.facets();
      expect(facets.length).to.be.gte(6);
    });
```
- Root cause: The test's title promises an ownership assertion; the body asserts the facet count — the same assertion as the sibling test at `:172-175` — and the comment explicitly punts on the real check ("diamondCut should be restricted"). The diamond's own 48-hour `proposeDiamondCut` delay is exercised only in the happy path (propose → advance 48 h → execute); the rejection before the delay is never attempted.
- Impact: Diamond cut authorization and its timelock are unverified: a cut executed immediately (or by a non-owner) would not be caught, and the "owner is set correctly" claim in the suite name is not actually tested.
- Fix: Assert the owner through a facet that exposes it (e.g. `DiamondLoupeFacet.owner()` or the admin facet's owner getter), and add a negative test: `executeDiamondCut` before `+48h` must revert, and `connect(attacker).executeDiamondCut(...)` must revert.
- Confidence: confirmed

### [P2] Fixture grants `COMPLIANCE_ENGINE_ROLE` to the owner, weakening the "only callable by ComplianceEngine" test

- Location: `apps/contracts/test/shared/fixtures.js:69-70`; `apps/contracts/test/PolicyEngine.test.js:211-215`
- Code:
```js
  // 5b. Grant ComplianceEngine role to owner (for testing recordTransfer directly)
  await policyEngine.connect(owner).grantRole(COMPLIANCE_ENGINE_ROLE, owner.address);
```
- Root cause: The owner (the admin) is deliberately given the role that is supposed to be exclusive to the `ComplianceEngine` contract, so the test named "should record transfer (only callable by ComplianceEngine)" is executed by the owner, not by the engine. The negative companion test (`PolicyEngine.test.js:217-221`) uses `user1` and is valid, but the positive test does not exercise the intended caller.
- Impact: The privileged path that spends daily limits is exercised only by a human-controlled signer; the contract-to-contract call (engine → policy engine) that actually happens in production is never executed by any test, so a broken `COMPLIANCE_ENGINE_ROLE` grant to the engine address would go unnoticed.
- Fix: Keep the owner grant only if a dedicated test needs it; otherwise have the positive test perform a real transfer through `ComplianceEngine` (or `FidesCompliance`) and assert `policyEngine.dailySpent(...)` afterwards, so the engine's role grant is what is being tested.
- Confidence: confirmed

### [P2] `R2AuditFixes.test.js` shares one deployment across the whole file and restores mutated state by hand

- Location: `apps/contracts/test/R2AuditFixes.test.js:18-22` (`before`, not `beforeEach`) and the manual restores in F-04/F-06/F-13
- Code:
```js
  before(async function () {
    const f = await deployFidesOriginFixture();
    C = f;
    ({ owner, oracle, operator, admin, user1, user2, user3, attacker } = f);
  });
```
- Root cause: A single deployment is shared by all tests in the file; several tests then mutate global state (e.g. `minRiskScoreForQuarantine`, the whitelist, `setPolicyEngineHooksEnabled`) and restore it by hand, and one advances the chain clock by 48 h + 3700 s. The file's ordering therefore matters: an assertion that depends on "today's" limits can pass or fail depending on which test ran before it.
- Impact: Order-dependent flakiness and false assurance: a test may pass only because a previous test restored state, and re-running a single test in isolation (`--grep`) can produce a different result. The vault sub-describe does redeploy in a `beforeEach` (`:28-43`), which hides the pattern in part of the file.
- Fix: Use `beforeEach` for the fixture in this file, or make every mutating test self-contained (capture and restore inside the test, and use `time.increase` + a local snapshot rather than a shared clock). Avoid relying on the shared `before` for state isolation.
- Confidence: confirmed

### [P2] `hardhat-v3.cjs` monkey-patches `Module._load` process-wide, keyed on any path containing `/test/`

- Location: `apps/contracts/test/hardhat-v3.cjs:55-64`
- Code:
```js
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'hardhat' && parent?.filename && /[\\/]test[\\/]/.test(parent.filename)) {
    return { ethers, upgrades, network, artifacts };
  }
  if (request === '@nomicfoundation/hardhat-network-helpers' && parent?.filename && /[\\/]test[\\/]/.test(parent.filename)) {
    return { time };
  }
```
- Root cause: The patch is installed globally and never uninstalled; the path predicate `/[\\/]test[\\/]/` matches any file under any directory named `test` — including `apps/contracts/contracts/test/mocks/` and any future directory. Any module loaded from such a path that requires `hardhat` receives the fake `{ ethers, upgrades, network, artifacts }` object instead of the real runtime environment.
- Impact: Harness fragility: the shim silently substitutes a hand-rolled `network`/`artifacts` proxy for the real HRE in any file under a `test/` path, so a helper added later (e.g. a mock under `contracts/test/`) can receive a partially-initialised `connection` (the `before()` hook at `:43-48` sets `connection` asynchronously, and `network`/`artifacts` are proxies over it).
- Fix: Narrow the predicate to this directory (e.g. `parent.filename.startsWith(__dirname)`) and/or install the patch inside a Mocha root hook that restores `Module._load` in `after()`. Consider migrating to the real Hardhat 3 HRE import instead of a loader shim.
- Confidence: confirmed

### [P2] A unit-suite test spawns a full `hardhat run` deployment and writes into the repository tree

- Location: `apps/contracts/test/DeploymentScriptSafety.test.js:30-48`
- Code:
```js
  it('completes the canonical deployment on an isolated local chain', function () {
    this.timeout(120000);
    const hardhatPackage = require.resolve('hardhat/package.json');
    const hardhatCli = path.join(path.dirname(hardhatPackage), require(hardhatPackage).bin.hardhat);
    const result = spawnSync(process.execPath, [
      hardhatCli, 'run', 'scripts/deploy-full.js', '--network', 'hardhat',
```
- Root cause: The test forks a child process that recompiles/loads the whole contract set, runs the full deployment, and writes `deployments/hardhat-latest.json` into the repo, with a 110–120 s timeout, inside a unit test file. It depends on a compiled build, a working local chain and a writable repo path.
- Impact: Environment-coupled, slow and side-effecting: it will fail on a machine without a build artifact, will dirty the working tree during `npm test`, and its 120 s budget is close to the 60 s mocha timeout configured in `hardhat.config.ts` (`test: { mocha: { timeout: 60000 } }`) — the per-test `this.timeout(120000)` overrides it, but the child process budget does not. A test that mutates the repository during a test run is also a poor fit for CI isolation.
- Fix: Move this case into a separate `scripts/` or `e2e/` job with its own timeout and output directory, and have it write to a temporary directory rather than `deployments/`.
- Confidence: confirmed

### [P2] 4 of the 468 "passing" tests target contracts that are explicitly marked non-authoritative

- Location: `apps/contracts/test/layer3/layer3.test.js:5-17`; contract headers `apps/contracts/contracts/layer3/RiskRegistryV3.sol:4-6` and `layer3/PolicyEngineV2.sol:4-6`
- Code:
```solidity
/**
 * @dev [L-10 FIX] DEPRECATED — 非权威版本，仅保留供历史部署参考。
 *      权威生产合约集见仓库根 DEPLOYED.md；新集成请勿使用本合约。
 */
```
- Root cause: `layer3/layer3.test.js` deploys `RiskRegistryV3` and `PolicyEngineV2`, which their own source declares deprecated and non-authoritative. The tests pass, so they count toward the headline number, but they exercise code the deployment script no longer uses.
- Impact: Four tests of the 468 (0.9 %) give assurance about a contract set that is not deployed. Combined with the zero-assertion `debug_ce.test.js` test, the headline count overstates launch-relevant coverage by at least five.
- Fix: Move `layer3/` tests to a `legacy/` directory excluded from the default run, or delete them along with the deprecated contracts, and report the test count for the authoritative contract set only.
- Confidence: confirmed

### [P2] Merkle "verification" test passes an empty proof, so it only re-checks leaf hashing

- Location: `apps/contracts/test/DeploymentRefactor.test.js:9-22`
- Code:
```js
    const [valid, compliant] = await complianceEngine.verifyMerkleRisk(owner.address, 20, 1, [], leaf);
    expect(valid).to.equal(true);
    expect(compliant).to.equal(true);
    const [, blocked] = await complianceEngine.verifyMerkleRisk(owner.address, 80, 1, [], leaf);
    expect(blocked).to.equal(false);
```
- Root cause: The proof argument is `[]`. `MerkleProof.verify` with an empty proof returns the leaf itself, which trivially equals the root — so the assertion confirms only that the leaf hash is deterministic. No multi-leaf tree, no sibling path, no tampered-leaf rejection is exercised here.
- Impact: The test titled "preserves Merkle verification" gives false assurance about Merkle verification. The genuine proof test lives in `MerkleRiskRegistry.extended.test.js` (which builds a real tree and matches the contract's commutative hashing) — this one does not, and the suite's aggregate Merkle coverage is therefore much thinner than the file names suggest.
- Fix: Build a 2–4 leaf tree in this test too and pass a real sibling path, plus a negative case with a mutated leaf; or drop the duplicate and keep only `MerkleRiskRegistry.extended.test.js`'s version.
- Confidence: confirmed

### [P2] Gas-ceiling assertion on a state-changing call is brittle and does not test a property

- Location: `apps/contracts/test/MerkleRiskRegistry.extended.test.js:484-489`
- Code:
```js
        it('should estimate gas for state-changing operations', async function () {
            // Only state-changing functions consume gas
            const newRoot = ethers.keccak256(ethers.toUtf8Bytes('gas test root'));

            const gasEstimate = await registry.updateMerkleRoot.estimateGas(newRoot);
            expect(gasEstimate).to.be.lt(100000); // Should be reasonable
        });
```
- Root cause: A hard-coded gas ceiling on `estimateGas` is sensitive to compiler settings (the project builds with `viaIR` and Solidity 0.8.26), to the number of stored history entries, and to EDR's gas accounting — none of which is the property under test. The test also performs no state change.
- Impact: A routine compiler or config change can turn the suite red without any behavioural change (false alarm), and conversely the assertion says nothing about correctness.
- Fix: Remove the gas assertion, or convert it into a relative check (e.g. the root update costs less than N× the cost of a second root update) that tolerates compiler drift, and move true gas budgets into a separate opt-in benchmark job.
- Confidence: confirmed

### [P2] Mixed provider APIs for time travel: the legacy `network.provider.send(method, params)` shape is load-bearing in many suites

- Location: e.g. `apps/contracts/test/upgrade-path.test.js:372-373`, `apps/contracts/test/RiskOracle.test.js:198-199`, `apps/contracts/test/FidesOrigin.test.js:136-137` (legacy shape) versus `apps/contracts/test/CompliantStableCoin.test.js:115-116`, `apps/contracts/test/DeploymentRefactor.test.js:32-33` (ethers v6 shape)
- Code:
```js
      await network.provider.send('evm_increaseTime', [86401]); // 1 day + 1 second
      await network.provider.send('evm_mine');
```
- Root cause: Under the `hardhat-v3.cjs` shim, `network` is a proxy over `connection` and `network.provider` resolves to `connection.provider` (`hardhat-v3.cjs:33`). Whether that object still supports the Hardhat-2 two-argument `send(method, params)` form under Hardhat 3.24 / EDR is not guaranteed by the type contract, while `ethers.provider.send(...)` (EIP-1193 `request`) is. The suite mixes both conventions, so the shim's behaviour is load-bearing for a large number of time-dependent assertions.
- Impact: Time-travel is the backbone of the timelock, cooldown and daily-limit tests. If the legacy shape silently no-ops or throws on a Hardhat/EDR upgrade, dozens of assertions could pass against a chain whose clock never moved (or fail spuriously). This cannot be settled without running the suite.
- Fix: Standardise on `ethers.provider.send('evm_increaseTime', [...])` (or the `time` helper already shimmed from `hardhat-network-helpers`) across all suites, and add a sanity assertion in one file that the chain timestamp actually advanced.
- Confidence: suspicious

### [P3] Stale "SKIP REASON" comments in the PolicyEngine suite now contradict the contract

- Location: `apps/contracts/test/PolicyEngine.test.js:115-118` and `:134-137`
- Code:
```js
    // SKIP REASON: evaluateOperation returns FLAG_FOR_REVIEW instead of BLOCK for sanctioned addresses.
    // Root cause: evaluateTransfer checks risk score/tier but doesn't explicitly check sanctioned flag.
    // Fix required: Add sanctioned address check in evaluateTransfer or evaluateOperation before risk evaluation.
    // TODO: Implement in next contract upgrade — sanctioned check should short-circuit to BLOCK.
```
- Root cause: The comments describe a defect that no longer exists: `PolicyEngine._evaluateTransfer` (`PolicyEngine.sol:536`) now checks `riskRegistry.isSanctioned(from) || riskRegistry.isSanctioned(to)` and returns `BLOCK`, and the wallet-policy branch now exists (`setWalletPolicy`, `PolicyEngine.sol:705`). The assertions at `:131` (BLOCK) and the wallet-policy test therefore do pass — the comments are simply wrong.
- Impact: A reviewer reading the suite is told two security properties are unimplemented, which is false; and a future maintainer may "fix" the contract to match the comment (e.g. re-adding a `FLAG_FOR_REVIEW` path) or may skip these tests as known-broken.
- Fix: Delete the four `SKIP REASON` blocks and replace them with the reason the test now passes (e.g. "sanctioned check short-circuits to BLOCK in `_evaluateTransfer`").
- Confidence: confirmed

### [P3] Stale comment claims `ComplianceEngine.preTransferHook` does not exist — it does

- Location: `apps/contracts/test/CompliantStableCoin.test.js:157-160`
- Code:
```js
    it('should allow transfer after KYC verification', async function () {
      // Compliance must stay disabled because ComplianceEngine.preTransferHook
      // does not exist. KYC verification itself was tested above.
```
- Root cause: `ComplianceEngine.preTransferHook` exists (`ComplianceEngine.sol:500`, delegating to `ComplianceViews.preTransferHook`), and the fixture re-enables compliance for the transfer tests (`CompliantStableCoin.test.js:38-40`), so the engine hook **is** exercised by this test. The comment is simply out of date.
- Impact: Misleads reviewers about which layers are under test and invites someone to disable compliance in a test that is supposed to cover the engine path.
- Fix: Update the comment to state that compliance is enabled and the engine hook is expected to allow the transfer (both `user1`/`user2` have low-risk profiles set at `:26-27`).
- Confidence: confirmed

### [P3] Stale comment claims the vault's admin role is renounced, so all role functions are dead code

- Location: `apps/contracts/test/QuarantineVault.test.js:651-652`
- Code:
```js
    // TODO: fix contract bug - all role management functions require DEFAULT_ADMIN_ROLE,
    // which is permanently renounced in constructor. These functions are dead code.
```
- Root cause: The constructor of `QuarantineVault` deliberately **keeps** `DEFAULT_ADMIN_ROLE` for `msg.sender` ("Previously renounced, but that made all grant/revokeRole functions dead code"), so the role-management functions are live and the tests at `:654-659` do exercise them.
- Impact: The comment inverts the truth about a privileged control and would cause a reviewer to skip the role-management area as untestable dead code.
- Fix: Replace the TODO with a note that the deployer keeps `DEFAULT_ADMIN_ROLE` by design.
- Confidence: confirmed

### [P3] `.to.properAddress` without `.to.be.` — asserts, but reads as a no-op and is easy to misread

- Location: `apps/contracts/test/FidesOrigin.test.js:42`
- Code:
```js
            expect(await riskRegistry.getAddress()).to.properAddress;
```
- Root cause: `properAddress` is registered as a chai **property** (`Assertion.addProperty`), so property access does trigger the assertion and the test is not vacuous — but the expression evaluates to `undefined`, so it reads like a statement with no effect and will not be flagged by anyone skimming.
- Impact: Low. It does assert. The risk is that a future maintainer copies the pattern into a place where the property does not exist and the assertion silently becomes a no-op.
- Fix: `expect(await riskRegistry.getAddress()).to.be.properAddress;`
- Confidence: confirmed

### [P3] `expect(result).to.not.be.empty` never compares the returned value

- Location: `apps/contracts/test/CompliantSmartWallet.test.js:79-84`
- Code:
```js
      const result = await wallet.connect(walletOwner).callContract.staticCall(
        await testToken.getAddress(),
        0,
        data
      );
      expect(result).to.not.be.empty;
```
- Root cause: The call is made against `testToken`'s `name()`; the assertion only checks the string is non-empty, never that it equals the expected token name. A wrong-target or mis-decoded return would pass.
- Impact: Low but real: the wallet's `callContract` return-value plumbing is unverified (also note it is a `staticCall`, so nothing is executed).
- Fix: `expect(result).to.equal(await testToken.name());`
- Confidence: confirmed

### [P3] Several test names promise an assertion the body does not make

- Location: `apps/contracts/test/FidesCompliance.test.js:53-56`, `apps/contracts/test/TestUSD.test.js:104-108`, `apps/contracts/test/FidesOriginTimelock.test.js` ("should have correct roles" fetches `proposerRole` but never asserts it), `apps/contracts/test/DiamondComplianceEngine.test.js` ("should track total checks, blocked, and quarantined counts" asserts only `totalChecks`)
- Code:
```js
  describe('Upgrade', function () {
    it('should allow admin to authorize upgrade', async function () {
      expect(await fidesCompliance.hasRole(await fidesCompliance.ADMIN_ROLE(), owner.address)).to.be.true;
    });
  });
```
- Root cause: Titles drift from bodies: the "authorize upgrade" test checks only that the owner holds a role and performs no upgrade; the "high-balance users" faucet test asserts `FaucetAlreadyUsed` (a one-time-use check) with the test's own comment admitting "contract checks usage, not balance"; the diamond counters test asserts only one of the three counters named.
- Impact: Reading the test names gives a false map of coverage; a reviewer counting titles would credit coverage that does not exist.
- Fix: Rename to the actual property, or add the missing assertions (e.g. exercise `upgradeToAndCall` as admin and as non-admin; assert `blocked`/`quarantined` counters; assert `hasRole(proposerRole, owner)`).
- Confidence: confirmed

## Cross-module notes

- **The "468 passing" claim in `FULL_CODE_AUDIT_2026-12-06.md:114` is arithmetically reproducible but overstates launch coverage.** A census of `it()` calls across the 33 files sums to exactly 468, matching the headline. However: 1 of those 468 (`debug_ce.test.js`) contains **zero assertions**; 4 (`layer3/layer3.test.js`) test contracts whose own headers say "DEPRECATED — 非权威版本"; at least 5 more execute zero assertions or only conditional ones (ComplianceEngine release-quarantine, guard-disabled, `expectRevert`-weakened access-control checks, `getWalletPolicy(...).to.not.be.null`). The headline number therefore overstates the number of meaningful, production-contract assertions by roughly 3–5 %, and materially understates the upgrade-authorization gap.
- **No test file is excluded, skipped or focused.** `grep` for `\.only\b|\.skip\b|xdescribe|xit\(` over `apps/contracts/test/` returns nothing, there is no `.mocharc*` anywhere in the repo, and `apps/contracts/hardhat.config.ts` sets only `test: { mocha: { timeout: 60000 } }` with no `grep`/`exclude`. So the whole tree really does run — the risk here is not exclusion but weak assertions.
- **Two divergent risk-tier implementations coexist, and the tests cannot see the difference.** `ComplianceViews.checkRisk` blocks on raw score thresholds (>= 80 "High risk", >= 95 "Critical"), while `PolicyEngine._evaluateTransfer` decides on the `RiskRegistry.RiskTier` enum plus `allowHighRisk`/`allowMediumRisk` flags (`PolicyEngine.sol:536`). The suite asserts against both worlds (`ComplianceEngine.test.js` asserts "Max tx"/"Daily limit exceeded"/"Transfer allowed" strings from `ComplianceViews`, `PolicyEngine.test.js` asserts tier-based decisions), so a divergence between the two engines would not be flagged. Worth a dedicated cross-engine consistency test.
- **Deadline upper bound is enforced on only one of the two entry points.** `FidesCompliance.checkAndExecuteTransaction` rejects `deadline > now + MAX_DEADLINE_DURATION` (5 minutes, `FidesCompliance.sol:551`), but `FidesCompliance.evaluateTransaction` (`:463`) and `previewTransaction` (`:379`) only reject an *expired* deadline. The suite tests the upper bound only on the executing path (`FidesCompliance.extended.test.js`, `now + 600` → `DeadlineExpired`); no test asserts that the preview path accepts an over-long deadline, so the asymmetry is invisible.
- **Two suspicions from the prior audit were checked and cleared.** (a) `MerkleRiskRegistry`'s `_leaf` (`MerkleRiskRegistry.sol:108`) double-keccaks `abi.encode(address,uint256,uint8)`, and the test's local `buildCanonicalTree` uses sorted-pair commutative hashing, matching OZ `MerkleProof.verify`'s `Hashes.commutativeKeccak256` — the merkle test is consistent with the contract, not a false pass. (b) `expect(fidesCompliance.proposeQuarantineVault).to.be.undefined` (`FidesCompliance.extended.test.js`) does assert, because ethers v6's `BaseContract` proxy returns `undefined` for ABI entries that do not exist (`node_modules/ethers/lib.commonjs/contract/contract.js`, ~line 628) — it is a weak ABI-absence check, not a tautology.
- **The `hardhat-v3.cjs` shim's `hre.globalOptions` usage is valid.** `node_modules/hardhat/src/types/hre.ts:14` declares `readonly globalOptions: GlobalOptions;`, so the `before()` hook's `hre.globalOptions.network || 'hardhat'` (`hardhat-v3.cjs:45`) is not a defect — this closes the last open question from the earlier pass.
- **The `MockPreTransactionGuard` echo assertion is genuine.** `FidesCompliance._buildIntent` (`FidesCompliance.sol:709-723`) puts the amount into `intent.data` (`abi.encode(amount)`) and sets `value` only for native ETH, which is exactly what the mock decodes — so the `R2AuditFixes.test.js` F-03 assertion that the guard echoes the amount really does prove the amount reaches the guard.
- **Quarantine batch-release semantics are documented correctly in one file and misnamed in the other.** `QuarantineVault.test.js` asserts the real behaviour (`BatchReleaseFailed` + per-record continue, reasons `RecordNotFound`/`AlreadyReleased`/`Frozen`/`Paused`/`TransferFailed`), which matches `QuarantineVault.sol:480`; `R2AuditFixes.test.js:56` names the same behaviour as "revert whole batch atomically" while asserting the opposite (see P2 finding above).
- **`PolicyEngine.versionHistory` semantics check out.** It is a public array of `PolicyVersion` structs (`PolicyEngine.sol:72`) initialised with version 1 and appended by `createPolicyVersion` (`:791-820`), so `versionHistory(1).version === 2` in `upgrade-path.test.js` is correct — index ≠ version, but the test's expectation matches the contract.
- **Chain-time dependence is the single largest environmental risk in the suite.** Dozens of assertions depend on `evm_increaseTime` semantics (48 h setter delays, 1 h `MIN_UPDATE_INTERVAL`, 1 day `PROPOSAL_OVERWRITE_COOLDOWN`, `MIN_STAKE_DURATION`, daily-limit rollover). One test uses the host wall clock instead of chain time (`RiskOracle.test.js:186`), and one advances exactly 86 400 s to hit a day boundary (`PolicyEngine.daily.test.js`), both of which are clock-sensitive.

## Not covered

- **No execution.** Per the read-only mandate I did not run `hardhat test`, install anything, or build. Consequently: the actual pass/fail counts, the per-test wall-clock times, and any real flakiness remain unverified; every severity judgement here is static. In particular the P2 "mixed provider APIs" finding is marked *suspicious* precisely because it needs one run to settle.
- **Solidity correctness is out of scope** — this audit judges only whether the tests can fail, fail for the right reason, and cover the right APIs. Whether the contracts behave correctly is the other reviewer's job.
- **`apps/web` and `packages/ui` were excluded entirely**, as instructed; no file in either tree was opened.
- **`scripts/` was not audited.** I verified only that the two files referenced by `DeploymentScriptSafety.test.js` exist and refuse to run (`apps/contracts/scripts/deploy-minimal-riskoracle-sepolia.js`, `upgrade-proxy.js`), and that `deploy-full.js` is invoked by the child-process test. The deployment scripts' own logic, and `scripts/lib/chainlink-config.cjs` beyond the `parseSubscriptionId` function actually exercised, were not reviewed.
- **`node_modules` internals were read only where the judgement depended on them**: the three chai matcher files, `MerkleProof.sol`, the ethers contract proxy, and `hardhat/src/types/hre.ts`. No other third-party behaviour was verified.
- **Non-test files in `apps/contracts/contracts/` were read only as evidence** for specific findings (the contracts listed under "Files read"); a full contract audit was explicitly out of scope.
- **The two prior repo-root reports were treated as unverified claims** and only their specific, checkable assertions were tested (the "468 passing" figure at `FULL_CODE_AUDIT_2026-12-06.md:114` and the size/compile claims at the same table row, which are outside this audit's scope and were not re-verified).
- **Git history was not consulted** — the working directory is not a git repository, so no blame/history-based conclusions (e.g. when a stale comment became stale) are available.

**VERDICT: FAIL** — the suite has no `.only`/`.skip`/exclusion problems and its happy-path assertions generally match the contracts, but it contains one P0 (upgrade authorization and timelock are never actually tested, while a test claims to enforce them), ten P1 defects (a revert helper that cannot distinguish error identity, a daily-limit test that passes for the wrong reason, an assertion that can execute zero times, three tests whose titles describe properties they never assert, a tautological `gte`/`to.not.be.null` pair, and a debug file with no assertions that counts as a passing test), and further P2/P3 gaps in access-control negatives, deprecated-contract coverage, batch-release accounting, merkle signature verification and oracle-management authorization.