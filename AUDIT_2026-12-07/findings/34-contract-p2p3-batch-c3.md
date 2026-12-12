# 单元 34 — 合约 P2/P3 批次 C3（findings/03）

- 审计轮次：2026-12-07 审计的延续执行，实际改动日期 2026-12-09
- 范围：`apps/contracts/` 中 findings/03 标记为 STILL_PRESENT 的条目
- 基线：批次 C2 之后 527 passing / 0 failing
- 本批结果：`hardhat compile` exit 0；`hardhat test` exit 0；**527 passing / 0 failing**（无回归）
- 改动文件行尾：6 个文件改动前后均为 LF（`detect-eol.cjs` 逐个复核，CRLF=0）

## 1. 本批处理结果总表

| 条目 | 位置 | 原判 | 本批结论 |
|---|---|---|---|
| 03-P2-1 | `CompliantSmartWalletBase.sol` `quarantineAssets` ETH 分支 | STILL_PRESENT | **PARTIAL** |
| 03-P2-3 | `CompliantSmartWalletBase.sol` `quarantineAssets` ERC20 分支 | STILL_PRESENT | **FIXED** |
| 03-P2-4 | `CompliantSmartWalletBase.sol` `proposeEngineChange` / `executeEngineChange` | STILL_PRESENT | **FIXED** |
| 03-P2-6 | `CompliantStableCoin.sol` 构造器 | STILL_PRESENT | **FIXED** |
| 03-P2-9 | `apps/contracts/foundry.toml` | STILL_PRESENT | **FIXED** |
| 03-P3-3 | `scripts/check-bytecode-size.js` | STILL_PRESENT | **FIXED** |
| 03-P3-4 | `RiskOracle` 距 EIP-170 仅 76 字节 | STILL_PRESENT | **RESOLVED（测量已过期）** |
| 03-P3-5 | `hardhat.config.legacy.cjs` | STILL_PRESENT | **FIXED（其中 viaIR 指控为误报）** |
| 03-P3-6 | `verify_v11.js` | STILL_PRESENT | **FIXED** |

## 2. 03-P2-4 — 引擎可被换成 EOA，合规闸门 fail-open（已修）

```solidity
function executeEngineChange() external onlyOwner {
    if (pendingComplianceEngine == address(0)) revert NoPendingChange();
    if (block.timestamp < pendingEngineChangeTime) revert TimelockNotExpired();
    complianceEngine = IWalletCompliance(pendingComplianceEngine);   // 无 code.length 校验
```

构造器对三个依赖都校验 `code.length == 0`，`setQuarantineVault` 也一样，唯独引擎替换路径没有。对无代码地址的调用会「成功」并返回空数据，于是 `_preComplianceCheck` 看到成功的 `preExecutionHook` 调用，**钱包每一次操作都通过合规闸门** —— 钱包所有者单独即可 fail-open 掉产品的核心保证。

修法：在 `proposeEngineChange` 与 `executeEngineChange` 各加一次 `code.length == 0` 校验。提案时先拦下让失败尽早暴露；执行时再校验一次，因为提案与执行之间隔着 `ENGINE_CHANGE_TIMELOCK`（2 天），期间目标地址的代码可能已被销毁。

## 3. 03-P2-6 — 稳定币构造器接受非合约引擎（已修）

```solidity
constructor(string memory name, string memory symbol, address _complianceEngine) ERC20(name, symbol) {
    if (_complianceEngine == address(0)) revert InvalidAddress();
    complianceEngine = IAssetCompliance(_complianceEngine);   // 无 code.length 校验
```

`setComplianceEngine` 一直带 `code.length` 校验（`[L-02 FIX]`），但主部署路径 —— 构造器 —— 没有。合规调用写成 `try complianceEngine.preTransferHook(...) { } catch { revert … }`，对无代码地址的调用**会成功**，于是 `try` 分支恒被取用：制裁/AML 筛查在 mint / burn / 每笔 transfer 上全部静默失效，而 `complianceEnabled` 仍报 `true`。

修法：构造器补 `if (_complianceEngine.code.length == 0) revert InvalidAddress();`。

## 4. 03-P2-3 — 手动 ERC20 隔离路径读陈旧余额（已修）

```solidity
} else {
    // ERC20: 通过隔离仓 API 创建正式隔离记录
    uint256 avail = availableBalances[token];   // 从未同步
    if (avail < amount) revert InsufficientAvailableBalance();
```

`availableBalances[token]` 只由 `_syncAvailableBalance` 写入，而它仅在 `transferETH` / `transferToken` / `_executeOperation` / `_executeOperationRaw` 中被调用。**收款后从未转出过的钱包该值为 0**，于是合法金额也会被判 `InsufficientAvailableBalance` —— 运营方的手动 ERC20 隔离路径在最常见的场景下完全不可用。ETH 分支用的是实时余额，两个分支语义不一致。

修法：读取前调用 `_syncAvailableBalance(token)`，与 `transferToken` 保持一致。

## 5. 03-P2-9 — foundry.toml 指向不存在的 Linux 工作区（已修）

原 `remappings` 与 `allow_paths` 全部是另一台机器的绝对路径（`/root/.openclaw/workspace/fidesorigin-demo`），本机不存在，`forge` 也未安装，Foundry 构建必然失败。此外：

- 钉死的 `@openzeppelin/contracts-upgradeable` **4.5.2** 与 `package.json` 锁定的 **5.6.1** 不符；`@chainlink/contracts` **1.3.0** 与锁定的 **1.5.0** 不符。
- `optimizer_runs = 200` 与 `hardhat.config.ts` 的 `runs: 1` 不一致，且缺 `evm_version`（Hardhat 钉 `cancun`），会产出与 Hardhat 不同的字节码，而 `scripts/check-bytecode-size.js` 只检查 Hardhat 产物。

修法：remappings / allow_paths 改为相对 `node_modules`；`optimizer_runs = 1`；新增 `evm_version = "cancun"`。

## 6. 03-P3-3 — 字节码闸门只查 runtime 且跳过含 `test` 的路径（已修）

```javascript
const bytecode = artifact.deployedBytecode;          // 只查 runtime
if (location.includes(`${path.sep}test${path.sep}`)) continue;   // 子串匹配
```

两处问题：

1. 只比 `deployedBytecode` 与 EIP-170（24576），从不检查 EIP-3860 initcode 上限（49152）。initcode 超限的合约即使 runtime 合规也会在真实链上部署失败，而本地网络开了 `allowUnlimitedContractSize`，测试永远暴露不出来。
2. `test` 跳过是子串匹配，任何位于名为 `test` 的目录下的生产合约都会被静默排除在闸门之外。

修法：同时校验 `artifact.bytecode` 与 49152；跳过改为精确前缀 `artifacts/contracts/test/`，并打印被跳过的条目以便审计。

实跑验证：

```text
GATE_EXIT=0
Skipped 12 test artifact(s): test\MockChainlinkRouter.sol\MockChainlinkRouter.json, ...
Verified 34 deployable artifacts: all within 24576 runtime / 49152 initcode bytes.
```

## 7. 03-P3-5 — legacy 配置（已修；其中 `viaIR` 指控为误报）

**成立的部分**：`require('@nomicfoundation/hardhat-chai-matchers')` 引用的包既未在 `package.json` 声明，也不在 `apps/contracts/node_modules` 或工作区根 `node_modules` 中（实测 `LITE_MATCHERS=False` / `ROOT_MATCHERS=False`，而 `ETHERS_MATCHERS=True`）。因此本回退配置在本工作区一加载就 `MODULE_NOT_FOUND`。已改为已声明且已安装的 `@nomicfoundation/hardhat-ethers-chai-matchers`。

**不成立的部分**：原条目称第 89 行 `viaIR: true` 位于 `solidity` 层而非 `solidity.settings` 层。实测缩进为 6 空格，与 `optimizer` 同级，`settings` 在 4 空格、`solidity` 在 2 空格 —— `viaIR` 确实在 `settings` 下，位置正确。**该子项为误报，未做改动。**

## 8. 03-P3-6 — verify_v11.js 发布与校验不同文件的 root（已修）

```javascript
const tree = StandardMerkleTree.load(treeDump);
console.log('Root:', tree.root);                        // 校验并打印的是树本身的 root
...
const merkleRoot = fs.readFileSync('./data-sync/cache/merkle-root-v11.txt', 'utf8').trim();   // 上链的却是另一个文件
```

两者从未被断言一致，root 也未校验是否为 `bytes32(0)`，且两个路径都是 CWD 相对。陈旧或分叉的 txt 会静默发布与已验证树不符的 root。

修法：由 `tree.root` 直接派生并内联进生成的更新脚本；断言格式与非零；路径改为相对仓库根（`path.resolve(__dirname, '..')`）；生成的脚本在交易后回读链上 root 并与发布值比对。

## 9. 03-P3-4 — RESOLVED：原测量已过期

原条目称 `RiskOracle = 24500` 字节（距 EIP-170 仅 76 字节）。当前实测：

```text
RiskOracle.json        runtime=22268  headroom=2308  initcode=24187
ComplianceEngine.json  runtime=23365  headroom=1211  initcode=23863
FidesCompliance.json   runtime=23717  headroom=859   initcode=24206
```

`[AUDIT FIX 2026-12-08 P0]` 把 Chainlink 的 CBOR 编码器从 `RiskOracle` 运行时字节码内联改为已链接的外部库 `RiskOracleResponse.buildRequest`，正是原条目建议的「把逻辑推进外部库」，`RiskOracle` 因此从 24500 降到 22268，余量由 76 字节变为 2308 字节。**本条已由该轮修复解决，无需再改。**

> 注：本批对 `RiskOracle.sol` 的改动（`02-P2-4` / `02-P2-5`）未改变字节码规模，余量仍为 2308。

## 10. 03-P2-1 — PARTIAL：下溢已修，ETH 隔离记录仍缺失

**已解决的部分**：`[P1-10 FIX]` 已把 ETH 转出改记到 `quarantinedEthAmount`，不再累加 `frozenBalances[address(0)]`；可用余额计算改为 `avail = bal > frozen ? bal - frozen : 0`，不再有 `Panic(0x11)`。

**仍存在的部分**：ETH 分支仍然**不写** `quarantineRecords[recordId]` / `quarantineRecordIds[address(0)]`（只有 ERC20 分支写），而 `releaseQuarantinedAssets` 开头就是 `if (record.recordId == bytes32(0)) revert("Record not found")`。因此**被隔离的 ETH 无法通过钱包释放**，只能走隔离仓的 `proposeWithdrawETH` / `executeWithdrawETH` 紧急路径（且可提到任意地址）。

完整修法需要：为 ETH 建立记录，并新增 `releaseQuarantinedEth(recordId)` 把 ETH 退回钱包同时递减 `quarantinedEthAmount` —— 这是一次功能新增，且要决定隔离仓是否也应为 ETH 建立正式隔离记录（当前它没有 ETH 隔离接口）。**留待决策。**

## 11. 验证

```text
hardhat compile   → COMPILE_EXIT=0
hardhat test      → TEST_EXIT=0      527 passing (4m) / 527 passing (527 mocha) / 0 failing
check:size        → GATE_EXIT=0      34 deployable artifacts within 24576 / 49152 bytes
detect-eol.cjs    → 6 个改动文件 CRLF=0，全部 EOL=LF
```

## 12. findings/03 剩余 7 条：均需产品或架构决策

| 条目 | 需要的决策 |
|---|---|
| 03-P2-1 ETH 隔离无记录 | 为 ETH 建记录 + 新增 `releaseQuarantinedEth`（功能新增）；并决定隔离仓是否也应为 ETH 建正式记录 |
| 03-P2-2 钱包隔离记账用请求额而非实收额 | 读回 `quarantineVault.getRecord(recordId).amount` 并全链路改用实收额（需确认该 getter 存在） |
| 03-P2-5 `setComplianceEnabled(false)` 绕过 2 天时间锁 | 把开关并入引擎变更的时间锁（产品行为变更）vs 保留即时开关 |
| 03-P2-8 `ReentrancyAttacker.attack()` 空桩 | 实现真实重入攻击（需把 `ReentrantERC20` 的回调与 `attack()` 接起来）vs 标注该 mock 不提供保证（删除被本机策略禁止） |
| 03-P2-10 钱包 nonce 进了签名载荷 | 从哈希移除 nonce、仅靠 `salt` + `executedOps` 去重（**破坏既有签名者**）vs 保留 |
| 03-P3-1 `dailySpent` 混淆 mint 流入与 transfer 流出 | 拆分 `dailyMinted` / `dailySpent` / `dailyIssued` 三套计数器（新增存储） |
| 03-P3-2 `op.chainId` 未纳入签名 | 加入 `abi.encode(...)`（**破坏既有签名**）vs 保留 |

其中 03-P2-10 与 03-P3-2 都会改变签名哈希，任何已签发但未执行的离线签名将失效，属于明确的兼容性破坏。

## 13. 部署影响

| 文件 | 是否影响线上字节码 | 说明 |
|---|---|---|
| `examples/CompliantSmartWalletBase.sol` | 是（示例合约） | 新增 `code.length` 校验 + 隔离前同步余额。 |
| `examples/CompliantStableCoin.sol` | 是（示例合约） | 构造器新增 `code.length` 校验。 |
| `foundry.toml` / `hardhat.config.legacy.cjs` / `scripts/check-bytecode-size.js` / `verify_v11.js` | 否 | 工具链与脚本，不进入链上字节码。 |

**本批未执行任何链上写操作。** 合约上线形态仍待用户确认。

