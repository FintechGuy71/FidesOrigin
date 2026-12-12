# 审查单元 18 复核与修复：packages/on-chain-sdk / packages/sdk/on-chain / legacy packages/sdk

> 本文件是 `AUDIT_2026-12-07/findings/18-sdk-onchain-examples.md`（**25 条**：2 P0 + 9 P1 + 7 P2 + 7 P3）的复核 + 修复 + 验证归档。
> 原报告的基线声明一律不采信：全部引用文件已按当前代码重新定性。

## 1. 结论摘要

| 维度 | 结果 |
|---|---|
| 原报告条目 | 25 条（2 P0 + 9 P1 + 7 P2 + 7 P3） |
| 已修复（本轮之前已落地） | 21 条 |
| 部分修复 | 1 条（P1-9 `@fidesorigin/on-chain-sdk` 可构建 / 可消费） |
| **未修复** | **3 条 P1，全部集中在孤儿包 `packages/sdk/on-chain`** |
| 本轮新发现 | 3 条（N1 已修；N2 / N3 归档） |
| 本轮改动文件 | 2 个（均为注释横幅，**零行为变更**） |
| 破坏性变更 | **零** |

**关键结论**：25 条里 21 条在本轮之前已落地（源码带 `[Audit 2026-12-07 #18 ...]` / `[AUDIT FIX 2026-12-09 P0]` 注释）。
**规范实现 `packages/on-chain-sdk`（`@fintechguy71/on-chain-sdk` v0.1.0）已把报告的全部 P0 / P1 / P2 / P3 修完**；
未修的 3 条 P1 全部落在 `packages/sdk/on-chain`（`@fidesorigin/on-chain-sdk` v1.0.0）——
一个不在 pnpm workspace、无 `node_modules`、零引用、无发布流程、npmjs 上不存在的**孤儿重复实现**。

## 2. 基线核验（快照比对）

`probe-f18-baseline.cjs` 递归枚举三棵树（排除 `node_modules` / `dist` / `.turbo` / `coverage`），
逐文件与只读快照 `.audit-backup-20261207` 比 SHA-256 前 12 位：

```
TOTAL=64  SAME=15  CHANGED=38  NEW=11  REMOVED=0
```

报告引用的源文件**几乎全部已变**，因此报告的行号与「当前状态」判断一律重新核实。
报告自身在 `Not covered` 里已声明「仓库被并发修改」「未跑任何 build / test / lint」，与本结果一致。

**11 个快照缺失（新增）文件**中，与本单元直接相关的 3 个：

- `packages/on-chain-sdk/src/mock-provider.ts`（1,843 B）—— 规范包新增的测试用 mock provider
- `packages/sdk/on-chain/scripts/write-esm-pkg.cjs`（573 B）—— 孤儿包新增，给 `dist/esm` 补 `{"type":"module"}`
- `packages/sdk/on-chain/tsconfig.cjs.json`（148 B）—— 孤儿包新增的 CJS 构建配置

其余 8 个是单元 17 的产物（`packages/sdk/src/*.test.ts` × 6、`vitest.config.ts`、以及 2 个 `audit2026-unit17-*` 测试），已在 findings/55 归档。

**38 个已变文件**中，本单元引用到的全部源码均在列（`on-chain/src/{compliance,abis,types,utils}.ts`、
`on-chain-sdk/src/{index,abi,types,index.test}.ts`、`sdk/{abis.js,fides-origin-sdk.js,publish.sh,.npmrc,rollup.config.mjs}`、
`sdk/examples/{node.js,react.tsx,website-react.tsx}`），因此报告给出的每个行号都必须在当前文件上重新定位。

## 3. 环境与范围纠正

### 3.1 两个链上 SDK 的关系（决定严重性定级）

| | `packages/on-chain-sdk` | `packages/sdk/on-chain` |
|---|---|---|
| 包名 | `@fintechguy71/on-chain-sdk` | `@fidesorigin/on-chain-sdk` |
| 版本 | `0.1.0` | `1.0.0` |
| 在 pnpm workspace 内 | **是**（`pnpm-workspace.yaml:3` 的 `packages/*`） | **否**（`packages/*` 不匹配孙目录） |
| 在 `pnpm-lock.yaml` | **是**（`:415 packages/on-chain-sdk:`） | 否 |
| `node_modules` | 有（`ethers` / `typescript` / `tsup` / `vitest` 齐备） | **无** |
| 构建 | `tsup`（`package.json:9`） | `tsc && tsc -p tsconfig.cjs.json && node scripts/write-esm-pkg.cjs` |
| 测试 | `vitest run`（`src/index.test.ts` 24,715 B + `src/mock-provider.ts`） | **无任何测试** |
| CI | `.github/workflows/publish-onchain-sdk.yml`（typecheck / build / test / 发布校验） | 无 |
| 发布 | `publishConfig.registry = https://npm.pkg.github.com` | 无 `publishConfig`、无 publish 脚本、无 workflow |
| npmjs 上是否存在 | 404（走 GitHub Packages，npmjs 无此包属正常） | **404（该名字从未发布到任何 registry）** |
| 仓库内引用 | `apps/web` 文档 4 语言版本、`apps/web/scripts/verify-content.mjs:236`、CI workflow | **零引用**（只有自身文件与两处注释） |

`packages/sdk/on-chain/src/abis.ts:23` 自己的头注已写明：

```
⚠ 本包（packages/sdk/on-chain）不在 pnpm workspace 内、没有发布流程；
  对外发布的 SDK 是 packages/on-chain-sdk（@fintechguy71/on-chain-sdk）。
```

### 3.2 孤儿包仍可被消费（未修 P1 的真实可达路径）

孤儿包**不是**完全不可达 —— 它的 `dist/` 是 2026-12-08 的构建产物，16 个文件齐全：

```
dist/cjs/{abis,compliance,index,types,utils}.js   dist/esm/{...}.js + package.json
dist/types/{abis,compliance,index,types,utils}.d.ts
```

且 `packages/sdk/on-chain/package.json:5-7` 的 `main` / `module` / `types` 全部能解析，
因此**按路径 `require` 该目录是可行的**，会拿到下文 §4.2 的三条 fail-open 行为。
这一点是本单元把 3 条 P1 保留为「未修复」而非「已失效」的原因。

### 3.3 报告的两处事实纠正

1. 报告称「`packages/on-chain-sdk/src/index.ts:33-47` 只校验存在性」—— 当前该构造器（`:165`）已用
   `requireAddress()`（`:103`）做 EIP-55 + 零地址校验，并强制解析期望 chainId（`:119`）。报告描述的是旧版本。
2. 报告称「`@fidesorigin/on-chain-sdk` cannot be built or consumed as published」—— 当前 `dist/` 存在、
   `main` / `module` / `types` 可解析、`tsc --noEmit` EXIT=0，因此**按路径可消费**；
   真正未修的是「不在 workspace 内 → `pnpm --filter` 构建失败」与「包名未发布」两点（见 §4.2 P1-9）。

## 4. 逐条核实结果（25 条）

### 4.1 P0（2 条）—— 全部已修复

#### P0-1 `getRiskProfile` 互换 `isSanctioned` 与 `lastUpdated`

**状态**：已修复（本轮之前已落地，源码带 `[AUDIT FIX 2026-12-09 P0]` 注释块）。

**依据**（`packages/sdk/on-chain/src/compliance.ts`）：

- `:213` `async getRiskProfile(address: string): Promise<RiskProfile> {`
- `:223` `const [riskScore, tier, tags, lastUpdated, isSanctioned] = await this.riskRegistry.getRiskProfile(address);`
- `:228` `isSanctioned: Boolean(isSanctioned),`

解构顺序已与 ABI 声明一致（`lastUpdated` 在前、`isSanctioned` 在后），
`Boolean(...)` 消除了原报告指出的「`uint256` 时间戳泄漏成 truthy」的类型谎言。
规范包 `packages/on-chain-sdk` 原本就正确（`src/abi.ts:19` 声明平铺 5 值且顺序正确）。

#### P0-2 `simulateStableCoinTransfer` 把 HOLD 与引擎不可达报成「可以转账」

**状态**：**两个包都已修复**。

**孤儿包**（`packages/sdk/on-chain/src/compliance.ts`）：

- `:47` `const ENGINE_CHECK_SKIPPED_REASON = 'engine check skipped (unauthorized or unavailable)';`
- `:566` `async simulateStableCoinTransfer(`
- `:584` `const engineUnavailable = reason === ENGINE_CHECK_SKIPPED_REASON;`
- `:585` `const wouldSucceed = !engineUnavailable && (decision === Decision.ALLOW || decision === Decision.FLAG);`

**规范包**（`packages/on-chain-sdk/src/index.ts`）：

- `:78` `export function deriveSimulationOutcome(decision: Decision, reason: string): SimulationOutcome {`
- `:688` `async simulateStableCoinTransfer(`

`deriveSimulationOutcome` 把 BLOCK → `blocked`、HOLD → `held`、引擎不可达 → `engine-unavailable`，
只有 ALLOW / FLAG → `allowed`；合约原始布尔值保留在 `contractWouldSucceed` 字段供审计对照。

### 4.2 P1（9 条）—— 6 条已修复 / 1 条部分修复 / 3 条未修复

#### P1-1 `validateTransfer` 对非发送方调用方 revert —— 第三方无法使用

| 包 | 状态 | 依据 |
|---|---|---|
| `packages/on-chain-sdk` | **已修复** | `src/index.ts:238` 的 `validateTransfer` 用 `isUnauthorizedCaller()` 识别 `UnauthorizedCaller(address)` 选择器，`:255` 抛 `UnauthorizedCallerError`（给出可操作提示）；另提供免鉴权的 `precheckTransfer()`（`:290`），其 `strictUnknown` 默认 fail-closed（`:298`），未知档案返回 `unknownProfile: true` + BLOCK（`:315` / `:324`） |
| `packages/sdk/on-chain` | **未修复** | `src/compliance.ts:191` 的 `validateTransfer` 直接 `await this.complianceEngine.validateTransfer(...)`，全文件无 `UnauthorizedCaller` 识别、无免鉴权替代路径 |

#### P1-2 `getIssuerPolicy` 解出静默垃圾值（扁平 ABI vs 8 字段 struct）

**状态**：已修复（两包）。

- 孤儿包 `src/abis.ts:76` 现在是 `function getIssuerPolicy(address issuer) view returns (tuple(uint256 maxTxAmount, uint256 dailyLimit, bool allowMediumRisk, bool allowHighRisk, bool blockMixer, bool requireDestinationKYC, uint256 cooldownPeriod, address[] blockedTokens))`
- 孤儿包 `src/compliance.ts:462` `private _parseIssuerPolicy(policy: any): IssuerPolicy` 逐字段解出，`blockedTokens` 缺省降级为 `[]`（`PolicyEngine.defaultIssuerPolicy` 的自动 getter 省略动态数组成员，见 `:283` `getDefaultIssuerPolicy()` 的注释）
- 规范包 `src/abi.ts` 同样声明 8 字段 tuple

#### P1-3 `getAddressRisk` 的 ABI 形状与字段顺序不符

**状态**：已修复。孤儿包 `src/abis.ts:74`：

```
function getAddressRisk(address account) view returns (tuple(uint8 riskScore, uint8 tier, bytes32[] tags, uint256 lastUpdated, bool isSanctioned))
```

#### P1-4 Hold 管理 API 指向已部署合约里不存在的函数

**状态**：已修复（两包）。孤儿包：

- `src/compliance.ts:344` `releaseHold` → 真实入口 `releaseQuarantine`
- `src/compliance.ts:355` `getAllHoldRecords` → `getQuarantineListLength` + `getQuarantineListPaginated`
- `src/compliance.ts:362` `getHoldRecord` → `getQuarantineRecord`
- `getHeldFunds` 已移除（隔离记录按 quarantineId 存储，合约不维护「某地址在某资产上的隔离总额」聚合量）

规范包对应 `src/index.ts:648` / `:664` / `:671`。

#### P1-5 `SanctionAdded` 已声明但已部署注册表从不发出 —— `onSanctionAdded` 是死监听

**状态**：已修复（两包）。

- 孤儿包 `src/compliance.ts:416` `onSanctionAdded(callback: ...)` 改为订阅真实存在的 `RiskProfileUpdated`（`:429`），仅当 `isSanctioned === true` 时回调；`:388` 的 `onTransferValidated` 保留但注释已标明该事件在已部署 Diamond 上永不触发（`apps/contracts` 全仓无 `emit`），并新增 `onTransferRecorded`（`:402`）指向引擎 `postTransferHook` 真实发出的事件
- 规范包 `packages/on-chain-sdk/src/index.ts:792` `onSanctionAdded` + `deriveSanctionAdded()`（`:90`）同样从 `RiskProfileUpdated` 派生；`:727` `onTransferValidated` 同样标为死监听，`:752` `onTransferRecorded` / `:771` `onRiskProfileUpdated` 指向真实事件

#### P1-6 SDK 从 `RiskRegistry` 读制裁，但已部署的 OFAC 名单在 `MerkleRiskRegistry` —— 制裁不可见（fail-open）

| 包 | 状态 | 依据 |
|---|---|---|
| `packages/on-chain-sdk` | **已修复** | `src/index.ts:501` `getSanctionStatus()` 同时读两个注册表：`resolveRegistry()`（`:824`）读引擎实际配置的 `riskRegistry()`，`MERKLE_REGISTRY_ABI`（`packages/on-chain-sdk/src/abi.ts:109`）读 `MerkleRiskRegistry`。`getAddressRiskScore` ≥ 100（`OFAC_RISK_SCORE`）直接判制裁；否则要求 Merkle proof，用 `verifyAddress` 在链上核验；无法确认时返回 `status: 'unknown'`，`isSanctioned()`（`:610`）fail-closed 抛 `SanctionStatusUnknownError`（`:613`）。另提供 `getMerkleRoot()`（`:619`）与 `verifyOfacMembership()`（`:634`） |
| `packages/sdk/on-chain` | **未修复** | `src/compliance.ts:138` `async isSanctioned(address: string): Promise<boolean> {`，`:139` `return this.riskRegistry.isSanctioned(address);` —— 只读 `RiskRegistry`，对 Merkle 名单内地址返回 `false`；全文件无 `MerkleRiskRegistry` 引用 |

**名单确实在 Merkle 上的依据**（源码级，**未做链上验证** —— 本机无 RPC、无签名）：

- `DEPLOYED.md:71` `MerkleRiskRegistry` `0x31A034efbe22eDc1a78ceb37F52BA869D869c33B`「直部署（已推送 OFAC 真实 root，见下）」
- `DEPLOYED.md:80` 「Merkle 风险名单状态（2026-08-24 已激活）」；`:82` 数据源 = 美国财政部 OFAC SDN 官方名单；`:85` 推送交易 `0x90a0a04b...`（区块 11557471，经 `updateMerkleRootFromOracle`）
- `apps/contracts/contracts/MerkleRiskRegistry.sol:40` `bytes32 public merkleRoot;`、`:276` `function verifyAddress(`、`:360` `function getAddressRiskScore(address addr)`、`:426` `function getMerkleRoot()`

#### P1-7 全无 chain-id 校验 —— 主网 provider 对 Sepolia 地址静默返回「未制裁」

| 包 | 状态 | 依据 |
|---|---|---|
| `packages/on-chain-sdk` | **已修复** | `src/index.ts:218` `private async assertChainId()` 在所有读路径首行调用，不匹配抛 `ChainMismatchError`；`resolveExpectedChainId()`（`:119`）从 `options.chainId` 或 `KNOWN_DEPLOYMENT_CHAIN_IDS`（`packages/on-chain-sdk/src/abi.ts:169`，由 `SEPOLIA_ADDRESSES` `:144` + `SEPOLIA_CHAIN_ID` `:154` 构造）推断，推断不出即抛 `CHAIN_ID_UNKNOWN` |
| `packages/sdk/on-chain` | **未修复** | 构造器（`src/compliance.ts:63`）只做地址格式 / 零地址 / EIP-55 校验（`validateContractAddress` `:70`），全文件无 `chainId` / `getNetwork()` 校验 |

#### P1-8 策略写入 ABI 漏掉合约字段 —— `setIssuerPolicy` / `setWalletPolicy` revert

**状态**：已修复。孤儿包 `src/abis.ts` 已由 `.verify/scratch/gen-sdk-abis.cjs`（`:4`）从 hardhat 编译产物重新生成，并逐条用 ethers `Interface` 比对 selector / topicHash（零差异）：

- `:149` `function setIssuerPolicy(address token, tuple(uint256 maxTxAmount, uint256 dailyLimit, bool allowMediumRisk, bool allowHighRisk, bool blockMixer, bool requireDestinationKYC, uint256 cooldownPeriod, address[] blockedTokens) policy)`（引擎侧，8 字段）
- `:379` `function setIssuerPolicy(address issuer, tuple(...同样 8 字段...) policy)`（PolicyEngine 侧）
- `:382` `function setWalletPolicy(address wallet, tuple(uint256 maxTxValue, uint256 maxTokenTxAmount, uint256 dailyEthLimit, uint256 dailyTokenLimit, bool blockContractCalls, bool blockUnknownToken, bool requireWhitelist, address[] allowedDex, address[] blockedContracts, address[] whitelistedContracts) policy)`（10 字段）

#### P1-9 `@fidesorigin/on-chain-sdk` 无法按发布形态构建或消费

**状态**：**部分修复**。

- 「无法消费」**已不成立**：`dist/` 16 个文件齐全，`package.json:5-7` 的 `main` / `module` / `types` 全部可解析，`tsc --noEmit -p tsconfig.json` EXIT=0
- 「无法构建」**仍成立但性质改变**：包不在 pnpm workspace 内（`pnpm-workspace.yaml:3` 的 `packages/*` 不匹配 `packages/sdk/on-chain`），因此 `pnpm --filter @fidesorigin/on-chain-sdk build` 找不到包；改用包内 `tsc` 可通过（`typescript@5.9.3` / `ethers@6.16.0` 从根 pnpm store 解析）
- 「按发布形态」**仍不成立**：包名 `@fidesorigin/on-chain-sdk`（`package.json:2`）在 npmjs 上返回 404，从未发布到任何 registry；对外发布的链上 SDK 是 `@fintechguy71/on-chain-sdk`（`packages/on-chain-sdk/package.json:2`）

新增的 `scripts/write-esm-pkg.cjs` 与 `tsconfig.cjs.json` 已把 ESM 产物的 `{"type":"module"}` 补齐（原实现会让 Node 按 CommonJS 解析 `dist/esm/*.js` 而 SyntaxError）。

### 4.3 P2（7 条）—— 全部已修复

#### P2-1 `on-chain-sdk` 接受任意地址字符串 —— 零地址与错误校验和都能通过

**状态**：已修复。`packages/on-chain-sdk/src/index.ts:103` `function requireAddress(value: string | undefined, field: string): string`：
先判空，再 `getAddress(value)`（EIP-55 校验和），再拒绝零地址，构造器（`:109`）对
`complianceEngine` / `riskRegistry` / `merkleRiskRegistry` 全部走该函数。

#### P2-2 `decodeBytes32String` 对原始标签抛错 —— `getRiskProfile` / `getTags` 可能 reject

**状态**：已修复（两包）。

- 孤儿包新增 `src/compliance.ts:49` `function decodeTagSafe(value: string): string {`，`try { return ethers.decodeBytes32String(value); } catch { return value; }`，
  调用点 `:131`（`getRiskProfile` 的 `tags`）与 `:170`（`getTags`）
- 规范包三处调用点 `src/index.ts:413`（`getRiskProfile`，方法起点 `:399`）、`:436`（`getTags`）、`:455`（`getAddressRisk`）均已包在 `try / catch` 内回退原始 hex

#### P2-3 `RiskTier` 漏掉 `CRITICAL = 4` —— 合约用于已制裁地址的档位被渲染成「Unknown」

**状态**：已修复（两包）。

- 孤儿包 `src/types.ts:15` `export enum RiskTier {` … `:26` `CRITICAL = 4,`；三个 `Record<RiskTier, ...>` 映射同步补齐：`packages/sdk/on-chain/src/utils.ts:19` `formatRiskTier`（`:26` `Critical Risk`）、`:55` `getRiskColor`（`:62` `#7C2D12` 红）、`:70` `getRiskIcon`（`:77` 危险图标）
- 规范包 `src/types.ts:15` `export enum RiskTier {` … `:20` `CRITICAL = 4`

#### P2-4 Legacy `_parseDecision` / `_parseRiskTier` 与合约枚举差一个值

**状态**：已修复。`packages/sdk/fides-origin-sdk.js`：

- `:258` `_parseDecision(decision) {` … `:262` `const decisions = {` 现为 `{0:'ALLOW', 1:'BLOCK', 2:'FLAG', 3:'HOLD'}`（原 value 2 误写为 `REVIEW`）
- `:273` `_parseRiskTier(tier) {` … `:279` `const tiers = {` 现为 `{0:'UNKNOWN', 1:'LOW', 2:'MEDIUM', 3:'HIGH', 4:'CRITICAL'}`（原 0 误写为 `LOW`、缺 `CRITICAL`）
- 两处返回值都加了 `Object.prototype.hasOwnProperty.call(...)` 守卫（`:268` / `:286`），越界值落回 `'UNKNOWN'` 而不是读到原型链

#### P2-5 Legacy `validateTransfer` 把 FLAG 当作「不放行」，与两个类型化 SDK 相反

**状态**：已修复。`packages/sdk/fides-origin-sdk.js:343`：

```
allowed: Number(decision) === 0 || Number(decision) === 2, // ALLOW || FLAG
```

#### P2-6 `simulateOperation` 硬编码「risk 0 / tier UNKNOWN」而不读引擎评估

**状态**：已修复。孤儿包 `src/compliance.ts:482` `async simulateOperation(`：

- `:231` `const [[decision, reason], assessment] = await Promise.all([` —— 并发读 `validateOperation` 与 `analyzeOperationRisk`（`:251`）
- `:503` `riskScore: assessment.riskScore,` —— 不再是硬编码的 `0`

#### P2-7 `parseRiskProfile` 的位置回退把 `lastUpdated` 当成 `isSanctioned`

**状态**：已修复。孤儿包 `packages/sdk/on-chain/src/utils.ts:41` `export function parseRiskProfile(raw: any)`：

- `:48` `sanctioned: Boolean(raw.isSanctioned ?? raw[4] ?? false),` —— 索引由 `raw[3]`（`lastUpdated`）改为 `raw[4]`（`isSanctioned`）

### 4.4 P3（7 条）—— 5 条已修复 / 2 条标 DEPRECATED（删除被本机策略拒绝）

#### P3-1 示例 import 了 tsup 构建从不产出的路径

**状态**：已修复。

- `packages/sdk/examples/node.js:15` `const { FidesOriginClient, fides, isRisky, isSafe, getRiskLabel, getRiskColor } = require('../dist/index.js');`（另 `:116` / `:150` 同路径）
- `packages/sdk/examples/react.tsx:21` / `:453` / `:460` `from '../dist/index.mjs';`

原来的 `../dist/cjs/index.js` 与 `../dist/esm/index.js` 来自早已废弃的 `rollup.config.mjs`。

#### P3-2 `fides.checkAddress` 不存在 —— 文档的快速检查流程抛错

**状态**：已修复（由单元 17 落地）。`packages/sdk/src/index.ts:100` `checkAddress: (address: string, apiKey: string, options?: ...)`。

#### P3-3 `website-react.tsx` import 了 `src/react.ts` 不导出的 hook，且签名不兼容

**状态**：已修复。`packages/sdk/examples/website-react.tsx:1` `import { useRiskCheck } from '../src/react/index';`，
调用形状改为文档化的 `useRiskCheck(address, { options: { baseUrl }, pollInterval })`。

**本轮顺带核实**：`options` 键合法 —— `packages/sdk/src/types/index.ts:564` `export interface UseRiskCheckOptions {`，`:568` `options?: ClientOptions;`。
（若写成 `clientOptions` 反而会编译失败，报告未涉及此点。）

#### P3-4 `publish.sh` 发布的 scope `.npmrc` 没有路由到 GitHub Packages

**状态**：已修复。

- `packages/sdk/.npmrc:5` 新增 `@fintechguy71:registry=https://npm.pkg.github.com`
- `packages/sdk/publish.sh:21` `npm publish --access restricted --registry https://npm.pkg.github.com`，且日志改为真实包名 `@fintechguy71/fidesorigin-sdk`

#### P3-5 `rollup.config.mjs` 是死构建路径，输出布局误导

**状态**：**标 DEPRECATED，未删除**（本机安全策略禁止删除命令）。
`packages/sdk/rollup.config.mjs:2` / `:9` 已加横幅：真正的构建是 tsup，
它声明的 `dist/esm` / `dist/cjs` / `dist/umd` 不存在，且 5 个 rollup 插件都不在 `devDependencies`。
已核实 `packages/sdk/package.json` 中 `rollup` 零命中。

#### P3-6 Legacy SDK 文件不导出任何东西，也没有任何地方引用

**状态**：**标 DEPRECATED，未删除**（同上）。`packages/sdk/fides-origin-sdk.js:2` / `:18` / `:21`。
已核实全文件无 `module.exports` / `exports.`，全仓无引用。

#### P3-7 数值边界：`_validateAmount` 丢 wei 精度；`formatAmount` 截断且负数处理错误

**状态**：已修复（两处）。

- `packages/sdk/fides-origin-sdk.js:226` `_validateAmount(amount, paramName = 'amount') {` → `:235` `value = BigInt(amount);` + `:241` `if (value < 0n) {`，非整数与非负性都用 BigInt 精确判定
- 孤儿包 `packages/sdk/on-chain/src/utils.ts:100` `export function formatAmount(wei: bigint, decimals = 18, precision = 4): string {` → `:105` `const negative = wei < 0n;`、`:110` `let scaled = (remainder * scale + divisor / 2n) / divisor;`（四舍五入而非 slice 截断）、`:114` `integer += 1n;`（进位）、`:116` `const fractional = scaled.toString().padStart(precision, '0');`

## 5. 本轮新发现（3 条，原报告未覆盖）

#### N1（P3，**本轮已修**）`fides-origin-sdk.js` 的 DEPRECATED 横幅与代码自相矛盾

横幅原本列出三条「过时且错误的语义」，但这三条在本轮之前**已全部修好**：

- 「`_parseDecision` / `_parseRiskTier` 与合约枚举差一个值」→ 已按枚举逐值对齐（`:262` / `:279`）
- 「`validateTransfer` 把 FLAG 当作不放行」→ 已改为 `ALLOW || FLAG`（`:343`）
- 「`abis.js` 的 RiskRegistry ABI 与已部署合约不一致（`contractRegistry` 映射、`getRiskProfile` 声明为 tuple）」→ `packages/sdk/abis.js:202` 已是合约真实的平铺 5 值返回，`contractRegistry` 全文件零命中

横幅因此变成**主动误导**：读者会以为该文件仍有三个缺陷。**本轮重写横幅**，改为如实描述当前状态，
并保留仍然成立的三条 DEPRECATED 理由（不导出任何东西、零引用、未发布、构成平行实现）。

#### N2（P2，归档不改）孤儿包 `packages/sdk/on-chain` 的 `dist` 可按路径消费

见 §3.2。这是把 3 条未修 P1 保留为「未修复」而非「已失效」的关键依据。
**本轮已在该包入口加 DEPRECATED 横幅**（`src/index.ts:2` / `:25`），列明三条未修 P1 与该可达路径。

#### N3（P3，归档不改）两个链上 SDK 包名不同却包装同一套合约

`@fintechguy71/on-chain-sdk`（`packages/on-chain-sdk/package.json:2`）与
`@fidesorigin/on-chain-sdk`（`packages/sdk/on-chain/package.json:2`）——
后者从未发布（npmjs 404）。孤儿包 `src/index.ts` 的 JSDoc 示例仍写 `import { FidesOriginSDK } from '@fidesorigin/on-chain-sdk'`（`:29` 起），
该 import 语句在任何 registry 上都无法解析。

## 6. 本轮改动（2 个文件，均为注释横幅，零行为变更）

| 文件 | 快照 hash / 字节 | 本轮改前 hash / 字节 | 本轮改后 hash / 字节 | 性质 |
|---|---|---|---|---|
| `packages/sdk/fides-origin-sdk.js` | `ebf2b0a0a40a` / 13,725 B | `a31667f52a37` / 16,543 B | `f904cdbac2a7` / 17,024 B | 重写 DEPRECATED 横幅（N1）：删除三条已过时指控，改为如实描述 + 保留三条仍成立的 DEPRECATED 理由 |
| `packages/sdk/on-chain/src/index.ts` | `71dc77ef54e3` / 1,042 B | `71dc77ef54e3` / 1,042 B | `c6a6d4533274` / 3,281 B | 新增 DEPRECATED 横幅（N2）：列明 3 条未修 P1、`dist` 可达路径、指向 `packages/on-chain-sdk` |

两个文件都**只改注释**：无 import 变化、无导出变化、无类型变化、无运行时行为变化。
`packages/sdk/on-chain/src/index.ts` 的横幅位于文件最前（`:31` 起），在 `@fileoverview` JSDoc（`:31`）之前，
因此任何 `import` 该入口的读者第一眼就会看到。

## 7. 验证（全部实测）

| 闸门 | 命令要点 | 结果 |
|---|---|---|
| 规范包类型检查 | `tsc --noEmit -p tsconfig.json`（cwd = `packages/on-chain-sdk`） | **EXIT=0** |
| 规范包测试 | `vitest run` | **EXIT=0**，1 文件 / **27 用例全过**（SUMMARY:147 记录的 26 用例已增至 27） |
| 规范包构建 | `tsup` | **EXIT=0**，`dist/index.js` 35.21 KB、`dist/index.mjs` 33.43 KB、`dist/index.d.ts` 15.17 KB、`dist/index.d.mts` 15.17 KB |
| 孤儿包类型检查 | `tsc --noEmit -p tsconfig.json`（cwd = `packages/sdk/on-chain`，`typescript@5.9.3` / `ethers@6.16.0` 从根 pnpm store 解析） | **EXIT=0**（改横幅前、改横幅后各一次） |
| Legacy 语法 | `node --check packages/sdk/fides-origin-sdk.js` | **EXIT=0** |
| 文件完整性 | 逐字节统计 | 两文件均纯 LF、0 CRLF、0 孤立 CR、无 BOM、以换行结尾 |

**未做的验证（如实声明）**：

- **未做链上验证** —— 本机无 RPC、无签名密钥。§4.2 P1-6 的「OFAC 名单在 `MerkleRiskRegistry` 上」是源码 + `DEPLOYED.md` 结论，
  与原报告一样属 source-confirmed but not runtime-confirmed。
- **未给孤儿包加回归用例** —— 该包无任何测试基础设施（无 `test` script、无 vitest、无 `src/*.test.ts`），
  且不在 workspace 内无法安装依赖；给它补 3 条 P1 的实现会同时引入约 180 行无法被测试覆盖的安全关键重复逻辑。
- **未重建孤儿包的 `dist`** —— 避免把一个当前可解析的产物改成未知状态；该 `dist` 仍是 §3.2 描述的可达路径。

## 8. 未修复项与需用户决策

### 8.1 孤儿包 `packages/sdk/on-chain` 的 3 条 P1（**未修复**）

| # | 缺陷 | 依据 | 现状 |
|---|---|---|---|
| 1 | 无 chain-id 校验 —— 主网 provider 指向 Sepolia 地址时静默返回「未制裁」 | `src/compliance.ts:63` 构造器只校验地址（`:70`），全文件无 `chainId` / `getNetwork()` | 已在入口横幅列明 |
| 2 | 制裁查询只读 `RiskRegistry` —— OFAC 名单在 `MerkleRiskRegistry`，对名单内地址返回 `false`（fail-open） | `src/compliance.ts:138` / `:139` `return this.riskRegistry.isSanctioned(address);` | 已在入口横幅列明 |
| 3 | `validateTransfer` 不识别 `UnauthorizedCaller`，第三方调用以不透明 revert 失败 | `src/compliance.ts:191`，无 `UnauthorizedCaller` 识别、无免鉴权替代路径 | 已在入口横幅列明 |

**为何本轮不修**（供用户判断）：

1. 规范实现 `packages/on-chain-sdk` 已把三条全部修好，且它才是被 `pnpm-lock.yaml:415`、
   `.github/workflows/publish-onchain-sdk.yml`、`apps/web` 四语言文档与 `apps/web/scripts/verify-content.mjs:236` 共同指向的实现。
2. 给孤儿包补齐这三条需要约 180 行安全关键逻辑（chain-id 闸门 + Merkle 证明核验 + 免鉴权预检），
   而该包**没有任何测试基础设施**，无法用回归用例锁定 —— 等于新增一段不可验证的制裁判定代码。
3. 补齐后它仍与规范包在构造器签名、`lastUpdated` 类型（`Date` vs `number`）、必填地址数上不一致，
   仍是「两套 SDK 包装同一套合约」这一根因（报告 cross-module note 1）本身。

**可选方案**：(a) 删除整个 `packages/sdk/on-chain`（本机删除命令被策略拒绝）；(b) 保留并补齐三条 P1；
(c) 保留现状 + 本轮横幅（**当前状态**）。

### 8.2 删除类条目（本机安全策略禁止删除命令）

- `packages/sdk/rollup.config.mjs` —— 已标 DEPRECATED（`:2` / `:9`）
- `packages/sdk/fides-origin-sdk.js` —— 已标 DEPRECATED（`:2` / `:18` / `:21`）
- `packages/sdk/abis.js` —— 已标 DEPRECATED（`:5`）

### 8.3 与本单元相关但归属其他单元的待决策项

- **包名不一致**（单元 17 R14）：`packages/sdk/package.json:2` 是 `@fintechguy71/fidesorigin-sdk`，
  而 `examples/node.js:7` / `examples/react.tsx:7` / `README.md` 仍写 `@fidesorigin/sdk`。
  本单元 P3-4 已把 `publish.sh` / `.npmrc` 对齐到真实包名，但文档侧未动（属 R14，需用户拍板）。
- **`DEPLOYED.md:98` 未勾选项**：「data-sync 的同步地址配置指向 MerkleRiskRegistry（非遗留合约）」。
  本单元只核实了链上 SDK 侧的读取目标，未核实 data-sync 的写入目标（属 findings/16 / 23 范围）。

## 9. 破坏性变更

**零**。本轮两个文件均只改注释横幅，未改变任何导出、类型、运行时行为或构建产物。

## 10. 归档行号核验

本文件所有 `文件:行号` 均由 `f18-line-refs.cjs` / `f18-line-refs2.cjs` 在**当前文件**上 grep 定位后写入，未凭记忆或沿用原报告行号。
原报告的行号一律不采信（基线已证 38 个文件变化）。

**全局计数更新**：P2/P3 共 319 条，累计逐条核实 **303 条**（289 + 本单元 14 条），剩余 **16 条** / 1 个单元（findings/23）。
核对：14 + 16 = 30 ✓。
