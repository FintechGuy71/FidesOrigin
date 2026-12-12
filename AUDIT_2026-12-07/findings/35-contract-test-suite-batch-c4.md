# 单元 35 — 合约测试套件质量批次 C4（findings/05）

- 审计轮次：2026-12-07 审计的延续执行，实际改动日期 2026-12-09
- 范围：`apps/contracts/test/` 全部测试文件 + `apps/contracts/scripts/deploy-full.js`；处理 findings/05 标记的**全部 21 条 P2/P3**
- 基线：批次 C3 之后 527 passing / 0 failing
- 本批结果：`hardhat compile` exit 0；`hardhat test` exit 0；**542 passing / 0 failing**
- 净增用例：+15（527 → 542），无回归、无跳过、无 pending
- 改动文件：25 个，全部 LF（`detect-eol-batch.cjs` 批量复核，输出 `CHECKED=25 NOT_LF=0`）

## 1. 本批处理结果总表（21 条）

| # | 条目 | 位置 | 本批结论 |
|---|---|---|---|
| 1 | `verifyAddressWithSignature` 零覆盖 | `MerkleRiskRegistry.sol:213-260` | **FIXED**（新增 7 例） |
| 2 | RiskOracle 管理面无负例 + deadline 用挂钟 | `RiskOracle.test.js` | **FIXED**（+3 负例，deadline 改链上时间） |
| 3 | gas 硬编码上限脆弱且不测属性 | `MerkleRiskRegistry.extended.test.js` | **FIXED**（并补上原本零覆盖的覆写分支） |
| 4 | Diamond 48h 时间锁无负例 + owner 用例只断言 facet 数 | `DiamondComplianceEngine.test.js` | **FIXED**（+2 例，另 1 条原用例改名） |
| 5 | 「revert whole batch atomically」断言相反 | `R2AuditFixes.test.js` | **FIXED**（改名 + 事件断言 + 新增部分成功记账用例） |
| 6 | 「should use engine decision」从不查 PolicyEngine | `FidesCompliance.extended.test.js` | **FIXED**（并推翻原建议，见 5.2） |
| 7 | 批量执行只用 `staticCall` | `CompliantSmartWallet.test.js` | **FIXED**（真交易 + 余额断言） |
| 8 | `ComplianceCheckFailed` 无法区分哪一层 | `CompliantStableCoin.test.js` | **FIXED**（拆成两条各自隔离一层的用例） |
| 9 | fixture 把 `COMPLIANCE_ENGINE_ROLE` 授予 owner | `shared/fixtures.js:69-70` | **PARTIAL**（原建议不可行，见 5.3） |
| 10 | `R2AuditFixes` 全文件共用一次部署 | `R2AuditFixes.test.js:18-22` | **FIXED**（`before` 改 `beforeEach`） |
| 11 | `hardhat-v3.cjs` monkey-patch `Module._load` | `hardhat-v3.cjs` | **FIXED**（谓词收窄 + `after()` 还原） |
| 12 | 单测 spawn 完整部署并写仓库树 | `DeploymentScriptSafety.test.js` | **FIXED**（`DEPLOYMENTS_DIR` + 临时目录） |
| 13 | 4 个测试针对非权威合约 | `layer3/layer3.test.js` | **PARTIAL**（偏离原建议，见 5.5） |
| 14 | Merkle「验证」测试传空 proof | `DeploymentRefactor.test.js` | **FIXED**（真实 4 叶树 + 篡改负例） |
| 15 | provider API 混用（suspicious） | 9 个文件 72 处 | **FIXED**（并经验推翻原疑虑，见 5.4） |
| 16 | 陈旧 SKIP REASON 两处 | `PolicyEngine.test.js` | **FIXED** |
| 17 | 陈旧注释称 `preTransferHook` 不存在 | `CompliantStableCoin.test.js` | **FIXED**（并额外修同类注释一处） |
| 18 | 陈旧注释称 admin role 已放弃 | `QuarantineVault.test.js` | **FIXED**（原行号已漂移，见 5.6） |
| 19 | `.to.properAddress` 缺 `.to.be.` | `FidesOrigin.test.js:42` | **FIXED** |
| 20 | `expect(result).to.not.be.empty` 不比较返回值 | `CompliantSmartWallet.test.js` | **FIXED**（并推翻原建议，见 5.1） |
| 21 | 测试名承诺的断言体没做（4 处） | 4 个文件 | **FIXED** |

统计：**19 FIXED / 2 PARTIAL / 0 STILL_PRESENT**。

## 2. 批次 C4-a（10 条）

### 2.1 `verifyAddressWithSignature` 此前在整个 `test/` 目录零覆盖

该函数是 relayer 在生产中实际使用的 Merkle 路径，额外带 EIP-191 域隔离、signer 身份、deadline 过期保护、nonce 防重放，以及 `RELAYER_ROLE` / `ORACLE_ROLE` 双重门禁。零覆盖意味着一个可重放或无门禁的签名验证器可以在全绿的情况下上线。

新建 `apps/contracts/test/MerkleRiskRegistry.signature.test.js`（8,808 bytes，7 个用例）。测试内的哈希构造严格对齐合约：

```solidity
// MerkleRiskRegistry.sol:108
function _leaf(address addr, uint256 riskScore, uint8 riskTier) internal pure returns (bytes32) {
    return keccak256(bytes.concat(keccak256(abi.encode(addr, riskScore, riskTier))));
}

// MerkleRiskRegistry.sol:121
function _messageHash(bytes32 leaf, uint256 nonce, uint256 deadline) internal view returns (bytes32) {
    return MessageHashUtils.toEthSignedMessageHash(
        keccak256(abi.encode("MerkleRiskRegistry v", VERSION, leaf, block.chainid, address(this), nonce, deadline))
    );
}
```

关键细节：合约用 `msgHash.recover(signature)`，而 `msgHash` **已经是** EIP-191 前缀后的摘要，因此签名必须是对该摘要的裸签名（`wallet.signingKey.sign(digest)`），不能再叠加一次 `hashMessage`。

7 个用例覆盖：有效签名验证并递增 nonce、过期 deadline 拒绝（`Signature expired`）、异钥签名拒绝（`Invalid signature`）、无 `RELAYER_ROLE` 拒绝（`AccessControlUnauthorizedAccount`）、签名者无 `ORACLE_ROLE` 拒绝（`Signer not authorized`）、nonce 前进后重放拒绝、篡改 leaf 拒绝（`Invalid Merkle proof`）。

revert 顺序经逐行核对（`MerkleRiskRegistry.sol:229-259`）：`Invalid address` → `Invalid signer` → `Signature expired` → `Risk score out of range` → `Risk tier out of range` → `Invalid Merkle proof` → `Invalid signature` → `Signer not authorized`。各用例断言的错误与该顺序一致。

### 2.2 RiskOracle 管理面负例 + deadline 改用链上时间

`setRequiredConfirmations` / `addAuthorizedOracle` / `removeAuthorizedOracle` 全部是 `onlyRole(ADMIN_ROLE)`（`RiskOracle.sol:110` / `:117` / `:124`），但此前每个用例都以默认签名者（部署者，同时是 admin）调用 —— 移除门禁不会有任何用例发现。

新增 3 条负例，以 `user2` 调用并断言 `AccessControlUnauthorizedAccount`。同时把 deadline 用例从宿主挂钟改为链上时间：

```js
// 改前：宿主时钟与 block.timestamp 可能漂移
const expiredDeadline = Math.floor(Date.now() / 1000) - 1;
// 改后
const expiredDeadline = (await ethers.provider.getBlock('latest')).timestamp - 1;
```

### 2.3 gas 断言去脆弱化 —— 并补上原本零覆盖的覆写分支

原断言是硬编码上限 `expect(gasEstimate).to.be.lt(100000)`，对编译器设置（`viaIR` + solc 0.8.26）、历史条目数量与 EDR 的 gas 计费都敏感，一次例行配置变更就能让套件变红，而它并不验证任何行为属性。

第一版改法只做两次写入的相对比较。**该改法被自我推翻**：只有两次写入时 `merkleRootHistory.length` 始终小于 `MAX_HISTORY`（256），两次都走 `push` 分支，`MerkleRiskRegistry.sol:145-160` 的 `else` 覆写分支完全没被触及，而注释却声称验证了「环形缓冲成本不随历史增长」—— 这恰好是 findings/05 自己批评的「标题承诺的断言体没做」。

最终版先把历史填满到 `MAX_HISTORY`，再比较覆写分支与 push 分支的成本，并断言长度不再增长。实测耗时 151 ms（256 次写入），未显著拖慢套件。

### 2.4 Diamond 权限门禁与 48h 时间锁负例

原「should set contract owner correctly」用例的函数体只断言 facet 数量 —— 与上一个用例完全相同，注释还写着 `owner() is not directly exposed, but diamondCut should be restricted`，把真正的检查推掉了。

**该注释的前半句经核实成立**：`LibDiamond.contractOwner()` 是 `internal view`（`LibDiamond.sol:34`），对 `contracts/facets/` 的 grep 确认无任何 facet 暴露 owner getter。因此无法直接读出 owner，改为通过权限门禁间接验证：非 owner 调用 `proposeDiamondCut` 与 `diamondCut` 均必须以 `LibDiamond: Must be contract owner` 拒绝（`LibDiamond.sol:38-43`）。

另加两条时间锁负例（`DiamondCutFacet.sol:66-76` 的两道门禁此前只有正例）：无提案必须 `NoProposalFound`；提案后未满 48h 必须 `TimelockNotExpired`，且到期后同一提案必须可执行 —— 后半段证明前面的拒绝确实来自时间锁，而非提案哈希不匹配等其它原因。

### 2.5 六条 P3（陈旧注释与弱断言）

| 条目 | 核实依据 | 处置 |
|---|---|---|
| `PolicyEngine.test.js` 两处 SKIP REASON | `_evaluateTransfer` 在 `:602-605` 有 C-01 双向制裁检查并直接返回 BLOCK；`evaluateOperation` 在 `:709-715` 检查 `blockContractCalls` | 删除 SKIP REASON，换成说明「缺陷已不存在」的注释 |
| `CompliantStableCoin.test.js` 陈旧注释 | `ComplianceEngine.preTransferHook` 存在于 `:499`；该文件 `beforeEach`（`:38-40`）已重新开启两个开关 | 改为说明两层都在被测 |
| `QuarantineVault.test.js` 陈旧 TODO | 构造器 `:153-162` 刻意为 `msg.sender` 保留 `DEFAULT_ADMIN_ROLE`，合约注释写明「Previously renounced, but that made all grant/revokeRole functions dead code」 | 改为说明角色管理是活代码 |
| `FidesOrigin.test.js:42` | `properAddress` 是 chai property，属性访问确实触发断言 | 补 `.to.be.` |
| `CompliantSmartWallet.test.js` 的 `to.not.be.empty` | `callContract` 返回 `bytes memory`（`:400`） | 改为先 ABI 解码再比较（见 5.1） |
| 4 处测试名与断言不符 | 逐个核实 | 改名或补断言 |

4 处测试名与断言不符的处置：

- `FidesCompliance.test.js`「should allow admin to authorize upgrade」只检查 owner 持有 `ADMIN_ROLE` → 改名「should grant ADMIN_ROLE to the deployer」，并注明升级授权本身由 `upgrade-authorization.test.js` 与 `upgrade-path.test.js` 覆盖。
- `TestUSD.test.js`「should prevent high-balance users from using faucet」断言的是 `FaucetAlreadyUsed`（一次性使用）→ 改名「should prevent the same address from claiming the faucet twice」。
- `FidesOriginTimelock.test.js`「should have correct roles」取了 `proposerRole` 却从未断言 → 补齐 PROPOSER / EXECUTOR / CANCELLER 三个角色断言。依据：夹具以 `proposers=[owner]` / `executors=[owner]` 部署（`shared/fixtures.js:172-175`），OZ `TimelockController` 构造器据此授予前两者，`FidesOriginTimelock` 构造器（`:80-82`，R3-M2 FIX）额外给每个 executor 授 `CANCELLER_ROLE`。
- `DiamondComplianceEngine.test.js`「should track total checks, blocked, and quarantined counts」只断言 `totalChecks` → 补齐 `blockedTransactions()` 与 `quarantinedTransactions()`（`AdminFacet.sol:222` / `:226` 均已暴露）。

## 3. 批次 C4-b（5 条断言强化）

### 3.1 批量释放语义：原用例断言的是相反的事

原用例名为「should revert whole batch atomically on failing ERC20 transfer (no partial state)」，函数体做的却是相反的事：暂停 vault 后要求批量调用**不** revert（`.to.not.revert(ethers)`），且从未模拟任何 ERC20 转账失败。合约真实语义是逐条 `emit BatchReleaseFailed` + `continue`（`QuarantineVault.sol:487-526`；R3-M1 FIX：单条转账失败不得拖垮整批）。

改名为「skips paused records without reverting and leaves accounting untouched」并补上事件与原因断言：

```js
await expect(vault.batchReleaseFunds([recordId1]))
  .to.emit(vault, 'BatchReleaseFailed')
  .withArgs(recordId1, 'Paused');
```

另新增一条此前完全缺失的用例「releases the healthy records of a batch and reports the skipped ones」：先单独释放 recordId1，再批量提交 `[recordId1, recordId2]`，断言 recordId1 以 `AlreadyReleased` 跳过、recordId2 正常释放，且 `totalReleased` / `totalQuarantinedAmount` / `tokenQuarantinedAmount` 三者自洽（`QuarantineVault.sol:528-545`）。

### 3.2 预览/评估路径永不查 PolicyEngine（原建议不可行）

原用例「should use engine decision when engine is set」在 `complianceEngine` 上设置本地发行方策略（`maxTxAmount = 0.5e18`）并断言 1e18 转账被阻断 —— 阻断来自本地策略，PolicyEngine 从未参与。

findings/05 建议「在 PolicyEngine 里配置阻断」。**该建议在本路径上不可能实现**：

```solidity
// ComplianceEngine.sol:471-475
function _validateTransferUnchecked(
    address from, address to, uint256 amount, address assetContract
) internal view returns (Decision decision, string memory reason) {
    (decision, reason, ) = _evaluateTransfer(from, to, amount, assetContract, false);
    //                                                                    ^^^^^ includePolicyHooks 硬编码 false
}
```

而 `checkTransfer`（`:259`）与 `_assessTransfer`（`:268`）传 `true`。`FidesCompliance.evaluateTransaction`（M-9 FIX 改走 view 路径）与 `previewTransaction` 都落到 `_validateTransferUnchecked`，因此**预览/评估路径永远不会查询 PolicyEngine**。这是产品行为，不是测试疏漏 —— 详见 §6 的新发现 NEW-1。

处置：原用例改名「blocks on the local issuer policy, not on the PolicyEngine」并改为 A/B 断言（`maxTxAmount` 放宽时放行、收紧时阻断），证明本地策略才是判定者。另新增一条实证用例：

```js
it('never consults the PolicyEngine on the evaluate path, even with hooks enabled', async function () {
  const TestUSD = await ethers.getContractFactory('TestUSD');
  const decoy = await TestUSD.deploy();
  await complianceEngine.connect(owner).setPolicyEngine(await decoy.getAddress());
  await complianceEngine.connect(owner).setPolicyEngineHooksEnabled(true);
  const [allowed] = await fidesCompliance.evaluateTransaction.staticCall(...);
  expect(allowed).to.be.true;   // 钩子若被调用必然 fail-closed BLOCK
});
```

用一个不实现 `evaluateTransaction` 的合约顶替 PolicyEngine：一旦钩子真被调用，`ComplianceViews.evaluateTransfer` 的 try/catch 会 fail-closed 返回 BLOCK（`ComplianceViews.sol:148-157`，P1-3 FIX）。因此「仍然放行」即证明钩子根本没被调用。若将来有人把 `includePolicyHooks` 改成 `true`，本用例会立刻变红 —— 这正是原本缺失的接线回归探测器。

### 3.3 钱包 `executeBatch` 从模拟改为真交易

原用例只用 `staticCall`，不产生任何状态变更，因此批量路径的真实效果（ETH 转账、逐条合规门禁、部分失败语义）从未被观测 —— 一个静默丢弃操作、颠倒顺序或对第 2 条跳过合规检查的批量实现照样能通过。

现保留 `staticCall` 以校验返回值形状，再真正发送交易并断言两个收款方的余额各增加 0.5 ETH。

### 3.4 `ComplianceCheckFailed` 分层隔离

`CompliantStableCoin` 有两层执法，本地策略层（`:277-290`）与引擎 hook 层（`:292-300`）抛出的是同一个自定义错误 `ComplianceCheckFailed(string)`，因此原用例只断言错误名时无法区分究竟哪一层拦截 —— 任一层被绕过都会被另一层掩盖。

拆成两条各自隔离一层的用例：

- 本地层：关闭引擎 hook（`toggleCompliance(false)`），断言 `ComplianceCheckFailed` 且携带参数 `'Exceeds max transaction amount'`。
- 引擎层：关闭本地策略（`setLocalPolicyEnabled(false)`），开启 `setBlockUnknownProfiles(true)`，向一个无风险档案的地址转账 —— `ComplianceViews.preTransferHook` → `_assertNotBlocked` 必然 `revert RiskBlocked()`（`ComplianceViews.sol:309-316`），再由 `_checkCompliance` 包装成 `ComplianceCheckFailed`。

### 3.5 Merkle「验证」测试改用真实 4 叶树

原用例给 `verifyMerkleRisk` 传空 proof（`[]`）并把 leaf 本身当作 `merkleRoot` 传入。空 proof 下 `MerkleProof.verify` 直接返回 leaf，与该「root」恒等，因此该用例只验证了 leaf 哈希的确定性 —— 从未验证任何兄弟路径，也从未验证篡改拒绝。

改为构建真实的 4 叶树（与 `ComplianceViews.verifyMerkleRisk` 的 leaf 规范及 OZ `MerkleProof._hashPair` 的排序对哈希一致），传入真实 sibling path，并补两条断言：同树 80 分叶子 `isValid=true` 但 `isCompliant=false`；篡改分数后同一条 proof 必须失效。实测耗时 735 ms。

## 4. 批次 C4-c（6 条结构与 harness）

### 4.1 `R2AuditFixes` 从 `before` 改为 `beforeEach`

原实现全文件 18 个用例共用一次部署。多个用例修改全局状态（`minRiskScoreForQuarantine`、白名单、`setBlockUnknownProfiles`、Guard 开关、风险档案）后再手工还原，还有一个用例把链时钟推进 48h + 3700s。于是用例顺序成为隐含前置条件：单独 `--grep` 某个用例可能得到不同结果，「靠上一个用例还原了状态」也会造成假绿。

改为 `beforeEach` 后每个用例拿到全新夹具，各用例内的手工还原保留但已不再必要。实测套件耗时由 4m 增至 5m（18 次完整夹具部署），可接受。

### 4.2 `hardhat-v3.cjs` 谓词收窄 + `after()` 还原

原谓词 `/[\\/]test[\\/]/` 会匹配任何名为 `test` 的目录 —— 包括 `apps/contracts/contracts/test/mocks/`。将来在那里新增的辅助合约若 `require('hardhat')`，会拿到本文件手工构造的代理对象（`connection` 在 `before()` 里异步建立，`network` / `artifacts` 都是其代理），而不是真实 HRE，且该替换是进程级、从不卸载。

收窄为只匹配本目录树（`parent.filename.startsWith(__dirname + path.sep)`），并在根 `after()` 钩子里把 `Module._load` 还原。收窄后 `contracts/test/mocks/` 路径不再命中，而 `test/layer3/` 等子目录仍命中。

### 4.3 部署测试不再写仓库树（附实证）

findings/05 指控该用例会「弄脏工作树」。**本轮取得直接实证**：`apps/contracts/deployments/` 下已堆积 **51 个** `hardhat-v3.1.0-*.json` 与 `hardhat-latest.json`，全部由该用例的 spawn 写入。

`deploy-full.js` 原本把路径硬编码为 `path.join(__dirname, '..', 'deployments')`。改为允许 `DEPLOYMENTS_DIR` 覆写（未设置时行为完全不变，线上部署不受影响），测试则用 `fs.mkdtempSync` 写入系统临时目录。

验证分两步：

1. 直接实验：以 `DEPLOYMENTS_DIR` 指向探针目录运行部署脚本 → `REPO_BEFORE=51` / `REPO_AFTER=51`，两个产物文件都落在探针目录。
2. 全量套件：`REPO_BEFORE=51` / `REPO_AFTER=51`，且 `hardhat-latest.json` 的 mtime 保持 `05:57:53` 不变 —— 证明测试期间仓库树零写入。

（5:57:53 那次写入来自修复前的批次 C4-b 运行，早于 C4-c 运行开始时间。）

### 4.4 provider API 统一（72 处）

原套件混用 `network.provider.send(method, params)`（Hardhat 2 形状，9 个文件 72 处）与 `ethers.provider.send(...)`（EIP-1193，7 个文件 54 处）。findings/05 把该条标为 `suspicious`，并写明「需运行才能定」。

**本轮已运行，两种形式都在 Hardhat 3.24 / EDR 下工作**（542 passing），原疑虑不成立。但统一仍执行：把 9 个文件里全部 72 处 `network.provider.send(` 改为 `ethers.provider.send(`，改后对整个 `test/` 目录 grep `network\.provider\.` 零匹配。

替换前逐文件核实 `ethers` 已在 `require('hardhat')` 的解构中，替换后 542 passing / 0 failing。使用到的 RPC 方法仅 3 个：`evm_increaseTime`（35）、`evm_mine`（36）、`hardhat_setStorageAt`（1），均为标准两参数形式。

### 4.5 `layer3` 非权威合约（偏离原建议）

findings/05 建议「把 `layer3/` 测试移到默认运行之外的 `legacy/` 目录，或连同弃用合约一起删除」。两者本轮都未采纳：

- 删除被本机安全策略禁止（无 git，删除类命令被拒）。
- 排除出默认运行会把通过数从 542 降到 538，需要改测试运行器配置并证明排除生效；且这些用例仍能防止弃用合约在被误部署时无人发现其行为漂移。

改为在 describe 标题里显式标注，使通过总数自带说明：

```js
describe("RiskRegistryV3 [DEPRECATED — 非权威合约，不计入上线覆盖率]", function () {
describe("PolicyEngineV2 [DEPRECATED — 非权威合约，不计入上线覆盖率]", function () {
```

归档时单独报告权威合约集的通过数：**542 − 4 = 538**。

## 5. 本批对 findings/05 的更正（6 项）

### 5.1 `callContract` 返回 `bytes memory` —— 原建议的断言必然失败

findings/05 建议把 `expect(result).to.not.be.empty` 改为 `expect(result).to.equal(await testToken.name())`。**该建议会导致用例失败**：`callContract` 的返回类型是 `bytes memory`（`CompliantSmartWalletBase.sol:400`），`result` 是 ABI 编码后的十六进制串，不是解码后的字符串。

正确写法是先解码：

```js
const [decodedName] = ethers.AbiCoder.defaultAbiCoder().decode(['string'], result);
expect(decodedName).to.equal(await testToken.name());
```

### 5.2 「在 PolicyEngine 里配置阻断」在评估路径上不可行

见 §3.2。`_validateTransferUnchecked` 把 `includePolicyHooks` 硬编码为 `false`，任何 PolicyEngine 配置都无法影响 `FidesCompliance.evaluateTransaction` / `previewTransaction`。

### 5.3 「让 recordTransfer 的正例经引擎真实调用」不可行

findings/05 建议移除 owner 的 `COMPLIANCE_ENGINE_ROLE` 授予，并让正例通过真实引擎执行。核实后：

1. `recordTransfer` 在 `PolicyEngine.sol:668-672` 明确标注 `DEPRECATED: 单独调用 recordTransfer 存在竞态条件`，生产路径改用 `evaluateAndRecordTransfer`；对 `contracts/` 的 grep 确认**全仓库无任何调用方**。因此「引擎 → recordTransfer」这条链路本就不存在。
2. 引擎 → PolicyEngine 的真实接线（`evaluateTransaction` 钩子，`_evaluateTransfer` 传 `includePolicyHooks=true`）**已由 `R2AuditFixes.test.js` 的 F-04 describe 覆盖**，原 finding 声称「从未被执行」与事实不符。

处置（PARTIAL）：保留 owner 授予（该正例依赖它），把用例改名为「records a transfer for a COMPLIANCE_ENGINE_ROLE holder (recordTransfer is DEPRECATED)」，并补一条断言证明生产接线成立 —— 引擎地址确实持有 `COMPLIANCE_ENGINE_ROLE`。

### 5.4 「mixed provider APIs」标为 suspicious 的疑虑不成立

见 §4.4。本轮实跑证明两种形式都工作。统一仍执行，但定性从「可能静默失效」改为「风格不统一」。

### 5.5 Diamond owner getter 不存在

findings/05 建议「通过 `DiamondLoupeFacet.owner()` 或 admin facet 的 owner getter 断言 owner」（原文标注为 `e.g.`）。核实后：不存在该 getter，`LibDiamond.contractOwner()` 是 `internal view`（`LibDiamond.sol:34`），对 `contracts/facets/` 的 grep 无匹配。改为通过权限门禁间接验证（§2.4）。

### 5.6 `QuarantineVault.test.js` 行号已漂移

findings/05 记录的陈旧 TODO 位置是 `:651-652`，实际位于 `:617-618`（`describe('Role Management')` 开头）。文件自审计后已被修改。

## 6. 本批新发现（未修，需产品决策）

### NEW-1 预览/评估路径与执行路径对 PolicyEngine 的判定不一致

- 位置：`ComplianceEngine.sol:471-475`（`_validateTransferUnchecked` 硬编码 `includePolicyHooks = false`）对比 `:259` 与 `:268`（`checkTransfer` / `_assessTransfer` 传 `true`）。
- 触发路径：`FidesCompliance.evaluateTransaction`（`:447`，M-9 FIX 改走 view 路径）与 `FidesCompliance.previewTransaction`（`:366`）都落到 `validateTransfer` → `_validateTransferUnchecked`。
- 后果：预览/评估返回 ALLOW，而 `checkAndExecuteTransaction` 因 PolicyEngine 规则返回 BLOCK。集成方按预览结果放行会在执行时失败。
- 与代码注释冲突：`FidesCompliance.sol:444` 的 `[M-10 FIX] 预览/评估/执行三路径的阻断语义因此对齐` 只对本地发行方策略成立，对 PolicyEngine 钩子不成立。
- 已用新增用例 `never consults the PolicyEngine on the evaluate path, even with hooks enabled` 实证（§3.2）。
- **未修**：把 `includePolicyHooks` 改为 `true` 会改变所有集成方的预览行为（预览从 ALLOW 变 BLOCK，且每次预览多一次跨合约调用），属产品决策。

## 7. 验证

```
COMPILE_EXIT=0
TEST_EXIT=0
542 passing (5m)
542 passing (542 mocha)
```

- 无 failing、无 pending、无 skipped。
- 本批新增/改写的 15 条断言逐条在输出中确认实际执行（含 `keeps root-update gas flat once the history ring buffer is full (151ms)`、`preserves Merkle verification (735ms)`）。
- 行尾：25 个改动文件全部 LF（`CHECKED=25 NOT_LF=0`）。
- 仓库树：全量套件运行前后 `deployments/` 下 `hardhat-v3.1.0-*.json` 计数 `51 → 51`，`hardhat-latest.json` mtime `05:57:53 → 05:57:53`。
- 权威合约集通过数：**538**（542 − 4 个 `layer3` 弃用合约用例）。

## 8. 状态更新

- findings/05（21 条 P2/P3）：**19 FIXED / 2 PARTIAL / 0 STILL_PRESENT**（本轮前 0 FIXED / 21 STILL_PRESENT）。
- 合约 P2/P3（76 条）状态不变：**18 FIXED / 4 PARTIAL / 1 PARTIALLY_INVALID / 1 ACCEPTED_RESIDUAL / 1 RESOLVED / 51 STILL_PRESENT**。
- 新增 1 条待决策项：NEW-1（预览路径是否应查 PolicyEngine）。
- 部署：本批未执行任何链上写操作；合约上线形态仍待用户确认。

## 9. 追加（顾问复核后）

### 9.1 更正总表第 4 行的用例计数

原表写作「**FIXED**（+3 例）」。实际净增为 **+2**（`rejects a cut that was never proposed` 与 `rejects a cut before the 48h timelock expires, then accepts it after`），第三条是把原「should set contract owner correctly」改名。537 → 539 的差值与此一致。

全批净增仍为 **+15**（527 → 542）：签名验证 7 + RiskOracle 管理面 3 + Diamond 2 + R2AuditFixes 1 + FidesCompliance 1 + StableCoin 1。

### 9.2 清理 10 处未使用的 `network` 绑定

provider API 统一后，10 个文件里的 `network` 只剩 `require('hardhat')` 解构行，成为死绑定（其中 `DiamondComplianceEngine.test.js` 在本轮之前就已如此）。已从解构中移除。剩余 `network` 引用全部合法：`hardhat-v3.cjs` 自身定义与导出、`DeploymentScriptSafety.test.js` 的 `'--network'` CLI 标志字符串、`QuarantineVault.test.js` 的 `hardhat-network-helpers` 模块名。

CI 风险已核实为不成立：`apps/contracts/package.json` 的 `lint` 脚本是 `solhint --disc "contracts/**/*.sol"`，只检查 Solidity，不检查 JS 测试文件，因此未使用变量不会导致 `ci.yml:37` 的 `pnpm turbo run lint` 失败。

### 9.3 `R2AuditFixes` 的 `beforeEach` 隔离性已实证

原计划用 `--grep` 单独跑一个用例，但带空格的参数被 PowerShell 拆成两个参数导致运行失败（`ERR_MODULE_NOT_FOUND: .../apps/contracts/deployment`）。改用无空格的正则 `--grep R2.Audit.Fixes.Regression`：

```
ISOLATION_EXIT=0
18 passing (14s)
```

18 个用例在**不与其它文件共同运行**的情况下全部通过，证明 `before` 改 `beforeEach` 后不再存在跨用例顺序依赖。

### 9.4 未直接观测的项

`hardhat-v3.cjs` 根 `after()` 钩子还原 `Module._load` 的执行未被直接观测（需要进程内探针才能观察）。该钩子已注册且全量套件 542 passing / 0 failing，但「还原动作确实执行过」这一点只有间接证据。

### 9.5 复测（含 `network` 清理后）

```
ISOLATION_EXIT=0
COMPILE_EXIT=0
TEST_EXIT=0
542 passing (5m)
REPO_BEFORE=51
REPO_AFTER=51
```

改动源文件仍为 **25** 个（§9.2 的 10 处 `network` 清理全部落在这 25 个文件之内，未新增文件）；连同 2 个归档文件一并复核行尾，输出 `CHECKED=27 NOT_LF=0`。
