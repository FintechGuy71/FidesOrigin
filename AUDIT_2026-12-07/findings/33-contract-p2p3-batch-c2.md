# 单元 33 — 合约 P2/P3 批次 C2（findings/02）

- 审计轮次：2026-12-07 审计的延续执行，实际改动日期 2026-12-09
- 范围：`apps/contracts/contracts/` 中 findings/02 标记为 STILL_PRESENT 的条目
- 基线：批次 C1 之后 527 passing / 0 failing
- 本批结果：`hardhat compile` exit 0；`hardhat test` exit 0；**527 passing / 0 failing**（无回归）
- 改动文件行尾：4 个文件改动前后均为 LF（`detect-eol.cjs` 逐个复核，CRLF=0）

## 1. 本批处理结果总表

| 条目 | 位置 | 原判 | 本批结论 |
|---|---|---|---|
| 02-P2-4 | `RiskOracle.sol` `_requestRiskUpdate`；`RiskOracleLite.sol` `requestRiskUpdate` | STILL_PRESENT | **FIXED** |
| 02-P2-5 | `RiskOracle.sol` `syncOwnerRoles` | STILL_PRESENT | **FIXED** |
| 02-P3-2 | `DiamondLoupeFacet.sol`、`AdminFacet.sol` 两处分页 | STILL_PRESENT | **ALREADY_FIXED（findings/29 误判）** |
| 02-P3-5 | `AdminFacet.sol` | STILL_PRESENT | **FIXED** |
| 02-P3-6 | `RiskOracleLite.sol` 解码与延迟处理 | STILL_PRESENT | **FIXED** |

## 2. 02-P2-4 — 操作员可注入任意 DON 源码并改道订阅（已修）

### 2.1 缺陷证据

```solidity
// RiskOracle.sol —— 管理员配置存在但从未被使用
function setGasLimit(uint32 _gasLimit) external onlyRole(ADMIN_ROLE) { gasLimit = _gasLimit; ... }
function setSubscriptionId(uint64 _subscriptionId) external onlyRole(ADMIN_ROLE) { subscriptionId = _subscriptionId; ... }
function setFunctionsSource(RequestType reqType, string calldata source) external onlyRole(ADMIN_ROLE) { functionsSources[reqType] = source; ... }

// _requestRiskUpdate —— 却把调用方传入的值直接转发
bytes32 assignedReqId = _sendRequest(encodedRequest, subscription, gasLimitForRequest, donId);
```

`_resolveSource` 的优先级是「显式传入 > `functionsSources` > 内置默认源」，而 `requestRiskUpdate` 的 `source` 形参对 `OPERATOR_ROLE` 开放。两个后果：

1. 治理批准的订阅可被操作员改道到另一个订阅 / DON；`scripts/lib/chainlink-config.cjs` 对 `CHAINLINK_SUBSCRIPTION_ID` 的校验被绕过。
2. 任意 `OPERATOR_ROLE` 持有者可注入任意 JavaScript 由 DON 执行 —— 含任意外发 HTTP 与伪造结果，再由本合约写入风险注册表。

`packages/config/deployments.json` 记录 `RiskOracle_v2.1 = 0x33B843aEd03B2907236cD379e3B1ac2e4DE7E4dd`，属线上相关问题。

### 2.2 修法

- 显式源码覆写仅 `ADMIN_ROLE` 可用（`RiskOracleLite` 对应 `owner()`）；操作员传空串即走管理员配置的 `functionsSources` 或内置默认源。
- `subscription` / `gasLimitForRequest` 形参保留仅为 ABI 兼容，**不再生效**；`_sendRequest` 一律使用 `subscriptionId` / `gasLimit`。
- 新增 `error InlineSourceOverrideRequiresAdmin()`（`RiskOracleStorage.sol` 与 `RiskOracleLite.sol` 各一份）。

## 3. 02-P2-5 — `syncOwnerRoles` 角色同步不完整（已修）

### 3.1 缺陷证据

构造器授予 4 个角色：

```solidity
_grantRole(DEFAULT_ADMIN_ROLE, msg.sender);
_grantRole(ADMIN_ROLE, msg.sender);
_grantRole(OPERATOR_ROLE, msg.sender);
_grantRole(ORACLE_ROLE, msg.sender);
```

而 `syncOwnerRoles` 只同步 `DEFAULT_ADMIN_ROLE` 与 `ADMIN_ROLE`。后果是双向的：

- **前任**保留 `OPERATOR_ROLE` 与 `ORACLE_ROLE`，可继续 `processPendingQueue`（向注册表写风险档案）、`requestRiskUpdate`（消耗 Chainlink 订阅）、`processDeferredRequests` —— 权限在所有权转移后仍然存活。
- **新任**只拿到 2 个角色，反而无法执行上述操作。

### 3.2 修法

按构造器的完整角色集合对称授予与撤销（4 授予 + 4 撤销）。

> 未连带处理 `authorizedOracles` / `oracleList`：这两者不是角色，且前任可能同时是合法的预言机节点；`removeAuthorizedOracle` 已提供显式移除入口，是否移除属运维策略而非缺陷。

## 4. 02-P3-2 — 分页溢出：findings/29 误判，实际早已修复

findings/29 把本条列为 STILL_PRESENT，但快照对比证明它在此前轮次已修：

```text
$ diff_file.cjs apps/contracts/contracts/facets/AdminFacet.sol
-        uint256 end = offset + limit;
-        if (end > total) end = total;
-        page = new bytes32[](end - offset);
+        // [AUDIT 2026-12-07] 同 ComplianceViews：避免 offset + limit 溢出 panic(0x11)。
+        uint256 available = total - offset;
+        page = new bytes32[](limit < available ? limit : available);
```

`DiamondLoupeFacet.facetsPaginated` 同样已是 `available` 写法。**本条无需改动，状态更正为 ALREADY_FIXED。**

## 5. 02-P3-5 — `IComplianceHistory` 声明的 `quarantineList(uint256)` 在 diamond 上缺失（已修）

### 5.1 缺陷证据

`IComplianceHistory` 声明 5 个成员：

```solidity
function getCheckHistoryLength() external view returns (uint256);
function checkHistory(uint256 index) external view returns (CheckRecord memory);
function getQuarantineListLength() external view returns (uint256);
function quarantineList(uint256 index) external view returns (bytes32);
function quarantinedTxs(bytes32 id) external view returns (QuarantineRecord memory);
```

`AdminFacet` 实际暴露：`getCheckHistoryLength`、`checkHistory`、`getQuarantineListLength`、`getQuarantineListPaginated`、`quarantinedTxs` —— **唯独缺 `quarantineList(uint256)`**。按该接口编码的调用方会从 diamond fallback 拿到「Function does not exist」。

### 5.2 修法

在 `AdminFacet` 的「Mapping Getters」段补上索引访问器，与相邻的 `checkHistory` / `quarantinedTxs` 同一风格：

```solidity
function quarantineList(uint256 index) external view returns (bytes32) {
    return LibComplianceStorage.diamondStorage().quarantineList[index];
}
```

## 6. 02-P3-6 — `RiskOracleLite` 解码 revert 与延迟载荷丢弃（已修）

### 6.1 地址解码把「安全失败」变成整笔 revert

```solidity
if (data.length < 64 + length * 32) return (false, new address[](0));

// Safe to decode
address[] memory addrs = abi.decode(data, (address[]));
return (true, addrs);
```

Solidity 0.8 的 ABI 解码器要求每个 `address` 字的高 96 位必须为零。任一元素不规范，`abi.decode` 就让**整笔调用 revert** —— 本应「安全解码失败并返回 false」的分支变成了整笔交易回滚，整个响应被丢弃。

修法：逐字校验高 96 位并手工组装，任何不规范元素都走 `false` 分支：

```solidity
address[] memory addrs = new address[](length);
for (uint256 i = 0; i < length; i++) {
    uint256 word;
    assembly { word := mload(add(data, add(0x60, mul(i, 0x20)))) }
    if (word >> 160 != 0) return (false, new address[](0));
    addrs[i] = address(uint160(word));
}
return (true, addrs);
```

### 6.2 延迟请求的载荷从未被存储，等于静默作废

```solidity
} else if (paused()) {
    info.fulfilled = true;
    info.deferred = true;   // response 未保存
    deferredCount++;
}

function processDeferredRequests(bytes32[] calldata requestIds) external onlyOperator {
    ...
    info.deferred = false;
    if (deferredCount > 0) deferredCount--;   // 只翻转标记，从不执行载荷
}
```

`RequestInfo` 结构里根本没有 `response` 字段，所以 `processDeferredRequests` 无载荷可处理。

修法：

- 新增 `mapping(bytes32 => bytes) public deferredResponses`。**单独成映射**而不是加进 `RequestInfo`，以保持 `requestInfo(bytes32)` 公共 getter 的返回元组形状不变（既有调用方不受影响）。
- 延迟分支在 `err.length == 0 && response.length > 0` 时保存载荷。
- `processDeferredRequests` 在合约仍暂停时跳过（保持延迟状态）；否则真正执行 `_processRiskResponse` 并 `delete` 释放存储。

## 7. 验证

```text
hardhat compile   → COMPILE_EXIT=0
hardhat test      → TEST_EXIT=0      527 passing (4m) / 527 passing (527 mocha) / 0 failing
detect-eol.cjs    → 4 个改动文件 CRLF=0，全部 EOL=LF
```

测试基线与批次 C1 之后一致（527 passing / 0 failing），无回归。

编译期新增一条良性告警：`RiskOracleLite.sol:221 Unused function parameter gasLimitForRequest` —— 该形参按设计保留为 ABI 兼容，已在代码注释中说明。

## 8. findings/02 剩余 6 条：均需产品/架构决策

| 条目 | 需要的决策 |
|---|---|
| 02-P2-3 队列项在注册表写入失败时仍被消费 | 死信队列（新增存储 + 重试 API）vs 首失败即停（队头阻塞：注册表暂停 / 未授权 ORACLE_ROLE 可恢复，但非法 tier/score 的坏项会永久堵死队列） |
| 02-P2-6 桥中继 quorum 以调用方 `timestamp` 为键 | 改为按消息身份分桶（`sourceChainId, sender, nonce`）+ 桶内载荷一致性校验 —— 结构性改动 |
| 02-P2-7 桥陈旧性拿源链时间戳比本地时钟 | 分离 `lastSourceTimestamp` 并做同类比较 + 可配置容差 —— 新增状态 |
| 02-P2-10 `getDailySpent` 忽略 `asset` 与请求日期 | 存储改 `(account, asset, dayKey)`（存储迁移）vs 接口改 `getDailySpent(account, dayKey)` 并文档化为账户汇总（ABI 破坏） |
| 02-P3-1 桥审批/执行簿记无界增长 | 复用 `rootHistory` 的环形 / TTL 剪枝，并清理 nonce 已被超越的审批桶 —— 需新增状态 |
| 02-P3-4 `BaseFacet` 暴露从未强制的 role-admin 层级 | 实现层级（`onlyRole(getRoleAdmin(role))`，收紧权限）vs 移除 `getRoleAdmin` / `roleAdmin`（ABI 破坏） |

这 6 条都不是「改一行就对」的缺陷：每条都需要在两种语义不同、后果不同的方案之间做产品选择，且多数会改动已部署合约的存储或 ABI。在用户拍板前不动。

## 9. 部署影响

| 文件 | 是否影响线上字节码 | 说明 |
|---|---|---|
| `RiskOracle.sol` | **是** | `RiskOracle` 非可升级（`FunctionsClient` + `ConfirmedOwner` + `AccessControl`，无 UUPS）→ 02-P2-4 / 02-P2-5 需**新部署**才生效；线上 `RiskOracle_v2.1` 不受影响。 |
| `RiskOracleStorage.sol` | **是** | 新增 error（仅 ABI 追加）。 |
| `RiskOracleLite.sol` | **是** | 该合约已标 DEPRECATED；新增 `deferredResponses` 映射属存储布局变更，仅适用于新部署。 |
| `facets/AdminFacet.sol` | **是** | 新增 `quarantineList(uint256)` 需 `diamondCut` 加入对应 selector。 |

**本批未执行任何链上写操作。** 合约上线形态（原地升级线上代理 / 全新并行部署 / 先只做角色交接 / 本轮不做链上写操作）仍待用户确认。

