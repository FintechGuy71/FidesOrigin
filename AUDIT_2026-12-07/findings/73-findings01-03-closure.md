# findings/73 — findings/01 与 findings/03 收口：逐条核实、七项决策与实现

（2026-12-12，主会话串行；承接 findings/72、findings/34 §12 与 SUMMARY §8 决策 1「修复范围：全部，含 P3」）

## 73.1 背景与口径

findings/72 收口了 findings/01 的 P0 与全部 P1；findings/34 §12 把 findings/03 剩余 7 条列为「需产品或架构决策」，未做改动。
本轮先对 findings/01 剩余 6 条与 findings/03 全部 17 条逐条核实当前源码，再按用户授权（「按最建议的模式直接闭环决策」）对 7 项逐一拍板并实现。

本轮未执行任何链上写操作。

## 73.2 findings/01 剩余 6 条：全部收口，本轮无新增改动

| 条目 | 本轮核实结论 | 依据 |
|---|---|---|
| TestUSD 批量转账对被跳过的转账仍扣全额日配额 | 已修 | 改为循环内累计实际成交额、循环后一次性入账 |
| ComplianceEngine.postTransferHook 在 UUPS 部署下不可达 | 误报 | 线上部署的是 Diamond，其 postTransferHook 无鉴权 |
| QuarantineVault.batchReleaseFunds 非标返回值解码 | 已修 | 只接受零长度或恰好 32 字节且为 true |
| MinimalRiskOracle.transferOwnership 遗留 OPERATOR_ROLE | 已修 | 补 `_revokeRole(OPERATOR_ROLE, previousOwner)` |
| FidesOriginTimelock.getEffectiveDelay 与 executeEmergencyModeChange | 主张一不成立、主张二被驳回 | findings/31 §4 |
| RiskRegistryV2 头部存储布局注释 | 已修（范围收窄到 `__gap` 数值） | findings/31 §5 |

**误报核实的关键事实**——`registeredIssuers` 只存在于独立的 `ComplianceEngine.sol`，而生产脚本 `deploy-full.js` 部署的是 Diamond。
本轮实测确认该判定仍然成立，因此**不改** `ComplianceEngine.postTransferHook` 的鉴权判据。

**被驳回的建议不再复议**——findings/31 §4.4 已裁定 `executeEmergencyModeChange` 保持严格 `onlyRole(EXECUTOR_ROLE)`，
因为 OZ 的 `onlyRoleOrOpenRole` 在该角色无成员时会放行任意调用者，改动等于重新打开 `[H-03 FIX]` 关闭的抢跑面。
本轮实测确认 OZ 5.6.1 的 `TimelockController.sol` 确实定义了 `modifier onlyRoleOrOpenRole`，但仍不采纳。

## 73.3 findings/03 全部 17 条的当前状态

已修 10 条——`03-P1-1` ETH 被隔离后仍计入冻结余额、`03-P2-3` 手动 ERC20 隔离读陈旧余额、
`03-P2-4` 引擎可被换成 EOA、`03-P2-6` 稳定币构造器接受非合约引擎、`03-P2-7` simulateTransfer 恒返回 ALLOW、
`03-P2-9` foundry.toml 指向不存在的 Linux 工作区、`03-P3-3` 字节码闸门、`03-P3-4` RiskOracle 余量（测量已过期）、
`03-P3-5` legacy 配置依赖、`03-P3-6` verify_v11.js 发布与校验不同文件的 root。

本轮新修 7 条——见 §73.4。

## 73.4 七项决策与实现

### 73.4.1 03-P2-1 ETH 隔离无记录 —— 决策：建钱包侧记录 + 释放显式拒绝

findings/34 把它标为 PARTIAL（下溢已修、记录仍缺）。完整修法要求新增 `releaseQuarantinedEth`，但**在本仓库不可实现**：
隔离仓没有 ETH 隔离接口，钱包取回 ETH 只能走 `proposeWithdrawETH` / `executeWithdrawETH`，而这两者需要 `EMERGENCY_ROLE`，钱包合约拿不到该角色。
因此本轮取「可对账 + 显式拒绝」：

- `receive()` 与 `quarantineAssets` 的 ETH 分支都写 `quarantineRecords` 与 `quarantineRecordIds[address(0)]`，链上按 recordId 可查每笔 ETH 隔离明细。
  证据见 `apps/contracts/contracts/examples/CompliantSmartWalletBase.sol:275` 的 `quarantineRecords[recordId] = QuarantineRecord({` 与同文件 `:908` 的同名写入。
- `releaseQuarantinedAssets` 对 ETH 记录抛专用错误，不再落到 `frozenBalances` 校验给出误导性的 `InsufficientAvailableBalance`。
  证据见 `apps/contracts/contracts/examples/CompliantSmartWalletBase.sol:970` 的 `if (token == address(0)) revert EthQuarantineNotReleasable();`。

### 73.4.2 03-P2-2 钱包隔离记账用请求额而非实收额 —— 决策：读回实收额全链路使用

隔离仓的 `[H-48]` 已按实收额记账，钱包侧却按请求额记 `frozenBalances` / `availableBalances` / `quarantineRecords`。
fee-on-transfer 代币下两者不一致，`releaseQuarantinedAssets` 要求 `record.amount == amount` 才能释放，而隔离仓只退回实收额，差额永久漂移。
已确认 `QuarantineVault.getRecord` 存在且返回含 `amount` 的结构体，改为读回实收额。
证据见 `apps/contracts/contracts/examples/CompliantSmartWalletBase.sol:938` 的 `uint256 actual = quarantineVault.getRecord(recordId).amount;`。

### 73.4.3 03-P2-5 setComplianceEnabled 绕过 2 天时间锁 —— 决策：非对称时间锁

关闭合规是 fail-open 方向，必须与「替换合规引擎」同等的时间锁；开启合规是 fail-closed 方向，延迟只会让钱包在不合规状态下多跑 2 天，因此保持即时。
这是安全上唯一正确的非对称，也避免了「时间锁形同虚设 + 关闭动作无事件留痕」两个问题。

- `setComplianceEnabled(false)` 现在直接 revert，开启保持即时。
  证据见 `apps/contracts/contracts/examples/CompliantSmartWalletBase.sol:767` 的 `function setComplianceEnabled(bool _enabled) external onlyOwner {`。
- 新增提案、执行、取消三个入口与提案时间戳状态。
  证据见 `apps/contracts/contracts/examples/CompliantSmartWalletBase.sol:775` 的 `function proposeComplianceDisable() external onlyOwner {`、
  同文件 `:785` 的 `function executeComplianceDisable() external onlyOwner {`、同文件 `:794` 的 `function cancelComplianceDisable() external onlyOwner {`。
- 新增三个错误与三个事件，状态变量见同文件 `:67` 的 `uint256 public pendingComplianceDisableTime;`，
  事件见同文件 `:154` 的 `event ComplianceToggled(bool enabled, address indexed by);`，
  错误见同文件 `:198` 的 `error ComplianceDisableRequiresTimelock();`。
- 提案重复提交用专用错误而非复用 `TimelockNotExpired`，避免语义误导。

### 73.4.4 03-P2-8 ReentrancyAttacker.attack() 空桩 —— 决策：实现真实攻击并新增测试

原实现是空函数体，`attackCount` 与 `MAX_ATTACKS` 是死状态，任何用它断言 `QuarantineVault.deposit` 抗重入的测试都提供虚假保证。
删除被本机安全策略禁止，因此实现真实攻击：

- `attack()` 把 `ReentrantERC20` 的回调与自身接起来，回调目标为隔离仓的 `deposit`。
  证据见 `apps/contracts/contracts/test/mocks/ReentrancyAttacker.sol:48` 的 `function attack(address originalOwner, uint256 amount) external {`。
- `ReentrantERC20` 新增回调计数与最近一次回调结果两个可断言字段。
  证据见 `apps/contracts/contracts/test/mocks/ReentrancyAttacker.sol:83` 的 `uint256 public callbackAttempts;` 与同文件 `:86` 的 `bool public lastCallbackSuccess;`，
  写入点见同文件 `:128` 的 `callbackAttempts += 1;` 与同文件 `:132` 的 `lastCallbackSuccess = success;`。
- `MAX_ATTACKS` 由死状态变为活的上界断言，见同文件 `:58` 的 `require(attackCount <= MAX_ATTACKS, "attack exceeded bound");`。
- 新增测试 `apps/contracts/test/ReentrancyBoundaries.test.js:51` 的 `it('blocks a callback token from re-entering the deposit path', async function () {`。
  测试给代币合约授予 `QUARANTINE_ROLE`，确保内层调用真正穿过角色检查抵达 `nonReentrant`，断言回调发生过一次且被拒、外层只产生一条记录。

### 73.4.5 03-P2-10 钱包 nonce 进入签名载荷 —— 决策：从哈希移除

合约自身文档承诺「使用 salt 替代全局递增 nonce，支持离线批量签名与并发提交」，而 nonce 进载荷会让任何先执行的 op 作废其余预签名。
同 owner 加同 salt 的跨钱包重放已由哈希里的 `address(this)` 覆盖，同钱包重放由 `executedOps[opHash]` 覆盖。
兼容性破坏可接受——`packages/config/deployments.json` 中 `CompliantSmartWallet` 为 `null`（未部署），且全仓无任何测试或脚本签发过离线签名（grep `executeWithSignature` 在 `apps/contracts/test` 下零命中）。
证据见 `apps/contracts/contracts/examples/CompliantSmartWallet.sol:107` 的 `bytes32 opHash = keccak256(abi.encode(`。
`walletNonce` 变量与自增保留（ABI 不变），退化为纯执行计数，见同文件 `:132` 的 `walletNonce += 1;`。

### 73.4.6 03-P3-2 op.chainId 未纳入签名 —— 决策：纳入

与上一条同批改，不额外增加破坏面。证据见 `apps/contracts/contracts/examples/CompliantSmartWallet.sol:116` 的 `op.chainId,`。

### 73.4.7 03-P3-1 dailySpent 混淆 mint 流入与 transfer 流出 —— 决策：拆三桶

原实现把 mint 流入与 transfer 流出记进同一个 `dailySpent`，收款方收到铸造后自己的转出额度被同步扣掉，而发行方累计发行量没有任何上限——限额可以对每个收款方各打满一次。
拆成 `dailyMinted`（接收方侧）、`dailyIssued`（发行方侧）、`dailySpent`（流出侧，语义不变）。
证据见 `apps/contracts/contracts/examples/CompliantStableCoin.sol:52` 的 `mapping(address => mapping(uint256 => uint256)) public dailyMinted;`、
同文件 `:54` 的 `mapping(address => mapping(uint256 => uint256)) public dailyIssued;`，
判定见同文件 `:151` 的 `if (dailyMinted[to][currentDay] + amount > policy.dailyLimit) {` 与同文件 `:155` 的 `if (dailyIssued[msg.sender][currentDay] + amount > policy.dailyLimit) {`。

## 73.5 验证

| 项目 | 结果 |
|---|---|
| `hardhat build` | 退出码 0，仅 5 个文件重编译；三条警告均为改动前既有（稳定币变量遮蔽、OZ 不可达代码、钱包未用局部变量） |
| `hardhat test` 全量 | 548 passing / 0 failing（改动前基线 542） |
| `ReentrancyBoundaries` + `CompliantSmartWallet` 单独复跑 | 27 passing / 0 failing，含新重入测试与 6 条合规开关测试 |
| `scripts/check-bytecode-size.js` | 退出码 0，34 个可部署产物均在 EIP-170 与 EIP-3860 之内 |
| 改动文件行尾 | 6 个 Solidity 文件与 2 个测试文件均为 LF，无 CRLF |

合规开关测试更新为非对称语义，见 `apps/contracts/test/CompliantSmartWallet.test.js:207` 的 `it('should reject an immediate compliance disable', async function () {`
与同文件 `:216` 的 `it('should require the timelock before disabling compliance', async function () {`。

## 73.6 findings/72 计数更正

findings/72 §72.5 与 §72.6 把 findings/01 的未核实条目写成「P3 全部 5 条」与「7 条未核实」。
按 findings/01 原文重新清点：P0 一条、P1 四条、P2 五条、P3 四条，合计 14 条；findings/72 已核实 8 条（P0 一条 + P1 四条 + P2 三条），**未核实为 6 条而非 7 条**。
本轮已把该 6 条全部核实完毕（§73.2），因此 findings/01 的 14 条现已全部有明确结论。
findings/72 的其余结论（P0 仍在线、P1 四条已修、P2 三条已核实）经本轮复核仍然成立。

## 73.7 部署影响

| 文件 | 是否影响线上字节码 | 说明 |
|---|---|---|
| `examples/CompliantSmartWalletBase.sol` | 是（示例合约，未部署） | ETH 隔离记录、实收额记账、非对称合规开关 |
| `examples/CompliantSmartWallet.sol` | 是（示例合约，未部署） | 签名载荷变更 |
| `examples/CompliantStableCoin.sol` | 是（示例合约） | 新增两个存储映射；已部署实例为非升级 ERC20，不受影响 |
| `test/mocks/ReentrancyAttacker.sol` | 否 | 测试 mock |
| `test/ReentrancyBoundaries.test.js`、`test/CompliantSmartWallet.test.js` | 否 | 测试 |

**本轮未执行任何链上写操作。** findings/01 的 P0 仍在线，等待 P0-H 线上补救卡片执行。
