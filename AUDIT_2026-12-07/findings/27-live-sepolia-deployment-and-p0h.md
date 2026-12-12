# 单元 27 —— 线上 Sepolia 部署实况、部署方案变更与 P0-H（2026-12-09）

> 本单元由主会话独立完成。触发原因：准备执行用户决策「合约全新部署到 Sepolia」前，
> 主会话复核部署产物时发现 `apps/contracts/deployments/r3-*.json` 与根目录 `DEPLOYED.md`
> 记录了一套**正在运行的 Sepolia 生产部署**，此前「未发生 Sepolia 部署」的结论属**错误结论**，本单元予以更正。
>
> 所有链上事实均通过公共 RPC **只读**调用取得（无凭据、无任何写入交易）。

---

## 〇、结论更正

| 项 | 此前结论 | 实测结论 |
|---|---|---|
| Sepolia 是否已有部署 | 「未发生 Sepolia 部署：22 个 deployments 产物全部 chainId 31337」 | **错误**。Sepolia（chainId 11155111）存在 v3.1.0 部署，且已于 2026-09-20 完成 R3 原地升级 |
| 依据 | 仅扫描 `apps/contracts/deployments/hardhat-*.json` | 漏了 `r3-redeploy.json`、`r3-upgrade-proposals.json`、`DEPLOYED.md` 与全部配置文件 |

更正依据（四条独立证据）：

1. `.verify/scratch/probe-r3-chain.cjs`：8 个地址在 Sepolia 有代码；4 笔 R3 execute 交易在区块 11744351 / 11744352 / 11744354 / 11744355；部署者 nonce 3343。
2. `DEPLOYED.md:50` 声明「链上部署 — Sepolia（v3.1.0，2026-08-23）」，`:56-59` 列出 4 个代理地址。
3. `apps/contracts/deployments/r3-upgrade-proposals.json`：`proposedAt 2026-09-18T12:28Z`、`executedAt 2026-09-20T12:42Z`、4 个 `executeTxs`、`verified.RiskRegistryImplSlot`。
4. 仓库配置文件一致指向同一套线上地址：`packages/config/deployments.json:9-36`、`packages/config/src/chains.ts:44-47`、`packages/shared/src/constants/index.ts:85`、`packages/sdk/src/config.ts:23`、`packages/on-chain-sdk/src/abi.ts:140-145`、`backend/app/config.py:261`、`.github/workflows/daily-sanctions-sync.yml:90`、`apps/subgraph/subgraph.yaml:12/44/80/116/157/186`、`apps/subgraph/networks.json:4-20`。

---

## 一、线上部署清单（Sepolia / chainId 11155111）

| 角色 | 地址 | 链上代码 |
|---|---|---|
| RiskRegistry 代理（UUPS） | `0x953f985f38f94d6159c0600d1f15D543895cE896` | 170 B |
| PolicyEngine 代理（UUPS） | `0xCA12BB2daD2a6D429277823366D8C88a490EDDeA` | 170 B |
| FidesCompliance 代理（UUPS） | `0x2625eA99A0E7D419b8051C4f2B3cC0b5d78d79D5` | 170 B |
| DiamondComplianceEngine | `0xdF36A8b16F064308eeDE21A740FAc4e87b724F0E` | 532 B，6 facets / 79 选择器 |
| RiskRegistry 实现 | `0x3F2856D2C0Ed2FeBf6ae20AFfD488F2588bea817` | 15641 B |
| PolicyEngine 实现 | `0x7E2a41B7330aD4Ffec2CaBB2BBD11541fbF73dd2` | 21366 B |
| FidesCompliance 实现 | `0x0f11220069B5Ad9fe1246Ff6981a6Fb083B3421d` | 23624 B |
| QuarantineVault（R3） | `0xa5Db586Fd93F49582405803eaB99C147267EfCbE` | 17769 B |
| FidesOriginTimelock（R3） | `0x02c7e72a10E9893Fd5bE12B62CA67954035a1DFA` | 10063 B |
| MerkleRiskRegistry | `0x31A034efbe22eDc1a78ceb37F52BA869D869c33B` | 10062 B |
| TestUSD | `0x34c76eE51f3A063365279f510dA9503dF809D374` | 10664 B |
| CompliantStableCoin | `0x2245A8FCf6aca017327eA8950Ba510e9596595E9` | 13378 B |
| 部署者 / admin | `0x5F6Ae278e7a62E64F9F467a91B693f372b84a374` | EOA，nonce 3343，余额 ≈11.6558 ETH |

Diamond 当前注册的 6 个 facet：

| facet 地址 | 选择器数 |
|---|---|
| `0x496A674FACE2722b7dD62b25d58F73BF7D141a99` | 5 |
| `0x19D3B58E62e6ba8469BA9FB0e02E61b792692621`（DiamondLoupeFacet，R3） | 5 |
| `0x96cA1BD56bC5390Bac134Da165318f0C3e3FC20B` | 14 |
| `0x21c40C012729891431f8b111190f11fA6F7114eF`（AssetComplianceFacet，R3） | 8 |
| `0x012e3074325c324D69119eAeCA5911495fcf9D92`（WalletComplianceFacet，R3） | 8 |
| `0xdB06c51C26bc3e8fdF541EcC31b3669F4E5cD7A7` | 39 |

链上真实风险数据：`MerkleRiskRegistry.merkleRoot()` = `0x8cf59a3dfda91bae01744fde498534538c107acdea7640b118f2991c77308986`
（与 `DEPLOYED.md:80` 记录的 `0x1a2924…4404` 不同，说明每日制裁同步此后仍在推送）；
`DEPLOYED.md:83` 记录的推送交易 `0x90a0a04b…f9980` 确实存在于区块 11557471。

---

## 二、字节码漂移（先 `hardhat compile` 确认产物最新，再比对）

| 合约 | 线上代码 | 当前源码产物 | 结论 |
|---|---|---|---|
| RiskRegistry 实现 | 15629 B | 15976 B | **不一致**（首差 @32 B） |
| PolicyEngine 实现 | 21354 B | 22333 B | **不一致**（首差 @4964 B） |
| FidesCompliance 实现 | 23612 B | 23637 B | **不一致**（首差 @2145 B） |
| WalletComplianceFacet | 7129 B | 7129 B | **逐字节一致** |
| AssetComplianceFacet | 5521 B | 5521 B | **逐字节一致** |
| DiamondLoupeFacet | 3710 B | 3710 B | **逐字节一致** |
| QuarantineVault（R3） | 17757 B | 17648 B | **不一致** |
| FidesOriginTimelock（R3） | 10051 B | 10075 B | **不一致** |

即：**R3 替换过的 3 个 facet 与当前源码完全一致；3 个 UUPS 实现与 QuarantineVault / Timelock 仍是旧版**。
本会话修的 P0-F（PolicyEngine 规则集接线）**不在**线上实现里 —— 但线上 `getRuleIdsLength() == 0`，
没有任何规则被配置，因此 P0-F 的线上实际影响为 **零**（缺陷在代码，不在当前链上状态）。

---

## 三、P0-H —— `PolicyEngine.complianceEngine` 从未接线（已修复）

### 位置

- 缺陷：`apps/contracts/scripts/deploy-full.js`（Phase 4 角色接线段；修复前 `:266` 之后无任何 `setComplianceEngine` 调用）
- 受影响合约：`apps/contracts/contracts/PolicyEngine.sol`

### 缺陷链

`PolicyEngine.sol:76` 声明 `IComplianceEngine public complianceEngine;`，
`PolicyEngine.sol:820` 提供 `setComplianceEngine(address engine) external onlyRole(ADMIN_ROLE)`（含 `require(engine.code.length > 0)`）。
而 `PolicyEngine.sol:434` 的 4 参 `evaluatePolicy` 首行即：

```solidity
if (address(complianceEngine) == address(0)) revert EngineNotSet();
```

`deploy-full.js` 只做 `PolicyEngine.COMPLIANCE_ENGINE_ROLE → Diamond` 授权，**从不调用 `setComplianceEngine`**。
全仓 `setComplianceEngine` 调用点仅 2 处，均在测试里：`test/PolicyEngine.rules.test.js:83`、`test/R2AuditFixes.test.js:330`。

### 线上实测（只读）

- `PolicyEngine.complianceEngine()` → `0x0000000000000000000000000000000000000000`
- `evaluatePolicy(0x5F6A…a374, 50, 0, 0)` → `execution reverted`
- `PolicyEngine.COMPLIANCE_ENGINE_ROLE` 确实已授予 Diamond，但 3 参重载同样 revert（它内部调 4 参）

### 影响与定级

`evaluatePolicy` 是 `ARCHITECTURE.md:273` 记录对外的策略评估接口，在**任何**真实部署中恒定 revert。
转账执行路径（`evaluateAndRecordTransfer` → `_evaluateTransfer`，`PolicyEngine.sol:564` / `:591`）只依赖 `riskRegistry`，**不受影响** —— 核心转账合规链路仍可用。
仓库内**无任何链下消费者**调用 `evaluatePolicy`（全仓命中仅文档与审计报告），故定级 **P1**（文档化公开接口永久不可用 + 部署脚本接线缺口），非 P0。

### 修复

`apps/contracts/scripts/deploy-full.js:268-278`（接线）与 `:339-347`（静态断言）：

```js
  const setPolicyEngineTx = await policy.setComplianceEngine(complianceEngine);
  await setPolicyEngineTx.wait();
  console.log('  ✅ PolicyEngine.setComplianceEngine → ' + complianceEngine);
```

```js
  const wiredPolicyEngine = await policy.complianceEngine();
  if (wiredPolicyEngine.toLowerCase() !== complianceEngine.toLowerCase()) {
    throw new Error(
      `PolicyEngine.complianceEngine is ${wiredPolicyEngine}, expected ${complianceEngine} — ` +
      'evaluatePolicy would always revert EngineNotSet'
    );
  }
```

### 验证（实测）

- `node --check`：exit 0
- 本地全量部署 `hardhat run scripts/deploy-full.js`：日志出现 `✅ PolicyEngine.setComplianceEngine → 0x610178dA211FEF7D417bC0e6FeD39F05609AD788`，Phase 5 全部冒烟通过（含新增断言），`EXIT=0`
- 合约全量 `hardhat test`：**511 passing / 0 failing**，`TEST_EXIT=0`
- `node scripts/check-bytecode-size.js`：`Verified 34 deployable artifacts: all within 24576 bytes.`

### 线上补救（需链上写操作，本轮**未**执行）

由 ADMIN_ROLE 持有者（部署者 EOA）发送一笔 `PolicyEngine.setComplianceEngine(0xdF36A8b16F064308eeDE21A740FAc4e87b724F0E)` 即可恢复线上 `evaluatePolicy`，无需升级实现。

---

## 四、线上缺陷清单（均需链上写操作，本轮未执行）

### 4.1 三个 UUPS 实现落后于当前源码 —— P1

RiskRegistry / PolicyEngine / FidesCompliance 的线上实现均为 2026-09-20 R3 版本，不含本会话及此前各轮合约修复。升级需走 48h 时间锁（线上 `upgradeTimelockDelay() == 172800`）。

**时间锁已实测生效**（只读模拟，不落链）：以部署者身份 `eth_call` `upgradeToAndCall(Diamond, 0x)` ——
RiskRegistry `REVERT: No proposal for implementation`、PolicyEngine `REVERT: execution reverted`（自定义错误）、FidesCompliance `REVERT: No upgrade proposal`。
即无在先提案的升级被拒绝，与 `PolicyEngine.sol:307-325` 的 `_authorizeUpgrade`（`UpgradeNotProposed` / `UpgradeTimelockActive`）逻辑一致。

### 4.2 预交易守卫未启用 —— P1

`FidesCompliance.guardEnabled()` → `false`，`guard()` → `0x0`。线上部署早于 P0-E 修复，`PreTransactionGuard` 从未部署。
后果与 P0-E 描述一致：产品招牌能力「零 Gas 预交易阻断」在线上不存在，`FidesCompliance.sol:387/474/569` 三处调用点静默 fail-open。（本地 `deploy-full.js` 已修，新部署会启用。）

**线上可补救性已实测**：以部署者身份对线上代理 `eth_call` `enableGuard(address)` 返回成功（`OK result=0x`），说明该 setter 在线上实现上存在、且部署者持有 `ADMIN_ROLE` —— 只需先部署一个 `PreTransactionGuard` 再发一笔 `enableGuard` 即可启用，**无需升级实现**。

### 4.3 【撤回】RiskRegistry 角色管理并未冻结 —— 原 P1 结论为误判

**本节原结论「RiskRegistry 角色管理已冻结（P1）」不成立，已撤回。**

**误判根因**：探测脚本 `.verify/scratch/probe-default-admin.cjs:34` 用
`ethers.id('DEFAULT_ADMIN_ROLE')`（即 `keccak256("DEFAULT_ADMIN_ROLE")` = `0x1effbbff9c66c5e59634f24fe842750c60d18891155c32dd155fc2d661a4c86d`）
作为 `hasRole` 的角色参数；而 OpenZeppelin 的 `DEFAULT_ADMIN_ROLE` 实际是 **`bytes32(0)`**
（`AccessControl.sol`：`bytes32 public constant DEFAULT_ADMIN_ROLE = 0x00`）。
用错误哈希查询一个不存在的角色，`hasRole` 恒返回 `false`，于是被读成「无任何持有者」。

**复测证据一 —— 用正确哈希 `hasRole(0x00…00, …)`**（`.verify/scratch/probe-default-admin-fixed.cjs`）：

| 合约 | 部署者 `0x5F6Ae278…a374` 持有 `DEFAULT_ADMIN_ROLE` |
|---|---|
| RiskRegistry `0x953f985f…` | **是** |
| PolicyEngine `0xCA12BB2d…` | **是** |
| FidesCompliance `0x2625eA99…` | **是** |
| Diamond `0xdF36A8b1…` | **是** |

两个 Timelock、Diamond、FidesCompliance、QuarantineVault 均**不**持有（该部分原结论正确）。

**复测证据二 —— 全历史事件扫描**（`.verify/scratch/probe-role-events4.cjs`，Tenderly 归档节点，
从部署区块扫至 `latest = 12297131`，0 分片错误、0 跳过区间）：

- RiskRegistry 代理部署于**区块 11550877**；该区块 `initialize` 授予部署者
  `DEFAULT_ADMIN_ROLE` / `ADMIN_ROLE` / `ORACLE_ROLE` / `COMPLIANCE_ENGINE_ROLE`；
  区块 11550893 另授予 Diamond `ORACLE_ROLE`。
- **全历史共 5 条角色事件，没有任何 `RoleRevoked`** —— 部署者从未放弃 `DEFAULT_ADMIN_ROLE`。
- PolicyEngine（部署区块 11550879，4 条事件）与 FidesCompliance（部署区块 11550888，3 条事件）同样无撤销。

**真实结论**：`RiskRegistry.sol:509-515` 的 `grantRoleWithReason` / `revokeRoleWithReason`
（`onlyRole(getRoleAdmin(role))`）**一直可由部署者调用**。`getRoleAdmin(role) == bytes32(0)` 是 OZ 的
默认层级（每个角色的 roleAdmin 默认即 `DEFAULT_ADMIN_ROLE`），**本身不是缺陷证据**。

**随之失效的推论**：原「无法把 `ORACLE_ROLE` 换成独立 KMS 签名者」「无法轮换管理员密钥、无法撤销部署者的 `ADMIN_ROLE`」
均不成立 —— 这些操作在线上**随时可执行**，只是尚未执行。

**由此暴露的真实问题**：见 §4.9。

**本次更正的连带动作**：主会话曾依据错误前提在 `RiskRegistry.sol` 中新增
`event RoleAdminRestored` 与 `function initializeV2(address roleAdmin) … reinitializer(2)`
（用于「解冻」）。前提推翻后该改动**已完整回退** —— 与快照 `.audit-backup-20261207` 逐行比对确认，
当前 `RiskRegistry.sol` 相对快照只剩此前已批准的 P1-4 / P1-10 改动，合约内已无 `initializeV2`。
保留它会给 `ADMIN_ROLE` 持有者新增一条授予 `DEFAULT_ADMIN_ROLE` 的路径（当前 `ADMIN_ROLE` 无此权限），
属于为一个不存在的缺陷扩大权限面，故必须撤回。

### 4.4 `DEPLOYED.md` 指向已被 R3 取代的合约 —— P2

| 项 | `DEPLOYED.md` | R3 实际 |
|---|---|---|
| QuarantineVault | `0x6803E163259B07F58111f56423aB0732858196Be`（`:70`） | `0xa5Db586Fd93F49582405803eaB99C147267EfCbE` |
| FidesOriginTimelock | `0x04B2Fc88b57AE8d8E6cE26d93294E3511cFbb247`（`:74`） | `0x02c7e72a10E9893Fd5bE12B62CA67954035a1DFA` |

两套合约**都在链上**（旧 Vault 17569 B / 新 17769 B；两个 Timelock 均 10063 B），按 `DEPLOYED.md` 配置会连到已弃用的那套。
`apps/subgraph/subgraph.yaml:194` 用的是**正确**的 R3 Vault（`startBlock: 11730000`）。

### 4.5 Diamond 选择器数落后 —— P2

线上 6 facets / **79** 选择器；本地 `deploy-full.js` 注册 **80**。R3 只替换了 Wallet / Asset / Loupe 三个 facet（与当前源码逐字节一致），其余三个 facet（`0x496A…`、`0x96cA…`、`0xdB06…`）未随 R3 更新。

### 4.6 `FidesOriginTimelock` 未接入治理 —— P2

两个 Timelock 在 4 个核心合约上**没有任何角色**（ADMIN / DEFAULT_ADMIN / OPERATOR / ORACLE 全部 `false`）。
R3 升级由部署者 EOA 直接发起（4 笔交易 `from = 0x5F6A…a374`，`to` 为 4 个代理），48h 时间锁由合约内 `proposeUpgrade` 机制保证（`proposedAt` → `executedAt` 实测间隔 48h14m），但「多签 / 时间锁持有管理权」这一设计意图在线上并未实现。

### 4.7 PolicyEngine 无任何策略规则 —— 观察项

`getRuleIdsLength() == 0`，线上未配置任何 `PolicyRule`，规则能力（`createRule` / `activateRule`）处于未使用状态。

### 4.8 仓库内与线上脱节的地址引用 —— P2

| 位置 | 内容 | Sepolia 实测 |
|---|---|---|
| `apps/subgraph/auto-sync.sh:10` | sed 模式 `0x945392d7Aabbf8dc4116711bD6c8dD6EF2098594` | 代码 13560 B；与 `subgraph.yaml:116` 当前的 `0x2625eA99…79D5` 不符 → 该 sed **永不匹配**，FidesCompliance 地址永远不会被自动同步 |
| `apps/subgraph/deploy-sepolia.sh:10` | QuarantineVault 兜底 `0x497176b21CC2EDd90a8725a3023742358311a382` | 代码 7559 B；既不是 R3 的 `0xa5Db586F…`，也不是 `DEPLOYED.md` 的 `0x6803E163…` |

### 4.9 四个生产合约的全部管理角色集中于单个热 EOA —— P1

§4.3 撤回后，被它掩盖的真实问题浮现出来：角色管理**可用**，但从未按设计交接。
`apps/contracts/scripts/transfer-ownership-to-safe.js` 与 `MULTISIG_SETUP.md` 描述的交接
**从未发生** —— `apps/contracts/deployments/` 下没有任何 `gnosis-safe-*.json` 记录，
§4.3 的全历史事件扫描里也从未出现任何 Safe 地址被授予角色。

线上当前角色持有者（事件重建 + `hasRole` 双向确认）。四个合约的全历史事件均已扫描：
RiskRegistry 5 条、PolicyEngine 4 条、FidesCompliance 3 条、Diamond 3 条（部署区块 11550886，
`.verify/scratch/probe-diamond-roles.cjs`），**合计 0 条 `RoleRevoked`、0 条 `RoleAdminChanged`**，
且从未出现部署者以外的任何受益地址 —— 因此「Safe 从未获得角色」是全历史事实，而非抽样推断：

| 合约 | 角色 | 持有者 |
|---|---|---|
| RiskRegistry | `DEFAULT_ADMIN_ROLE` / `ADMIN_ROLE` / `COMPLIANCE_ENGINE_ROLE` | 部署者 EOA |
| RiskRegistry | `ORACLE_ROLE` | 部署者 EOA、Diamond |
| PolicyEngine | `DEFAULT_ADMIN_ROLE` / `ADMIN_ROLE` / `RULE_MANAGER_ROLE` | 部署者 EOA |
| PolicyEngine | `COMPLIANCE_ENGINE_ROLE` | Diamond |
| FidesCompliance | `DEFAULT_ADMIN_ROLE` / `ADMIN_ROLE` / `OPERATOR_ROLE` | 部署者 EOA |
| Diamond | `DEFAULT_ADMIN_ROLE` / `ADMIN_ROLE` / `OPERATOR_ROLE` | 部署者 EOA |

后果：

- 单个 EOA 私钥泄露即同时获得 4 个合约的**升级权、暂停权、角色授予权与风险档案写入权**，无多签、无时间锁缓冲；
- `FidesCompliance.sol` 的 `I-17 NOTE` 与 `MULTISIG_SETUP.md:43/163-165` 都要求把 `DEFAULT_ADMIN_ROLE`
  交给 Timelock / Safe，线上未执行；§4.6 已记录两个 Timelock 均未持有任何角色；
- `DEPLOYED.md` 检查清单要求的「data-sync 签名者生产环境应替换为独立 KMS 密钥」**可执行但未执行**
  （此前被误判为「不可执行」）；`ORACLE_ROLE` 至今由部署者 EOA 与 Diamond 共同持有；
- 部署者 EOA 在以太坊主网上有 23 字节代码（EIP-7702 委托），nonce 3、余额 0 —— 该委托是否为主动设置需另行确认。

修复方向（需链上写操作，本轮未执行）：部署 Safe 或复用 R3 的 `FidesOriginTimelock` `0x02c7e72a…`，
执行 `transfer-ownership-to-safe.js` 完成交接，并把 data-sync 的 `ORACLE_ROLE` 换成独立 KMS 签名者。

---

## 五、ComplianceViews 库 ABI `type` 字段畸形（定级 P3，不改）

### 位置

`apps/contracts/artifacts/contracts/ComplianceViews.sol/ComplianceViews.json`

### 现象

27 条 ABI 中 **11 条**的 `type` 字段不是合法 ABI 类型。原文（`:175-179`）：

```json
        {
          "internalType": "contract RiskRegistry",
          "name": "registry",
          "type": "RiskRegistry"
        },
```

`internalType` 正确，`type` 被写成 internalType 的简写形式（应为 `address`）。
受影响函数：`analyzeOperationRisk` / `checkRisk` / `evaluateTransfer` / `getAddressRisk` / `getContractRisk` / `getRiskTier` / `isSanctioned` / `preExecutionHook` / `preTransferHook` / `validateBatch` / `validateWalletOperation`。
非法 type 取值：`RiskRegistry`、`PolicyEngine`、`IAssetCompliance.RiskTier`、`IAssetCompliance.Decision`、`IAssetCompliance.Decision[]`。

### 范围核实

全仓 61 个产物 / 2682 条 ABI 扫描（`.verify/scratch/probe-all-abi-types.cjs`）：**只有 `ComplianceViews` 一个产物**存在真正的非法 type
（另有 4 个产物被朴素校验器误报：校验器只剥离一层数组后缀，把合法的多维数组判为非法；已逐条核实这些条目声明的都是合法 ABI 数组类型，例如 `MerkleRiskRegistry.json` 的 `batchVerify`）。
仓库内**没有任何脚本**改写 ABI（`internalType` 全仓仅出现在测试夹具 JSON 中）。
重编译（`hardhat compile` → `No contracts to compile`）后畸形依旧，故不是产物过期。

### 影响与定级

- 该库只作为**链接库**部署（`test/shared/fixtures.js:48`、`test/shared/linkedFactories.js:8`）并由 `ComplianceEngine.sol` 以 `DELEGATECALL` 调用；**无任何调用方直接调用这些库函数**（`preTransferHook` / `preExecutionHook` 的调用方 `CompliantStableCoin` / `CompliantSmartWallet` 调的是 **Diamond** 的同名函数，不是库）。
- 后果仅为 ethers 解析 ABI 时报 `Invalid Fragment` 警告（测试输出噪音），链上 DELEGATECALL 路径不受影响。
- **定级 P3，不修改**：改 ABI 会与链上已部署库的签名脱节，且无功能收益。

---

## 六、全仓 64 位十六进制串定性（结论：无私钥泄露）

工具：`.verify/scratch/probe-hex64-classify.cjs`（1362 个文件 / 40 个唯一值）

| 类别 | 唯一值数 |
|---|---|
| 占位符（全 0 / 全 f / 重复模式） | 4 |
| 已知测试助记词派生密钥 | 5 |
| 无法作为 secp256k1 标量（≥ 曲线阶或为 0）→ 必为哈希 | 2 |
| 合法标量、派生地址零活动且不在仓库中 | 21 |
| 合法标量、派生地址有链上活动 | 8 |

8 个「有链上活动」的值逐个复核（`.verify/scratch/probe-verify-keys.cjs`）后确认**全部是公开常量或手写占位符**：

| 出现位置 | 实际是什么 | 派生地址活动 | 余额 |
|---|---|---|---|
| `backend/tests/test_p2p3_fixes.py:70`、`apps/subgraph/tests/complianceEngine.test.ts:102` | `0xabcdef…7890` 重复模式占位符（前者用作日志脱敏测试的 `private_key` 样本） | Sepolia nonce 117 / 主网 nonce 64 | 均为 0 |
| `apps/contracts/scripts/upgrade-r3-execute.js:27` 等 5 处 | EIP-1967 实现槽常量 | Sepolia nonce 29 / 主网 nonce 925 | 均为 0 |
| `apps/contracts/scripts/deploy-riskoracle-sepolia.js:17` | Chainlink Functions DON ID | Sepolia nonce 1 | 0 |
| `apps/web/public/ethers.umd.min.js`（4 处） | ethers.js 压缩产物内的 32 字节常量 | 有活动 | 均为 0 |

判定依据（已对全部 29 个合法标量的派生地址逐一查链，`.verify/scratch/probe-claims-verify.cjs`）：
派生地址在 Sepolia 与以太坊主网的**原生余额全部为 0**（`NONZERO_BALANCE_SEPOLIA=0`、`NONZERO_BALANCE_MAINNET=0`），
且**无一出现在仓库任何文件中**；8 个有链上活动的原值均为可识别的公开常量，其链上活动属第三方对公开常量的滥用。

**结论：未发现任何控制资金、或控制仓库中所引用地址的私钥。**

覆盖范围说明：本检查覆盖 Sepolia 与以太坊主网的原生余额与 nonce；**不覆盖**其他链，也不覆盖 ERC-20 / NFT 等代币余额。

---

## 七、部署方案变更建议（需用户决策）

用户决策 7「合约全新部署整套合约，所有地址变更」的前提是「Sepolia 上没有部署」。该前提**已被推翻**，两种方案后果差异巨大：

### 方案 A —— 原地升级线上代理（建议）

- 部署 3 个新实现（RiskRegistry / PolicyEngine / FidesCompliance）+ 视需要 `diamondCut` 更新 3 个未随 R3 更新的 facet，走 `proposeUpgrade` → 48h → `upgradeToAndCall`（线上 `upgradeTimelockDelay() == 172800`）。
- **4 个代理地址不变** → `packages/config`、`packages/sdk`、`packages/on-chain-sdk`、`backend/app/config.py`、`apps/subgraph/*`、`.github/workflows/daily-sanctions-sync.yml` 等 15+ 个文件**零改动**。
- 保留线上真实 OFAC Merkle root、保留 Etherscan 验证连续性、不产生孤儿合约集。
- 需新增一对 R4 propose/execute 脚本：现有 `upgrade-r3-propose.js` 的 `OLD_FACETS` 是 pre-R3 地址，其预检会按设计直接失败（facet 已换代）。
- 附带必须做的链上写操作：`PolicyEngine.setComplianceEngine(Diamond)`、`FidesCompliance.enableGuard(新 PreTransactionGuard)`，以及 §4.9 的角色交接（部署者 EOA → Safe / Timelock）。**不需要**任何「角色解冻」操作 —— §4.3 已撤回，角色管理本来就可调用。
- 代价：**至少 48 小时**（时间锁），本会话内无法闭环。

### 方案 B —— 全新并行部署（用户原决策）

- 立刻可完成（只缺 `ADMIN_PRIVATE_KEY`），但会在 Sepolia 上产生**第二套并行合约**，线上 v3.1.0 + R3 那套**不会被下线**（仍由同一 EOA 持有全部管理权，仍带真实 OFAC root）。
- 必须同步改 15+ 个配置文件，且必须把真实 Merkle root 重新推送到新 MerkleRiskRegistry，否则新部署的制裁名单是空的。
- 新地址需重新 Etherscan 验证；旧地址成为孤儿。

### 建议

选 **方案 A**。在用户确认前，主会话**不会执行任何链上写操作**。

---

## 八、复现命令

```powershell
$root = C:\Users\wesleyyang\Documents\MiniMax\FidesOrigin
$node = $root\.tools\node-v22.23.5-win-x64\node.exe

& $node $root\.verify\scratch\probe-r3-chain.cjs sepolia,mainnet
& $node $root\.verify\scratch\probe-live-drift2.cjs
& $node $root\.verify\scratch\probe-live-verify.cjs
& $node $root\.verify\scratch\probe-live-roles.cjs
& $node $root\.verify\scratch\probe-default-admin.cjs        # ⚠️ 用错哈希，结论已被 §4.3 撤回
& $node $root\.verify\scratch\probe-default-admin-fixed.cjs  # 正确哈希 bytes32(0)
& $node $root\.verify\scratch\probe-rpc-archive.cjs          # 探测公共 RPC 归档能力
& $node $root\.verify\scratch\probe-role-events4.cjs         # 全历史 RoleGranted/RoleRevoked 扫描
& $node $root\.verify\scratch\probe-stale-addrs.cjs
& $node $root\.verify\scratch\probe-all-abi-types.cjs
& $node $root\.verify\scratch\probe-hex64-classify.cjs
& $node $root\.verify\scratch\probe-verify-keys.cjs
powershell.exe -NoProfile -ExecutionPolicy Bypass -File $root\.verify\scratch\run-local-deploy.ps1
powershell.exe -NoProfile -ExecutionPolicy Bypass -File $root\.verify\scratch\run-contracts-full.ps1
```

---

## 九、本单元未做的事

1. **未执行任何链上写交易**（无凭据注入、无部署、无升级、无角色变更）。
2. 未修改任何线上配置；`DEPLOYED.md:63/67` 的两处过期地址**未改**（属文档更正，等部署方案确定后一起做）。
3. `ComplianceViews` ABI 畸形按 P3 归档，不改产物。
4. 曾依据错误前提给 `RiskRegistry.sol` 加过 `initializeV2` / `RoleAdminRestored`，**已完整回退**（见 §4.3）。
5. `apps/contracts/test/audit2026-riskregistry-roleadmin.test.js` 保留，但已改写为**锁定真实不变量**的回归测试
   （`DEFAULT_ADMIN_ROLE == bytes32(0)`、角色授予/撤销可用、非持有者被拒、放弃后无恢复路径），不再引用 `initializeV2`。
