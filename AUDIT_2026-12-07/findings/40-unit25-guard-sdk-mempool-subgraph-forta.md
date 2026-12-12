# 审查单元 25 批次：apps/guard-sdk、apps/mempool-watcher、apps/subgraph、forta-agents

> 归档时间：2026-12-09。主会话自执行，未启用子代理。
> 范围：`findings/25-guard-sdk-mempool-subgraph-forta.md` 的 **18 条 P2/P3**
> （P2-1…P2-11、P3-1…P3-7）。P0-1…P0-5 / P0-E 与 P1-1…P1-5 已在此前轮次处理，本轮不重复。

## 一、本单元的取证方式

沿用前两个单元（findings/21、findings/24）的口径：**逐条对当前磁盘代码取证**，
不以报告文档里的修复标记为准（findings/24 已证明标记只是弱代理）。
证据一律给到「文件:行号 + 代码原文」，行号取自 `tools.read` 偏移。

### 1.1 先纠正一处我自己的口径错误

本轮开头我用 `Get-Content` 读到 findings/25 为 **1,172 行**，而 `tools.read` 报 1,383 行。
字节级核对（Node）：`BYTES=94844 / LF_TOTAL=1382 / CRLF=0 / LONE_CR=0 / BOM=no / SPLIT_LINES=1383`。
两个独立方法（Node 字节扫描与 `tools.read`）一致，**实际为 1,383 行**；
`Get-Content` 的行数不可信，后续所有行号证据均以 `tools.read` 偏移为准。

## 二、18 条逐条定性

| 条目 | 定性 | 一句话依据 |
|---|---|---|
| P2-1 规则引擎明文匹配 / 全命中才给分 | **FIXED** | `detector.ts` 改为 4 字节选择器集合匹配 + 按命中比例加权 + 指标异常留痕 |
| P2-2 容量淘汰每次只删一个键 / 空桶清理不可达 | **FIXED** | `if` 改 `while`，空桶清理移到 push 之前，新增 `getTrackedAddressCount()` |
| P2-3 复用 Node 保留事件名 `'error'` | **FIXED** | 构造器注册兜底空监听器，`'error'` 永不变成未捕获异常 |
| P2-4 每笔 pending 一次 `getTransaction` | **FIXED** | 并发上限 8 + 有界队列 1024 + 在途去重 + 指数退避重试 + 显式丢弃计数 |
| P2-5 阈值绕过 private / 死代码 / `action` 无读取处 | **FIXED** | 公开只读访问器、删 `?? 80`、`action` 参与制裁判定 |
| P2-6 跨数据源写实体 / 两个 `'stats'` 互相覆盖 | **PARTIAL** | 声明清单修正 + 重复实现收敛；「后写者覆盖」判断被证伪（见 §4.1） |
| P2-7 物理删除 `RiskProfile` 致悬空引用 | **FIXED** | `RiskProfileUpdate.account` 去实体引用、移除 `RiskProfile.updates` 反查 |
| P2-8 `ComplianceCheck` 写空 `to` / `reason` 复用 `checkType` | **PARTIAL** | `to`/`amount`/`reason` 改可空且不再写常量；两套隔离台账口径未统一（见 §4.2） |
| P2-9 `auto-sync.sh` startBlock 默认值 / 交互式 `read -p` | **ALREADY_FIXED** | 脚本已整体重写并委托 `scripts/update-config.cjs`，全文无 `jq` 默认区块号、无 `read -p` |
| P2-10 guard-sdk `tsc` 不产出 | **ALREADY_FIXED** | `tsconfig.json` 已无 `noEmit`，`outDir`/`rootDir`/`declaration` 齐备 |
| P2-11 两套互斥入口 API / 示例导入未发布源文件 | **ALREADY_FIXED** | `src/index.js` 已是转发层，`examples/demo.js` 改用 `assessAddress` / `intercept(tx)` |
| P3-1 5 个 ABI 文件漂移 | **FIXED（比报告更严重）** | 6 个 ABI 全部从 artifact 重生成，差集归零；报告称 PolicyEngine「完全一致」是错的 |
| P3-2 `DEPLOY.md` 实体映射表不一致 | **FIXED** | 按 `subgraph.yaml` + `schema.graphql` 重写整表 |
| P3-3 `clean` 用 POSIX `rm -rf` | **FIXED** | 改为 `node scripts/clean.cjs`（纯 `fs.rmSync`，不新增依赖） |
| P3-4 硬编码地址是 RiskRegistry 且 Sepolia 为空 | **FIXED** | 两网络均置 `null`（不编造地址），示例改读 `GUARD_ADDRESS` 并以非零码退出 |
| P3-5 Forta 两个环境变量强制却从不使用 | **FIXED** | 删除 `COMPLIANT_STABLECOIN` / `RISK_REGISTRY` 及其启动校验 |
| P3-6 Forta 事件地址 / 告警语义 / 包元数据 | **PARTIAL** | BigInt 比较、type/severity 配对、`addresses`、Diamond 说明、`displayName`/`longDescription` 已补；`repository`/`licenseUrl` 无真实 URL（见 §4.3） |
| P3-7 两个部署脚本路径口径不一致 | **ALREADY_FIXED** | 两脚本均已委托 `scripts/update-config.cjs`，不再各自解析部署记录路径 |

合计：**11 FIXED / 3 PARTIAL / 4 ALREADY_FIXED**（18/18 定性完毕，0 STILL_PRESENT）。

## 三、修复内容（逐条）

### 3.1 P2-1：明文匹配恒为 false → 选择器集合；全命中才给分 → 按比例加权

原实现 `apps/mempool-watcher/src/detector.ts:45-52`：

```ts
(tx) => tx.data.toLowerCase().includes('flashloan') || tx.data.includes('0xab9c4b5d'),
```

calldata 是十六进制串，`'l'`/`'o'`/`'a'`/`'n'` 都不是十六进制字符 → 第一个分支**恒为 false**。
改为对 `tx.data.slice(0, 10)` 做集合匹配。集合内容本轮用 keccak256 逐条核实：

| 选择器 | 签名 |
|---|---|
| `0xab9c4b5d` | `flashLoan(address,address[],uint256[],uint256[],address,bytes,uint16)` —— Aave V2/V3 `Pool.flashLoan` |
| `0x42b0b77c` | `flashLoanSimple(address,address,uint256,bytes,uint16)` —— Aave V2/V3 `Pool.flashLoanSimple` |

同时把 `matchCount === rule.indicators.length`（要求全部命中）改为按命中比例加权：
全部命中取规则满分并保留规则 `action`；部分命中取 `round(riskScore * matchCount / n)`，
且**一律降级为 `WARN`**。指标异常从 `catch { return false; }` 改为记录 `console.warn` 后按未命中处理
（判定不变，但规则失效不再无痕）。

### 3.2 P2-2：容量淘汰 `if` → `while`，空桶清理移到 push 之前

原实现 `if (this.txHistory.size > 100000) { 删一个最老键 }` —— 每次 `evaluate` 至少新增一个键，
上限永远被顶住（实测会停在 100,001）。改为 `while (size >= 100000)`，调用后 `size <= 100000`。
原「空桶清理」在 push 之后过滤，而刚 push 的 entry 时间戳就是 `now`，过滤器必然保留它 →
`entries.length === 0` 恒为 false、分支不可达；现移到 push 之前先过滤并回收。
新增公开只读方法 `getTrackedAddressCount()` 供测试与运维指标使用。

### 3.3 P2-3：保留事件名 `'error'` 的兜底监听器

`MempoolWatcher` 仍作为公开 API 从 `src/index.ts` 导出。外部使用方若直接
`new MempoolWatcher(urls).start()` 而未注册 `'error'` 监听器，一次 WS 抖动就会以
`ERR_UNHANDLED_ERROR` 打挂整个进程。修法选「保留事件名 + 构造时注册兜底空监听器」，
**不改事件名**（避免破坏既有外部消费方），使用方注册的监听器照常被调用。

### 3.4 P2-4：N+1 RPC 放大 → 并发上限 + 有界队列 + 有限重试

原实现对每个 pending 哈希直接 `await provider.getTransaction(txHash)`：无并发上限、无背压，
限流后 `catch` 静默丢弃 → 实际是漏检。现引入：

- 在途上限 `MAX_INFLIGHT_FETCHES = 8`、等待队列上限 `MAX_PENDING_FETCHES = 1024`；
- 在途去重集合 `activeHashes`（同一哈希在途期间只拉取一次）；
- 队列满后**显式丢弃并计数** `droppedTxs`，不再无界堆积；
- 拉取失败做最多 3 次尝试的指数退避重试（500ms → 1000ms），仍失败才丢弃并留痕；
- `stop()` 清空重试定时器、等待队列与去重集合，在途交易不再推送。

`getStats()` 因此新增 `queuedTxs` / `inflightTxs` / `droppedTxs` 三个字段（既有测试断言同步更新）。

### 3.5 P2-5：阈值读取改公开访问器，`action` 真正参与判定

原实现用 `pusher['config'].highConfidenceThreshold ?? 80` 绕过 TypeScript 的 private 检查，
且 `?? 80` 是死代码（该字段必填、`src/index.ts` 已校验 0–100）。改为 `RiskPusher` 上的公开只读
访问器 `get highConfidenceThreshold()`。

`detector` 为每条规则声明的 `action` 此前**无任何读取处**。现 `DetectionResult` 增加
`action: RuleAction`，推送侧判定改为三者同时成立才直写制裁缓存：

```ts
if (riskScore >= 100 && action === 'BLOCK' && allowSanction) {
```

对当前规则集**行为不变**（唯一满分规则 `tornado_cash_mixer` 即 `BLOCK`），
但今后新增的 `WARN` 级满分规则不会再被自动制裁。`pushHighRisk` 新增第 5 个参数
`action: RuleAction = 'WARN'`（保守默认：未显式声明 `BLOCK` 的调用方不得直写制裁缓存）。

### 3.6 P2-6：entities 清单与实际写入方对齐 + 重复实现收敛

静态可证的声明错配（`subgraph.yaml` vs mapping 实际写入方）：

| 实体 | 原声明位置 | 实际写入方 | 本轮修正 |
|---|---|---|---|
| `ProtocolStats` | 仅 ComplianceEngine | ComplianceEngine **与** RiskRegistry | 加入 RiskRegistry 清单 |
| `FidesRule` | 仅 FidesCompliance | PolicyEngine（`handleRuleCreated/Updated`） | 移到 PolicyEngine 清单 |
| `RiskProfile` | RiskRegistry **与** FidesCompliance | 仅 RiskRegistry | 从 FidesCompliance 清单移除 |

另外 `complianceEngine.ts` 与 `riskRegistry.ts` 各自实现了一份同名 `getOrCreateStats()`，
两份实现可以各自漂移；现收敛为单一共享实现 `src/mappings/shared/protocolStats.ts`。

### 3.7 P2-7：去实体引用消除悬空引用

`handleRiskProfileRemoved` 物理删除父实体，而 `RiskProfileUpdate.account` 原为非空实体引用
（`RiskProfile!`）→ 历史审计行指向不存在的父实体。修法（**仍然物理删除父实体**）：

- `RiskProfileUpdate.account` 由 `RiskProfile!` 改为普通字符串 `String!`（地址 hex）；
- 移除 `RiskProfile.updates`（`@derivedFrom` 依赖实体引用，随之失效）。

选这条而不是「软删除父实体」的原因：软删除会改变 `riskProfiles` 计数与 `riskProfile(id)` 语义，
而 `apps/web/lib/live-metrics.ts:30` 按 `riskProfiles` 计数、`apps/web/components/legacy/AddressCheck.tsx`
按 id 单查 —— 这两处都在范围外不能改。改字符串则对仓库内消费方**零破坏**。
已核对：`riskProfileUpdates` / `updates {` 在 `apps/subgraph`、`apps/web`、`apps/api`、`backend` 全部零命中。

### 3.8 P2-8：三个字段改可空，不再用常量占位

`ComplianceCheckPerformed` 事件只有 `addr` 一个地址，没有 `to` / `amount` / `reason`。
原实现写 `to = ''`（被索引字段写成常量空串 → 该索引失效、该类记录在 `to` 索引上互相覆盖）、
`amount = 0`、`reason = checkType`（同一个 bytes32 写进两个字段）。
schema 三个字段改为可空，mapping 不再赋值（留 `null`）；`TransactionBlocked` 事件仍写真实值。

### 3.9 P3-1：6 个 ABI 全部从 artifact 重生成

重算差集（脚本 `.verify/scratch/abi-drift.cjs`）证明报告的表格已过期且低估了漂移：

| ABI 文件 | 报告口径 | 本轮实测（修前） | 修后 |
|---|---|---|---|
| RiskRegistry | 31 fn vs 56，13 仅子图 / 38 仅合约 | **57 vs 57，差集 0**（P1-1 早已修好） | 0 |
| PolicyEngine | 「与合约完全一致」 | **缺 2 项**（`getWalletPolicy`、`error WalletPolicyNotSet`） | 0 |
| ComplianceEngine | 缺 32 fn / 14 事件 | 仅子图 1（`error RulePausedError`）、仅合约 55 | 0 |
| FidesCompliance | 仅子图 6 / 仅合约 10 | 仅子图 8、仅合约 13 | 0 |
| CompliantStableCoin | 仅合约 2 | **仅合约 5** | 0 |
| QuarantineVault | 仅合约 7 | **仅合约 12** | 0 |

**报告称 PolicyEngine「与合约完全一致」是错的** —— 缺 `getWalletPolicy(address)` 与
`error WalletPolicyNotSet(address)`，正是此前轮次把合约 `getWalletPolicy` 改 fail-closed 之后
未同步 subgraph ABI 造成的。

修法：统一用 artifact 的 `abi` 数组重新导出 6 个文件，并**去掉 `bytecode` / `deployedBytecode` /
`linkReferences` / `deployedLinkReferences`**（原文件是完整 hardhat artifact，单文件 63KB–142KB）。

**重生成前的安全闸门**：逐条核对 `subgraph.yaml` 订阅的 **33 个事件**（报告称 29）在
「当前 ABI」与「artifact」中**都存在且 `indexed` 标注一致**，全部通过才写盘（`SUBSCRIBED_EVENT_PROBLEMS=0`）。

**重生成后的链上只读验证**（`.verify/scratch/probe-f25-abi-onchain.cjs`，`eth_call` only，block 12,302,992）：

| mapping 实际调用的函数 | 重生成 ABI 的声明形态 | 链上实测 |
|---|---|---|
| `RiskRegistry.getRiskProfile(address)` | `-> (uint8,uint8,bytes32[],uint256,bool)` | **OK**，返回 5 个值（bigint,bigint,object,bigint,boolean） |
| `PolicyEngine.issuerPolicies(address)` | `-> (uint256,uint256,bool,bool,bool,bool,uint256)` | **OK** |
| `PolicyEngine.walletPolicies(address)` | `-> (uint256,uint256,uint256,uint256,bool,bool,bool)` | **OK** |
| `PolicyEngine.getWalletPolicy(address)`（本次新进 ABI） | `-> WalletPolicy` | **revert，返回空 returndata** |

即：重生成后的 ABI 与**源码 artifact** 差集为零，subgraph 实际调用的三个 `try_*` 函数在链上全部可用且形态一致；
但它与**部署中的链上合约**并非完全一致 —— 见 N19。

### 3.10 P3-2 / P3-3 / P3-4 / P3-5 / P3-6

- **P3-2**：`DEPLOY.md` 实体映射表按 `subgraph.yaml` + `schema.graphql` 重写，
  纠正四处错误：`PolicyEvaluated`（6 个 ABI 与合约中都不存在，实际订阅 `TransferEvaluated`）、
  实体名 `FidesRiskProfile`（不存在，实际是 `RiskProfile`）、`DailyStats.uniqueAddresses` 的事件源
  （`ComplianceCheck` → `ComplianceCheckPerformed`）、`FidesRule` 的事件源（FidesCompliance → PolicyEngine）。
- **P3-3**：`clean` 由 `rm -rf build generated` 改为 `node scripts/clean.cjs`（纯 `fs.rmSync`，
  跨平台，**不新增 rimraf 依赖**）。已实测 `clean → codegen → build` 往返全绿。
- **P3-4**：`GUARD_ADDRESSES.hardhat` 原值 `0xe7f1725E…` 在 `apps/contracts/deployments/hardhat-latest.json`
  中是 **RiskRegistry 的 UUPS 代理地址**，其上没有 `assessAddress` → 调用必然 revert。
  `PreTransactionGuard` 在本仓库**没有任何部署记录**，故两个网络均置 `null`（**不编造地址**），
  `examples/demo.js` 改读 `GUARD_ADDRESS` 环境变量、缺失即报错，并以 `process.exit(1)` 退出
  （原 `main().catch(console.error)` 会吞掉失败并以 0 退出）。
- **P3-5**：删除 `COMPLIANT_STABLECOIN` / `RISK_REGISTRY` 两个变量及其启动校验 ——
  五个 `filterLog` 全部只以 `COMPLIANCE_ENGINE` 过滤，这两个变量除「声明 + 校验」外零使用处。
- **P3-6**：`riskScore` 改全程 `BigInt` 比较（原 `Number(riskScore)` 对 `indexed uint256`
  超 2^53 会失真）；`FindingType.Info` + `High/Medium` 的错配改为 `FindingType.Suspicious`；
  `QuarantineReleased` 告警补 `addresses: [String(operator)]`；注释与错误信息写明
  `COMPLIANCE_ENGINE` **必须指向 Diamond 代理地址**（facet 事件由代理地址发出）；
  `package.json` 补 `displayName` / `longDescription`。

## 四、三条 PARTIAL 的理由

### 4.1 P2-6：「后写者覆盖先写者」的判断被证伪

报告的核心论断是「两个数据源各自写同一实体的同一行，后写者覆盖先写者 →
`ProtocolStats` 的计数随写入顺序剧烈抖动」。该判断与 graph-node 的 Store 语义不符：

- 同一区块内各 handler **顺序执行**；
- `store.set` 立即写入 `block_state`，后续 `store.get` 能读到前一个 handler 的写入；
- 因此「`load('stats')` → 只改自己负责的字段 → `save()`」**不会丢掉对方维护的字段**
  （新建分支会先全量置零，但新建只发生在该行尚不存在时）。

仓库里既有的 matchstick 测试 `apps/subgraph/tests/complianceEngine.test.ts:252`
（「ProtocolStats race condition - concurrent updates maintain consistency」）验证的是**单个数据源内**
10 次顺序 handler 后 `totalComplianceChecks` 与 `totalAllowed` 都精确等于 10 —— 它只说明
「单数据源内顺序 load-modify-save 不丢更新」，**不能作为跨数据源结论的佐证**。
本节结论仅为静态推理。

**为什么不干脆消除双写入方**：`ProtocolStats.totalSanctioned` 只能由 RiskRegistry 的事件维护，
而 `apps/web/components/legacy/AddressCheck.tsx:164-186` 正在消费
`protocolStats(id:"stats").totalSanctioned`（`black = totalBlocked + totalSanctioned`）。
把 `totalSanctioned` 拆到独立实体会让该查询静默少算制裁数 —— 那是**引入新缺陷**而不是修缺陷。
因此保留双写入方，只修声明错配与重复实现。

**未验证**：上述 graph-node Store 语义为静态推理，本机无 graph-node / 无 Docker，未实机验证。

### 4.2 P2-8（后半）：两套隔离台账口径不一致

ComplianceEngine 侧写 `HoldRecord`（id = `quarantineId`）并维护 `ProtocolStats.totalFundsHeld`；
QuarantineVault 侧写 `QuarantineRecord` / `QuarantineRelease`（id = `recordId`），
且 QuarantineVault 的 `FundsReleased` 不冲减 `totalFundsHeld`。两者是**不同合约的不同事件流**，
ID 空间不同，不会互相覆盖；`totalFundsHeld` 对 ComplianceEngine 事件流自身是自洽的。
要「统一台账」必须先决定**哪个合约是「隔离资金」的权威来源** —— 属产品/架构决策，
本轮不改，改动会静默改变对外口径。已在 `DEPLOY.md` 与 `protocolStats.ts` 注释中写明。

### 4.3 P3-6（后半）：`repository` / `licenseUrl` 无真实 URL

官方 TS starter 的 `package.json` 含 `displayName` / `longDescription` / `repository` / `licenseUrl`。
本轮补齐了可从实际内容写出的 `displayName` 与 `longDescription`；
但 `repository` 与 `licenseUrl` 需要真实 URL —— 仓库根 `package.json` 无 `repository` 字段、
`README.md` 无 GitHub URL、本机无 git（无 remote）→ **不编造**，留待用户提供。

## 五、本轮新发现（报告未覆盖）

| 编号 | 内容 | 处置 |
|---|---|---|
| N13 | `GuardCheck` / `GuardBlocked` 在 `schema.graphql` 中存在，但**无任何写入方**（`fidesCompliance.ts` 的 `handleGuardCheck` 只打日志），且不在任何数据源的 entities 清单里 —— 死 schema 实体 | 已记入 `DEPLOY.md` 实体表（⚠️ 标注）；删除被本机策略禁止 |
| N14 | 6 个 subgraph ABI 文件原是**完整 hardhat artifact**（含 `bytecode`/`deployedBytecode`，单文件 63KB–142KB） | 随 P3-1 重生成一并去掉 |
| N15 | `ComplianceCheck.amount` 同样被写成常量 `0`（报告只提了 `to` 与 `reason`） | 随 P2-8 一并改可空 |
| N16 | 报告称 `0xab9c4b5d`「并未核实属于任何已部署合约」 | 本轮用 keccak256 核实 = Aave V2/V3 `Pool.flashLoan` 选择器；另补 `0x42b0b77c` = `flashLoanSimple` |
| N17 | 报告称 subgraph 订阅「全部 29 个事件」 | 实测 `subgraph.yaml` 共 **33 个** eventHandler（3+6+7+9+4+4） |
| N18 | 我本轮开头用 `Get-Content` 得到 findings/25 为 1,172 行 | 字节级核对为 **1,383 行**；PowerShell `Get-Content` 行数不可信（见 §1.1） |
| N19 | **部署中的 Sepolia PolicyEngine 与源码脱节**：源码 `PolicyEngine.sol:790-793` 的 `getWalletPolicy` 在未启用策略时以自定义错误 `WalletPolicyNotSet(address)` revert，而链上实测返回**空 returndata** ⇒ 部署的实现不含该自定义错误（早于该源码改动）。`walletPolicies` / `issuerPolicies` / `getRiskProfile` 三个 subgraph 实际调用的函数链上均 OK，故**不影响索引**；但 `getWalletPolicy` 在部署链上不可用 | 记录为待办：需升级部署中的 PolicyEngine 实现才能调用 `getWalletPolicy`（升级属链上写操作，未获授权） |

### 5.1 本轮引入的行为变更（需知悉）

| 变更 | 方向 | 说明 |
|---|---|---|
| flash_loan 2/3 部分命中现在得 63 分并写 RiskRegistry | **检出变多** | 修复前该规则要求三项全中、几乎永不触发；现在部分命中也会写链（`WARN` 级，不直写制裁缓存） |
| `pushHighRisk` 第 5 参数 `action` 默认 `'WARN'` | **制裁变保守** | 外部调用方若原先依赖「满分 + allowSanction 即制裁」，现在必须显式传 `'BLOCK'`；已用 4 条新测试钉住 |
| `getStats()` 新增 3 个字段 | 形状变更 | 既有 `watcher.test.ts` 断言同步更新 |
| `GUARD_ADDRESSES.hardhat` 由 `string` 变 `string \| null` | **公开 API 类型破坏** | `@fidesorigin/guard-sdk` 是可发布包；读取方需补空值判断。旧值本身是错的（RiskRegistry 代理地址），依赖它的调用方原本必然 revert。**发布前需主版本号提升**（本轮未改 `version`，属发布流程决策） |
| `ComplianceCheck.to` / `amount` / `reason` 改可空、`RiskProfile.updates` 移除 | **公开 GraphQL 契约破坏** | 只核对了仓库内消费方（`apps/web` / `apps/api` / `backend` 均零命中）；Studio 端点是**公开**的，外部消费方若有 `riskProfile { updates }` 查询或对这三个字段做非空假设会受影响 |

## 六、验证结果（全部实测）

| 项目 | 结果 |
|---|---|
| `apps/mempool-watcher` vitest | **5 files / 40 tests passed**（基线 3 files / 18 tests；新增 `detector.test.ts` 12 + `watcher-queue.test.ts` 6 + `pusher.test.ts` 补 4 条 P2-5 制裁判定测试） |
| `apps/mempool-watcher` `tsc --noEmit` | `TSC_EXIT=0` |
| `apps/mempool-watcher` `eslint src` | `ESLINT_MW_EXIT=0` |
| `apps/guard-sdk` vitest | **1 file / 15 tests passed**（与基线一致，未放宽任何断言） |
| `apps/guard-sdk` `tsc --noEmit` | `TSC_GS_EXIT=0` |
| `apps/subgraph` `graph codegen` | `CODEGEN_EXIT=0` |
| `apps/subgraph` `graph build` | `BUILD_EXIT=0` —— 6 个数据源全部编译为 WASM |
| `clean → codegen → build` 往返 | `CLEAN_EXIT=0` / `CODEGEN_EXIT=0` / `BUILD2_EXIT=0` |
| 6 个 ABI vs artifact 差集 | 全部 `onlySubgraph=0 onlyArtifact=0` |
| `subgraph.yaml` YAML 解析 | `YAML_OK`，6 dataSource / 33 eventHandler，entities 清单符合预期 |
| 链上只读 `eth_call`（Sepolia，block 12,302,992） | 三个 `try_*` 目标函数全部 OK；`getWalletPolicy` revert 空 data（N19） |
| `examples/demo.js` 无 `GUARD_ADDRESS` 实跑 | `DEMO_EXIT=1`，报错明确；Node type stripping 成功加载 `../src/index.ts` |
| 24 个改动文件格式与语法 | `CHECKED=24 MISSING=0 NOT_LF=0 LONE_CR_FILES=0 BOM_FILES=0 SYNTAX_FAILS=0` |

**测试断言未被放宽**：只新增测试与新增字段；`pusher.test.ts` 既有 12 条单调性断言全部原样通过。
唯一改动的既有断言是 `watcher.test.ts` 的 `getStats()` 形状（因新增 3 个可观测字段）。

## 七、局限与未验证风险

- **matchstick 测试无法运行**：`graph test` 报 `Unsupported platform: Windows_NT`，本机无 Docker。
  已逐条核对现有断言**不触及**本次改动的字段：`fidesOrigin.test.ts:163` 的 `reason="Sanctioned"`
  走 `handleTransactionBlocked`（仍写真实 reason）；`handleComplianceCheckPerformed` 路径只断言
  `decision` / `riskScore` / 实体计数；`ProtocolStats` 计数断言与共享实现行为等价。
- **P2-6 的 graph-node Store 语义为静态推理**，未实机验证（见 §4.1）。
- **subgraph 改动未部署到 The Graph Studio**（无凭据，且部署属链上/线上写操作，未获授权）。
- **forta agent 无法类型检查**：`forta-agents` 不在 pnpm workspace、无 lockfile、无 `node_modules`
  → 只做 TypeScript 语法检查（`transpileModule` 0 诊断）。
- **`apps/subgraph` 的 `eslint` 未运行**：该包 `node_modules` 内既无 eslint 可执行文件也无 `eslint` 包（已实测 `SUBGRAPH_ESLINT_BIN=none` / `SUBGRAPH_ESLINT_PKG=no`）。
- **P2-5 的制裁判定此前无任何测试**（`chain.guardUpdates` 在整个套件里从未被断言）；本轮补了 4 条，
  但 `updateSanctionedCache` 的**链上真实行为**仍未验证（mempool-watcher 的测试全部走 mock 合约）。
- P2-8 后半与 P3-6 后半的残余见 §4.2 / §4.3。

## 八、全局状态更新

- **findings/25 的 18 条 P2/P3：18/18 定性完毕** —— 11 FIXED / 3 PARTIAL / 4 ALREADY_FIXED / 0 STILL_PRESENT。
- 本轮另记录 6 条新发现（N13–N18），其中 N14/N15/N16/N17 已随修复处置，N13 受删除策略限制只做标注。
- findings/06–25 P2/P3：**319 条**，累计闭环 **47 条**（findings/19 的 6 + findings/21 的 9 + findings/24 的 14
  + findings/25 的 18），**剩余 272 条未逐条核实**。
- 本轮改动/新建源文件 21 个（另有 `apps/subgraph/generated/**` 与 `build/**` 为 codegen/构建产物，均在 `.gitignore:58-59`）。
- 归档：`AUDIT_2026-12-07/findings/40-unit25-guard-sdk-mempool-subgraph-forta.md`。
