# 审查单元 36：apps/contracts 部署与运维脚本（findings/04 批次 D）

本文件记录 `findings/04-contracts-deploy-ops-scripts.md` 中 12 条 P2/P3 的**重新定性**与**修复**，
以及修复过程中新发现的 3 条缺陷。

## 1. 范围与方法

- 范围：findings/04 列出的 12 条 P2/P3（7 条 P2 + 5 条 P3）。
- 方法：先按**当前磁盘代码**逐条重新定性（不采信归档摘要里的状态），再动手修复。
- 验证手段：`node --check` / `py_compile` 语法检查、共享模块功能断言、Python 目标派生实跑、
  模块初始化实跑、以及 **Sepolia 链上只读探测**（`eth_getCode` / `eth_call`）。
- 链上探测全程**无写操作、无任何凭据**；被探测的地址全部来自仓库既有常量与公开的 Safe 官方地址。
- 未执行：任何链上写操作（用户尚未确认部署形态）。这些脚本本身需要网络与私钥才能真正运行，
  因此本次**没有**执行它们的业务路径 —— 该限制见 §7。

## 2. 重新定性：归档摘要中的状态已过期

findings/04 归档时判定 11 条 STILL_PRESENT + 1 条 ALREADY_FIXED。按当前代码逐条复核后：

| # | 条目 | 归档状态 | **实际状态** | 依据（当前代码） |
|---|---|---|---|---|
| 1 | `deploy-diamond-sepolia.js:21` 硬编码已弃用 v2.1 代理 | STILL_PRESENT | STILL_PRESENT | 常量未变；仍按 `isLocal` 分支，无链断言 |
| 2 | `upgrade-riskregistry-p0-2.js:38` 无 chainId/getCode | STILL_PRESENT | STILL_PRESENT | 无任何链或代码校验 |
| 3 | `upgrade-r3-execute.js:56` 报告未发生的升级 | STILL_PRESENT | **ALREADY_FIXED** | 已有 chainId 断言、4 个地址 `getCode` 校验、`oldFacets` 校验、ERC-1967 槽读回断言 |
| 4 | `test-safe-operations.js:208` 三条假绿 | STILL_PRESENT | STILL_PRESENT | 三条路径全部仍在 |
| 5 | `deploy-gnosis-safe.js:277` 不校验代码 / 保留预测地址 | STILL_PRESENT | **PARTIAL** | 依赖 `getCode` 校验已存在；`ProxyCreation` 仍只定位不解码，仍沿用预测地址 |
| 6 | Safe 常量漂移 + 两个 Python 验证脚本指向 pre-R3 | STILL_PRESENT | STILL_PRESENT | 常量仍各自硬编码；7 个 pre-R3 地址仍在 |
| 7 | `grant-role.js:35` 无 chainId/目标代码校验 | STILL_PRESENT | STILL_PRESENT | 无任何校验 |
| 8 | `deploy-reader.js:17` 广播后才校验输入 | STILL_PRESENT | STILL_PRESENT | `TEST_ADDRESS` 检查仍在 deploy 之后 |
| 9 | `deploy-timelock-sepolia.js:23` 无 chainId / 记录名固定 / 不可重跑 | STILL_PRESENT | STILL_PRESENT | 三项均仍在（但机理描述有误，见 §3.3） |
| 10 | `verify-all-sepolia.js:127` shell 插值 + 无标记仍记 success | STILL_PRESENT | STILL_PRESENT | `execSync` 与 `success: true` 兜底均在 |
| 11 | `deploy-full.js:170` 无 chainId 断言 | ALREADY_FIXED | ALREADY_FIXED | `ALLOWED_CHAIN_IDS`（:181）+ `CONFIRM_DEPLOY`（:189） |
| 12 | `upgrade-riskregistry-p0-2.js:24` ERC-1967 槽只打印 | STILL_PRESENT | STILL_PRESENT | 仍只 `console.log` |

**结论**：实际待修为 10 条（9 条 STILL_PRESENT + 1 条 PARTIAL），另有 2 条早已修复。
本批次把 10 条全部修完。

## 3. 关键事实发现（链上只读探测）

### 3.1 Safe 常量：部署脚本那一套在 Sepolia 上根本不存在

审查报告指出两个脚本的 Safe 常量「一个字符不同」。链上探测显示问题远不止于此 ——
`deploy-gnosis-safe.js` 用的 Sepolia 常量里，**三个地址在 Sepolia 上没有任何代码**：

| 用途 | `deploy-gnosis-safe.js` 旧值 | Sepolia `eth_getCode` | `verify-sepolia-safe-multisig.js` 旧值 | Sepolia `eth_getCode` |
|---|---|---|---|---|
| singleton | `0x29fcb43b…c762` | 24421 B，`VERSION()=="1.4.1"` | `0x41675C09…461a` | 23579 B，`VERSION()=="1.4.1"` |
| proxyFactory | `0x4e1DCf7A…ec23` | **0 字节** | `0x4e1DCf7A…ec67` | 3054 B，`proxyCreationCode()` 返回 486 B |
| fallbackHandler | `0xfd0732Dc…8886E3` | **0 字节** | `0xfd0732Dc…Ec99` | 5637 B |
| multiSend | `0x38869bf6…6D2d` | **0 字节**（复测确认） | — | — |

也就是说：**能真正跑通的是验证脚本那一套，部署脚本那一套在 Sepolia 上三缺二**。
早前轮次加入的 `getCode` 闸门把它变成了硬失败而非静默空转 —— 该闸门起了作用，
但脚本因此在 Sepolia 上**永远无法创建 Safe**。

**关于 singleton 的处置（已撤回一次更换）**：两个 singleton 在 Sepolia 上都有代码、都报
`VERSION()=="1.4.1"`、且都与修正后的工厂兼容 —— 实测 `createProxyWithNonce` 对
`0x29fcb43b…c762` 成功返回 `0x2e2aaef21228cec1e9b0741cf61a284f5590a317`。
因此**没有证据支持更换生产 Safe 的 singleton**，共享模块保持 `deploy-gnosis-safe.js` 的原值
`0x29fcB43b46531BcA003ddC8FCB67FFE91900C762`。本轮曾有一版按「SafeL2 变体 vs Safe L1」的
记忆推断把它换成 `0x41675C09…461a`，该推断未被链上实测支持，**已撤回**。
最终采用的是**混合来源**：proxyFactory / fallbackHandler / multiSend / createCall 取自验证脚本那一套
（链上实测存在），singleton 保持部署脚本原值（链上实测存在且与该工厂兼容）。

### 3.2 CREATE2 预测地址错误：根因是 salt 被双重哈希

审查报告把这一条标为 `suspicious`，并猜测「工厂在 proxy 构造器后面多拼了一个 salt 参数」。
用 `eth_call` 模拟 `createProxyWithNonce`（状态被丢弃，无写操作）取得工厂的真实返回值
`0x90BC3bAB1B5c0FD98a4e1917A1CD3f908F4EE90a`，再穷举 40 组 initcode × salt 组合后定位到：

- 正确 initcode = `proxyCreationCode() ++ abi.encode(singleton)`（32 字节）—— **报告的猜测被证伪**
- 正确 salt = `keccak256(abi.encode(bytes32 keccak256(initializer), uint256 saltNonce))` —— **单次** keccak

而 `predictSafeAddress()` 写的是：

```js
const salt = ethers.keccak256(
    ethers.solidityPackedKeccak256(["bytes","uint256"], [ethers.keccak256(initializer), saltNonce])
);
```

`solidityPackedKeccak256` **本身已经做了一次 keccak256**，外面又套一层 → salt 被哈希两次。
实测：旧公式算出 `0xB9db8d8E7eF4D42c4e9A210F654BF6811Ac1F21A`，与工厂真实输出不符；
修正后算出 `0x90BC3bAB1B5c0FD98a4e1917A1CD3f908F4EE90a`，**与工厂输出逐位一致**。

**第二次独立确认（用共享模块的真实常量端到端复算）**：`compare-safe-module-create2.cjs` 直接
`require` `lib/safe-constants.cjs`，用与探针完全相同的 initializer（`setup([0x1111…1111],1,…)`）与
`saltNonce = 987654321` 重算，工厂 `eth_call` 返回 `0x915be04f90b4b9b4fe939ed9ddca163a70fd4a1f`：

| 公式 | 预测地址 | 与工厂输出一致 |
|---|---|---|
| 修正后 `solidityPacked(["bytes","uint256"], …)` | `0x915bE04F90B4b9B4fe939ed9DDCa163a70fd4A1F` | **yes** |
| `abi.encode(bytes32, uint256)`（等价写法） | `0x915bE04F90B4b9B4fe939ed9DDCa163a70fd4A1F` | **yes** |
| 旧的双重哈希 | `0x23338E395eCe806432B8b096b6c37B740A31F4a7` | no |
| `abi.encode(bytes, uint256)`（动态 bytes 解读） | `0xDfE4CF8943275427B3246629F39eeF16b9dbc0CE` | no |

`initcode` 长度 518 字节（`proxyCreationCode()` 486 + `abi.encode(singleton)` 32）。
注意最后一行：归档若把第一参数写成动态 `bytes` 就不等价 —— `bytes32` 与 `solidityPacked` 的 `bytes`
在这一点上逐位相同（`SALT_PACKED_EQ_ABI_BYTES32=yes`），动态 `bytes` 带 offset/length，结果完全不同。

### 3.3 更正审查报告的三处判断

1. **「`ProxyCreation` 事件定位后从不解析」的根因被低估**：报告认为预测地址不可靠是因为 initcode 少拼了 salt。
   实测证明 initcode 是对的，错的是 salt 的哈希次数。报告的机理猜测不成立。
2. **「`deploy-timelock-sepolia.js` 二次运行在 `addEmergencyOperator` revert」不成立**：
   `FidesOriginTimelock` 构造器只给 executors 授 `CANCELLER_ROLE`，**不预注册任何紧急操作员**；
   全新部署的 timelock 上 `emergencyOperators[deployer]` 为 false，首次调用不会 revert。
   真正会 revert 的是 `proposeEnableEmergencyMode`（已有 pending 提案时 `PendingModeChangeActive`）。
   修复仍按幂等守卫实现（对复用同一 timelock 的场景正确），但归档如实记录机理被更正。
3. **「Safe 常量漂移」被低估**：不是「一个字符不同」，而是部署脚本的工厂与 fallback 在 Sepolia 上完全不存在。
## 4. 逐条修复

### 4.1 条目 1 — `deploy-diamond-sepolia.js`：依赖地址改读注册表 + 链闸门

- 根因：常量是 `deployments.json` `deprecated` 段的 v2.1 代代理（`RiskRegistry_v2.1_proxy` / `PolicyEngine_v2.1_proxy`）。
- 修复：`RISK_REGISTRY_SEPOLIA` / `POLICY_ENGINE_SEPOLIA` 改为从 `packages/config/deployments.json` 的
  `networks.sepolia.current` 读取；新增 `ALLOWED_CHAIN_IDS = {31337n, 11155111n}` 断言，以及
  `CONFIRM_DIAMOND_DEPLOY=<chainId>` 二次确认（与 `deploy-full.js` / `deploy-gnosis-safe.js` 同范式）；
  移除 `main()` 内与模块级重复的 `require("fs")`。
- 行为影响：非本地链现在必须显式确认；地址不再可能指向已弃用代际。

### 4.2 条目 2 + 条目 12 — `upgrade-riskregistry-p0-2.js`（两条合并修）

- 链闸门：`chainId !== 11155111n` 直接 throw；`getCode(PROXY) === '0x'` 直接 throw。
- 步骤 2/2（执行升级）：`receipt.status !== 1` throw；ERC-1967 槽改用 `lib/proxy.cjs` 的
  `readImplementationAddress()`（校验代理有代码、槽位格式、槽内非零、实现有代码）读回并与
  `execImpl` 比对，不一致即 throw —— 替换原来的「只打印不比对」。
- 步骤 1/2（提案）：`receipt.status !== 1` throw；新增 `implementationToProposal(implAddr)` 读回，
  为 `bytes32(0)` 即 throw。这一条直接堵住「发给空地址的交易 status=1 被当成提案成功」。
- 依据：`RiskRegistry.sol` 的 `proposeUpgrade` 会写入 `implementationToProposal[newImplementation] = proposalId`，
  因此该读回是有效的成功判据（不是凭空的断言）。

### 4.3 条目 5 — `deploy-gnosis-safe.js`（PARTIAL → FIXED）

- 常量：改用 `lib/safe-constants.cjs`（§3.1 的链上实测结果）。
- 必需依赖（singleton / proxyFactory / fallbackHandler）无代码 → 硬失败；
  可选库（multiSend 等）无代码 → 显式告警，不再把空地址静默写进部署记录。
- `predictSafeAddress()` 的 salt 改为**单次** keccak（§3.2），实测与工厂输出逐位一致。
- `ProxyCreation` 事件：从「只定位」改为逐条 `factory.interface.parseLog()` 解析，取 `args.proxy`
  作为 `safeAddress`；解析不到直接 throw。预测地址仅保留给「已存在」分支与预检使用。
- 结果：写进 `deployments/gnosis-safe-*-latest.json`（`transfer-ownership-to-safe.js` 消费的文件）
  的地址现在是工厂实际报告的地址，而非本地推算值。

### 4.4 条目 4 — `test-safe-operations.js`：7 处假绿路径

| 位置 | 旧行为 | 新行为 |
|---|---|---|
| 测试 1 判定 | `adminRoleCount > 0` 即通过（Safe 只要是任一合约的 admin 就算过） | 必须 `missing.length === 0`；`checkedCount === 0` 判失败 |
| 测试 2「找不到 ComplianceEngine」 | `passed = true`（跳过不算失败） | 判失败，`result.error` 说明未验证 |
| 测试 2 `TEST_MODE=single` | 打印「verified via hasRole check」却**不做任何调用** | 真正 `await contract.hasRole(ADMIN_ROLE, safeAddress)`，无权限判失败 |
| 测试 3「找不到 RiskRegistry」 | `passed = true` | 判失败 |
| 测试 4「找不到 RiskRegistry」 | `passed = true` | 判失败 |
| 测试 5 收集范围 | 只遍历 `deployment.upgrades`（权威记录格式里不存在该键） | 同时遍历 `deployment.contracts` |
| 测试 5 `checkedCount === 0` | 打印「No contracts to check」并 `passed = true` | 判失败 |

脚本结尾的 `Production multisig setup is verified and ready.` 现在只在 5 项全部实打实通过时才打印。

### 4.5 条目 6（JS 部分）— Safe 常量统一 + 私钥校验缺口

- 新建 `scripts/lib/safe-constants.cjs`：唯一的 Safe 常量来源。Sepolia 段逐项标注 `identityVerified`（取值见下），
  Mainnet 段 `identityVerified: {}`（本机无法核实，由运行时 `getCode` 闸门兜底，且当前链白名单不含主网）。
  Sepolia 的 `identityVerified` 取值：`singleton` / `proxyFactory` / `fallbackHandler` / `multiSend` /
  `createCall` 为 `true`；`multiSendCallOnly` 与 `signMessageLib` 为 `false` —— 前者**没有**真实
  MultiSendCallOnly 应有的 delegatecall 守卫（行为矛盾），后者只回通用 `execution reverted`（身份无法确认）。
  这两个地址从不被任何脚本调用、只写进部署记录，故保留原值但在运行时显式告警。
- `verify-sepolia-safe-multisig.js` 改为 `require('./lib/safe-constants.cjs')`，不再硬编码三个地址。
- 新建 `scripts/lib/deployer-key.cjs`：`assertDeployerKey()` 与 `hardhat.config.ts` 的 `deploymentAccount()`
  逐字对齐（同一组 6 个公开已知私钥 + 同样的格式校验）。
- `verify-sepolia-safe-multisig.js:23` 与 `verify-sepolia-admin-acceptance.js:35` 接入该校验。
  这两处此前直接 `new ethers.Wallet(process.env.ADMIN_PRIVATE_KEY, provider)`，完全绕过
  `hardhat.config.ts` 的拦截，会照单接受公开已知的 Hardhat #0 私钥。
### 4.6 条目 7 — `grant-role.js`

- `RISK_REGISTRY` 缺省时改为取 `deployments.json` 的 `networks.sepolia.current.RiskRegistry`（报告要求的默认值）。
- 新增 `chainId !== 11155111n` 断言、`ethers.isAddress()` 校验、`getCode() === '0x'` 校验，
  全部发生在 `getContractFactory` / `attach` 之前。
- 理由：`ORACLE_ROLE` 是风控数据写入角色，授到错误的链或错误的合约上会直接污染风险数据。

### 4.7 条目 8 — `deploy-reader.js`

- `TEST_ADDRESS` 的存在性校验从「部署之后」移到**模块顶层**，并新增 `PROXY_ADDRESS` / `TEST_ADDRESS`
  的 `ethers.isAddress()` 校验 —— 旧代码先广播部署再检查，缺失时 `process.exit(1)` 留下孤儿合约。
- 新增 `getCode(PROXY) === '0x'` 校验（部署前），避免部署一个指向空地址的 Reader。
- 新增部署记录：写入 `deployments/risk-registry-reader-<chainId>.json`（含 address / riskRegistry / chainId / deployer / timestamp）。
  旧代码不写任何记录，地址只存在于终端输出里，等于丢失。

### 4.8 条目 9 — `deploy-timelock-sepolia.js`

- 新增 `chainId !== 11155111n` 断言。
- 记录名由写死的 `sepolia-timelock.json` 改为 `${networkName}-timelock.json`（`networkName` 取自链上网络名，
  `unknown` 时回退 `sepolia`），并补 `mkdirSync(recursive)` —— 旧代码在别的链上跑会静默覆盖
  `verify-timelock-h1.js` 消费的 Sepolia 记录，且 `deployments/` 不存在时会直接崩。
- 两个不可重复的调用都加了幂等守卫：`addEmergencyOperator` 前先读 `isEmergencyOperator(deployer)`；
  `proposeEnableEmergencyMode` 前先读 `emergencyModeChangeTimestamp()`，非 0 则跳过。
- 归档更正：报告称「二次运行在 `addEmergencyOperator` revert」不成立（§3.3 第 2 点），
  但守卫对「复用同一个 timelock」的场景仍然正确，故保留。

### 4.9 条目 10 — `verify-all-sepolia.js`

- `execSync(<shell 字符串>)` → `execFileSync(process.execPath, [HARDHAT_CLI, ...argv], { shell: false })`。
  Windows 上 `npx` 是 `npx.cmd`，`execFile` 无法直接执行；而 `shell: true` 又会把参数交给 `cmd.exe` 解释。
  因此改为**直接用 node 运行 hardhat 的 CLI 入口**（`node_modules/hardhat/dist/src/cli.js`，已实测存在），
  参数以数组传递，全程不经过任何 shell。
- `buildVerifyCommand()`（返回 shell 字符串）→ `buildVerifyArgs()`（返回参数数组）+ `formatCommandForDisplay()`（仅用于日志）。
  参数不再需要手工加引号 —— 数组元素原样传给子进程。
- 「退出码 0 但输出里没有成功标记」由 `success: true` 改为 `success: false`，并写明原因。
  旧行为会把一次并未成功的验证写进报告并驱动整体退出码。

### 4.10 条目 6（Python 部分）— 两个 Etherscan 验证脚本

- `verify_etherscan_direct.py`：硬编码的 `TARGETS` 改为 `build_targets()`，从 `packages/config/deployments.json`
  派生：3 个 UUPS implementation + Diamond + 6 个 facets + QuarantineVault / MerkleRiskRegistry / TestUSD /
  CompliantStableCoin / **FidesOriginTimelock**。旧列表里 7 个地址是 pre-R3 代，
  且完全遗漏了 Timelock。实测目标数由 14 变为 **15**，地址全部为当前代际。
- `verify_etherscan_direct.py` 的 `main()` 新增 `out_path` 形参（默认路径不变）。
- `verify-timelock.py`：目标由 `FidesOriginTimelock_preR3`（`0x04B2Fc88…`）改为注册表 `current` 段的
  `0x02c7e72a10E9893Fd5bE12B62CA67954035a1DFA`；输出改为独立文件
  `deployments/etherscan-verify-timelock.json`，不再覆盖完整验证的结果。

## 5. 修复过程中新发现的 3 条缺陷（审查报告未覆盖）

### 5.1 `inferConstructorArgs` 给「无参构造器」回退 4 个已弃用地址

- 位置：`apps/contracts/scripts/verify-all-sepolia.js` 的 `inferConstructorArgs()`。
- 事实：`contracts/FidesCompliance.sol:218` 是 `constructor() {` —— **当前 FidesCompliance 是 UUPS，构造器无参**。
- 旧代码却为它回退 4 个地址（`0x50aAaf70…` / `0x7a41abE5…` / `0x87089F67…` / `0x497176b2…`），
  这 4 个全部是 `deployments.json` `deprecated` 段的 v2.1 / v2 代地址。代际用错，参数个数也完全不匹配，
  `hardhat verify` 必然失败 —— 而这个失败此前被「无成功标记仍记 `success: true`」掩盖。
- 修复：返回 `[]`；`CompliantStableCoin` 的 engine 兜底改为读注册表 `current.ComplianceEngine`。

### 5.2 两个独立脚本绕过「公开已知测试私钥」拦截

- 位置：`verify-sepolia-safe-multisig.js:23`、`verify-sepolia-admin-acceptance.js:35`。
- 事实：`hardhat.config.ts` 的 `deploymentAccount()` 会拒绝 6 个公开已知的测试私钥，但这两个脚本
  自己构造 provider 与 wallet，完全绕过该守卫。`verify-onchain-functional.js` 已在前序轮次修好，
  这两个是漏网之鱼。
- 修复：新建 `scripts/lib/deployer-key.cjs` 并接入（见 §4.5）。

### 5.3 `hardhat verify` 任务在本项目根本不存在

- 位置：`apps/contracts/scripts/verify-all-sepolia.js` 的整条 JS 验证路径。
- 事实：`hardhat.config.ts` 的 `plugins` 只有 hardhatMocha / hardhatEthers / hardhatChaiMatchers /
  networkHelpers / openzeppelinUpgrades，**没有注册任何 verify 插件**；`node_modules/@nomicfoundation`
  下也没有 hardhat-verify。实测（在 `apps/contracts` 工作目录下）：
  - `node cli.js verify` → `Error HHE404: Task "verify" not found`
  - `node cli.js hardhat verify` → `Error HHE404: Task "hardhat" not found`
  - `node cli.js --version` → `3.24.0`（`--version` 短路，**不能**用来判别 argv 形式）
- 影响：`verify-all-sepolia.js` **从来无法工作**。此前它对每个合约重试 3 次 + 指数退避，每次都失败；
  而「退出码 0 但无成功标记仍记 `success: true`」的兜底又把它伪装成部分成功。真正可用的验证路径是
  Python 的 `verify_etherscan_direct.py`（直连 Etherscan V2 API）。
- 修复（不新增依赖）：`buildVerifyArgs()` 的 argv **去掉前导 `"hardhat"`**（hardhat CLI 取
  `process.argv.slice(2)`，前导 `hardhat` 会被当任务名）；`verifyWithRetry()` 捕获到 `HHE404` /
  `Task "…" not found` 时**立刻中止**并给出可执行提示，不再对每个合约重试 3 次。
- 未做：安装并注册 `@nomicfoundation/hardhat-verify` —— 这会改依赖与 lockfile，属用户决策。
## 6. 验证结果（全部实测）

| 验证项 | 手段 | 结果 |
|---|---|---|
| 14 个文件语法 | `node --check` ×12 / `py_compile` ×2 | 全部 exit 0 |
| 14 个文件行尾 | `detect-eol-batch.cjs` | `CHECKED=14 NOT_LF=0` |
| 合约编译 | `pnpm exec hardhat compile` | `COMPILE_EXIT=0` |
| 合约全量测试 | `pnpm exec hardhat test` | `TEST_EXIT=0`，**542 passing / 0 failing / 0 pending**（5m） |
| 仓库树零写入 | 改动前后源文件计数（排除 node_modules / artifacts / cache / dist / .next / __pycache__ / .venv） | `BEFORE=1827 AFTER=1827` **DELTA=0** |
| 共享模块功能 | 25 条断言 | 全部 PASS（`FAILS=0`） |
| Safe 地址校验和 | `ethers.getAddress(addr) === addr` ×7 | 全部 PASS |
| 公开已知私钥拦截 | 6 个 key 逐个断言被拒 | 全部 PASS |
| CREATE2 预测公式 | 与工厂 `eth_call` 真实输出比对 | `FIXED_FORMULA_MATCH=yes`；`OLD_FORMULA_MATCH=no` |
| CREATE2 端到端（模块真实常量） | `compare-safe-module-create2.cjs` | `MATCH_SOLIDITY_PACKED=yes`；`MATCH_ABI_ENCODE_BYTES32=yes`；`MATCH_OLD_DOUBLE_HASH=no`；`MATCH_ABI_ENCODE_DYNAMIC_BYTES=no` |
| 改动后字节级复检 | `recheck-f04.cjs`（CRLF / 孤立 CR / BOM / 语法） | `CHECKED=14 NOT_LF=0 LONE_CR_FILES=0 BOM_FILES=0 SYNTAX_FAILS=0` |
| Python 目标派生 | 实跑 `build_targets()` | 15 个目标，全部当前代际（含原缺失的 Timelock） |
| `verify-timelock.py` | 实跑模块加载 | `TARGETS` 指向 `0x02c7e72a…`；`OUT` 为独立文件；`main` 接受 `out_path` |
| `verify-all-sepolia.js` 模块初始化 | 实跑脚本 | 打印出 banner（证明 `resolveHardhatCli()` 成功），随后停在缺 `ETHERSCAN_API_KEY` 的首个守卫 |
| 测试是否引用改动文件 | grep `apps/contracts/test` | **0 处引用** |

补充说明：

- `542 passing` 与本轮改动前的基线一致（findings/35 记录的 542）。
- 权威合约集通过数仍为 **538**（542 − 4 个 `layer3` 弃用合约用例）。
- 测试输出里 `pending` 字符串出现 4 次，全部是**测试名**里的字样
  （如 `should revert executing update with nothing pending`），mocha 汇总行只有 `542 passing`，
  没有任何 skipped / pending 用例。
- `verify-all-sepolia.js` 实跑时以 exit 1 结束，这是**预期行为** —— 它在 `main()` 开头就要求
  `ETHERSCAN_API_KEY`；能打印出 banner 本身就证明模块级初始化（含新加的 CLI 解析与注册表读取）成功。
- **归档回写之后又完整重跑了一次。** 本轮对 findings/36 与 SUMMARY §19 的全部更正、
  以及 `deploy-gnosis-safe.js` 的注释更正全部落盘**之后**，重新执行编译 + 全量测试 + 仓库树计数：
  `COMPILE_EXIT=0`、`TEST_EXIT=0`、**542 passing**（5m，mocha 汇总行 `542 passing (542 mocha)`）、
  仓库树 `BEFORE=1827 AFTER=1827` **DELTA=0**、14 文件字节级复检 `SYNTAX_FAILS=0`。
  即：上表所有数字都是**最终磁盘状态**下的实测值，不是改动中途的值。
## 7. 验证手段限制（如实声明）

1. **未执行任何脚本的业务路径。** findings/04 涉及的 10 个脚本都需要网络与 `ADMIN_PRIVATE_KEY` 才能真正运行，
   而本轮既没有私钥，也不允许在用户确认部署形态前做链上写操作。因此：
   - 语法正确性由 `node --check` / `py_compile` 保证；
   - 模块级初始化由**实跑**验证（`verify-all-sepolia.js` 打印出 banner 后才停在缺 `ETHERSCAN_API_KEY` 的首个守卫）；
   - 新增共享模块由 25 条功能断言验证；
   - Python 目标派生由实跑 `build_targets()` 验证；
   - Safe 常量与 CREATE2 公式由**链上只读探测**验证。
   - 但「升级提案/执行」「Safe 创建」「Etherscan 验证提交」这些**写操作路径本身未被执行过**。
2. **合约测试套件不覆盖这些脚本。** 已核实 `apps/contracts/test/` 下**没有任何文件**引用本轮改动的 14 个文件
   （`DeploymentScriptSafety.test.js` 只检查 2 个已禁用脚本）。因此全量测试通过只能证明「没有回归」，
   不能证明「修复生效」——修复生效的证据是上面第 1 点列出的那些定向验证。
3. **Mainnet 的 Safe 常量未核实。** 本机只能访问 Sepolia。`safe-constants.cjs` 的 mainnet 段标注
   `identityVerified: {}`；若将来把主网加入链白名单，运行时 `getCode` 闸门会在地址错误时硬失败。
4. **Etherscan 验证脚本的目标地址正确性 ≠ 源码可验证性。** 目标已改为当前代际，但「R3 源码能否在 Etherscan 上
   验证通过」取决于链上创建码与当前 build-info 是否逐位一致，本次未提交验证。

## 8. 改动文件清单（14 个，全部 LF）

| 文件 | 类型 | 改动 |
|---|---|---|
| `apps/contracts/scripts/lib/safe-constants.cjs` | 新建 | 唯一 Safe 常量来源；Sepolia 段链上实测，逐项 `identityVerified` 标记 |
| `apps/contracts/scripts/lib/deployer-key.cjs` | 新建 | `assertDeployerKey()`，与 `hardhat.config.ts` 逐字对齐 |
| `apps/contracts/scripts/deploy-gnosis-safe.js` | 修改 | 8 处：常量改共享模块、salt 单次哈希、解析 `ProxyCreation`、可选库无代码与身份未证实分别告警、依赖校验改用 `REQUIRED_SAFE_KEYS`、部署记录加 `identityVerified`、注释更正 |
| `apps/contracts/scripts/verify-sepolia-safe-multisig.js` | 修改 | 2 处：常量改共享模块、接入 `assertDeployerKey` |
| `apps/contracts/scripts/verify-sepolia-admin-acceptance.js` | 修改 | 1 处：接入 `assertDeployerKey` |
| `apps/contracts/scripts/deploy-diamond-sepolia.js` | 修改 | 3 处：依赖地址改读注册表、链闸门 + 二次确认、移除重复 `require` |
| `apps/contracts/scripts/upgrade-riskregistry-p0-2.js` | 修改 | 4 处：链/代码闸门、ERC-1967 槽读回断言、提案读回断言、两处 `receipt.status` 校验 |
| `apps/contracts/scripts/grant-role.js` | 修改 | 3 处：默认地址读注册表、链闸门、地址与代码校验 |
| `apps/contracts/scripts/deploy-reader.js` | 修改 | 3 处：输入前置校验、部署前 `getCode`、新增部署记录 |
| `apps/contracts/scripts/deploy-timelock-sepolia.js` | 修改 | 3 处：链闸门、两处幂等守卫、记录名按网络 + `mkdirSync` |
| `apps/contracts/scripts/test-safe-operations.js` | 修改 | 7 处假绿路径全部 fail-closed；另改为先读合约自身的 `ADMIN_ROLE()` 常量、读不到才回退本地哈希 |
| `apps/contracts/scripts/verify-all-sepolia.js` | 修改 | 6 处：无 shell 调用、参数数组化、无成功标记判失败、`inferConstructorArgs` 修正、argv 去掉前导 `"hardhat"`、HHE404 立刻中止 |
| `apps/contracts/scripts/verify_etherscan_direct.py` | 修改 | 3 处：`TARGETS` 改由注册表派生、`main(out_path=)`、补 `makedirs` |
| `apps/contracts/scripts/verify-timelock.py` | 重写 | 目标改为当前 Timelock；输出改独立文件 |

## 9. 状态汇总

| # | 条目 | 严重度 | 修复前 | 修复后 |
|---|---|---|---|---|
| 1 | `deploy-diamond-sepolia.js` 硬编码已弃用 v2.1 代理 | P2 | STILL_PRESENT | **FIXED** |
| 2 | `upgrade-riskregistry-p0-2.js` 无 chainId/getCode | P2 | STILL_PRESENT | **FIXED** |
| 3 | `upgrade-r3-execute.js` 报告未发生的升级 | P2 | ALREADY_FIXED | ALREADY_FIXED（本轮未改） |
| 4 | `test-safe-operations.js` 假绿 | P2 | STILL_PRESENT | **FIXED（7 处）** |
| 5 | `deploy-gnosis-safe.js` 预测地址 / 事件不解析 | P2 | PARTIAL | **FIXED** |
| 6 | Safe 常量漂移 + 两个 Python 脚本指向 pre-R3 | P2 | STILL_PRESENT | **FIXED** |
| 7 | `grant-role.js` 无 chainId/目标代码校验 | P2 | STILL_PRESENT | **FIXED** |
| 8 | `deploy-reader.js` 广播后才校验输入 | P3 | STILL_PRESENT | **FIXED** |
| 9 | `deploy-timelock-sepolia.js` 无 chainId / 记录名固定 | P3 | STILL_PRESENT | **FIXED（机理已更正）** |
| 10 | `verify-all-sepolia.js` shell 插值 + 假成功 | P3 | STILL_PRESENT | **FIXED** |
| 11 | `deploy-full.js` 无 chainId 断言 | P3 | ALREADY_FIXED | ALREADY_FIXED（本轮未改） |
| 12 | `upgrade-riskregistry-p0-2.js` ERC-1967 槽只打印 | P3 | STILL_PRESENT | **FIXED** |
| N1 | `inferConstructorArgs` 给无参构造器回退 4 个已弃用地址 | P2（自评） | 新发现 | **FIXED** |
| N2 | 两个独立脚本绕过公开已知测试私钥拦截 | P2（自评） | 新发现 | **FIXED** |
| N3 | `hardhat verify` 任务在本项目不存在，JS 验证路径从未工作 | P2（自评） | 新发现 | **PARTIAL**（argv + HHE404 中止已修；插件安装待用户决策） |

**findings/04 的 12 条 P2/P3 现为：10 FIXED / 2 ALREADY_FIXED / 0 STILL_PRESENT / 0 PARTIAL。**
另有 3 条新发现缺陷（N1 / N2 / N3），其中 N1、N2 已修复，N3 的插件安装待用户决策。
