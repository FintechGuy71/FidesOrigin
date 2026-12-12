# 单元 31 — 合约 P2/P3 批次 C1（findings/01 收尾）

- 审计轮次：2026-12-07 审计的延续执行，实际改动日期 2026-12-09
- 范围：`apps/contracts/contracts/` 中 findings/01 标记为 STILL_PRESENT 的 5 条
- 基线：批次 A / 批次 B 之后 526 passing / 0 failing
- 本批结果：`hardhat compile` exit 0；`hardhat test` exit 0；**526 passing / 0 failing**
- 改动文件行尾：5 个文件改动前后均为 LF（`detect-eol.cjs` 逐个复核，CRLF=0）

## 1. 本批处理结果总表

| 条目 | 位置 | 原判 | 本批结论 | 处置 |
|---|---|---|---|---|
| 01-P2-1 | `ComplianceEngine.sol:32`、`ComplianceViews.sol:245` | STILL_PRESENT | **ACCEPTED_RESIDUAL** | 仅补注释，不改产品行为 |
| 01-P2-2 | `PolicyEngine.sol` `createPolicyVersion` | STILL_PRESENT | **FIXED** | 改环形缓冲索引计算 |
| 01-P3-2 | `MinimalRiskOracle.sol` `transferOwnership` | STILL_PRESENT | **FIXED** | 补撤销 `OPERATOR_ROLE` |
| 01-P3-3 | `FidesOriginTimelock.sol` `getEffectiveDelay` | STILL_PRESENT | **PARTIALLY_INVALID** | 补 NatSpec；驳回其一条建议 |
| 01-P3-4 | `RiskRegistryV2.sol` 头部注释 | STILL_PRESENT | **FIXED（范围收窄）** | 只改 `__gap` 声明，其余声明经核实成立 |

## 2. 01-P2-2 — PolicyEngine 版本历史环形缓冲 off-by-one（已修）

### 2.1 缺陷证据

`PolicyEngine.sol` 有两处写入 `versionHistory`，但只有一处维护环形缓冲游标：

```solidity
// initialize()：写入初始版本，游标未递增
versionHistory.push(PolicyVersion({
    version: 1,
    timestamp: block.timestamp,
    rulesHash: bytes32(0),
    changeDescription: "Initial policy version"
}));
currentVersion = 1;

// createPolicyVersion()：游标每次调用都递增
if (versionHistory.length < MAX_HISTORY_VERSIONS) {
    versionHistory.push(PolicyVersion({ ... }));
} else {
    uint256 writeIdx = versionHistoryHead % MAX_HISTORY_VERSIONS;
    versionHistory[writeIdx] = PolicyVersion({ ... });
}
versionHistoryHead++;
```

`MAX_HISTORY_VERSIONS = 50`（`PolicyEngine.sol:90`）。推演：

1. `initialize()` 写入 version 1 → `length = 1`，`versionHistoryHead = 0`（未递增）。
2. 之后每次 `createPolicyVersion` 在未满时 `push` 并 `head++`，因此恒有 `head = length - 1`。
3. 缓冲写满时 `length = 50`，`head = 49`；下一次写入走 else 分支，`writeIdx = 49 % 50 = 49`。
4. **index 49 正是上一条刚写入的最新版本记录** —— 它被下一版直接覆盖；最旧条目（index 0）反而要再等一轮才会被覆写。

即：缓冲写满后，最新一条版本历史立即丢失，而最旧条目被多保留了一轮。这与 `createPolicyVersion` 自己的注释「overwrite oldest entry (circular)」相矛盾。

### 2.2 修法

```solidity
uint256 writeIdx = (newVersion - 1) % MAX_HISTORY_VERSIONS;
```

`currentVersion` 只在 `initialize()`（置 1）与 `createPolicyVersion()`（置 `newVersion`）中写入，`newVersion = currentVersion + 1`，因此 version v 恒为第 v 条记录，`(v - 1) % MAX` 即其环形索引。验证：

- version 51 → `50 % 50 = 0` → 覆写 version 1（最旧）✓
- version 52 → `51 % 50 = 1` → 覆写 version 2 ✓

选这个修法而不是「在 `initialize()` 里补 `versionHistoryHead = 1`」，原因有两条：

1. **对线上代理自愈**。`initialize()` 带 `initializer` 修饰符，线上代理不会再次执行；在那里补赋值修不了已部署实例里已经偏移的 `head`。改索引计算后，线上代理下一次 `createPolicyVersion` 即自动纠正。
2. **消除漂移源**。索引不再依赖任何需要同步维护的计数器。

`versionHistoryHead` 仍保留递增（存储连续性），但不再参与索引计算。

## 3. 01-P3-2 — MinimalRiskOracle 权限交接遗漏 OPERATOR_ROLE（已修）

### 3.1 缺陷证据

```solidity
function transferOwnership(address _newAdmin) external onlyRole(DEFAULT_ADMIN_ROLE) {
    require(_newAdmin != address(0), "Invalid address");
    address previousOwner = msg.sender;
    _grantRole(DEFAULT_ADMIN_ROLE, _newAdmin);
    _grantRole(ADMIN_ROLE, _newAdmin);
    _grantRole(OPERATOR_ROLE, _newAdmin);
    _revokeRole(ADMIN_ROLE, previousOwner);
    _revokeRole(DEFAULT_ADMIN_ROLE, previousOwner);
    emit OwnershipTransferred(previousOwner, _newAdmin);
}
```

授予了三个角色，只撤销了两个。交接完成后前任管理员仍持有 `OPERATOR_ROLE`，可继续调用仅操作员可用的入口（例如 `decreaseDeferredCount`）。

### 3.2 修法

在 `_revokeRole(DEFAULT_ADMIN_ROLE, previousOwner);` 之后补一行 `_revokeRole(OPERATOR_ROLE, previousOwner);`，并加注释说明原因。

> 副作用说明：若线上存在「前任管理员仍需保留操作员权限」的运维约定，本修法会改变该约定。从函数语义（`transferOwnership` 交接全部权限）看，遗漏才是缺陷；如需保留，应改为显式的 `grantRole` 调用而非依赖此函数的历史行为。

## 4. 01-P3-3 — FidesOriginTimelock.getEffectiveDelay（部分无效，已补 NatSpec）

### 4.1 原条目主张

1. `getEffectiveDelay()` 在紧急模式返回 4 小时，但 `getMinDelay()` 恒返回 `MIN_DELAY`（2 天），「实际强制的是 2 天」。
2. `executeEmergencyModeChange` 用严格 `onlyRole(EXECUTOR_ROLE)`，而其余 `execute` / `executeBatch` 用 `onlyRoleOrOpenRole`，建议改为一致。

### 4.2 核实结果：主张 1 不成立

紧急操作走的是独立路径，延迟确实只有 4 小时：

```solidity
uint256 public constant EMERGENCY_DELAY = 4 hours;            // :23

function getEmergencyDelay() external view returns (uint256) { // :217
    return EMERGENCY_DELAY;
}

function scheduleEmergency(...) external {                     // :231
    if (!emergencyOperators[msg.sender]) revert NotEmergencyOperator(msg.sender);
    if (!emergencyMode) revert EmergencyModeAlreadySet(false); // 必须处于紧急模式
    ...
    uint256 readyAt = block.timestamp + EMERGENCY_DELAY;       // :247
    _emergencyTimestamps[id] = readyAt;
}
```

`scheduleEmergency` **不经过** `getMinDelay()`，直接把 `block.timestamp + EMERGENCY_DELAY` 写入 `_emergencyTimestamps`，再由覆写的 `getTimestamp()` 驱动 OZ 状态机。因此紧急操作在紧急模式下确实只需 4 小时，「实际强制的是 2 天」与代码不符。

### 4.3 残留的真实问题（已修）

`getEffectiveDelay()` 本身没有说明它只覆盖 `scheduleEmergency` 路径。标准 `schedule()` 路径在紧急模式下**仍然**强制 2 天 —— 这是 `[K3 CRITICAL FIX]` 刻意移除 `getMinDelay()` 紧急覆写的结果（`FidesOriginTimelock.sol:191-199`）。集成方若把返回值读成「进入紧急模式后时间锁缩短到 4 小时」，会得到错误的时序预期。

修法：补 NatSpec 说明该函数只描述 `scheduleEmergency` 路径、标准路径不受 `emergencyMode` 影响。**未改返回值** —— 返回值本身与 `scheduleEmergency` 的实际行为一致，改动只会破坏已依赖它的链下消费方。

### 4.4 主张 2 的建议被驳回

`executeEmergencyModeChange` 用严格 `onlyRole(EXECUTOR_ROLE)` 是 `[H-03 FIX]` 的刻意加固，源码注释写明目的：

```solidity
// @dev H-03 FIX: 添加 EXECUTOR_ROLE 访问控制，防止时间锁到期后被任意地址 frontrun。
function executeEmergencyModeChange() external onlyRole(EXECUTOR_ROLE) {
```

OZ v5 `TimelockController` 的 `onlyRoleOrOpenRole(EXECUTOR_ROLE)` 在该角色**没有任何成员**时放行任意调用者。改为 `onlyRoleOrOpenRole` 等于**重新打开 H-03 修复的抢跑面**，是安全回退而非一致性改进。`FidesOriginTimelock.sol` 自身不含 `onlyRoleOrOpenRole`（继承自 OZ），因此这是与基类的刻意分歧，保留原样。

## 5. 01-P3-4 — RiskRegistryV2 头部注释（已修，范围收窄）

### 5.1 唯一成立的错误

头部声明 `__gap: 39(未改变)`，实现是 `uint256[50] private __gap;`，且文件尾部注释已写明「P2 FIX: 统一 __gap 大小为 50」—— 头部是 P2 修复后未同步的陈旧值。已改为 `__gap: 50` 并注明成因。

### 5.2 原条目中经核实成立的部分（无需改动）

| 原主张 | 核实结论 |
|---|---|
| 「Slot 0-7 与 v0.2.1 完全一致」与实现不符 | **成立**。8 个映射按头部列出的顺序依次声明（`_packedProfiles` → `_lastUpdateTime` → `_profileTags` → `sanctionedAddresses` → `_addressTags` → `_addressTagList` → `contractRegistry` → `entityAddresses`），占 Slot 0-7。 |
| 继承链与 `_reentrancyStatus` 对不上 | **不成立**。`apps/contracts/package.json` 锁定 `@openzeppelin/contracts-upgradeable` 5.6.1；OZ v5 的 `Initializable` / `AccessControlUpgradeable` / `PausableUpgradeable` / `UUPSUpgradeable` 全部使用 ERC-7201 命名空间存储，**不占用顺序槽**，因此顺序槽从本合约首个状态变量起算。`_reentrancyStatus` 位于 `chainId` 之后（Slot 13），落在头部已声明的「Slot 8+: 新增变量(totalProfiles, totalHighRisk 等)」范围内。 |

已在头部补充槽位核算依据，避免后续读者再次怀疑布局声明。

## 6. 01-P2-1 — quarantineList 无上限增长（残留风险，未改行为）

### 6.1 缺陷证据（成立）

```solidity
// ComplianceEngine.sol:32 —— 声明后从未在本合约中被引用
uint256 public constant MAX_HISTORY_SIZE = 10000;

// ComplianceEngine.sol:54
bytes32[] public quarantineList;

// ComplianceViews.sol:245 —— 无上限 push
list.push(id);

// ComplianceEngine.sol:319
function getQuarantineListLength() external view returns (uint256) {
    return quarantineList.length;
}
```

入口 `checkTransferWithDeadline` 是 `public`，鉴权只有 `msg.sender == from || hasRole(OPERATOR_ROLE, msg.sender)`（`ComplianceEngine.sol:268-269`），因此任意地址可为自己发起调用并在命中冷却分支时创建隔离记录、增长数组。

### 6.2 可利用性评估

| 维度 | 结论 |
|---|---|
| 触发前提 | 需目标代币的 `IssuerPolicy.cooldownPeriod > 0`；`defaultIssuerPolicy.cooldownPeriod = 0`（`PolicyEngine.sol`），默认不触发冷却。 |
| 成本 | 每条记录由调用方自付 gas（数组新槽 + `QuarantineRecord` 写入 + 事件），批量灌入在经济上自毁。 |
| 读取侧 | 分页读取（`ComplianceViews.sol:214` 以 `offset + i` 索引），不存在单次调用遍历全表的 gas DoS。 |
| 资金安全 | `releaseQuarantine` 以 `_quarantinedTxs[id]` 为准，列表仅用于枚举，无资金风险。 |

### 6.3 不改产品行为的理由

三种可选修法都会改变已部署合约的可观察语义：

1. **环形缓冲** —— `getQuarantineListLength()` 不再等于隔离记录总数，`quarantineList(i)` 分页会静默丢弃最旧条目。
2. **超限 revert** —— 达到上限后所有命中冷却的转账硬失败，把存储膨胀问题换成可用性事故。
3. **冷却路径不建记录、改返回 `Decision.HOLD`** —— 直接改变转账判定结果与事件流，影响面远超本条。

项目对 `checkHistory` 已采用环形缓冲（`facets/ComplianceCoreFacet.sol:145-146`），但 `quarantineList` 承载的是可操作的隔离记录而非纯审计历史，两者语义不同。综合「无可利用的资金/可用性后果 + 修法均需改动线上语义」，本条按残留风险归档，仅在 `ComplianceEngine.sol:32` 补注释说明该常量在本合约中未被引用及其原因，避免后续读者误以为存在上限。

> 该结论可由用户推翻：若接受枚举语义变更，可改为环形缓冲并同步调整 `getQuarantineListLength()` 与分页契约。

## 7. 本批更正与撤回汇总

| 项 | 原结论 | 更正后 |
|---|---|---|
| `MerkleRiskRegistry.sol:155-160, 193-198` 被 01-P2-2 一并列为 off-by-one | 缺陷 | **误报**。两处均为「未满则 push、已满则 `historyIndex % MAX_HISTORY` 覆写、每次调用 `historyIndex++`」。`historyIndex` 在填充阶段同步递增，缓冲写满时恰好等于 `MAX_HISTORY`，首次覆写命中 index 0（最旧条目），逻辑正确。与 `PolicyEngine` 的差别在于 `MerkleRiskRegistry` 的初始写入也走了同一条会递增游标的路径。 |
| 01-P3-3「实际强制的是 2 天」 | 缺陷 | **不成立**。紧急操作经 `scheduleEmergency` 独立写入 `_emergencyTimestamps`，延迟确为 4 小时。 |
| 01-P3-3「改为 `onlyRoleOrOpenRole`」 | 建议 | **驳回**。会重新打开 `[H-03 FIX]` 关闭的抢跑面。 |
| 01-P3-4「继承链与 `_reentrancyStatus` 对不上」 | 缺陷 | **不成立**。OZ 5.6.1 基类使用 ERC-7201 命名空间存储，占 0 个顺序槽。 |
| 01-P3-4 范围 | 整段头部注释 | 收窄为 `__gap` 数值一处。 |

## 8. 验证

```text
hardhat compile   → COMPILE_EXIT=0   Compiled 12 Solidity files with solc 0.8.26 (evm target: cancun)
hardhat test      → TEST_EXIT=0      526 passing (4m) / 526 passing (526 mocha) / 0 failing
detect-eol.cjs    → 5 个改动文件 CRLF=0，全部 EOL=LF
grep 标记         → 4 处 [AUDIT 2026-12-07 01-*] 注释落位
```

测试基线与批次 A / B 之后一致（526 passing / 0 failing），无回归。

编译期出现一次自伤并已修正：在 `RiskRegistryV2` 的 NatSpec 块中写了 `@openzeppelin/contracts-upgradeable 5.6.1`，solc 将 `@openzeppelin` 解析为自定义文档标签，报 `DocstringParsingError: Documentation tag @openzeppelin/contracts-upgradeable not valid for contracts.`。去掉 `@` 后编译通过。

## 9. 部署影响

| 文件 | 是否影响线上字节码 | 说明 |
|---|---|---|
| `MinimalRiskOracle.sol` | **是** | `transferOwnership` 行为改变：交接后前任不再持有 `OPERATOR_ROLE`。 |
| `PolicyEngine.sol` | **是** | `createPolicyVersion` 索引计算改变；对已部署代理**自愈**，无需额外状态修正。 |
| `FidesOriginTimelock.sol` | 否 | 仅 NatSpec 注释。 |
| `RiskRegistryV2.sol` | 否 | 仅注释；且该合约已标 DEPRECATED。 |
| `ComplianceEngine.sol` | 否 | 仅注释。 |

**本批未执行任何链上写操作。** 合约上线形态（原地升级线上代理 / 全新并行部署 / 先只做角色交接 / 本轮不做链上写操作）仍待用户确认；在确认前不发起任何部署。


## 10. 补充（2026-12-09 第二轮）

### 10.1 新增回归测试

环形缓冲缺陷此前**无任何测试覆盖** —— 现有用例只创建 1–2 个版本，从不触发 wrap，这正是缺陷长期存活的原因。已新增 `apps/contracts/test/PolicyEngine.versionHistory.test.js`，写入 MAX_HISTORY_VERSIONS（50）个版本后断言：

- `versionHistory(0).version == 51` —— 最旧条目被最新版本取代；
- `versionHistory(49).version == 50` —— 修复前会被误伤的「上一条最新记录」完好；
- `versionHistory(50)` 越界 revert —— 长度仍被限制在 50。

该用例在修复前的实现上会失败（`versionHistory(0).version` 仍为 1、`versionHistory(49).version` 变为 51），具备判别力。

全量测试：**527 passing / 0 failing**（基线 526 + 新增 1）。

> 断言写法说明：初版使用 `.to.be.reverted`，在 `@nomicfoundation/hardhat-ethers-chai-matchers` v3 已被废弃并导致用例失败；改为 try/catch 判定越界，不依赖匹配器版本。

### 10.2 修复带来的可观察语义变化

现有用例（`PolicyEngine.rules.test.js:316-317`）以 `versionHistory(currentVersion - 1)` 读取「最新一条版本记录」。该约定在缓冲**未写满**时成立（index = v - 1），写满后不再成立：最新记录会出现在被覆写的最旧槽位上。

- 修复前：wrap 后 `versionHistory(currentVersion - 1)` 恰好能读到最新记录，代价是上一条记录已被静默销毁。
- 修复后：wrap 后 `versionHistory(currentVersion - 1)` 越界 revert，链下消费方必须改为遍历或自行维护游标。

本轮未新增 `getLatestPolicyVersion()` 之类的视图函数（超出本条范围，且会改动合约 ABI）；如需该能力应单独立项。

### 10.3 MinimalRiskOracle 部署状态核实

`DEPLOYED.md:24-26` 将 `MinimalRiskOracle` 列入「**遗留/弃用（勿用于新集成）**」，`packages/config/deployments.json` 中无其条目。因此 01-P3-2 对 `transferOwnership` 的行为变更**不影响任何线上权威合约**。

