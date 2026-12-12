# 审查单元 04：apps/contracts 部署与运维脚本

I have read every in-scope file line by line and cross-checked the scripts against the contract sources and the authoritative address registry. Here is the audit.

## Files read

`apps/contracts/scripts/` (excluded per scope: `lib/`, `check-bytecode-size.js`, `check-chai.js`, `slither_gate.py` — all 45 in-scope files read in full):

deploy-diamond-sepolia.js, deploy-fides-v2.1.js, deploy-fidescompliance-proxy.js, deploy-full.js, deploy-gnosis-safe.js, deploy-guarded-engine.js, deploy-layers.js, deploy-merkle-sepolia.js, deploy-minimal-riskoracle-sepolia.js, deploy-reader.js, deploy-r3-vault-timelock.js, deploy-riskoracle-lite-sepolia.js, deploy-riskoracle-sepolia.js, deploy-timelock-sepolia.js, deploy-v2-upgrade.js, deploy-v2.3.1.js, deploy-v2.3.js, deploy-v3.0.4-sepolia.js, fix-deploy-v3.0.4.js, governance-migration-plan.js, governance-preflight.js, grant-role.js, MULTISIG_SETUP.md, package.json, recovery-upgrade.js, recovery-v220.js, test-safe-operations.js, timelock-schedule.js, transfer-ownership-to-safe.js, upgrade-fides-guard.js, upgrade-proxy.js, upgrade-r3-execute.js, upgrade-r3-propose-cut.js, upgrade-r3-propose.js, upgrade-riskregistry-p0-2.js, upgrade-v2-fix.js, upgrade-v2-fix.ts, upgrade-v2.1-backfill.js, upgrade-v2.2.js, upgrade-v2.3.js, upgrade-v3-sepolia.js, verify-all-sepolia.js, verify-onchain-functional.js, verify-onchain-readonly.js, verify-r3-e2e.js, verify-sepolia-admin-acceptance.js, verify-sepolia-safe-multisig.js, verify-timelock-h1.js, verify-timelock.py, verify-v2.2.js, verify-v2.3.1.js, verify-v2.3.js, verify-v3.0.4.json, verify_etherscan_direct.py, verify_r3_etherscan.py

Supporting reads (for evidence only, not reviewed): `apps/contracts/contracts/{RiskRegistry,PolicyEngine,FidesCompliance,MerkleRiskRegistry,TestUSD,DiamondComplianceEngine}.sol`, `contracts/facets/{BaseFacet,AdminFacet,DiamondCutFacet,MerkleRiskRegistryFacet}.sol`, `contracts/libraries/LibDiamond.sol`, `contracts/interfaces/IAssetCompliance.sol`, `contracts/FidesOriginTimelock.sol`, `packages/config/deployments.json`, `apps/contracts/hardhat.config.ts`, `DEPLOYED.md`, `CONTRACT_DEPLOYMENT_STATUS.md`.

## Findings

### [P1] Gnosis Safe is created with placeholder owners whose private keys are public knowledge — 3 of 5 signers are attacker-controlled
- Location: apps/contracts/scripts/deploy-gnosis-safe.js:154
- Code:
```js
        // 使用部署者作为第一个 owner，其余用占位符
        owners = [deployer.address];
        for (let i = 1; i < 5; i++) {
            // 使用确定性占位符（便于测试）
            const placeholder = ethers.getAddress(
                "0x" + (i + 1).toString(16).padStart(40, "0")
            );
            owners.push(placeholder);
        }
```
- Root cause: when `SAFE_OWNERS` is unset or contains fewer than 5 *valid* addresses (invalid ones are silently dropped by `.filter(a => ethers.isAddress(a))` at line 139), the script replaces the owner set with `[deployer, 0x…02, 0x…03, 0x…04, 0x…05]` and keeps going. The private keys of 0x…02/03/04/05 are the integers 2/3/4/5 — public knowledge. The user-supplied real owners are discarded entirely, not merged.
- Impact: `owners.length` is 5 so the `< 3` guard passes, and a **real** Safe is created on the target chain with threshold 3/5 whose majority signers are controlled by anyone. `transfer-ownership-to-safe.js` then grants `DEFAULT_ADMIN_ROLE`/`ADMIN_ROLE` of every contract to that Safe → arbitrary upgrade/role grants on the compliance system. The `⚠️ IMPORTANT: Update these before production use!` warning does not stop execution. (A `mainnet` hardhat profile does not exist today, so this is Sepolia-impacting now and mainnet-critical the moment one is added.)
- Fix: abort instead of substituting —
  ```js
  if (owners.length < 5) {
      console.error("❌ Exactly 5 valid owner addresses are required (SAFE_OWNERS).");
      process.exit(1);
  }
  ```
  and delete the placeholder branch; keep placeholder owners only behind an explicit `ALLOW_PLACEHOLDER_OWNERS=true` **and** a `chainId === 31337` check.
- Confidence: confirmed

### [P1] timelock-schedule.js schedules on a non-timelock EOA, encodes a function UUPS proxies do not expose, and targets deprecated proxies
- Location: apps/contracts/scripts/timelock-schedule.js:66
- Code:
```js
async function getTimelockAddress(contractName) {
  // Try to get timelock from contract storage or known addresses
  // For now, use deployer address as fallback (in test env)
  return '0x5F6Ae278e7a62E64F9F467a91B693f372b84a374';
}
```
- Root cause: three independent defects. (a) `0x5F6Ae278…` is the **deployer EOA** (CONTRACT_DEPLOYMENT_STATUS.md:105 "部署者"; deploy-r3-vault-timelock.js:6 uses it as the signer EOA), not the `FidesOriginTimelock` contract (current address `0x02c7e72a10E9893Fd5bE12B62CA67954035a1DFA` per packages/config/deployments.json). A state-changing call to an address with no code **succeeds** and does nothing, so line 30 prints `✅ RiskRegistry upgrade scheduled!` although nothing was scheduled. (b) line 26 encodes `function upgradeTo(address)`, but RiskRegistry/PolicyEngine are OZ **UUPS** (`_authorizeUpgrade` override, RiskRegistry.sol:558) and expose only `upgradeToAndCall(address,bytes)` → the queued payload would revert on execution. (c) the targets are the v2.1-generation proxies (`0x7a41abE5…`, `0x87089F67…` = `deprecated` section of deployments.json; current = `0x953f985f…`, `0xCA12BB2d…`) and `NEW_IMPLS` (`0xc818cE20…`, `0x3DDBAcB1…`) appear nowhere in the registry.
- Impact: operators believe an upgrade is queued behind a 48h timelock when the transaction was a no-op to an EOA; if the timelock address is later corrected, the payload still reverts; the script still prints `Timelock Schedule Complete!` because each step is individually try/caught.
- Fix: read proxy + timelock + implementation from `packages/config/deployments.json`; assert `await provider.getCode(timelock) !== '0x'` and `await provider.getCode(proxy) !== '0x'`; encode `upgradeToAndCall(address,bytes)`; require a matching `proposeUpgrade(impl)` proposal to exist before scheduling; make the script exit non-zero if any step failed.
- Confidence: confirmed

### [P1] Ownership transfer grants admin to an unverified Safe address, uses non-existent `grantRole` on the Diamond, and reports success regardless
- Location: apps/contracts/scripts/transfer-ownership-to-safe.js:286
- Code:
```js
            const grantTx = await contract.grantRole(role.hash, safeAddress);
            await grantTx.wait();
            result.actions.push({ type: "grantRole", role: role.name, tx: grantTx.hash });
            console.log(`    ✅ Granted (tx: ${grantTx.hash})`);
```
- Root cause: `safeAddress = process.env.SAFE_ADDRESS` (line 80) is used verbatim — no `getCode` check, no `getOwners()/getThreshold()` read-back, no cross-check against the Safe record (the record is only loaded when the env var is absent). The script then revokes the deployer's roles (line 300) — an irreversible step. Separately, the generic AccessControl ABI assumes `grantRole`/`revokeRole` exist on every target, but the current `ComplianceEngine` is the Diamond (`0xdF36A8b1…`, deployments.json `current.ComplianceEngine`) and exposes only `grantRoleWithReason/revokeRoleWithReason` (AdminFacet.sol:162,177) — BaseFacet keeps `_grantRole/_revokeRole` internal. The Diamond call hits the fallback and reverts `DiamondComplianceEngine: Function does not exist` (DiamondComplianceEngine.sol:24-29).
- Impact: (i) a typo'd/unowned `SAFE_ADDRESS` means admin is granted to an unusable address while the deployer is revoked → permanent admin loss; (ii) the Diamond — the primary compliance engine — never transfers, yet line 206 prints `🔒 Ownership transfer complete! / Deployer no longer has admin rights.`, and that false claim is persisted to `deployments/ownership-transfer-*.json`. Also `loadDeploymentRecord(networkName)` ignores its argument and always reads `sepolia-latest.json` (line 42), so the contract list is network-independent.
- Fix: before any write, require `await provider.getCode(safeAddress) !== '0x'`, require the Safe's `getOwners()`/`getThreshold()` to match the expected set, use per-contract ABIs (Diamond → `grantRoleWithReason`), and only print "Ownership transfer complete" when `failedCount === 0` (exit 1 otherwise).
- Confidence: confirmed

### [P1] R3 propose→execute pair is broken: the record has no `oldFacets`, and the propose step passes an ethers `Result` where an array is required
- Location: apps/contracts/scripts/upgrade-r3-propose.js:44
- Code:
```js
  const out = { timestamp: new Date().toISOString(), implementations: {}, facets: {}, proposals: {} };
```
- Root cause: `upgrade-r3-execute.js:65` reads `rec.oldFacets[name]`, but the record written by the propose script has no `oldFacets` key → `TypeError: Cannot read properties of undefined` before any cut is executed. Additionally `upgrade-r3-propose.js:80-89` passes the raw ethers `Result` returned by `facetFunctionSelectors` straight into `functionSelectors`; the dedicated sibling `upgrade-r3-propose-cut.js` exists precisely because of this ("主脚本 ethers Result 只读数组导致失败") and normalizes with `[...raw].map(s => String(s))`, while propose.js does not.
- Impact: the documented two-phase R3 facet upgrade cannot be completed — the operator ends up with new facets deployed and either no proposal or a proposal payload the execute script cannot reproduce.
- Fix: in propose.js use `const out = { timestamp, implementations: {}, facets: {}, oldFacets: { ...OLD_FACETS }, proposals: {} };` and normalize the selectors:
  ```js
  const raw = await loupe.facetFunctionSelectors(OLD_FACETS[name]);
  const selectors = [...raw].map(s => String(s));
  ```
  and in execute.js assert `rec.oldFacets` exists and has the same keys as `rec.facets` before executing.
- Confidence: confirmed (missing `oldFacets`); suspicious (the `Result`-encoding failure — the sibling script's own comment is the only in-repo evidence)

### [P1] deploy-merkle-sepolia.js can never succeed: `diamondCut` needs a prior proposal and the cut re-registers existing selectors
- Location: apps/contracts/scripts/deploy-merkle-sepolia.js:110
- Code:
```js
    const tx = await diamondCut.diamondCut(cut, ethers.ZeroAddress, "0x");
    console.log("Transaction hash:", tx.hash);
    await tx.wait();
    console.log("✅ Diamond cut executed successfully");
```
- Root cause: the live Diamond routes `diamondCut` to `DiamondCutFacet`, which enforces propose → 48h → execute: `if (proposal.executeAfter == 0) revert NoProposalFound(proposalHash);` (DiamondCutFacet.sol:63-84). The script never calls `proposeDiamondCut`. Even if it did, the cut adds **every** selector of `MerkleRiskRegistryFacet` without de-duplication; that facet inherits `BaseFacet` (`DEFAULT_ADMIN_ROLE`, `hasRole`, `getRoleAdmin`, `paused`) and declares its own `ADMIN_ROLE`/`ORACLE_ROLE`, all already registered by the six live facets → `LibDiamond: Can't add function that already exists` (LibDiamond.sol:143-146).
- Impact: the script always dies at the cut, leaving an orphan facet deployed; the two failures mask each other, so fixing only one still leaves a broken script.
- Fix: split the script into propose and execute phases using `proposeDiamondCut(cut, ZeroAddress, "0x")` and — after the 48h delay — `diamondCut` with a byte-identical payload; and build the cut by subtracting the selectors already registered (read via `DiamondLoupeFacet.facetFunctionSelectors`) from the facet's own selector set.
- Confidence: confirmed

### [P1] verify-onchain-functional.js broadcasts real transactions with no chain-id check
- Location: apps/contracts/scripts/verify-onchain-functional.js:26
- Code:
```js
  const req = new ethers.FetchRequest(process.env.SEPOLIA_RPC || 'https://ethereum-sepolia-rpc.publicnode.com');
  req.setHeader('User-Agent', 'Mozilla/5.0');
  const provider = new ethers.JsonRpcProvider(req);
  const wallet = new ethers.Wallet(process.env.ADMIN_PRIVATE_KEY, provider);
```
- Root cause: the script builds its own provider and never asserts the chain id, unlike its siblings `verify-onchain-readonly.js:20` (`chainId=11155111n` check) and `verify-sepolia-admin-acceptance.js:34` (`Wrong network`). With a misconfigured `SEPOLIA_RPC` the admin key signs real state changes — `grantRole(MINTER_ROLE)`, `updateRiskProfile`, `setIssuerPolicy` (twice), `mint`, `transfer` — on whatever chain the endpoint serves.
- Impact: role grants and risk-profile writes on an unintended chain; on Sepolia it mutates the live registry and leaves the `addr1` LOW-risk profile behind (only `addr2` is cleaned up at the end).
- Fix: right after creating the provider add
  ```js
  const net = await provider.getNetwork();
  if (net.chainId !== 11155111n) throw new Error(`Wrong network: ${net.chainId}`);
  ```
  and remove `addr1`'s profile in the cleanup phase.
- Confidence: confirmed

### [P2] deploy-diamond-sepolia.js wires the new Diamond to the deprecated v2.1 registry/policy proxies
- Location: apps/contracts/scripts/deploy-diamond-sepolia.js:21
- Code:
```js
const RISK_REGISTRY_SEPOLIA = "0x7a41abE5B170085fDe9d4e0a3BaD47A70bAC52bc";
const POLICY_ENGINE_SEPOLIA = "0x87089F67A61F9643796AE154663A6a9F21196b38";
```
- Root cause: these are the v2.1-generation proxies listed under `"deprecated"` in packages/config/deployments.json (current: RiskRegistry `0x953f985f…`, PolicyEngine `0xCA12BB2d…`). The script branches on `isLocal` instead of asserting `chainId === 11155111n`, and `AdminFacet.initialize` only checks that the dependencies *have code* — not that they are the current registry.
- Impact: a newly deployed Diamond reads risk data and policy from obsolete contracts (stale/empty data → wrong compliance decisions), and the script can be pointed at any chain the hardhat profile exposes.
- Fix: read the addresses from `packages/config/deployments.json` (`networks.sepolia.current`) and add `if (network.chainId !== 11155111n) throw new Error('Sepolia only')` before deploying.
- Confidence: confirmed

### [P2] upgrade-riskregistry-p0-2.js: no chain-id/code check, so a no-op transaction is logged as a successful proposal
- Location: apps/contracts/scripts/upgrade-riskregistry-p0-2.js:38
- Code:
```js
    const proxy = await hre.ethers.getContractAt('RiskRegistry', PROXY);
    console.log('Proposing upgrade (48h timelock)...');
    const tx = await proxy.proposeUpgrade(implAddr);
    const receipt = await tx.wait();
    console.log('✅ proposeUpgrade TX:', receipt.hash, 'block', receipt.blockNumber);
```
- Root cause: `PROXY` is hardcoded to Sepolia (line 8) and neither the chain id nor `getCode(PROXY)` is checked. A transaction to an address with no code succeeds with status 1, so the script prints `✅ proposeUpgrade TX` although no proposal exists (RiskRegistry._authorizeUpgrade then reverts `No proposal for implementation`).
- Impact: the 48h clock is believed to have started when it has not; the eventual "execute" step fails with a confusing error.
- Fix: assert `chainId === 11155111n` and `await provider.getCode(PROXY) !== '0x'` before proposing; after the upgrade compare the ERC-1967 slot to the expected implementation instead of only printing it (line 24-26).
- Confidence: confirmed

### [P2] upgrade-r3-execute.js reports upgrades that never happened and never verifies the ERC-1967 slot
- Location: apps/contracts/scripts/upgrade-r3-execute.js:56
- Code:
```js
    const tx = await proxy.upgradeToAndCall(newImpl, "0x");
    const receipt = await tx.wait();
    console.log("upgraded", name, "->", newImpl, "tx:", receipt.hash);
```
- Root cause: hardcoded Sepolia proxies with no chain-id and no `getCode` assertion; the ERC-1967 implementation slot is never read back. On a network where those addresses hold no code the call succeeds and the script prints `upgraded …`.
- Impact: false "upgrade complete" reports; combined with the missing `oldFacets` (previous finding) the facet half of the R3 upgrade never runs at all, while the UUPS half may report success on an empty address.
- Fix: assert chain id and proxy code before each upgrade, then read slot `0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc` and assert it equals `newImpl` before printing `upgraded`.
- Confidence: confirmed

### [P2] test-safe-operations.js can pass without verifying anything, yet claims production readiness
- Location: apps/contracts/scripts/test-safe-operations.js:208
- Code:
```js
        if (adminRoleCount > 0) {
            console.log(`  Total: ${adminRoleCount}/${contractAddresses.length} contracts have Safe as admin`);
            result.passed = true;
        } else {
            result.error = "Safe does not have ADMIN_ROLE on any contract";
        }
```
- Root cause: three false-green paths. (a) Test 1 passes if the Safe is admin of **one** contract, ignoring the rest. (b) Test 5 only iterates `deployment.upgrades` (line 383) — but the current authoritative record format written by `deploy-full.js` has no `upgrades` key, so `checkedCount === 0` → line 421 prints `ℹ️  No contracts to check` and sets `passed = true`. (c) In `TEST_MODE=single`, Test 2 prints `✅ Safe has pause permission (verified via hasRole check)` (line 259) **without performing any hasRole check**.
- Impact: the script ends with `✅ All Safe operation tests passed! / Production multisig setup is verified and ready.` (line 154) even when the ownership transfer failed for the Diamond and the deployer still holds admin — i.e. the go-live check in MULTISIG_SETUP.md can emit a false green light.
- Fix: require the Safe to be admin of *every* contract in the record (fail on the first miss), collect addresses from both `upgrades` and `contracts`, and in `TEST_MODE=single` actually perform the `hasRole` call it claims to perform.
- Confidence: confirmed

### [P2] deploy-gnosis-safe.js never verifies the Safe contracts have code and keeps the *predicted* address instead of the created one
- Location: apps/contracts/scripts/deploy-gnosis-safe.js:277
- Code:
```js
    const tx = await factory.createProxyWithNonce(singleton, initializer, saltNonce);
    console.log(`  Factory tx: ${tx.hash}`);

    const receipt = await tx.wait();
    console.log(`  ✅ Safe created! Block: ${receipt.blockNumber}, Gas: ${receipt.gasUsed}`);

    // 验证事件
    const event = receipt.logs.find(
        log => log.address.toLowerCase() === proxyFactory.toLowerCase()
    );
    if (event) {
      console.log(`  ProxyCreation event found`);
    }
```
- Root cause: no `getCode` check on singleton/proxyFactory/fallbackHandler — if any is wrong, `createProxyWithNonce` is sent to a code-less address, the tx succeeds and the script prints `✅ Safe created!` although no Safe exists. The `ProxyCreation` event is located but never parsed, and `safeAddress = predictedAddress` (line 300) is kept instead. The CREATE2 init code used for the prediction (`ethers.concat([creationCode, constructorData])`, line ~120) omits the `salt` argument that SafeProxyFactory appends to the proxy constructor, so the predicted address may differ from the real one.
- Impact: all later reads (`getThreshold`, `getOwners`) and the recorded address (`deployments/gnosis-safe-*-latest.json` — exactly the file `transfer-ownership-to-safe.js` consumes) can point at the wrong address; the real Safe is orphaned and unreferenced.
- Fix: before creating, assert `await provider.getCode(addr) !== '0x'` for singleton, factory and fallback handler; after creating, parse the event (`factory.interface.parseLog(event).args.proxy`), assert code at that address and use it everywhere (drop the prediction, or include the salt in the init code).
- Confidence: confirmed (no code check, event never parsed); suspicious (salt omission — `@safe-global/safe-contracts` is not vendored in this repo, so the factory source could not be read locally)

### [P2] Address drift between the Safe and Etherscan scripts, and against the authoritative registry
- Location: apps/contracts/scripts/verify-sepolia-safe-multisig.js:10
- Code:
```js
const SINGLETON = ethers.getAddress('0x41675C099F32341bf84BFc5382aF534df5C7461a');
const FACTORY = ethers.getAddress('0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67');
const FALLBACK = ethers.getAddress('0xfd0732Dc9E303f09fCEf3a7388Ad10A83459Ec99');
```
- Root cause: `deploy-gnosis-safe.js:29-30` (and MULTISIG_SETUP.md) use proxyFactory `0x…ec23` and fallback `0xfd0732Dc9E303f09fCEf3a0648e6da93ee8886E3`; this script uses `0x…ec67` (one character different) and a different fallback handler. Separately `verify_etherscan_direct.py:31-41` targets the **pre-R3** generation (`0xD104b054…` = FidesCompliance_impl_preR3, `0x2426e26f…` = RiskRegistry_impl_preR3, `0x6803E163…` = QuarantineVault_preR3, `0x3d9C8911…` = DiamondLoupeFacet_preR3) and `verify-timelock.py:12` verifies `FidesOriginTimelock_preR3 0x04B2Fc88…` while the current timelock is `0x02c7e72a…`.
- Impact: verification runs succeed against contracts that are no longer the deployment of record, giving a false impression that the live deployment is verified; `verify-timelock.py` additionally overwrites `deployments/etherscan-verify-v3.1.0.json` with timelock-only results because it reuses `main()` (verify_etherscan_direct.py:120-129).
- Fix: derive every address from `packages/config/deployments.json` plus one shared Safe-constants block; give `verify-timelock.py` its own output file; make the verifiers fail loudly when a target address is not in the registry's `current`/`diamond` sections.
- Confidence: confirmed

### [P2] grant-role.js grants a production role with no chain-id or target-code verification
- Location: apps/contracts/scripts/grant-role.js:35
- Code:
```js
  const RiskRegistry = await ethers.getContractFactory('RiskRegistry');
  const registry = RiskRegistry.attach(riskRegistryAddress);

  // Get role hash
  const ORACLE_ROLE = await registry.ORACLE_ROLE();
```
- Root cause: `RISK_REGISTRY` comes from the environment with no `getCode` check and no chain-id assertion. `ORACLE_ROLE` is the risk-data write role on the registry (`RiskRegistry.updateRiskProfile` is `onlyRole(ORACLE_ROLE)`, RiskRegistry.sol:227).
- Impact: ORACLE_ROLE can be granted on the wrong chain or on a wrong-but-live registry; the grant is otherwise sound (idempotent check at line 43, `DEFAULT_ADMIN_ROLE` check at line 55).
- Fix: assert `chainId === 11155111n` and `await provider.getCode(riskRegistryAddress) !== '0x'` before the grant; default the address from deployments.json when the env var is absent.
- Confidence: confirmed

### [P3] deploy-reader.js validates its input only after broadcasting the deployment
- Location: apps/contracts/scripts/deploy-reader.js:17
- Code:
```js
  const reader = await Reader.deploy(PROXY, { gasLimit: 1000000 });
  await reader.waitForDeployment();
  
  const addr = await reader.getAddress();
  console.log('RiskRegistryReader deployed to:', addr);
  
  // Verify
  const TEST_ADDRESS = process.env.TEST_ADDRESS;
  if (!TEST_ADDRESS) {
    console.error('❌ TEST_ADDRESS env var required');
    process.exit(1);
  }
```
- Root cause: the read-back input is validated after the irreversible deploy; `process.exit(1)` leaves an orphan contract, and the script writes no deployment record at all, so the address is lost. `PROXY` is also not checked for code.
- Impact: wasted gas and an unrecorded contract on any mis-configured run.
- Fix: validate `PROXY` and `TEST_ADDRESS` (and `getCode(PROXY)`) before deploying, and persist the address to `deployments/`.
- Confidence: confirmed

### [P3] deploy-timelock-sepolia.js: no chain-id check, fixed "sepolia" record name, not re-runnable
- Location: apps/contracts/scripts/deploy-timelock-sepolia.js:23
- Code:
```js
  const t1 = await tl.addEmergencyOperator(deployer.address); await t1.wait();
  console.log('addEmergencyOperator:', t1.hash);
  const t2 = await tl.proposeEnableEmergencyMode(); await t2.wait();
  console.log('proposeEnableEmergencyMode:', t2.hash);
```
- Root cause: no chain-id assertion; the record is always written to `deployments/sepolia-timelock.json` (line 31) regardless of the network used, so a run on another chain silently overwrites the Sepolia record that `verify-timelock-h1.js` consumes. A second run reverts inside `addEmergencyOperator` (`EmergencyOperatorAlreadySet`) *after* a new timelock was already deployed.
- Impact: deployment records can be overwritten with wrong-network data; repeated runs leave orphan timelocks.
- Fix: assert `chainId === 11155111n`, name the record `${networkName}-timelock.json`, and check `await tl.isEmergencyOperator(deployer.address)` before adding the operator.
- Confidence: confirmed

### [P3] verify-all-sepolia.js runs shell-interpolated commands and marks unverifed runs as successful
- Location: apps/contracts/scripts/verify-all-sepolia.js:127
- Code:
```js
            // 检查输出中的成功/失败标志
            if (output.includes("Successfully submitted") || output.includes("already verified")) {
                console.log(`  ✅ ${isProxy ? "Proxy" : "Implementation"} verified!`);
                return { success: true, command, attempt, output };
            }

            console.log(`  Output: ${output.substring(0, 500)}`);
            return { success: true, command, attempt, output };
```
- Root cause: the command string is assembled from deployment-record values and executed through the shell (`execSync(command, { cwd, stdio: [...] })`); on Windows this is `cmd.exe`, so metacharacters in a record value are interpreted. And when the command exits 0 without the success markers, the run is still recorded as `success: true`, which drives the report and the exit code.
- Impact: a verification that did not actually succeed is reported as successful in `deployments/verify-report-sepolia-*.json`; shell interpolation of record values is an injection vector if a record is tampered with.
- Fix: call `execFileSync('npx', ['hardhat','verify','--network','sepolia', address, ...args], {cwd})` instead of a shell string, and treat "no success marker" as failure.
- Confidence: confirmed (the success-marker logic); suspicious (the injection vector — it requires a tampered deployment record)

### [P3] deploy-full.js — the authoritative deployment script has no chain-id assertion
- Location: apps/contracts/scripts/deploy-full.js:170
- Code:
```js
  const balance = await ethers.provider.getBalance(signer.address);
  console.log(`  Balance : ${ethers.formatEther(balance)} ETH`);

  if (networkName !== 'hardhat' && balance < ethers.parseEther('0.05')) {
    throw new Error('Insufficient balance: need at least 0.05 ETH for deployment');
  }
```
- Root cause: the only guard is a balance check; there is no `chainId` assertion, unlike `deploy-riskoracle-sepolia.js:22-25` in the same directory, which refuses any chain but Sepolia. `hardhat.config.ts` currently defines only `hardhat` and `sepolia`, and `lib/hardhat-runtime.cjs:60` additionally honours `HARDHAT_NETWORK`, so the target chain is selected implicitly.
- Impact: adding a `mainnet` profile to hardhat.config.ts (a one-line change) turns every invocation of this script into a live mainnet deployment with no further confirmation — the script has no `--network` assertion, no dry-run mode and no confirmation prompt.
- Fix: add `if (network.chainId !== 11155111n && network.chainId !== 31337n) throw new Error('Refusing to deploy on chain ' + network.chainId);` plus an explicit `CONFIRM_DEPLOY=<chainId>` env requirement for non-hardhat chains.
- Confidence: confirmed

### [P3] upgrade-riskregistry-p0-2.js reads the ERC-1967 slot after the upgrade but never asserts it
- Location: apps/contracts/scripts/upgrade-riskregistry-p0-2.js:24
- Code:
```js
    const implSlot = '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc';
    const implNow = await hre.ethers.provider.getStorage(PROXY, implSlot);
    console.log('impl slot now:', '0x' + implNow.slice(26));
```
- Root cause: the slot value is derived correctly and read, but only printed — no comparison against the expected implementation, so a failed or no-op upgrade is not detected. This is the only upgrade script in scope that touches the slot at all.
- Impact: an upgrade that did not take effect is reported as successful; no other upgrade script in scope verifies the slot (`lib/proxy.cjs` has a correct, validating reader that is used only by `deploy-full.js`).
- Fix: `const now = ethers.getAddress(ethers.dataSlice(implNow, 12)); if (now.toLowerCase() !== execImpl.toLowerCase()) throw new Error('ERC-1967 slot not updated');`
- Confidence: confirmed

## Cross-module notes

- **"Deprecated scripts must fail fast" — verified.** 25 scripts abort before any `require`, key access or network call: deploy-fides-v2.1.js:1, deploy-fidescompliance-proxy.js:19, deploy-guarded-engine.js:1, deploy-layers.js:1, deploy-minimal-riskoracle-sepolia.js:2, deploy-riskoracle-lite-sepolia.js:14, deploy-v2-upgrade.js:1, deploy-v2.3.js:1, deploy-v2.3.1.js:1, deploy-v3.0.4-sepolia.js:2, fix-deploy-v3.0.4.js:1, recovery-upgrade.js:1, recovery-v220.js:1, upgrade-fides-guard.js:1, upgrade-proxy.js:1, upgrade-v2-fix.js:1, upgrade-v2-fix.ts:7, upgrade-v2.1-backfill.js:1, upgrade-v2.2.js:1, upgrade-v2.3.js:1, upgrade-v3-sepolia.js:29, verify-v2.2.js:1, verify-v2.3.js:1, verify-v2.3.1.js:1. The throw is the first executable statement in each, so nothing is loaded or executed before the abort.
- **"No plaintext private keys" — verified for this directory.** No key, mnemonic or seed literal exists under `apps/contracts/scripts` (grep for `PRIVATE_KEY|privateKey|mnemonic|seed|secret` returns only doc comments and env-var reads). Keys arrive via `ADMIN_PRIVATE_KEY` and are loaded by `hardhat.config.ts:11-29`, which validates the hex format and rejects publicly-known test keys. **Gap:** the three standalone node scripts bypass that guard — `verify-onchain-functional.js:28`, `verify-sepolia-admin-acceptance.js:35`, `verify-sepolia-safe-multisig.js:23` build `new ethers.Wallet(process.env.ADMIN_PRIVATE_KEY, provider)` directly and would happily use `0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80`. Reusing the `deploymentAccount()` validation there closes it. No script prints a key or mnemonic.
- **Mainnet reachability:** `hardhat.config.ts` defines only `hardhat` (31337) and `sepolia` (11155111), so the hardhat-run scripts cannot reach mainnet today; `lib/hardhat-runtime.cjs:60` additionally lets `HARDHAT_NETWORK` pick the network with no `--network` flag. The realistic mainnet vector is the standalone scripts that honour `SEPOLIA_RPC` — `verify-onchain-functional.js` is the dangerous one (real writes, no chain-id check); the other three (`verify-onchain-readonly.js:29`, `verify-sepolia-admin-acceptance.js:34`, `verify-sepolia-safe-multisig.js:23`) do assert chain 11155111.
- **Address drift, authoritative source:** `packages/config/deployments.json` + `DEPLOYED.md` hold the current set (`RiskRegistry 0x953f985f…`, `PolicyEngine 0xCA12BB2d…`, `ComplianceEngine/Diamond 0xdF36A8b1…`, `FidesCompliance 0x2625eA99…`, `QuarantineVault 0xa5Db586F…`, `MerkleRiskRegistry 0x31A034ef…`, `FidesOriginTimelock 0x02c7e72a…`, `TestUSD 0x34c76eE5…`, `CompliantStableCoin 0x2245A8FC…`, plus the 6 facets). `CONTRACT_DEPLOYMENT_STATUS.md:43-48` is **stale** — it still documents the v2.1 generation (`0x7a41abE5…`, `0x87089F67…`, `0x50aAaf70…`) — and the live scripts `timelock-schedule.js:4-5` and `deploy-diamond-sepolia.js:21-22` follow that stale document instead of the registry. `deployments.json` also explicitly labels that generation under `"deprecated"`.
- **Contract-API cross-checks that came out clean** (relevant to the scripts above): `RiskRegistry` exposes `proposeUpgrade/upgradeTimelockDelay/implementationToProposal/upgradeProposals` and `_authorizeUpgrade` requiring an existing, expired proposal; `PolicyEngine.initialize(admin, riskRegistry)`, `RiskRegistry.initialize(admin)`, `FidesCompliance.initialize(engine, registry, policy)` and `CompliantStableCoin(name, symbol, engine)` all match `deploy-full.js`'s argument order exactly; `FidesOriginTimelock` exposes `schedule/scheduleEmergency/execute/hashOperation/getTimestamp/isOperationPending/cancel/updateDelay/emergencyMode/proposeEnableEmergencyMode/proposeDisableEmergencyMode/executeEmergencyModeChange/addEmergencyOperator`, so `verify-timelock-h1.js` and `verify-sepolia-admin-acceptance.js` use valid APIs; `IssuerPolicy` field order in IAssetCompliance.sol:38-47 matches the positional restore in `verify-onchain-functional.js`; `BaseFacet` keeps roles/pause in a shared Diamond storage slot, so `deploy-full.js`'s cross-facet `grantRoleWithReason`/`hasRole` calls do work.
- **Structural constraint the scripts ignore:** `DiamondCutFacet.diamondCut` requires a prior `proposeDiamondCut` and a 48h delay — any script calling `diamondCut` directly (`deploy-merkle-sepolia.js`, `upgrade-r3-execute.js`) cannot work against the current Diamond, and `upgrade-r3-propose.js`/`upgrade-r3-propose-cut.js` show the intended two-phase pattern.
- **ERC-1967 slot handling:** `scripts/lib/proxy.cjs` derives the slot correctly (`keccak256("eip1967.proxy.implementation") - 1` = `0x360894a1…2bbc`) and validates the stored address and its code; it is used only by `deploy-full.js`. No upgrade script in scope performs a storage-layout compatibility check (mitigated in practice by the Diamond/namespaced storage design).

## Not covered

- `apps/contracts/scripts/lib/` (`hardhat-runtime.cjs`, `proxy.cjs`, `chainlink-config.cjs`), `check-bytecode-size.js`, `check-chai.js`, `slither_gate.py` — assigned to another reviewer; read only as supporting evidence.
- `apps/web`, `packages/ui` — out of scope.
- `apps/contracts/contracts/**` and `apps/contracts/verify_v11.js` — read only to confirm that the functions called by the scripts exist; contract-internal defects are out of my scope.
- No script was executed, no build/test/install was run (read-only constraint), and no chain interaction occurred. All conclusions are from static reading plus cross-checks against the contract sources, `packages/config/deployments.json`, `DEPLOYED.md` and `hardhat.config.ts`.
- `@safe-global/safe-contracts` is not installed in this repo, so the SafeProxyFactory CREATE2 salt / init-code layout could not be verified from source; that one point in the `deploy-gnosis-safe.js` finding is marked suspicious.
- `apps/contracts/deployments/` is empty in this checkout (gitignored), so the live runtime records (`sepolia-latest.json`, `gnosis-safe-*-latest.json`, `r3-upgrade-proposals.json`) could not be inspected; the record-shape findings are derived from the scripts that write them.
- `packages/config/deployments.json` marks `CompliantSmartWallet` and `RiskOracle` as `notDeployed` (null); no script in scope was audited against those two.

**VERDICT: FAIL** — 6 P1 and 10 P2/P3 defects, including a Safe that can be created with attacker-controlled signers, an ownership-transfer path that grants admin to an unverified address and reports success even when the main Diamond transfer fails, a timelock script whose scheduled operation is a silent no-op, and a propose→execute upgrade pair that cannot run. The two prior audit claims I was asked to re-check hold for this directory (deprecated scripts do fail fast; no plaintext private keys), but the operational scripts themselves are not launch-safe.