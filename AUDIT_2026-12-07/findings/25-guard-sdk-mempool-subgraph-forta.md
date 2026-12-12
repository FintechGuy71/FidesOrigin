# 审查单元 25：apps/guard-sdk、apps/mempool-watcher、apps/subgraph、forta-agents

**审查日期：** 2026-12-08
**审查对象：** 链下/周边应用层（Guard SDK、内存池监控、The Graph 子图、Forta 监控代理）
**核心目标：** 逐行读完四个目录的全部源码与配置，并逐一核实「被调用的接口是否真实存在」——即调用方声明的 ABI、选择器、事件签名、链上地址与合约侧实际实现是否一致。

---

## 一、审查范围

四个目录**全部存在**，均有真实源码；不存在「目录缺失」或「无源码」的情况。范围内共 **49 个文件、15,602 行**（另 3 个 `package-lock.json` 按约束跳过、3 个 `.turbo/turbo-lint.log` 为构建日志，均在覆盖确认中单独列出）。

### 1.1 apps/guard-sdk/（存在；范围内 7 个文件 / 462 行）

| 文件 | 行数 | 类别 |
|---|---|---|
| `package.json` | 47 | 配置 |
| `tsconfig.json` | 16 | 配置 |
| `turbo.json` | 9 | 配置 |
| `eslint.config.mjs` | 19 | 配置 |
| `src/index.ts` | 271 | 源码（TS SDK 主入口） |
| `src/index.js` | 71 | 源码（另一套独立实现） |
| `examples/demo.js` | 29 | 示例 |

### 1.2 apps/mempool-watcher/（存在；范围内 12 个文件 / 731 行）

| 文件 | 行数 | 类别 |
|---|---|---|
| `package.json` | 37 | 配置 |
| `tsconfig.json` | 19 | 配置 |
| `turbo.json` | 9 | 配置 |
| `vitest.config.mjs` | 7 | 配置 |
| `eslint.config.mjs` | 15 | 配置 |
| `src/index.ts` | 69 | 源码（进程入口） |
| `src/watcher.ts` | 154 | 源码（WS 监听） |
| `src/detector.ts` | 170 | 源码（规则引擎） |
| `src/riskTier.ts` | 10 | 源码 |
| `src/pusher.ts` | 144 | 源码（链上写） |
| `src/watcher.test.ts` | 74 | 测试 |
| `src/riskTier.test.ts` | 23 | 测试 |

### 1.3 apps/subgraph/（存在；范围内 27 个文件 / 14,136 行）

| 文件 | 行数 | 类别 |
|---|---|---|
| `package.json` | 49 | 配置 |
| `tsconfig.json` | 17 | 配置 |
| `eslint.config.mjs` | 19 | 配置 |
| `assemblyscript.d.ts` | 13 | 配置 |
| `schema.graphql` | 362 | 数据模型 |
| `subgraph.yaml` | 209 | 部署清单 |
| `networks.json` | 48 | 配置 |
| `DEPLOY.md` | 77 | 文档 |
| `deploy-sepolia.sh` | 83 | 脚本 |
| `auto-sync.sh` | 468 | 脚本 |
| `src/mappings/riskRegistry.ts` | 232 | 源码 |
| `src/mappings/complianceEngine.ts` | 336 | 源码 |
| `src/mappings/policyEngine.ts` | 190 | 源码 |
| `src/mappings/fidesCompliance.ts` | 156 | 源码 |
| `src/mappings/quarantineVault.ts` | 78 | 源码 |
| `src/mappings/compliantStableCoin.ts` | 94 | 源码 |
| `src/mappings/shared/riskTier.ts` | 15 | 源码 |
| `src/mappings/shared/bytes32.ts` | 26 | 源码 |
| `abis/RiskRegistry.json` | 906 | ABI |
| `abis/PolicyEngine.json` | 2,599 | ABI |
| `abis/ComplianceEngine.json` | 1,918 | ABI |
| `abis/FidesCompliance.json` | 2,503 | ABI |
| `abis/CompliantStableCoin.json` | 1,271 | ABI |
| `abis/QuarantineVault.json` | 1,643 | ABI |
| `tests/riskRegistry.test.ts` | 287 | 测试 |
| `tests/fidesOrigin.test.ts` | 255 | 测试 |
| `tests/complianceEngine.test.ts` | 282 | 测试 |

### 1.4 forta-agents/（存在；范围内 3 个文件 / 273 行）

| 文件 | 行数 | 类别 |
|---|---|---|
| `fidesorigin-monitor/package.json` | 21 | 配置 |
| `fidesorigin-monitor/tsconfig.json` | 20 | 配置 |
| `fidesorigin-monitor/src/agent.ts` | 232 | 源码 |

### 1.5 范围外（仅读取以判断调用契约，不作评价）

`apps/web`、`packages/ui`（用户明确排除）；`apps/contracts`、`apps/api`、`backend`、`data-publisher`、`data-sync`、`packages/*`、根 `scripts/`（已在其他单元审查）。本报告在「Root cause」中引用 `apps/contracts/contracts/**`、`apps/contracts/artifacts/**`、`DEPLOYED.md`、`pnpm-workspace.yaml` 等作为**契约现状证据**，不评价合约实现本身。

---

## 二、方法与约束

**方法**

1. 对范围内 49 个文件**逐行全文读取**（`read` 工具），未使用摘要式检索代替阅读；6 个 ABI JSON 用 `JSON.parse` 解析 `abi` 数组后逐函数/逐事件比对。
2. **接口真实性核实**：把调用方声明的 ABI 与 `apps/contracts/artifacts/contracts/**/*.json` 中已部署合约的 `abi` 数组映射为 `type name(inputs)->outputs` 字符串集合后做双向差集，逐个数据源核验事件签名、函数签名与返回形态。
3. 外部 SDK 契约（ethers v6、forta-agent 0.1.48、@graphprotocol/graph-cli 0.98.1）以只读 `web_fetch` 取自 unpkg 上的对应版本产物，**未安装任何依赖、未改动工作区**。

**约束（本次审查严格遵守）**

- **只读**：未修改、创建或删除任何源码文件；唯一写入的文件是本报告。
- **未运行**任何测试、构建、lint、迁移、hardhat、docker、codegen 或会改动工作区的命令。因此凡涉及「运行时必然失败」的表述，均以静态证据（ABI 差异、选择器推导、合约源码分支）支撑，并标注置信度与验证方法。
- 跳过 `node_modules`、`dist`、`build`、`artifacts`、`cache`、`.next`、`coverage`、锁文件（`package-lock.json`）与自动生成的 `typechain-types`。
- 与既有报告（01–24）重复者只注明关联、不复述；与报告 18 相关的一条（Guard SDK 的 ABI 错位）在其「跨模块注 6」基础上升级为正式发现并注明关联。
- 不为凑数编造问题：经查证为**合法**的用法一律排除（见 §三末「已排除的候选」）。

---

## 三、发现清单

### [P0-1] guard-sdk 的 `GUARD_ABI` 声明 8 字段 tuple，链上合约返回 6 字段 `RiskAssessment` —— 解码必然失败，且 `sanctioned` 字段整体丢失

**Location:** `apps/guard-sdk/src/index.ts:56-78`（ABI 声明）、`:18-27`（对外类型）、`:256-265`（解析函数）

**Code:**
```ts
// apps/guard-sdk/src/index.ts:56-78
const GUARD_ABI = [
  {
    inputs: [{ name: 'addr', type: 'address' }],
    name: 'assessAddress',
    outputs: [
      {
        components: [
          { name: 'action', type: 'uint8' },
          { name: 'riskScore', type: 'uint256' },
          { name: 'category', type: 'uint8' },
          { name: 'tags', type: 'bytes32[]' },
          { name: 'confidence', type: 'uint256' },
          { name: 'reason', type: 'string' },
          { name: 'merkleRoot', type: 'bytes32' },
          { name: 'assessmentTime', type: 'uint256' },
        ],
        name: '',
        type: 'tuple',
      },
    ],
    stateMutability: 'view',
    type: 'function',
  },
```
```ts
// apps/guard-sdk/src/index.ts:256-265
    return {
      action: (actionMap[actionIdx] ?? 'WARN') as Action,
      riskScore: Number(result.riskScore),
      category: (categoryMap[categoryIdx] ?? 'UNKNOWN') as RiskCategory,
      tags: result.tags.map((t) => t.toString()),
      confidence: Number(result.confidence),
      reason: result.reason,
      merkleRoot: result.merkleRoot,
      assessmentTime: Number(result.assessmentTime),
    };
```

**Root cause:** SDK 手写的 ABI 与已部署合约的返回结构不是同一份。合约侧 `apps/contracts/contracts/interfaces/IPreTransactionGuard.sol:7-17` 定义的返回体是 6 个字段：

```solidity
    struct RiskAssessment {
        Action action;
        uint256 riskScore;
        uint256 confidence;
        string reason;
        uint256 assessmentTime;
        /// @dev [P1-9 FIX] 显式的受制裁标志。
        ///      原结构体没有该字段，下游只能用 `riskScore >= 100` 反推"是否受制裁"，
        ///      但受制裁地址的真实风险分可以低于 100 → GuardedComplianceEngine.isSanctioned()
        ///      把受制裁地址报告为"未受制裁"，与同一条链上的 BLOCK 判定自相矛盾。
        bool sanctioned;
    }
```

已编译 artifact `apps/contracts/artifacts/contracts/layer1/PreTransactionGuard.sol/PreTransactionGuard.json` 的 ABI 亦为 `assessAddress(address) -> tuple{uint8 action,uint256 riskScore,uint256 confidence,string reason,uint256 assessmentTime,bool sanctioned}`。SDK 声明的 `category`/`tags`/`merkleRoot` 三个分量在链上**根本不存在**，而链上的 `sanctioned` 在 SDK 侧**没有任何位置承载**。函数选择器只由入参决定，故调用能发出去，但返回值按 8 分量 tuple 解码 6 分量 struct 时会在读到第 4 个分量（`tags`，动态数组）时越界报错。

**Impact:** `assessAddress()` / `checkTransaction()`（分别调用 `assessAddress.staticCall`、`assessTransaction.staticCall`，见 `:147`、`:192`）对着真实合约**无法返回任何结果**；即使退化为宽松解码，`confidence` 会被错位读进 `category` 槽、`sanctioned` 永远拿不到，`intercept()` 的 BLOCK/WARN 判定失去依据。由于 `sanctioned` 是「受制裁地址」的唯一权威标志（见结构体注释），SDK 侧丢失该字段意味着**集成方无法据 SDK 结果识别制裁地址**——这正是该结构体 P1-9 修复所要避免的情形。

**Fix:** 用已编译 artifact 的 ABI 覆盖 `GUARD_ABI`（`assessAddress`/`assessTransaction`/`assessBatch` 均为 6 分量 tuple），并把对外类型 `RiskAssessment`（`:18-27`）改为 `{ action, riskScore, confidence, reason, assessmentTime, sanctioned }`；删掉 `category`/`tags`/`merkleRoot` 及其枚举 `RiskCategory`（`:9-16`），补入 `sanctioned: boolean`。与报告 18 的「跨模块注 6」相关。

**Confidence:** 高 —— ABI 差异由合约源码与已编译 artifact 双向逐字确认；解码失败的具体异常文案随 ethers 版本而定，不影响结论。

---

### [P0-2] guard-sdk 的第二套实现 `src/index.js` 的 ABI 与合约不符：`assessTransaction` 选择器不匹配（调用必然 revert），`assessAddress`/`assessBatch` 返回形态错误

**Location:** `apps/guard-sdk/src/index.js:4-12`（ABI）、`:44-48`（调用点）

**Code:**
```js
// apps/guard-sdk/src/index.js:4-12
export const FIDES_GUARD_ABI = [
  'function assessAddress(address addr) view returns (uint8 action, uint256 riskScore, uint256 confidence, string reason)',
  'function assessTransaction(tuple(address from, address to, uint256 value) intent) view returns (uint8 action, uint256 riskScore, uint256 confidence, string reason)',
  'function assessBatch(address[] addrs) view returns (uint8[] actions, uint256[] scores)',
  'function sanctionedCache(address) view returns (bool)',
  'function updateSanctionedCache(address addr, bool sanctioned)',
  'function blockThreshold() view returns (uint256)',
  'function warnThreshold() view returns (uint256)',
];
```
```js
// apps/guard-sdk/src/index.js:44-48
  async checkTransaction(from, to, value = 0) {
    const result = await this.contract.assessTransaction.staticCall({ from, to, value });
    return {
      action: Number(result.action),
      riskScore: Number(result.riskScore),
```

**Root cause:** 合约侧 `IPreTransactionGuard.sol:19-26` 的 `TransactionIntent` 是 6 字段结构体（`from,to,value,token,data,chainId`），而本文件声明的是 3 字段 `tuple(address,address,uint256)`。ABI 编码中「函数选择器 = keccak256(函数名 + 入参类型的规范串)」，入参类型串不同即得到**不同的 4 字节选择器**，合约上不存在该选择器对应的函数，且 `PreTransactionGuard` 没有 fallback 函数 → 调用必定 revert（而非返回错误结果）。同文件另外两处也不符：`assessAddress` 声明返回 4 个平铺值，而合约返回单个 struct；`assessBatch` 声明返回 `(uint8[] actions, uint256[] scores)`，而合约返回 `RiskAssessment[]`（artifact：`assessBatch(address[]) -> tuple[]{uint8 action,uint256 riskScore,uint256 confidence,string reason,uint256 assessmentTime,bool sanctioned}`）。反之，`sanctionedCache(address)`、`updateSanctionedCache(address,bool)`、`blockThreshold()`、`warnThreshold()` 四条**确实存在**（artifact 中有 `sanctionedCache(address) -> (bool)`、`updateSanctionedCache(address,bool) -> ()`、`blockThreshold() -> (uint256)`、`warnThreshold() -> (uint256)`），本条不针对它们。

**Impact:** 该文件对外导出的 `FidesGuard` 类中，`checkTransaction`/`intercept` 路径**完全不可用**（每次调用 revert）；`checkAddress` 虽能发出交易，但按 4 个平铺值解码 struct 返回数据会读到偏移指针、`riskScore` 实际拿到的是 `action`、`reason` 读到的是字符串偏移量，解码报错或产出垃圾值。同时该文件与 `src/index.ts` 导出**同名类 `FidesGuard`**、方法名却不同（`checkAddress` vs `assessAddress`、`intercept(from,to,value)` vs `intercept(tx: TransactionRequest)`），两套 API 互斥，见 [P2-11]。

**Fix:** 删除这份重复实现，统一到 `src/index.ts`（修完 [P0-1] 后）；若必须保留 JS 版本，则 ABI 必须逐字抄自已编译 artifact，且 `assessTransaction` 的 tuple 必须写全 6 个分量（`tuple(address from,address to,uint256 value,address token,bytes data,uint256 chainId)`）。

**Confidence:** 高 —— 选择器不匹配由 ABI 规范与合约 artifact 双向推导，未实际发起交易。

---

### [P0-3] mempool-watcher 用启发式分数写回链上风险档案：`tags=[]` 清空 OFAC 标签、`sanctioned=false` 覆盖制裁标记

**Location:** `apps/mempool-watcher/src/pusher.ts:82-88`（写链上）、`:36`（ABI）、`:36-38` 之后的分支 `:68-71`

**Code:**
```ts
// apps/mempool-watcher/src/pusher.ts:82-88
        const tx = await this.riskRegistryContract.updateRiskProfile(
          address,
          riskScore,
          scoreToTier(riskScore),
          [], // tags
          false // sanctioned
        );
```
```ts
// apps/mempool-watcher/src/pusher.ts:36
      ['function updateRiskProfile(address,uint8,uint8,bytes32[],bool)'],
```

**Root cause:** ABI 片段本身与合约一致（artifact：`updateRiskProfile(address,uint8,uint8,bytes32[],bool) -> ()`），问题在于**写入的值的语义**。合约 `apps/contracts/contracts/RiskRegistry.sol` 的 `updateRiskProfile` 是**全量替换**语义，`_updateRiskProfileInternal`（`:334-369`）先 `delete profile.tags;`（`:363`）再逐个 push 调用方传入的标签，并把 `profile.sanctioned = sanctioned;` 直接覆盖旧值。而本调用方传的是 `[]`（清空全部标签）与 `false`（强制解除制裁标志），且 `riskScore` 来自本地启发式规则（`detector.ts` 的 60/70/95/100 分），并非链下权威名单（data-sync 的 OFAC 名单）得出的结论。

**Impact:** 若 `MEMPOOL_PRIVATE_KEY` 持有 `ORACLE_ROLE`（没有该角色则每次调用都会被 `onlyRole(ORACLE_ROLE)` 拒绝，见 `RiskRegistry.sol:221-235`，监控整体形同虚设——两种结局都不成立）：

- 该地址链上已有的 OFAC 标签（如 `OFAC_SDN_ADVANCED`）被 `delete profile.tags` **清空**，事后只能靠 `AddressUntagged`（合约声明但从不 emit）或重新推送名单恢复；
- `sanctioned` 被强制置 `false`，一个已受制裁的地址在链上档案中不再标记为制裁；
- `riskScore` 被启发式分数覆盖：`detector.ts` 的规则分数为 95（flash loan）/100（混币器）/70（可疑合约创建）/60（高 gas），其中 70 与 60 **低于** `PreTransactionGuard` 的 `blockThreshold = 80`，于是「链上原本 score=100 的制裁地址」被改写成 70 → `PreTransactionGuard.assessAddress` 的 `if (sanctioned || score >= blockThreshold) a = Action.BLOCK;` 不再成立 → **该地址的交易由 BLOCK 降级为 WARN**。这是从链下监控组件直通的合规降级路径。

另注：`RiskRegistry.MIN_UPDATE_INTERVAL = 1 hours`（`RiskRegistry.sol:73`）使同一地址 1 小时内的第二次推送必然 revert `UpdateTooFrequent`，而该异常在 `pusher.ts:89-92` 被 rethrow、在 `startPusher` 的 `.catch((error) => console.error(...))`（`:132`、`:135`）被吞成一行日志。

**Fix:** 链下启发式结果**不得**直接写 `RiskRegistry`。改为：(1) 只写 Guard 侧的缓存/告警通道，不碰权威档案；(2) 若确需写档案，必须先读回该地址现有档案并**合并**标签（保留既有 tags）、且**只增不减** `sanctioned`（`sanctioned = existing.sanctioned || heuristicSanction`）、并把风险分数与权威分数取 `max`；(3) 写入前检测 `MIN_UPDATE_INTERVAL`，命中则排队而非报错；(4) 或者彻底改用 `updateRiskProfileWithConfidence`（artifact 中存在，`updateRiskProfileWithConfidence(address,uint8,uint8,bytes32[],bool,uint8)`），用低置信度标记「链下启发式」而非覆盖。

**Confidence:** 高（静态语义与合约副作用）；实际链上影响取决于该私钥是否持有 `ORACLE_ROLE` 及被推送地址的既有档案内容 —— 可通过读取目标地址在 Sepolia 的 `riskProfiles` 映射直接核验。

---

### [P1-1] subgraph 的 `abis/RiskRegistry.json` 是旧世代 ABI：`getRiskProfile` 返回形态与链上不符、13 个函数链上不存在、38 个真实函数缺失

**Location:** `apps/subgraph/abis/RiskRegistry.json:1013-1056`（`getRiskProfile` 条目）、`apps/subgraph/src/mappings/riskRegistry.ts:84`（唯一调用点）

**Code:**
```json
// apps/subgraph/abis/RiskRegistry.json:472-505
      "name": "getRiskProfile",
      "outputs": [
        {
          "components": [
            {
              "internalType": "uint8",
              "name": "riskScore",
              "type": "uint8"
            },
            {
              "internalType": "enum IAssetCompliance.RiskTier",
              "name": "tier",
              "type": "uint8"
            },
            {
              "internalType": "bytes32[]",
              "name": "tags",
              "type": "bytes32[]"
            },
            {
              "internalType": "uint256",
              "name": "lastUpdated",
              "type": "uint256"
            },
            {
              "internalType": "bool",
              "name": "isSanctioned",
              "type": "bool"
            }
          ],
          "internalType": "struct IAssetCompliance.RiskProfile",
          "name": "",
          "type": "tuple"
        }
      ],
```

**Root cause:** 该 ABI 文件来自更早的 `IAssetCompliance` 世代（`internalType` 仍写着 `struct IAssetCompliance.RiskProfile`），与已部署合约的 ABI 不符。逐函数/逐事件双向差集结果：

| 项 | 数量 |
|---|---|
| ABI 文件中的函数 | 31 |
| 合约 artifact 中的函数 | 56 |
| 仅 ABI 文件有、链上不存在 | 13（`OPERATOR_ROLE()`、`addTag(address,bytes32)`、`batchUpdateRiskProfiles(address[],uint8[],uint8[],bool[])`、`contractRegistry(address)`、`emergencySanction(address[],string)`、`entityAddresses(bytes32,uint256)`、`getContractRisk(address)`、`getEntityAddresses(bytes32)`、`hasTag(address,bytes32)`、`registerContract(address,bytes32,bool,uint8)`、`removeSanction(address)`、`removeTag(address,bytes32)`、`sanctionedAddresses(address)`） |
| 链上有、ABI 文件缺失 | 38（`getProfile`、`getProfileLight`、`getHighRiskAddresses`、`getSanctionedAddresses`、`isHighRisk`、`removeRiskProfile`、`updateRiskProfileWithConfidence`、`MIN_UPDATE_INTERVAL()` 等） |
| 返回形态不一致 | 1（`getRiskProfile(address)`：ABI 文件 = 单个 tuple；合约 = 5 个平铺值） |

合约 artifact 的实际形态为 `getRiskProfile(address) -> (uint8 riskScore, uint8 tier, bytes32[] tags, uint256 lastUpdated, bool sanctioned)`（artifact 逐字核对）。事件签名全部匹配（0 处仅子图侧存在、13 处仅合约侧存在），因此**事件索引不受影响，受影响的是合约调用**。

**Impact:** `apps/subgraph/src/mappings/riskRegistry.ts:84` 的 `registry.try_getRiskProfile(accountAddr)` 按「单个 tuple」解码链上返回的「5 个平铺值」，解码必然失败 → `try_` 调用按 revert 处理 → 走 `:87-92` 的 `log.warning('... keeping existing tags')` 兜底分支 → **注释中声称的「以链上 tags 全量替换」（消除「已下架地址仍显示 sanctioned」的残留）永远不会生效**，`RiskProfile.tags` 只能靠 `AddressTagged` 单向追加，越积越陈旧。该失效路径与被修复的安全性缺陷方向相反。

**Fix:** 用 `apps/contracts/artifacts/contracts/RiskRegistry.sol/RiskRegistry.json` 的 `abi` 数组重新导出 `apps/subgraph/abis/RiskRegistry.json`（只保留 codegen 需要的函数与事件，去掉 bytecode/deployedBytecode），同步更新 `riskRegistry.ts` 的访问器形式（见 [P1-2]）与两个测试文件中硬编码的 mock 返回类型（`tests/riskRegistry.test.ts:39`、`tests/fidesOrigin.test.ts:24` 写的是平铺形态 `getRiskProfile(address):((uint8,uint8,bytes32[],uint256,bool))`，与 ABI 文件自相矛盾）。

**Confidence:** 高 —— 差集由 ABI JSON 与已编译 artifact 的 JSON 解析结果逐函数比对得出，事件签名全部一致可排除「整份 ABI 失效」的可能。

---

### [P1-2] `riskRegistry.ts` 用属性形式读取 codegen 生成的结果（`profileResult.value.tags`），graph-cli 生成的是方法（`getTags()`）

**Location:** `apps/subgraph/src/mappings/riskRegistry.ts:83-87`

**Code:**
```ts
// apps/subgraph/src/mappings/riskRegistry.ts:83-87
  const registry = RiskRegistry.bind(event.address);
  const profileResult = registry.try_getRiskProfile(accountAddr);
  if (!profileResult.reverted) {
    profile.tags = decodeTagList(profileResult.value.tags);
  } else {
```

**Root cause:** graph-cli 的 codegen 为合约绑定类生成的访问器是**方法**而非属性：
- 多返回值函数生成 `Contract__FnResult` 类，成员为 `value0..valueN`（字段）+ `get<OutputName>()`（方法），仅当 ABI 的 output 带 `name` 时才生成该 getter；
- 单个 tuple 返回值生成 `...Struct` 类，其分量的访问器同样是 `get<ComponentName>()` 方法。

依据为锁定版本 `@graphprotocol/graph-cli@0.98.1` 的产物 `dist/protocols/ethereum/codegen/abi.js`：
- `outputs.map((output, index) => !!output.get('name') && tsCodegen.method('get' + output.get('name')[0].toUpperCase() + output.get('name').slice(1), ...))`
- `tsCodegen.method('get ' + name, [], ...)`（tuple 分量 getter）

对照本仓库实际 ABI：`abis/PolicyEngine.json` 的 `issuerPolicies`/`walletPolicies` 是**带名字**的平铺多返回值，因此 `policyEngine.ts:57` 的 `chainPolicy.getMaxTxAmount()` **是正确的 codegen 用法**（本条不针对它）；而 `abis/RiskRegistry.json` 的 `getRiskProfile` 是单个 tuple，`profileResult.value` 是生成的 Struct 类，其分量为 `getTags()` 方法，**不存在 `.tags` 属性**。

**Impact:** AssemblyScript 编译期报「属性 `tags` 不存在于该类型」→ `graph build` 失败 → **整个子图无法构建、无法部署**（与 [P1-1] 的运行时失效叠加：即使修好 ABI，访问器写法仍需同步修正）。

**Fix:** 依 codegen 产物改写为方法调用（tuple 形态：`profileResult.value.getTags()`；平铺多值形态：`profileResult.value.getTags()`），并在 `cd apps/subgraph && npx graph codegen` 后对照 `generated/RiskRegistry/RiskRegistry.ts` 校对；同时把 `decodeTagList` 的入参类型由 `Array<Bytes>` 与实际 getter 返回类型对齐。

**Confidence:** 中高 —— codegen 生成规则已由锁定版本的生成器源码逐行确认；但本次未运行 `graph build`，最终报错文案以实际构建为准。**验证方法：** `cd apps/subgraph && npx graph codegen && npx graph build`，检查 `generated/RiskRegistry/RiskRegistry.ts` 中 `getRiskProfile` 的返回类型与其 getter 名称。

---

### [P1-3] `deploy-sepolia.sh` 取的是实现合约地址、且 sed 模式匹配不到任何行 —— 地址替换静默失效

**Location:** `apps/subgraph/deploy-sepolia.sh:31-34`（取地址）、`:43-45`（写回）

**Code:**
```bash
# apps/subgraph/deploy-sepolia.sh:31-34
RISK_REGISTRY=$(jq -r '.upgrades.RiskRegistry.newImpl // .contracts.RiskRegistry.address' "$DEPLOYMENT_FILE")
POLICY_ENGINE=$(jq -r '.upgrades.PolicyEngine.newImpl // .contracts.PolicyEngine.address' "$DEPLOYMENT_FILE")
COMPLIANCE_ENGINE=$(jq -r '.upgrades.ComplianceEngine.newImpl // .contracts.ComplianceEngine.address' "$DEPLOYMENT_FILE")
QUARANTINE_VAULT=$(jq -r '.contracts.QuarantineVault.address // "0x497176b21CC2EDd90a8725a3023742358311a382"' "$DEPLOYMENT_FILE")
```
```bash
# apps/subgraph/deploy-sepolia.sh:43-45
sed -i "s/address: \".*RiskRegistry.*\"/address: \"$RISK_REGISTRY\"/g" subgraph.yaml
sed -i "s/address: \".*PolicyEngine.*\"/address: \"$POLICY_ENGINE\"/g" subgraph.yaml
sed -i "s/address: \".*ComplianceEngine.*\"/address: \"$COMPLIANCE_ENGINE\"/g" subgraph.yaml
```

**Root cause:** 两个独立缺陷叠加：

1. **jq 优先级取错**。`jq -r 'A // B'` 在 A 非空时取 A。部署记录里的 `.upgrades.X.newImpl` 是**实现合约地址**，而 `DEPLOYED.md` 声明的权威合约集全部是**代理地址**（RiskRegistry = UUPS 代理、PolicyEngine = UUPS 代理）。同仓库的 `auto-sync.sh:74` 用的正是 `.upgrades.RiskRegistry.proxy // .contracts.RiskRegistry.address // ...`（优先取代理），两个脚本对同一份记录给出两种口径。
2. **sed 模式匹配不到**。`sed` 是逐行匹配，模式 `address: ".*RiskRegistry.*"` 要求**同一行内**既出现 `address: "` 又出现 `RiskRegistry`。而 `subgraph.yaml` 的地址行形如 `      address: "0x953f985f38f94d6159c0600d1f15D543895cE896"`（`subgraph.yaml:12`、`:44`、`:80`），行内**不含合约名** → 三条 sed 全部匹配 0 行，命令返回成功，脚本却打印「✅ subgraph.yaml updated」。地址永远不会被替换。

另外 `QUARANTINE_VAULT` 被读取出来却**从未使用**（sed 只覆盖 3 个合约），默认值 `0x497176b21CC2EDd90a8725a3023742358311a382` 与 `subgraph.yaml:193` 的 `0xa5Db586Fd93F49582405803eaB99C147267EfCbE`、`DEPLOYED.md:70` 的 `0x6803E163259B07F58111f56423aB0732858196Be` 三者互不相同。

**Impact:** 运行该脚本时，子图的地址配置**不会按预期更新**，而日志显示成功 → 运维据「已更新」的假象部署，实际索引的仍是旧地址（若换成实现合约地址，则会索引一个不再承载状态的实现合约，得到空数据或错误数据）。**验证方法：** 对 `subgraph.yaml` 跑一次 `grep -n 'address:'` 即可确认模式命中 0 行。

**Fix:** (1) jq 改为与 `auto-sync.sh` 一致的 `.upgrades.X.proxy // .contracts.X.address`（或直接以 `DEPLOYED.md` 为准）；(2) 放弃正则 sed，改用 `auto-sync.sh:129` 那样的 `node -e` + YAML 解析按 `dataSources[].name` 精确赋值（`auto-sync.sh` 的做法本身也更稳）；(3) 把 QuarantineVault 纳入更新集合。

**Confidence:** 高 —— 三处差异（jq 优先级、sed 行内匹配、子图/权威地址三方不一致）均为逐字可核对的静态事实。

---

### [P1-4] 子图索引的 QuarantineVault 地址与权威部署记录不一致

**Location:** `apps/subgraph/subgraph.yaml:186`、`apps/subgraph/networks.json:2-23`、`apps/subgraph/DEPLOY.md:26`

**Code:**
```yaml
# apps/subgraph/subgraph.yaml:181-186
  - kind: ethereum
    name: QuarantineVault
    network: sepolia
    source:
      abi: QuarantineVault
      address: "0xa5Db586Fd93F49582405803eaB99C147267EfCbE"
```
```json
// apps/subgraph/networks.json:2-23（节选，sepolia 段内无 QuarantineVault 条目）
  "sepolia": {
    "RiskRegistry": {
      "address": "0x953f985f38f94d6159c0600d1f15D543895cE896",
      "startBlock": 11550000
    },
```

**Root cause:** 仓库根 `DEPLOYED.md` 明确声明自己是「权威版本与部署状态声明」，其 Sepolia 表中 QuarantineVault 为 `0x6803E163259B07F58111f56423aB0732858196Be`（直部署）。子图的 YAML、`networks.json`（sepolia 段**完全没有** QuarantineVault 条目）与 `DEPLOY.md`（`0xa5Db586F…`）三者不一致，`deploy-sepolia.sh:34` 又给出第三个值 `0x497176b2…`。此外 `DEPLOY.md:14-16` 自述其表格「2026-10-01 依 subgraph.yaml + networks.json 校正」，即子图侧被当成了权威来源，与根 `DEPLOYED.md` 的权威声明相互矛盾。

**Impact:** 隔离资金事件（`FundsFrozen`/`FundsQuarantined`/`FundsReleased`）被索引到错误合约（或一个没有事件的地址）→ `QuarantineRecord`/`QuarantineRelease` 实体为空，隔离台账缺失；同时 `apps/subgraph/DEPLOY.md:8` 声称「✅ 已部署并同步，riskProfiles 已索引 142 条」，该状态声明无法覆盖隔离部分。

**Fix:** 以 `DEPLOYED.md` 为唯一权威（它明确自称权威声明），把 `subgraph.yaml:186`、`networks.json`、`DEPLOY.md:26`、`deploy-sepolia.sh:34` 统一为 `0x6803E163…`；在 `networks.json` 的 sepolia 段补 QuarantineVault 条目；并把 `DEPLOY.md` 中「权威来源：subgraph.yaml + networks.json」的表述改为「权威来源：仓库根 DEPLOYED.md」。

**Confidence:** 高 —— 三处地址的字面差异是硬证据；哪个是「正确」地址依据 `DEPLOYED.md` 的权威声明判定（本次未上链核验 Etherscan）。

---

### [P1-5] mempool-watcher 依赖的 `GUARD_ADDRESS` 在权威部署记录里没有对应合约；且 `RISK_REGISTRY_ADDRESS` 的写权限与链上 `ORACLE_ROLE` 绑定

**Location:** `apps/mempool-watcher/src/index.ts:20-21`、`apps/mempool-watcher/src/pusher.ts:29-38`

**Code:**
```ts
// apps/mempool-watcher/src/index.ts:20-21
  const guardAddress = requiredEnvironment('GUARD_ADDRESS');
  const riskRegistryAddress = requiredEnvironment('RISK_REGISTRY_ADDRESS');
```
```ts
// apps/mempool-watcher/src/pusher.ts:29-38
    this.guardContract = new Contract(
      config.guardAddress,
      ['function updateSanctionedCache(address,bool)'],
      this.signer
    );

    this.riskRegistryContract = new Contract(
      config.riskRegistryAddress,
      ['function updateRiskProfile(address,uint8,uint8,bytes32[],bool)'],
      this.signer
    );
```

**Root cause:** 两条 ABI 片段对应合约侧都**真实存在**：`updateSanctionedCache(address,bool)` 只存在于 `PreTransactionGuard.sol:56-59`（`onlyRole(OPERATOR_ROLE)`），`updateRiskProfile(address,uint8,uint8,bytes32[],bool)` 存在于 `RiskRegistry.sol:221-235`（`onlyRole(ORACLE_ROLE)`）。问题在于**没有可信的地址来源**：`DEPLOYED.md` 的权威合约表（9 个合约 / 14 个部署）里**没有 `PreTransactionGuard`**，也没有列出任何 Guard 合约；仓库里也没有 `PreTransactionGuard` 的部署记录（`apps/contracts/deployments/` 下只有 hardhat 系列与 `r3-*.json`）。因此 `GUARD_ADDRESS` 只能由运维凭猜测填入；填错时 `updateSanctionedCache` 在一个没有该函数的地址上调用 → revert。

**Impact:** 制裁缓存通道（把地址直接标成 BLOCK 的那条路径）实际上没有可用地址，链上「满分命中 → 直写制裁缓存」的处置（`pusher.ts:68-71`）永远不会成功；而 `RISK_REGISTRY_ADDRESS` 若指向非权威实现，链上档案写到错误合约。两条链上写路径都没有可验证的地址契约，属于「接口存在但接线不可用」。

**Fix:** 在 `DEPLOYED.md` 的权威表中补录 `PreTransactionGuard` 的部署地址（部署脚本 `apps/contracts/scripts/deploy-full.js` 一并产出），并在 `apps/mempool-watcher` 增设启动自检：对 `GUARD_ADDRESS` 调用一次 `currentMerkleRoot()`（或 `VERSION()`）验证其确为 Guard 合约、对 `RISK_REGISTRY_ADDRESS` 调用 `MIN_UPDATE_INTERVAL()` 验证其确为 RiskRegistry，失败则拒绝启动而不是在第一次推送时才报错。

**Confidence:** 中高 —— 「`DEPLOYED.md` 未收录 PreTransactionGuard」「两条 ABI 片段对应函数确实存在」均为硬证据；「运维填错」的具体概率取决于部署现状（未上链核验）。

---

### [P2-1] 规则引擎的明文匹配对十六进制 calldata 永不成立，且多指标规则要求「全部命中」才给分

**Location:** `apps/mempool-watcher/src/detector.ts:45-52`、`:95-107`

**Code:**
```ts
// apps/mempool-watcher/src/detector.ts:45-52
    indicators: [
      (tx) => tx.value === BigInt(0) && tx.data.length > 500,
      (tx) => tx.data.toLowerCase().includes('flashloan') || tx.data.includes('0xab9c4b5d'),
      (tx) => KNOWN_LENDING_POOLS.some((p) => tx.to?.toLowerCase() === p),
    ],
    riskScore: 95,
    action: 'BLOCK',
```
```ts
// apps/mempool-watcher/src/detector.ts:95-107
      if (matchCount === rule.indicators.length) {
        matchedPatterns.push(rule.name);
        maxScore = Math.max(maxScore, rule.riskScore);
        maxConfidence = 100;
      } else if (matchCount > 0) {
        // 部分匹配，降低置信度
        const partialConfidence = (matchCount / rule.indicators.length) * 50;
        if (partialConfidence > maxConfidence) {
          maxConfidence = partialConfidence;
        }
      }
```

**Root cause:** 三个缺陷：

1. `tx.data` 是十六进制 calldata，字符串 `'flashloan'` 含 `l`/`o`/`a`/`n` 等非十六进制字符，**永远不可能**出现在十六进制串中 → 该分支恒为 false，实际只剩 `0xab9c4b5d` 选择器判断起作用（而该选择器并未核实属于任何已部署合约）。
2. 命中判定用 `matchCount === rule.indicators.length`：**多指标规则要求全部命中**。flash_loan 规则需要「value==0 且 data>500 字节」「选择器匹配」「对手方是 Aave 池」三者同时成立；任意一项不满足（如 Aave V2/V3 池地址不在表内、或代币借款的 value≠0）即整条规则不生效。
3. 指标函数的异常被 `catch { return false; }` 吞掉（`:121-127`），指标出错等价于「未命中」，且不留任何痕迹。

**Impact:** 最严重的一条规则（flash loan，95 分 BLOCK 级）实际几乎不可能触发；对 Aave 之外的新借贷池、`delegatecall` 型闪电贷、跨 DEX 的 sandwich 攻击均漏检。规则定义里同时存在 `action: 'BLOCK' | 'WARN'` 字段（`:51`、`:59`、`:68`、`:74`），但全仓库**没有任何读取处**（grep 仅命中定义行），处置意图与实际判定脱节。

**Fix:** (1) 十六进制匹配改为对解码后的 4 字节选择器集合做包含判断（`tx.data.slice(0,10)` 与已知选择器集合求交）；(2) 把「全部命中」改为「按命中数加权计分」（如 `riskScore * matchCount / indicators.length`），并保留「全部命中才升级为 BLOCK」；(3) 指标异常改为记录并降级，而不是静默 false；(4) 让 `action` 字段真正参与判定，或删除它以免误导。

**Confidence:** 高 —— 「十六进制串不含非十六进制字符」「`action` 无读取处」为可静态判定的事实。

---

### [P2-2] 行为分析的容量淘汰每次只删一个键，且「空桶清理」分支不可达

**Location:** `apps/mempool-watcher/src/detector.ts:133-149`

**Code:**
```ts
// apps/mempool-watcher/src/detector.ts:133-149
    if (this.txHistory.size > 100000) {
      const oldest = this.txHistory.keys().next().value;
      if (oldest) this.txHistory.delete(oldest);
    }
    if (!this.txHistory.has(from)) {
      this.txHistory.set(from, { entries: [] });
    }

    const history = this.txHistory.get(from)!;
    history.entries.push({ t: now, value: tx.value });

    // [R1-014] 时间戳与金额同窗口过期；窗口内量额实时重算
    history.entries = history.entries.filter((e) => now - e.t < WINDOW_MS);
    if (history.entries.length === 0) {
      this.txHistory.delete(from); // 防内存无界增长
    }
```

**Root cause:** (1) 容量上限的淘汰是「一次调用删一个键」，而每次 `evaluate` 至少新增一个键 → 在高速流量下上限永远被顶住、淘汰永远滞后，Map 规模在 10 万键之上持续增长（注释声称的「防内存无界增长」并未实现）。(2) 刚 `push` 过的 entry 时间戳是 `now`，过滤器 `now - e.t < WINDOW_MS` 必然保留它 → `history.entries.length === 0` **恒为 false**，该删除分支不可达；单笔交易地址的条目会永久驻留（直到容量淘汰）。

**Impact:** 长跑进程内存缓慢增长；「只交易一次」的地址条目与其桶永不回收。容量保护的语义（上限 10 万）与实现（每次删 1 个）不匹配。

**Fix:** 改为 `while (this.txHistory.size > 100000) { 删除最老键 }`；把空桶清理放在 push 之前（对已过期且过滤后为空的桶），或直接依赖 `while` 淘汰；并补一条「单笔地址条目在窗口过期后被回收」的单元测试。

**Confidence:** 高 —— 分支不可达与淘汰速率均可由代码直接判定。

---

### [P2-3] `MempoolWatcher` 复用 Node 的 `'error'` 事件名，无监听器时会以未捕获异常终止进程

**Location:** `apps/mempool-watcher/src/watcher.ts:87-90`

**Code:**
```ts
// apps/mempool-watcher/src/watcher.ts:87-90
        provider.on('error', (err) => {
          console.error(`WebSocket error on ${url}:`, err.message);
          this.emit('error', { url, error: err });
        });
```

**Root cause:** `MempoolWatcher extends EventEmitter`（`watcher.ts:25`）。Node 的 `EventEmitter` 约定：`'error'` 事件在**没有监听器**时会抛出未捕获异常（`ERR_UNHANDLED_ERROR`）并终止进程。进程内入口 `src/index.ts:38` 注册了 `watcher.on('error', ...)`，所以主路径没事；但 `src/index.ts:66` 同时把 `MempoolWatcher` 作为公开 API 导出，任何外部使用方若直接 `new MempoolWatcher(urls).start()` 而未注册 `'error'` 监听器，**一次 WS 错误就会打挂整个进程**。

**Impact:** 作为库使用时，链路抖动 = 进程崩溃（且日志里只有 WS 错误那一行，没有堆栈线索）。这是典型的「把保留事件名用作业务事件」的 API 陷阱。

**Fix:** 改用非保留事件名（如 `'providerError'`），或保留 `'error'` 但在构造时 `this.on('error', () => {})` 兜底以保证永不触发未捕获异常；若保留 `'error'` 语义，则在文档中明确「必须注册监听器」。

**Confidence:** 高 —— Node `EventEmitter` 的 `'error'` 语义是标准行为；「`MempoolWatcher` 被公开导出」有 `src/index.ts:66` 为证。

---

### [P2-4] 每笔 pending 交易都单独发起一次 `getTransaction` RPC

**Location:** `apps/mempool-watcher/src/watcher.ts:55-62`

**Code:**
```ts
// apps/mempool-watcher/src/watcher.ts:55-62
        provider.on('pending', async (txHash: string) => {
          if (this.processedTxs.has(txHash)) return;

          try {
            const tx = await provider.getTransaction(txHash);
```

**Root cause:** `'pending'` 事件只给出交易哈希，payload 必须另取。实现对**每一个**哈希调用一次 `provider.getTransaction(txHash)`，即 N 笔 pending = N 次 RPC；多个 provider（`rpcUrls` 可配多个）各自独立发起，倍数叠加。请求无并发上限、无批处理、无背压。

**Impact:** 高流量时段对 RPC 端点形成 N+1 放大，容易触发限流；限流后 `catch` 分支（`:84-86`）静默丢弃该交易且不标记（注释说明是为了可重试），实际结果是**漏检**而非重试。

**Fix:** 引入拉取队列与并发上限（如 8 路并发）、对失败做指数退避重试（而非静默丢弃）、对同一 provider 做短时间内的批量 `eth_getTransactionByHash` 合并；并对 `'pending'` 事件做节流。

**Confidence:** 高 —— 调用模式与 `catch` 分支行为均为逐字可读。

---

### [P2-5] 推送阈值读取绕过 TypeScript 私有字段、含死代码；规则的 `action` 字段被阈值替代

**Location:** `apps/mempool-watcher/src/pusher.ts:121-124`

**Code:**
```ts
// apps/mempool-watcher/src/pusher.ts:121-124
    // [AUDIT FIX 2026-09-18 R3-W5] 原硬编码 80，配置的 highConfidenceThreshold 从未被读取
    if (result.matched && result.riskScore >= (pusher['config'].highConfidenceThreshold ?? 80)) {
```

**Root cause:** (1) `config` 是构造函数参数属性 `private config: PusherConfig`（`pusher.ts:25`），用 `pusher['config']` 的字符串索引访问绕过编译期的 private 检查——这是为了在模块外读取「本应私有」的字段而开的洞。(2) `?? 80` 是死代码：`PusherConfig.highConfidenceThreshold` 是必填字段（`pusher.ts:11`），且 `src/index.ts:29-33` 已校验其范围为 0–100。(3) 判定用的是 `riskScore >= 阈值`，而 `detector.ts` 为每条规则定义了 `action: 'BLOCK' | 'WARN'`（`:51`、`:59`、`:68`、`:74`）却从无读取处 → 「命中即处置」的语义被简化成「分数够高即处置」。

**Impact:** 分级处置丢失：高分的 WARN 级规则与低分的 BLOCK 级规则在推送侧不可区分；`pusher.ts:68` 的 `riskScore >= 100 && allowSanction` 同样是「用分数阈值代替规则语义」。阈值配置项实际只有一条生效路径，且其取值与 `detector` 的分数刻度（60/70/95/100）耦合但无文档。

**Fix:** 把阈值读取改为公开只读访问器（`get highConfidenceThreshold()`）或把 `startPusher` 改为接收阈值参数；删除 `?? 80`；让 `DetectionResult` 携带命中规则的 `action`，并按 action 决定「直写制裁缓存 / 仅更新档案 / 仅告警」。

**Confidence:** 高 —— 死代码与无读取处均可静态判定。

---

### [P2-6] 子图存在跨数据源写实体，且两个数据源写同一个 `'stats'` 实体 ID 会互相覆盖

**Location:** `apps/subgraph/src/mappings/policyEngine.ts:6`、`:146`；`apps/subgraph/src/mappings/riskRegistry.ts:4`、`:107-127`；`apps/subgraph/subgraph.yaml:18-21`、`:50-57`、`:86-90`、`:122-128`

**Code:**
```ts
// apps/subgraph/src/mappings/policyEngine.ts:1-7
import {
  Policy,
  PolicyVersion,
  PolicyEvaluation,
  WalletPolicy,
  FidesRule,
} from '../../generated/schema';
```
```ts
// apps/subgraph/src/mappings/policyEngine.ts:144-152
export function handleRuleCreated(event: RuleCreated): void {
  const id = event.params.ruleId.toHexString();
  const rule = new FidesRule(id);
  rule.name = event.params.name;
  rule.ruleType = getDecision(event.params.action as i32);
  rule.status = 'ACTIVE';
```
```ts
// apps/subgraph/src/mappings/riskRegistry.ts:19-33
function getOrCreateStats(): ProtocolStats {
  let stats = ProtocolStats.load('stats');
  if (!stats) {
    stats = new ProtocolStats('stats');
    stats.totalComplianceChecks = BigInt.zero();
    stats.totalBlocked = BigInt.zero();
    stats.totalFlagged = BigInt.zero();
    stats.totalHeld = BigInt.zero();
    stats.totalAllowed = BigInt.zero();
    stats.totalSanctioned = 0;
    stats.totalFundsHeld = BigInt.zero();
    stats.lastUpdated = BigInt.zero();
  }
  return stats;
}
```

**Root cause:** 清单里实体是**按数据源声明**的：`FidesRule` 只出现在 FidesCompliance 数据源的实体清单（`subgraph.yaml:122-128`）里，`ProtocolStats` 只出现在 ComplianceEngine 数据源的清单（`:50-57`）里。但 `FidesRule` 由 **PolicyEngine** 数据源的 mapping 写（`policyEngine.ts:146`），`ProtocolStats` 由 **RiskRegistry** 数据源的 mapping 写（`riskRegistry.ts:107-127`）。更实质的问题是：`riskRegistry.ts` 与 `complianceEngine.ts` 各自实现了同名的 `getOrCreateStats()`，且都操作**同一个实体 ID `'stats'`**——两个数据源各自写同一实体的同一行，后写者覆盖先写者。

**Impact:** 统计口径互相破坏：RiskRegistry 数据源写 `totalSanctioned` 时会把 ComplianceEngine 数据源维护的 `totalComplianceChecks`/`totalBlocked`/`totalFundsHeld` 一并覆盖（旧值被丢弃），反之亦然 → `ProtocolStats` 的计数随两个数据源的写入顺序剧烈抖动，长期不可信。此外 `FidesRule` 与 `RiskProfile`（后者在 FidesCompliance 数据源清单 `:123` 中声明、实际由 RiskRegistry 数据源写）属同类问题。

**Fix:** 规定「实体只允许一个数据源写」：把 `ProtocolStats` 的写权限收敛到 ComplianceEngine 数据源（RiskRegistry 侧的统计改为只写 `SanctionedAddress`/`RiskProfile`），把 `FidesRule` 归到 PolicyEngine 数据源的实体清单；清单与 mapping 一一对应后再 codegen。若确实需要跨数据源聚合，应在 schema 中用 `@aggregated`/独立统计实体 + 单一写入方实现。

**Confidence:** 中 —— 「写方与清单声明不一致」是静态硬证据；「graph-node 对未声明实体的具体处理（拒绝写入 / 允许但不可查询）」随版本而异，未实机验证。**验证方法：** `npx graph build` 后检查 `generated/schema.ts` 与 `graph codegen` 输出的 `DataSource` 实体集合，或在 Studio 部署后观察统计实体的写入报错。

---

### [P2-7] 物理删除 `RiskProfile` 会让 `RiskProfileUpdate.account` 形成悬空引用

**Location:** `apps/subgraph/src/mappings/riskRegistry.ts:213-221`；`apps/subgraph/schema.graphql:13`、`:18`

**Code:**
```ts
// apps/subgraph/src/mappings/riskRegistry.ts:213-221
export function handleRiskProfileRemoved(event: RiskProfileRemoved): void {
  const account = event.params.addr.toHexString();
  const profile = RiskProfile.load(account);
  if (profile) {
    // 物理删除档案实体；审计痕迹由链上事件本身承载
    store.remove('RiskProfile', account);
  }
```
```graphql
# apps/subgraph/schema.graphql:13
  updates: [RiskProfileUpdate!]! @derivedFrom(field: "account")
# apps/subgraph/schema.graphql:18
  account: RiskProfile!
```

**Root cause:** `RiskProfileUpdate.account` 是**非空实体引用**（`RiskProfile!`），`RiskProfile.updates` 是由它派生的反查。`handleRiskProfileRemoved` 直接 `store.remove('RiskProfile', account)` 删除父实体，而该地址此前的每一条 `RiskProfileUpdate`（`riskRegistry.ts:146-157` 每条事件都会创建一条，ID = txHash-logIndex）仍然存在并指向被删掉的父实体。

**Impact:** 删除后，`RiskProfileUpdate.account` 指向一个不存在的实体 → 沿该关系查询（`riskProfile.updates`）时出现悬空引用，GraphQL 查询该关系会报错而非返回空列表；同时「审计轨迹」在索引内被截断——注释声称「审计痕迹由链上事件本身承载」，但索引侧的审计实体仍指向空父节点。

**Fix:** 删除父实体前先遍历并删除/解除其子实体（`RiskProfileUpdate`），或把 `account` 改为可空并保留 id 字符串字段（另设 `accountId: String!`），使审计记录不依赖父实体存活。

**Confidence:** 中 —— 悬空引用是 schema 与代码直接推出的结构事实；The Graph 对悬空引用的具体报错形式未实机验证。

---

### [P2-8] `ComplianceCheck` 写入空 `to`、并把 `checkType` 复用为 `reason`；隔离资金在两个数据源各记一份

**Location:** `apps/subgraph/src/mappings/complianceEngine.ts:164-177`、`:240-252`、`:273-291`；`apps/subgraph/src/mappings/quarantineVault.ts:39-53`；`apps/subgraph/schema.graphql:32`

**Code:**
```ts
// apps/subgraph/src/mappings/complianceEngine.ts:168-176
  check.from = event.params.addr.toHexString();
  check.to = '';
  check.amount = BigInt.fromI32(0);
  check.decision = decision;
  check.reason = bytes32ToString(event.params.checkType);
  check.riskScore = event.params.riskScore;
  check.checkType = bytes32ToString(event.params.checkType);
```
```ts
// apps/subgraph/src/mappings/complianceEngine.ts:240-252
export function handleTransactionQuarantined(event: TransactionQuarantined): void {
  const hold = new HoldRecord(event.params.quarantineId.toHexString());
  hold.owner = event.params.from.toHexString();
  hold.asset = event.params.token.toHexString();
  hold.amount = event.params.amount;
  hold.timestamp = event.block.timestamp;
  hold.reason = 'Quarantined: cooldown active';
  hold.released = false;
  hold.save();

  const stats = getOrCreateStats();
  stats.totalFundsHeld = stats.totalFundsHeld.plus(event.params.amount);
```

**Root cause:** (1) `ComplianceCheckPerformed` 事件只有 `addr` 一个地址，mapping 把 `to` 写成空串，而 schema 里 `to: String! @index`（`schema.graphql:32`）——被索引字段被写成常量空串，等于该索引失效，且所有该类记录在 `to` 索引上互相覆盖。(2) `reason` 字段写的是 `checkType` 的解码值（同一个 bytes32 又写进了 `checkType`），语义上「原因」与「检查类型」被混为一谈。(3) 隔离资金在两个数据源各记一份：ComplianceEngine 数据源写 `HoldRecord`（并维护 `totalFundsHeld`），QuarantineVault 数据源写 `QuarantineRecord`/`QuarantineRelease`（`quarantineVault.ts:39-53`、`:55-73`），二者由不同合约的不同事件驱动，ID 空间不同（`HoldRecord.id = quarantineId`，`QuarantineRecord.id = recordId`）。

**Impact:** `ComplianceCheck` 中 `to` 为空串使得「按收款方查询被检查记录」不可用；`reason` 字段名不副实（下游若按 reason 做分类统计会拿到 checkType）；隔离资金总额只在 ComplianceEngine 侧维护，QuarantineVault 侧释放事件不冲减 `totalFundsHeld`（`complianceEngine.ts:284` 只在 ComplianceEngine 的 `QuarantineReleased` 里扣减），两个口径长期不一致。

**Fix:** `to` 不可知时应把 schema 的 `to` 改为可空并留空（不要用空串占位），或改用事件中真实存在的字段；`reason` 只在有真实原因时写入，否则置空并在 `checkType` 保留类型信息；隔离台账统一到 QuarantineVault 数据源的 `QuarantineRecord`（含金额/时间/状态），ComplianceEngine 侧只保留事件级别的计数，或让 `totalFundsHeld` 由 `QuarantineRecord` 派生。

**Confidence:** 中高 —— 字段写空串与 reason/checkType 复用是逐字可见的事实；「两个口径长期不一致」的后果取决于两种事件在链上的实际发生率。

---

### [P2-9] `auto-sync.sh` 的 startBlock 默认值与实际部署区块不符；部署流程含交互式读取，CI 中会挂起

**Location:** `apps/subgraph/auto-sync.sh:86-90`、`:286`

**Code:**
```bash
# apps/subgraph/auto-sync.sh:86-90
    RISK_REGISTRY_BLOCK=$(jq -r '.upgrades.RiskRegistry.block // 7650000' "$DEPLOYMENT_FILE")
    POLICY_ENGINE_BLOCK=$(jq -r '.upgrades.PolicyEngine.block // 7650000' "$DEPLOYMENT_FILE")
    COMPLIANCE_ENGINE_BLOCK=$(jq -r '.upgrades.ComplianceEngine.block // 7650000' "$DEPLOYMENT_FILE")
    FIDES_BLOCK=$(jq -r '.contracts.FidesCompliance.block // 7800000' "$DEPLOYMENT_FILE")
    STABLE_COIN_BLOCK=$(jq -r '.contracts.CompliantStableCoin.block // 7800000' "$DEPLOYMENT_FILE")
```
```bash
# apps/subgraph/auto-sync.sh:286
            read -p "Enter your Graph Studio deploy key (or press Enter to skip deploy): " deploy_key
```

**Root cause:** (1) 默认 startBlock 为 `7650000`/`7800000`，而 `subgraph.yaml` 实际使用的是 `11550000`（RiskRegistry/ComplianceEngine/PolicyEngine/FidesCompliance/CompliantStableCoin）与 `11730000`（QuarantineVault）——一旦部署记录里没有 `.block` 字段，脚本会用旧默认值**覆盖**清单中的正确区块号，造成从 765 万区块开始的全量重扫。(2) `read -p` 是交互式读取：CI/非 TTY 环境下 `read` 读到 EOF 立即返回、`deploy_key` 为空 → 走「跳过部署」分支（不会挂起，但会**静默不部署**）；而在有人值守的终端里会挂起等待输入。(3) 脚本中 `node -e` 的 stderr 被 `2>/dev/null` 吞掉（`:158`、`:238`、`:400`），Node 侧失败会静默回退到 sed 分支。

**Impact:** 默认区块号会把子图重建到错误的起始区块（重复索引 + 长时间同步）；CI 中「同步脚本跑完即部署」实际不成立，且失败被静默。

**Fix:** 默认值改为与 `subgraph.yaml` 一致（11550000/11730000）或直接删掉默认值（读取不到就保留清单原值，即 `blockMap[name] || ds.source.startBlock`，现有代码本就支持该行为）；非交互环境禁止 `read -p`（改为只读环境变量并在此处失败退出）；去掉对 node 步骤的 `2>/dev/null` 静默。

**Confidence:** 高 —— 默认值与清单值的差异、`read -p` 的存在均可逐字核对。

---

### [P2-10] guard-sdk 的构建链断裂：`tsc` 被配置为不产出，发布包将缺少入口文件

**Location:** `apps/guard-sdk/package.json:5-12`、`apps/guard-sdk/tsconfig.json:10`、`:13`

**Code:**
```json
// apps/guard-sdk/package.json:5-12
  "main": "dist/index.js",
  "types": "dist/index.d.ts",
  "files": [
    "dist/"
  ],
  "scripts": {
    "build": "tsc",
    "test": "vitest --run --passWithNoTests",
```
```json
// apps/guard-sdk/tsconfig.json:10-13
    "noEmit": true,
    "resolveJsonModule": true
  },
  "include": ["src/**/*.ts"],
```

**Root cause:** `build` 脚本执行 `tsc`，而同一包的 `tsconfig.json` 设了 `"noEmit": true` → `tsc` 只做类型检查、**不产出任何文件**；包入口却指向 `dist/index.js`、`files` 只包含 `dist/` → `npm publish` 产出的包里没有 `main`/`types` 指向的文件。另 `include: ["src/**/*.ts"]` 不含 `src/index.js`（71 行的第二套实现，见 [P0-2]），因此它也不会被编译进产物。

**Impact:** 按 `prepublishOnly`（`package.json:15`）发布后，安装方 `import '@fidesorigin/guard-sdk'` 会因入口文件缺失而失败；本地 `pnpm build` 也不会产生 `dist/`，CI 里若以 `dist/` 是否存在判断构建结果会误判。

**Fix:** 为发布单独建 `tsconfig.build.json`（去掉 `noEmit`、设 `outDir: dist`、`declaration: true`），把 `build` 改为 `tsc -p tsconfig.build.json`；或者删除那个未纳入构建的 `src/index.js`（推荐，同时消除 [P0-2] 的第二套实现）。

**Confidence:** 高 —— `noEmit` 与 `main`/`files` 的冲突是配置层面的确定性事实。

---

### [P2-11] guard-sdk 存在两套互斥的入口 API，示例导入的还是未随包发布的源文件

**Location:** `apps/guard-sdk/examples/demo.js:1`、`:11`、`:17`；`apps/guard-sdk/src/index.ts:138`、`:168`、`:208`；`apps/guard-sdk/src/index.js:29`、`:54`

**Code:**
```js
// apps/guard-sdk/examples/demo.js:1
import { FidesGuard, GUARD_ADDRESSES } from '../src/index.js';
```
```js
// apps/guard-sdk/examples/demo.js:11-12
  const r1 = await guard.checkAddress(addr1);
  console.log('Unknown address:', r1.action === 0 ? 'ALLOW' : r1.action === 2 ? 'BLOCK' : 'WARN',
```
```ts
// apps/guard-sdk/src/index.ts:138
  async assessAddress(addr: string): Promise<RiskAssessment> {
```

**Root cause:** 同一个包导出两个同名类 `FidesGuard`：`src/index.ts` 提供 `assessAddress`/`checkTransaction(tx)`/`intercept(tx)`；`src/index.js` 提供 `checkAddress`/`checkTransaction(from,to,value)`/`intercept(from,to,value)`。示例 `demo.js` 导入的是 `../src/index.js`（源文件，非包入口），调用 `checkAddress`/`intercept(from,to,value)`；而包的 `main` 指向 `dist/index.js`（由 `src/index.ts` 编译而来），其 API 完全没有 `checkAddress`。示例因此**没有验证任何被发布出去的代码路径**。

**Impact:** 集成方按示例接入会调用不存在的 `checkAddress`；示例本身也不会暴露 [P0-1]（它走的是 `index.js` 那条错误 ABI）与 [P0-2]（选择器不匹配）——缺陷在示例路径上同样存在却不被示例暴露。

**Fix:** 删除 `src/index.js`（其 ABI 整体过时，见 [P0-2]），示例改为 `import { FidesGuard } from '../src/index.js'`（指向构建产物）或 `from '@fidesorigin/guard-sdk'` 并改用 `assessAddress`；同时让示例指向一个真实部署的 Guard 地址（目前 `GUARD_ADDRESSES.sepolia` 为 `null`，见 [P3-4]）。

**Confidence:** 高 —— 三个文件的导出与方法名逐字可对照。

---

### [P3-1] 其余 5 个 ABI 文件与合约存在漂移（缺失真实函数、残留已删除的事件）

**Location:** `apps/subgraph/abis/ComplianceEngine.json`、`abis/FidesCompliance.json`、`abis/CompliantStableCoin.json`、`abis/QuarantineVault.json`、`abis/PolicyEngine.json`

**Code:**
```json
// apps/subgraph/abis/FidesCompliance.json（仅子图侧存在、链上已不存在的事件）
      "name": "QuarantineVaultProposed",
      "type": "event"
```
```json
// apps/subgraph/abis/FidesCompliance.json（链上真实存在、子图 ABI 缺失的函数）
      "name": "executeWhitelistUpdate",
      "type": "function"
```

**Root cause:** 逐文件差集（ABI 文件 vs artifact）结果：

| ABI 文件 | 子图函数数 | 合约函数数 | 仅子图有 | 仅合约有 | 返回形态差异 | 事件差异 |
|---|---|---|---|---|---|---|
| RiskRegistry | 31 | 56 | 13 | 38 | 1 | 仅合约侧 13 个 |
| PolicyEngine | 75 | 75 | 0 | 0 | 0 | 0 |
| ComplianceEngine | 54 | 86 | 0 | 32 | 2（`checkHistory`、`quarantinedTxs`：tuple vs 平铺） | 仅合约侧 14 个 |
| FidesCompliance | 85 | 89 | 6 | 10 | 0 | 仅子图侧 2 个、仅合约侧 1 个 |
| CompliantStableCoin | 42 | 44 | 0 | 2 | 0 | 仅合约侧 2 个 |
| QuarantineVault | 57 | 64 | 0 | 7 | 0 | 仅合约侧 3 个 |

好消息：6 个文件的**事件签名**与合约逐一核对，类型序列全部匹配（仅 `indexed` 标注位置书写差异），因此 `subgraph.yaml` 中订阅的全部 29 个事件均能命中；`PolicyEngine.json` 与合约**完全一致**。漂移集中在合约调用面与失效事件残留。

**Impact:** 目前 mappings 只用到 `try_getRiskProfile`（RiskRegistry）与 `try_issuerPolicies`/`try_walletPolicies`（PolicyEngine），因此运行期影响局限于 [P1-1]；但残留的失效事件（`QuarantineVaultProposed`/`QuarantineVaultUpdated`）与缺失的真实函数会持续误导后续集成（有人按 ABI 文件去调用 `executeWhitelistUpdate` 会 revert，按 `getProfile` 写代码会发现函数不存在）。

**Fix:** 统一用 artifact 的 `abi` 数组重新导出 6 个 ABI 文件（去掉 bytecode/deployedBytecode），并在 CI 中加入「ABI 与 artifact 一致性」检查，防止再次漂移。

**Confidence:** 高 —— 差集由 JSON 解析逐函数/逐事件比对得出。

---

### [P3-2] `DEPLOY.md` 的实体映射表与实际订阅不一致

**Location:** `apps/subgraph/DEPLOY.md:26`、`:29`、`:32`、`:35`

**Code:**
```markdown
// apps/subgraph/DEPLOY.md:32
| `PolicyEvaluation` | PolicyEngine.PolicyEvaluated | ✅ 已持久化 |
```
```markdown
// apps/subgraph/DEPLOY.md:29
| `FidesRiskProfile` / `FidesComplianceCheck` / `FidesTransactionBlocked` / `FidesAuditLog` / `FidesRule` | FidesCompliance | ✅ 已映射 |
```

**Root cause:** 文档与代码/清单三处不一致：(1) `PolicyEvaluated` 事件在 **6 个 ABI 文件中都不存在**（全仓库仅出现在 `DEPLOY.md` 与 `subgraph.yaml:99` 的历史修复注释里），实际订阅并写入 `PolicyEvaluation` 实体的是 `TransferEvaluated`（`subgraph.yaml:100`、`policyEngine.ts:121`）；(2) 实体名 `FidesRiskProfile` 在 `schema.graphql` 中不存在，实际实体名是 `RiskProfile`；(3) `DailyStats.uniqueAddresses` 一行写的事件源是 `ComplianceEngine.ComplianceCheck`，实际事件是 `ComplianceCheckPerformed`，且 `FidesRule` 实体实际由 **PolicyEngine** 数据源写（见 [P2-6]）；(4) `DEPLOY.md:26` 的 QuarantineVault 地址与权威记录不一致（见 [P1-4]）。

**Impact:** 文档被当作「部署已验证」的凭据（`DEPLOY.md:8` 声称已部署并同步），但其中的实体/事件映射与真实索引口径不符，排障时会误导方向。

**Fix:** 以 `subgraph.yaml` 与 `schema.graphql` 为准重写该表：事件名改为 `TransferEvaluated`/`ComplianceCheckPerformed`；实体名改为 `RiskProfile`；`FidesRule` 的事件源改为 PolicyEngine.RuleCreated；地址改用 `DEPLOYED.md`。

**Confidence:** 高 —— 事件名与实体名的存在性均已在 6 个 ABI 与 schema 中检索确认。

---

### [P3-3] `package.json` 的 `clean` 脚本使用 POSIX 命令，Windows 环境下不可用

**Location:** `apps/subgraph/package.json:14`

**Code:**
```json
// apps/subgraph/package.json:14
    "clean": "rm -rf build generated",
```

**Root cause:** `rm -rf` 是 POSIX shell 命令，Windows 的 `cmd.exe`/PowerShell 无此命令（PowerShell 需 `Remove-Item -Recurse -Force`），且 npm 在 Windows 上默认用 `cmd.exe` 执行脚本 → 该脚本在 Windows 上直接报错。

**Impact:** 开发者在本机执行 `npm run clean` 失败（Windows 环境下手动清理 `build/`、`generated/`）。影响面小（CI 为 Linux 环境）。

**Fix:** 改用跨平台方案：`"clean": "rimraf build generated"`（加 `rimraf` devDependency）或 `"clean": "node -e \"fs.rmSync(...)\""`。

**Confidence:** 高 —— 命令的 POSIX 依赖是确定事实。

---

### [P3-4] guard-sdk 的硬编码地址是 RiskRegistry 而非 Guard 合约，且 Sepolia 地址为空

**Location:** `apps/guard-sdk/src/index.js:15-17`

**Code:**
```js
// apps/guard-sdk/src/index.js:15-17
export const GUARD_ADDRESSES = {
  hardhat: '0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512',
  sepolia: null, // To be filled after Sepolia deployment
};
```

**Root cause:** 该地址并非「某个 Guard 合约」：在仓库的本地部署记录 `apps/contracts/deployments/hardhat-latest.json:5-8` 中，`0xe7f1725E…` 是 **RiskRegistry 的 UUPS 代理地址**（`"RiskRegistry": { "address": "0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512", "type": "UUPS proxy" }`）。而 `PreTransactionGuard` 在本仓库**根本没有部署记录**（见 [P1-5]）。注释写的「Hardhat local / Sepolia testnet addresses (update after real deployment)」因此具有误导性——它看起来像一个合约地址，实际指向另一个子系统。

**Impact:** 以该地址调用 `assessAddress` → 该地址上没有此函数 → 调用 revert；示例 `demo.js:5` 正是用它连本地链，示例的「Test 1: Check unknown address」必然抛错（错误还会被 `main().catch(console.error)` 吞掉，示例仍打印「✅ SDK demo complete」）。

**Fix:** 把地址来源改为部署记录驱动（读 `DEPLOYED.md` 或部署 JSON），并在 `PreTransactionGuard` 未部署前删掉该常量与依赖它的示例；示例应对 `assessAddress` 的 revert 做显式处理，不要在失败后打印成功横幅。

**Confidence:** 高 —— 地址与 `hardhat-latest.json` 中的合约名是逐字对照。

---

### [P3-5] Forta agent 的两个环境变量被强制要求却从不使用；缺失任一个即启动失败

**Location:** `forta-agents/fidesorigin-monitor/src/agent.ts:13-26`

**Code:**
```ts
// forta-agents/fidesorigin-monitor/src/agent.ts:13-26
const COMPLIANCE_ENGINE = process.env.COMPLIANCE_ENGINE;
const COMPLIANT_STABLECOIN = process.env.COMPLIANT_STABLECOIN;
const RISK_REGISTRY = process.env.RISK_REGISTRY;

// 启动时校验必需环境变量
if (!COMPLIANCE_ENGINE) {
  throw new Error('[FORTA CONFIG] COMPLIANCE_ENGINE env var is required. Set it to the deployed ComplianceEngine contract address.');
}
if (!COMPLIANT_STABLECOIN) {
  throw new Error('[FORTA CONFIG] COMPLIANT_STABLECOIN env var is required. Set it to the deployed CompliantStableCoin contract address.');
}
if (!RISK_REGISTRY) {
  throw new Error('[FORTA CONFIG] RISK_REGISTRY env var is required. Set it to the deployed RiskRegistry contract address.');
}
```

**Root cause:** 五个 `filterLog` 调用（`:90`、`:115`、`:140`、`:168`、`:188`）全部只以 `COMPLIANCE_ENGINE` 作为地址过滤；`COMPLIANT_STABLECOIN` 与 `RISK_REGISTRY` **在整个文件中除了上面的校验之外没有任何使用**（grep 确认：各仅 1 处引用，即定义+校验）。这是「用注释里的旧事件列表（曾提到代币与风险档案事件）演化成只剩引擎事件，却保留了旧配置项」的历史残留。

**Impact:** 运维必须设置两个无意义的变量才能启动，否则 `throw` 直接让 agent 崩溃；反过来，若运维按变量名填入代币/档案地址，会误以为 agent 在监控这些合约，实际并未订阅。

**Fix:** 删除 `COMPLIANT_STABLECOIN`、`RISK_REGISTRY` 两个变量及其校验（保留 `COMPLIANCE_ENGINE`）；若确实要监控代币与档案，则补上对应的 `filterLog` 与事件 ABI。

**Confidence:** 高 —— 「变量无使用处」可由全文件引用计数直接判定。

---

### [P3-6] Forta agent 的事件过滤地址与实际 emit 方不一致的风险；告警语义与包元数据不完整

**Location:** `forta-agents/fidesorigin-monitor/src/agent.ts:42-44`、`:168-171`、`:147-154`、`:188-205`；`forta-agents/fidesorigin-monitor/package.json:1-11`

**Code:**
```ts
// forta-agents/fidesorigin-monitor/src/agent.ts:42-44
  'event ContractPaused(address indexed account, uint256 timestamp)',
  'event QuarantineReleased(bytes32 indexed quarantineId, address indexed operator, uint256 timestamp)',
];
```
```ts
// forta-agents/fidesorigin-monitor/src/agent.ts:147-154
      if (!isCompliant || riskScoreNum >= 80) {
        findings.push(
          Finding.fromObject({
            name: 'FidesOrigin 高风险地址合规检查',
            description: `地址 ${addr} 合规检查不通过 (riskScore=${riskScoreNum}, isCompliant=${isCompliant}, checkType=${checkTypeStr})`,
            alertId: 'FIDES-FLAG-001',
            severity: riskScoreNum >= 95 ? FindingSeverity.High : FindingSeverity.Medium,
            type: FindingType.Info,
```

**Root cause:** (1) `ContractPaused` 与 `QuarantineReleased` 在合约侧由 **Diamond 的 facet** 发出（`apps/contracts/contracts/facets/AdminFacet.sol:52`、`:25-29`），而 agent 用 `COMPLIANCE_ENGINE` 过滤 —— `DEPLOYED.md:57` 记载的 ComplianceEngine 地址是 Diamond 代理（`0xdF36A8b1…`，6 facets），代理地址与 emit 地址一致（Diamond 事件由代理地址发出），但只要该环境变量被填成标准版 `ComplianceEngine` 地址或别的地址，事件就永远匹配不上。(2) `riskScore` 是 `indexed uint256`，`Number(riskScore)` 对超大值会失真（IEEE-754 双精度），而 `riskScore >= 80` 的阈值判断建立在该失真值上。(3) 语义错配：`FindingType.Info` 却配 `FindingSeverity.High`（`:153-154`）；`QuarantineReleased` 分支用 `severity: FindingSeverity.Info` 且没有 `addresses` 字段（`:189-205`），而该类告警本就应给出相关地址。(4) 包元数据缺 `displayName`/`longDescription`/`repository`/`licenseUrl`（官方 TS starter 的 `dist/starter-project/ts/package.json` 均有这些字段）；且 `forta-agents/fidesorigin-monitor` **不在 pnpm workspace 内**（`pnpm-workspace.yaml` 仅含 `apps/*`、`packages/*`）、无 lockfile、`.github/workflows/` 无 forta 相关 job → 该 agent 从未被安装、构建、测试或发布。

**Impact:** 告警链路的实际有效性存疑：环境变量接线错误时事件静默不触发；告警类型与严重度不匹配会让 Forta 的去重/分级策略失准；包从未进入任何流水线，代码质量无任何验证。

**Fix:** 明确 `COMPLIANCE_ENGINE` 必须指向 Diamond 代理地址（与 `DEPLOYED.md:57` 一致），或按 facet 拆分订阅；用 `BigInt` 比较风险分（`riskScore >= BigInt.fromI32(80)`）；修正 `type` 与 `severity` 的配对并为 `QuarantineReleased` 补 `addresses`；把 `forta-agents` 纳入 workspace（或至少加一个 CI job + lockfile），并补齐发布元数据。

**Confidence:** 中 —— 事件 ABI 签名与合约一致（artifact 核对：`ContractPaused(address,uint256)`、`QuarantineReleased(bytes32,address,uint256)`）、`type`/`severity` 配对与包元数据缺失为硬证据；「环境变量接线错误」的具体情形取决于部署配置，未实机验证。

---

### [P3-7] 子图部署脚本引用的部署记录在仓库中不存在，且两个脚本的路径口径不一致

**Location:** `apps/subgraph/auto-sync.sh:46`、`:64-67`；`apps/subgraph/deploy-sepolia.sh:20`、`:22-25`

**Code:**
```bash
# apps/subgraph/auto-sync.sh:46
DEPLOYMENT_FILE="../contracts/deployments/sepolia-latest.json"
```
```bash
# apps/subgraph/deploy-sepolia.sh:20-25
DEPLOYMENT_FILE="../deployments/sepolia-latest.json"
if [ ! -f "$DEPLOYMENT_FILE" ]; then
    echo "❌ Deployment record not found: $DEPLOYMENT_FILE"
    echo "   Please deploy contracts first."
    exit 1
fi
```

**Root cause:** 两个脚本都从 `apps/subgraph` 目录解析相对路径，但指向不同位置：`auto-sync.sh` 的 `../contracts/deployments/…` → `apps/contracts/deployments/sepolia-latest.json`（语义正确）；`deploy-sepolia.sh` 的 `../deployments/…` → `apps/deployments/sepolia-latest.json`（该目录**不存在**）。而 `apps/contracts/deployments/sepolia-latest.json` 本身在仓库中**也不存在**（该目录只有 `r3-upgrade-proposals.json`、`r3-redeploy.json`、`hardhat-*.json`、`hardhat-latest.json`、`.gitkeep`；且 `.gitignore` 忽略 `apps/contracts/deployments/*`）。

**Impact:** 两个脚本都以「部署记录不存在」告终：`auto-sync.sh` 在 `load_deployment()` 里 `exit 1`；`deploy-sepolia.sh` 在检查处 `exit 1`。也就是说**没有部署记录文件，两个脚本都无法独立跑通**（只能依赖运维手工准备一份该文件）。路径口径不一致还让「哪一份是对的」需要额外判断。

**Fix:** 统一两个脚本的路径为 `../contracts/deployments/sepolia-latest.json`；并明确部署记录的产出方式（由 `apps/contracts/scripts/deploy-full.js` 生成，见 `DEPLOYED.md`），在文档中写清「脚本依赖的输入文件不在版本库内，需先执行部署脚本生成」。

**Confidence:** 高 —— 目录/文件存在性已用文件枚举确认。

---

### 已排除的候选（经查证为合法用法，不作为发现）

为避免后续重复排查，记录如下：

| 候选 | 结论 | 依据 |
|---|---|---|
| `import { ethers } from 'ethers'`（`guard-sdk/src/index.js:1`、`mempool-watcher/src/detector.ts:2`） | ethers v6 合法命名导出，非缺陷 | `ethers@6.13.0/lib.esm/index.js` 含 `export { ethers };` |
| `provider.on('pending', …)`（`watcher.ts:193`） | ethers v6 支持 `'pending'` 事件，非缺陷 | `provider-socket.js` 的 `SocketPendingSubscriber` 订阅 `newPendingTransactions` 并 `provider.emit("pending", message)`；`abstract-provider.js` 的事件 tag 白名单含 `"pending"` |
| `eslint src --ext .ts`（`apps/subgraph/package.json:15`） | ESLint 9 flat config 下 `--ext` 仍被支持，不报错 | `node_modules/eslint/lib/options.js` 中 `extFlag` 仍存在 |
| Forta `Finding.fromObject` 未传 `protocol` | SDK 默认 `protocol = 'ethereum'`，非缺陷 | `forta-agent@0.1.48/dist/sdk/finding.js` |
| `policyEngine.ts` 的 `chainPolicy.getMaxTxAmount()` | codegen 对**带名字**的多返回值确实生成 `get<Name>()` 方法，写法正确 | `abis/PolicyEngine.json` 的 outputs 带 name；graph-cli codegen 生成器源码 |
| `subgraph.yaml` 订阅的 29 个事件签名 | 与合约 artifact 逐一核对，类型序列全部匹配 | `apps/contracts/artifacts/**.json` 的 event 列表 |
| 私钥硬编码泄漏 | `apps/mempool-watcher`、`forta-agents` 内无 64 位十六进制私钥字面量 | 全目录检索 |

---

## 四、覆盖确认

**在范围内的文件：49 个，15,602 行，全部逐行读完**（`read` 工具全文读取，非检索摘要）。逐文件行数与读取状态如下。

### apps/guard-sdk/（7 个在范围文件 / 462 行）

| 文件 | 行数 | 是否逐行读完 |
|---|---|---|
| `package.json` | 47 | 是 |
| `tsconfig.json` | 16 | 是 |
| `turbo.json` | 9 | 是 |
| `eslint.config.mjs` | 19 | 是 |
| `src/index.ts` | 271 | 是 |
| `src/index.js` | 71 | 是 |
| `examples/demo.js` | 29 | 是 |

### apps/mempool-watcher/（12 个在范围文件 / 731 行）

| 文件 | 行数 | 是否逐行读完 |
|---|---|---|
| `package.json` | 37 | 是 |
| `tsconfig.json` | 19 | 是 |
| `turbo.json` | 9 | 是 |
| `vitest.config.mjs` | 7 | 是 |
| `eslint.config.mjs` | 15 | 是 |
| `src/index.ts` | 69 | 是 |
| `src/watcher.ts` | 154 | 是 |
| `src/detector.ts` | 170 | 是 |
| `src/riskTier.ts` | 10 | 是 |
| `src/pusher.ts` | 144 | 是 |
| `src/watcher.test.ts` | 74 | 是 |
| `src/riskTier.test.ts` | 23 | 是 |

### apps/subgraph/（27 个在范围文件 / 14,136 行）

| 文件 | 行数 | 是否逐行读完 |
|---|---|---|
| `package.json` | 49 | 是 |
| `tsconfig.json` | 17 | 是 |
| `eslint.config.mjs` | 19 | 是 |
| `assemblyscript.d.ts` | 13 | 是 |
| `schema.graphql` | 362 | 是 |
| `subgraph.yaml` | 209 | 是 |
| `networks.json` | 48 | 是 |
| `DEPLOY.md` | 77 | 是 |
| `deploy-sepolia.sh` | 83 | 是 |
| `auto-sync.sh` | 468 | 是 |
| `src/mappings/riskRegistry.ts` | 232 | 是 |
| `src/mappings/complianceEngine.ts` | 336 | 是 |
| `src/mappings/policyEngine.ts` | 190 | 是 |
| `src/mappings/fidesCompliance.ts` | 156 | 是 |
| `src/mappings/quarantineVault.ts` | 78 | 是 |
| `src/mappings/compliantStableCoin.ts` | 94 | 是 |
| `src/mappings/shared/riskTier.ts` | 15 | 是 |
| `src/mappings/shared/bytes32.ts` | 26 | 是 |
| `abis/RiskRegistry.json` | 906 | 是（完整 `abi` 数组解析 + 与 artifact 逐函数/逐事件比对） |
| `abis/PolicyEngine.json` | 2,599 | 是（同上） |
| `abis/ComplianceEngine.json` | 1,918 | 是（同上） |
| `abis/FidesCompliance.json` | 2,503 | 是（同上） |
| `abis/CompliantStableCoin.json` | 1,271 | 是（同上） |
| `abis/QuarantineVault.json` | 1,643 | 是（同上） |
| `tests/riskRegistry.test.ts` | 287 | 是 |
| `tests/fidesOrigin.test.ts` | 255 | 是 |
| `tests/complianceEngine.test.ts` | 282 | 是 |

### forta-agents/（3 个在范围文件 / 273 行）

| 文件 | 行数 | 是否逐行读完 |
|---|---|---|
| `fidesorigin-monitor/package.json` | 21 | 是 |
| `fidesorigin-monitor/tsconfig.json` | 20 | 是 |
| `fidesorigin-monitor/src/agent.ts` | 232 | 是 |

### 按约束跳过 / 非源码（不计入上述 49 个）

| 文件 | 行数 | 跳过理由 |
|---|---|---|
| `apps/guard-sdk/package-lock.json` | 2,776 | 锁文件，按约束跳过 |
| `apps/mempool-watcher/package-lock.json` | 3,261 | 锁文件，按约束跳过 |
| `apps/subgraph/package-lock.json` | 6,948 | 锁文件，按约束跳过 |
| `apps/guard-sdk/.turbo/turbo-lint.log` | 2 | 构建产物日志 |
| `apps/mempool-watcher/.turbo/turbo-lint.log` | 2 | 构建产物日志 |
| `apps/subgraph/.turbo/turbo-lint.log` | 2 | 构建产物日志 |
| 各目录 `node_modules/**` | — | 依赖目录，按约束跳过 |

### 不存在的目录

本单元的四个目标目录 **全部存在** 且均有真实源码：

| 目录 | 是否存在 | 备注 |
|---|---|---|
| `apps/guard-sdk/` | 存在 | 7 个在范围文件 |
| `apps/mempool-watcher/` | 存在 | 12 个在范围文件 |
| `apps/subgraph/` | 存在 | 27 个在范围文件 |
| `forta-agents/` | 存在 | 3 个在范围文件（仅 `fidesorigin-monitor/` 一个子包） |

需要单独说明的是 `apps/subgraph/generated/`（codegen 产物目录）**不存在**——被 `.gitignore` 忽略，故本次无法直接查看 codegen 生成的访问器形态；相关结论（[P1-2]）改以锁定版本 graph-cli 生成器源码为依据，并在该条中给出了验证方法。

### 未读完的文件

**无。** 范围内 49 个文件全部逐行读完；跳过的 3 个锁文件与 3 个 turbo 构建日志按约束排除（已在 §四「按约束跳过」中逐一列出行数与理由）。本次审查未修改任何文件（唯一写入为本报告），未运行任何测试、构建、lint、迁移或 codegen。
---

## 附：主会话独立核实与补充发现（2026-12-07 追加）

本节由主会话在子代理报告落盘后**独立复核**得出，不采信子代理自述。其中 ABI 相关结论已用**真实 ethers 解码探针**实测，非静态推演。

### A.1 子代理 3 条 P0 的复核结论：全部成立

#### [P0-1 成立] `guard-sdk` 输出 tuple 与链上 `RiskAssessment` 字段数不符 —— 已实测必然抛错

- **链上真值** `apps/contracts/contracts/interfaces/IPreTransactionGuard.sol:7-18`：
```solidity
struct RiskAssessment {
    Action action;        // enum -> uint8
    uint256 riskScore;
    uint256 confidence;
    string reason;
    uint256 assessmentTime;
    bool sanctioned;
}
```
共 **6 个字段**。`apps/guard-sdk/src/index.ts:60-78`（`assessAddress`）与 `:95-110`（`assessTransaction`）声明的是 **8 个字段**，多出 `category` / `tags` / `merkleRoot` 三个链上根本不存在的字段，且字段顺序错位（`category` 落在链上 `confidence` 的字位）。
- **实测**（`ethers@6.16.0`，把 `PreTransactionGuard.assessAddress` 对受制裁地址的真实返回值 `RiskAssessment(BLOCK, 100, 100, "Sanctioned", ts, true)` 编码后，用 SDK 的 8 字段输出规格解码）：
```
THREW: insufficient data length (buffer=0x...0a53616e6374696f6e6564..., offset=320, length=64,
       code=BUFFER_OVERRUN, version=6.16.0)
```
- **Impact**: `assessAddress()` / `checkTransaction()` / `intercept()` **100% 抛异常**，SDK 完全不可用。`apps/guard-sdk/src/index.ts:211-213` 的 `intercept()` 只在 `assessment.action === Action.BLOCK` 时抛 `FidesGuardError`；解码异常是**另一种**错误，调用方若 `catch` 全部异常并放行，即成 fail-open。

#### [P0-2 成立] `src/index.js` 第二套 ABI 的 `assessTransaction` 选择器不匹配 —— 已实测

- `apps/guard-sdk/src/index.js:6` 声明 `assessTransaction(tuple(address from, address to, uint256 value) intent)`，而链上 `IPreTransactionGuard.sol:20-27` 的 `TransactionIntent` 有 **6 个字段**（多 `token` / `data` / `chainId`）。
- **实测选择器**：
```
src/index.ts (6 字段 intent): 0xaedda22e   <- 与链上一致
src/index.js (3 字段 intent): 0x0ed130b3   <- 与链上不一致
SELECTORS MATCH: false
```
- `index.js` 的 `assessTransaction` 调用会命中无匹配函数 → 合约无 fallback → **revert**。`apps/guard-sdk/src/index.js:5` 的 `assessAddress` 选择器（`0x1efb8d04`）与链上一致，但其输出声明为扁平 4 值 `(uint8, uint256, uint256, string)`，与链上的单 struct tuple 编码不符，实测同样抛错：
```
THREW: data out-of-bounds (buffer=0x..., length=188, offset=429496729632, code=BUFFER_OVERRUN)
```
- 结论：**两套 ABI 全部错误**，但错法不同——`index.ts` 输入对、输出错；`index.js` 输入输出全错。

#### [P0-3 成立] mempool-watcher 用启发式分数回写 `RiskRegistry` —— 完整攻击链已闭合

- **Location**: `apps/mempool-watcher/src/pusher.ts:82-88`、`:134-138`；`apps/contracts/contracts/RiskRegistry.sol:362-369`、`:380-387`；`apps/contracts/contracts/layer1/PreTransactionGuard.sol:28-38`
- **Code**:
```ts
// pusher.ts:82-88
const tx = await this.riskRegistryContract.updateRiskProfile(
  address,
  riskScore,              // 启发式分数
  scoreToTier(riskScore),
  [],      // tags —— 恒空
  false    // sanctioned —— 恒 false
);
```
```ts
// pusher.ts:134-138 —— 每一笔命中交易的**发送方**都走这条分支
if (tx.from) {
  void pusher.pushHighRisk(tx.from, result.riskScore, result.reason, false)
```
```ts
// riskTier.ts:2-9 —— 分数到等级映射
if (score >= 95) return 4;  if (score >= 80) return 3;
if (score >= 50) return 2;  if (score >= 30) return 1;  return 0;
```
- **完整攻击链（已逐环节核对）**：
  1. 地址 X 在链上受制裁：`profile.sanctioned = true`、`riskScore = 100`、带 OFAC 标签。`PreTransactionGuard.assessAddress(X)` → `BLOCK`。
  2. X **发送任意一笔**能触发本地启发式的交易，启发式给出 50–79 分。`pusher.ts:124` 门槛 `highConfidenceThreshold` 默认 80，但 `pushBatch`（`:99-107`）与直接调用不受此限；且分数 >= 80 时 `allowSanction=false` 同样进入 `:74` 的 else 分支。
  3. `startPusher:134-138` → `pushHighRisk(X, score, reason, false)`。
  4. `pusher.ts:82-88` → `updateRiskProfile(X, score, tier, [], false)`。
  5. 链上 `RiskRegistry.sol:363` `delete profile.tags` **清空 OFAC 标签**；`:356` `profile.sanctioned = false`；`:385-387` `_removeSanctioned(X)` **把 X 移出 `sanctionedAddresses[]` 并 `totalSanctioned--`**；`:354` `riskScore` 从 100 降到启发式分数。
  6. 下一次 `assessAddress(X)`：`sanctionedCache[X]` 为 false（`allowSanction=false` 从未写缓存，`:70` 也只写 `true`），`getProfile` 返回 `sanctioned=false` + `score=70` → `:34` 的 `sanctioned || score >= 80` 不成立 → `:35` `score >= 50` → **`Action.WARN`**。
  7. **`BLOCK` 降级为 `WARN`**：`index.ts:211-213` 的 `intercept()` 只对 `BLOCK` 抛错，`WARN` 仅 `console.warn` 后放行（`:215-219`）。
- **Impact**: 单笔交易即可永久解除一个已制裁地址的链上制裁状态、抹除其 OFAC 标签，并把 Guard 判定从 BLOCK 降为 WARN。`allowSanction` 门控只控制「是否写 Guard 自己的 `sanctionedCache`」，对 `RiskRegistry` 的擦除路径**完全没有约束**。
- **Fix**: 写入前读取链上现有档案，**只升不降**：保留现有 `tags`、永不传 `sanctioned=false`、分数取 `max(现值, 新值)`。是否应让启发式服务直接写 `RiskRegistry` 属产品决策（见 SUMMARY 待决策项）。
- **Confidence**: High

### A.2 新增发现（子代理报告未覆盖）

#### [P0-4] `@fidesorigin/guard-sdk` 无法构建，发布物永远不存在

- **Location**: `apps/guard-sdk/tsconfig.json:10`、`:13`；`apps/guard-sdk/package.json:5-9`
- **Code**:
```json
// tsconfig.json:10,13
"noEmit": true,
"include": ["src/**/*.ts"],
```
```json
// package.json:5-9
"main": "dist/index.js",
"types": "dist/index.d.ts",
"files": ["dist/"],
```
- **Root cause**: `npm run build` 就是 `tsc`（`package.json:11`），而 `noEmit: true` 使其**不产出任何文件**；`main` / `types` / `files` 却全部指向 `dist/`。
- **Impact**: `import '@fidesorigin/guard-sdk'` 永远无法解析；`npm publish` 只会发出一个没有入口的空包。**该包从未可用过**。
- **Fix**: 移除 `noEmit`、补 `outDir: "dist"`、`declaration: true`，或改用 `tsup` 等打包器。
- **Confidence**: High

#### [P0-5] `src/index.js` 是死代码，却被子目录示例直接引用

- **Location**: `apps/guard-sdk/src/index.js`（整文件）、`apps/guard-sdk/examples/demo.js:1`
- **Code**:
```js
// examples/demo.js:1
import { FidesGuard, GUARD_ADDRESSES } from '../src/index.js';
```
- **Root cause**: `tsconfig.json:35` 的 `include` 只匹配 `src/**/*.ts`，`src/index.js` 不参与构建；但 `examples/demo.js` 恰恰 import 它。
- **Impact**: 仓库里同时存在两套互相矛盾且都错误的 ABI（见 P0-1 / P0-2）。示例跑的是选择器错误的那一套，任何照抄示例的接入方都会拿到 revert。`GUARD_ADDRESSES.sepolia` 为 `null`（`index.js:17`）。
- **Fix**: 删除 `src/index.js`，示例改用 `src/index.ts` 的导出；两套 ABI 合并为唯一一份、以链上 `IPreTransactionGuard` 为准。
- **Confidence**: High

### A.3 复核过程中对子代理结论的修正

- **「`RiskRegistry` 升级会清空全部风险档案」需降级表述**。主会话核实：`_authorizeUpgrade`（`RiskRegistry.sol:563-577`）确实只有 `code.length` / `proposalId != 0` / 时间锁三项检查，`storageLayoutVersion`（`:82`）只在 `initialize`（`:202`）写一次、从未被读，`StorageLayoutMismatch`（`:148`）全仓从未使用 —— **链上闸门缺失属实**。但仓库内**没有**任何脚本会跨越 V1→V2：`scripts/upgrade-v2-fix.js` 第 1 行即 `throw` 自我禁用且方向为 V2→V2；`scripts/upgrade-riskregistry-p0-2.js:32` 部署的是 `RiskRegistry`（V1）自身。`test/upgrade-path.test.js:54-66` 断言的「V1 → V2 升级必须被存储布局校验拒绝」只验证了 **OZ 插件的链下 `upgrades.validateUpgrade`**，该检查仅在走 `upgrades.upgradeProxy()` 时生效，对直接 `proxy.upgradeToAndCall()` **完全无效**。
  → 正确定性：**这是「链上缺失防御纵深」的 P1 硬化缺口**（声明了 `StorageLayoutMismatch` 却从未接线，证明原设计意图就是要有链上闸门），而非「仓库内可复现的数据清零」。修复方向是把已有的 `storageLayoutVersion` / `StorageLayoutMismatch` 真正接进 `_authorizeUpgrade`，并补一条**链上**回归测试。
### A.4 子代理 5 条 P1 的逐条复核：2 条成立、1 条成立且更严重、1 条误报、1 条需重新定性

复核方式：源码原文比对 + `.verify/scratch/probe_subgraph_abi.mjs`（对比 `apps/subgraph/abis/RiskRegistry.json` 与编译产物 `apps/contracts/artifacts/contracts/RiskRegistry.sol/RiskRegistry.json` 的函数/事件签名集合）。

#### [P1-1 成立，数字完全吻合] subgraph `abis/RiskRegistry.json` 是旧世代 ABI

实测输出：
```
subgraph ABI: 31 functions, 9 events
on-chain    : 56 functions, 21 events

FUNCTIONS declared by subgraph ABI but NOT on chain (13):
  OPERATOR_ROLE()            addTag(address,bytes32)
  batchUpdateRiskProfiles(address[],uint8[],uint8[],bool[])     <-- 只有 4 个参数
  contractRegistry(address)  emergencySanction(address[],string)
  entityAddresses(bytes32,uint256)  getContractRisk(address)
  getEntityAddresses(bytes32)  hasTag(address,bytes32)
  registerContract(address,bytes32,bool,uint8)  removeSanction(address)
  removeTag(address,bytes32)  sanctionedAddresses(address)

FUNCTIONS on chain but MISSING from subgraph ABI (38):
  ...含 batchUpdateRiskProfiles(address[],uint8[],uint8[],bool[],bytes32[][])  <-- 真实签名 5 个参数
  ...含 getProfile(address) / getProfileLight(address) / riskProfiles(address)
  ...含 updateRiskProfileWithConfidence(address,uint8,uint8,bytes32[],bool,uint8)
  ...含 removeRiskProfile(address) / proposeUpgrade(address) / upgradeToAndCall(address,bytes)
  ...含 storageLayoutVersion() / chainId() / totalProfiles() / totalSanctioned() / ...

EVENTS on chain but MISSING from subgraph ABI (12):
  BatchUpdateCompleted(uint256,uint256)      BatchUpdateSkipped(uint256,address,string)
  ContractPaused / ContractUnpaused / Initialized(uint64)
  RoleGrantedDetailed / RoleRevokedDetailed
  StorageLayoutUpgraded(uint256,uint256)
  UpgradeExecuted(bytes32,address)  UpgradeProposed(bytes32,address,uint256)  Upgraded(address)
  ZeroAddressRejected(string,uint256)
```
- **额外发现（子代理未提）**：幽灵条目 `batchUpdateRiskProfiles(address[],uint8[],uint8[],bool[])` 是 `[H-02]` 之前的 4 参数世代；真实签名多一个 `bytes32[][] tags`。幽灵条目 `sanctionedAddresses(address)` 与链上自动生成的数组索引 getter `sanctionedAddresses(uint256)` 签名不同 —— 用错 ABI 调用会把「按地址取值」当成「按索引取值」，**静默返回错误地址**。
- **可观测性缺口**：缺失 `UpgradeProposed` / `UpgradeExecuted` / `Upgraded` / `StorageLayoutUpgraded` 意味着 **subgraph 完全无法感知 RiskRegistry 被升级**；缺失 `BatchUpdateSkipped` 意味着被合约跳过的地址在子图侧不可见。
- **Confidence**: High（实测）

#### [P1-2 误报] `riskRegistry.ts` 的 `.value.tags` 是正确的

- 子代理称「`riskRegistry.ts` 用 `.value.tags` 而 codegen 生成 `getTags()`」。**主会话核实后判定为误报。**
- 实际代码 `apps/subgraph/src/mappings/riskRegistry.ts:83-92`：
```ts
const registry = RiskRegistry.bind(event.address);
const profileResult = registry.try_getRiskProfile(accountAddr);
if (!profileResult.reverted) {
  profile.tags = decodeTagList(profileResult.value.tags);
} else {
  log.warning('[handleRiskProfileUpdated] getRiskProfile reverted for {} — keeping existing tags', [account]);
}
```
- 调用的是 `getRiskProfile(address)`，其链上签名（`RiskRegistry.sol:697`）返回 **多值元组** `(uint8 riskScore, RiskTier tier, bytes32[] tags, uint256 lastUpdated, bool sanctioned)`。graph-codegen 对多返回值生成的正是 `.value.<成员名>` 访问器，因此 `.value.tags` **正确**。`getTags()` 是另一个独立函数，与本调用点无关。
- 该映射还带有 `[FIX]` 注释（「以链上状态为准全量替换 tags」）与 `reverted` 兜底，是本单元中质量较高的代码。
- **Confidence**: High（误报）

#### [P1-3 成立，且比报告更严重] `deploy-sepolia.sh` 的 sed 匹配 0 行，且根本不更新 QuarantineVault

- `apps/subgraph/deploy-sepolia.sh:43-45`：
```sh
sed -i "s/address: \".*RiskRegistry.*\"/address: \"$RISK_REGISTRY\"/g" subgraph.yaml
sed -i "s/address: \".*PolicyEngine.*\"/address: \"$POLICY_ENGINE\"/g" subgraph.yaml
sed -i "s/address: \".*ComplianceEngine.*\"/address: \"$COMPLIANCE_ENGINE\"/g" subgraph.yaml
```
- 而 `apps/subgraph/subgraph.yaml:184-187` 的实际结构是**地址独占一行**、不含合约名：
```yaml
    source:
      abi: QuarantineVault
      address: "0xa5Db586Fd93F49582405803eaB99C147267EfCbE"
      startBlock: 11730000
```
- 模式 `address: ".*RiskRegistry.*"` 要求地址行本身含字面量 `RiskRegistry`，而该行只有十六进制地址 → **匹配 0 行，三条 sed 全部空转**。随后 `:47` 仍打印 `✅ subgraph.yaml updated`。**部署后 subgraph 继续索引旧地址，且脚本报告成功。**
- **额外发现**：`deploy-sepolia.sh:10` 计算了 `QUARANTINE_VAULT`、`:10` 打印了它，但**全脚本没有任何一条针对 QuarantineVault 的 sed** → QuarantineVault dataSource 永远无法被更新到真实部署地址。`auto-sync.sh:9-27` 的 `update_with_sed` 兜底同样只覆盖 RiskRegistry / ComplianceEngine / PolicyEngine / FidesCompliance / CompliantStableCoin，**没有 QuarantineVault**。
- **Confidence**: High

#### [P1-4 成立，且比报告更严重] QuarantineVault 回退默认值指向**已废弃**地址

| 位置 | 地址 | 性质 |
|---|---|---|
| `packages/config/deployments.json:13` `current.QuarantineVault` | `0xa5Db586Fd93F49582405803eaB99C147267EfCbE` | 权威现行地址 |
| `apps/subgraph/subgraph.yaml:193` | `0xa5Db586Fd93F49582405803eaB99C147267EfCbE` | 与权威一致 ✓ |
| `apps/subgraph/DEPLOY.md:26` | `0xa5Db586Fd93F49582405803eaB99C147267EfCbE` | 与权威一致 ✓ |
| `apps/subgraph/deploy-sepolia.sh:34` 回退默认 | `0x497176b21CC2EDd90a8725a3023742358311a382` | **= `deployments.json:64` `deprecated.QuarantineVault_v2`** |

- `deployments.json:52` 的 `deprecated` 段注释写明「历史各代地址，仅供溯源，**禁止新代码引用**」。`deploy-sepolia.sh` 在 `jq` 取不到值时回退到的正是这个被明令禁止的废弃地址 —— 一旦 `$DEPLOYMENT_FILE` 缺失，脚本会**静默把废弃地址当作现行地址**使用。
- **Confidence**: High

#### [P1-5 需重新定性] `GUARD_ADDRESS` 代码本身无误，但真问题大得多 —— 见新增 P0-E

- 子代理称「mempool-watcher 的 `GUARD_ADDRESS` 在权威部署表里无对应合约」。**代码侧不成立**：`apps/mempool-watcher/src/index.ts:20` 是 `requiredEnvironment('GUARD_ADDRESS')`，`:22-23` 还有 `isAddress` 校验，没有任何硬编码错地址。
- 但顺着这条线核实，发现了一个**远更严重的 P0**，见下。

### A.5 新增 [P0-E] 预交易守卫（PreTransactionGuard）在任何环境中都未部署，且链上集成 fail-open

- **Location**: `packages/config/deployments.json:7-17`、`:44-48`、`:49-77`；`apps/contracts/scripts/deploy-full.js`；`apps/contracts/contracts/FidesCompliance.sol:80-81`、`:387`、`:474`、`:569`；`apps/guard-sdk/src/index.js:15-18`
- **Code**:
```json
// packages/config/deployments.json:7-17 —— current 段共 9 个合约，无 PreTransactionGuard
"current": {
  "RiskRegistry": "0x953f...E896",  "PolicyEngine": "0xCA12...DDeA",
  "ComplianceEngine": "0xdF36...4F0E", "FidesCompliance": "0x2625...79D5",
  "QuarantineVault": "0xa5Db...fCbE", "MerkleRiskRegistry": "0x31A0...c33B",
  "FidesOriginTimelock": "0x02c7...1DFA", "TestUSD": "0x34c7...D374",
  "CompliantStableCoin": "0x2245...95E9"
},
// :44-48 —— notDeployed 只列了两个，也没有 PreTransactionGuard
"notDeployed": { "CompliantSmartWallet": null, "RiskOracle": null },
```
```solidity
// FidesCompliance.sol:80-81
IPreTransactionGuard public guard;
bool public guardEnabled;

// FidesCompliance.sol:387 / :474 / :569 —— 三处调用点全部这样守卫
if (guardEnabled && address(guard) != address(0)) {
    IPreTransactionGuard.RiskAssessment memory result = guard.assessTransaction(...);
```
```js
// apps/guard-sdk/src/index.js:15-18
export const GUARD_ADDRESSES = {
  hardhat: '0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512',
  sepolia: null, // To be filled after Sepolia deployment
};
```
- **Root cause**: `PreTransactionGuard` 只在 `apps/contracts/scripts/deploy-layers.js:28-32` 中被部署，而权威 v3.1.0 部署脚本 `deploy-full.js` **完全不部署它**（对 `apps/contracts/scripts/` 全目录 grep `PreTransactionGuard` 命中 `deploy-layers.js` / `deploy-fides-v2.1.js` / `upgrade-fides-guard.js` / `deploy-guarded-engine.js`，**没有 `deploy-full.js`**）。因此它从未进入 `packages/config/deployments.json` —— 该文件 `:2` 的 `$comment` 明令「所有前端/后端/subgraph/脚本必须从此文件读取，禁止硬编码」。
- **Impact**:
  1. **产品核心能力在生产环境不存在**。「零 Gas 预交易风险评估 / 预执行阻断」是本项目的招牌能力，但 Sepolia 上没有 Guard 实例；`guard-sdk` 的 `sepolia` 地址为 `null`，唯一地址是 hardhat 本地的。
  2. **链上集成 fail-open**：`FidesCompliance.sol` 的三处 Guard 调用点（`:387` 零 Gas 快速路径、`:474`、`:569` 主执行路径）全部以 `guardEnabled && address(guard) != address(0)` 为前提。Guard 未设置时**预检被静默跳过**，交易照常放行 —— 不报错、不告警、不 revert。
  3. **与 P0-D 叠加**：`guard-sdk` 因 `noEmit: true` 无法构建、两套 ABI 均与链上不符。即便补上部署，SDK 侧仍然 100% 抛异常。**整条「预交易守卫」链路端到端不可用。**
- **Fix**: （a）在 `deploy-full.js` 中部署 `PreTransactionGuard` 并登记进 `packages/config/deployments.json` 的 `current`；（b）`FidesCompliance` 增加显式的「Guard 未配置」状态查询与告警事件，避免静默 fail-open；（c）`deploy-sepolia.sh` 的 QuarantineVault 回退值改为从 `deployments.json` 读取或直接报错退出，而非回退到废弃地址。
- **Confidence**: High

- 本节追加内容由主会话写入；未修改任何源码，未运行测试。探针脚本：`.verify/scratch/probe_guard_abi.mjs`、`.verify/scratch/probe_subgraph_abi.mjs`。
- 报告编码 UTF-8（无 BOM），换行 LF。
