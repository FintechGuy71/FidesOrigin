# findings/78 — findings/02 全部 18 条 P2/P3 逐条终态核实与 02-P2-3 修复

（2026-12-12，主会话串行；承接 findings/76、findings/77）

## 78.1 背景

findings/02 的 P2/P3 共 18 条。§16 批次 C2 只处理了 5 条、另把 6 条标为「均需产品或架构决策」，
**剩下 7 条从未被任何批次触及**。本轮逐条核实当前磁盘状态。

## 78.2 逐条终态

| 条目 | 终态 | 证据 |
|---|---|---|
| 02-P2-1 RequestLedger 存储别名错位 | **已修** | struct 重排为 ids / last / head / count / deferred |
| 02-P2-2 resetConfirmations 下溢 | **已修** | 递减前先判大于 0 |
| 02-P2-3 队列项在写库失败时仍被消费 | **本轮部分修复** | 见 §78.3 |
| 02-P2-4 requestRiskUpdate 忽略管理员配置 | 已修（§16） | — |
| 02-P2-5 syncOwnerRoles 遗留两个角色 | 已修（§16） | — |
| 02-P2-6 桥 quorum 分桶键 | **已实质缓解** | updateHash 现含 sourceChainId / sender / newRoot / timestamp / nonce 全元组，且有 executedUpdates 防重放 |
| 02-P2-7 桥过期判定跨时钟比较 | **仍存（已文档化）** | L-09 NOTE 记录了机理，行为未改 |
| 02-P2-8 DiamondCutFacet slot 0 与 AdminFacet 同槽 | **仍存（潜在）** | 见 §78.5 |
| 02-P2-9 getDailySpent 忽略 asset 参数 | **仍存** | 见 §78.5 |
| 02-P2-10 PolicyEngineV2.recordTx 无鉴权无上限 | **已修** | 加 RULE_MANAGER_ROLE 与上限 |
| 02-P2-11 getWalletPolicy 硬编码空策略 | **已修** | 改读 PolicyEngine 真实存储，未接线则 revert |
| 02-P2-12 GuardedComplianceEngine 零地址 fail-open | **已修** | 构造器与 setGuard 均拒零地址 |
| 02-P3-1 桥簿记无界增长 | **部分修** | approvalCount 执行后已 delete，executedUpdates 仍无界 |
| 02-P3-2 分页助手溢出 | 已修（§16） | — |
| 02-P3-3 PreTransactionGuard 阈值 setter 无边界 | **已修** | 两个 setter 均有 InvalidThreshold 校验 |
| 02-P3-4 BaseFacet role-admin 层级未强制 | **仍存** | 见 §78.5 |
| 02-P3-5 IComplianceHistory 未被 diamond 实现 | 已修（§16） | — |
| 02-P3-6 RiskOracleLite 非规范地址 revert | 已修（§16） | — |

**统计：已修 11 条、本轮部分修 1 条、已实质缓解 1 条、部分修 1 条、仍存 4 条（其中 1 条已文档化）。**

关键证据：

- 02-P2-1 —— `apps/contracts/contracts/RiskOracleStorage.sol:74` 的 `bytes32 last;` 位于 `uint256 head;` 之前，与状态变量声明顺序对齐。
- 02-P2-2 —— `apps/contracts/contracts/RiskOracleConsensus.sol:297` 的 `if (responseConfirmations[account][prevHash] > 0) {`。
- 02-P2-10 —— `apps/contracts/contracts/layer3/PolicyEngineV2.sol:71` 的 `function recordTx(address addr) external onlyRole(RULE_MANAGER_ROLE) {`。
- 02-P2-11 —— `apps/contracts/contracts/facets/WalletComplianceFacet.sol:177` 的 `require(address(s.policyEngine) != address(0), "PolicyEngine not set");`。
- 02-P2-12 —— `apps/contracts/contracts/layer1/GuardedComplianceEngine.sol:46` 的 `if (_guard == address(0)) revert InvalidGuard();`，setGuard 同样校验见同文件 `:184`。
- 02-P3-3 —— 本会话部署到 Sepolia 的 PreTransactionGuard 就是从这份已修源码编译的，链上阈值 80 / 50 落在合法区间内。

## 78.3 本轮修复 02-P2-3

**缺陷**——`processQueue` 在 `try registry.updateRiskProfile(...)` 失败后仍然无条件执行 `state.head++` 与 `state.count--`，
该条制裁更新只留下一条不含载荷的 `BatchQueueItemSkipped`，运营方拿不到 score / tier / tags / isSanctioned，无法重放，更新静默丢失。

**为什么不改成「失败不出队」**——那正是 §16 标注的「死信队列 vs 队头阻塞」取舍：一条 poison-pill 会永久堵住整个队列。
本轮取**不改变队列语义**的方案：新增一个带完整载荷的事件，让失败项可从事件日志重放。

- 事件声明见 `apps/contracts/contracts/RiskOracleResponse.sol:49` 的 `event BatchQueueItemLost(`
- 两处 catch 的发射见 `apps/contracts/contracts/RiskOracleResponse.sol:110` 的 `emit BatchQueueItemLost(`（Error 分支）与同文件 `:116`（未知 revert 分支）

载荷字段为 account / score / tier / isSanctioned / tags / queuedAt / reason，与 `PendingRiskUpdate` 结构体一一对应。
纯增量事件，对既有索引器与调用方零影响。

## 78.4 验证

| 项目 | 结果 |
|---|---|
| `hardhat build` | 退出码 0，仅 4 个文件重编译 |
| `scripts/check-bytecode-size.js` | 退出码 0，34 个可部署产物均在 EIP-170 与 EIP-3860 之内 |
| `hardhat test` 全量 | **548 passing / 0 failing** |

## 78.5 仍存 4 条：本轮不改的理由

| 条目 | 现状 | 不改的理由 |
|---|---|---|
| 02-P2-8 DiamondCutFacet slot 0 | `apps/contracts/contracts/facets/DiamondCutFacet.sol:27` 的 `mapping(bytes32 => Proposal) public diamondCutProposals;` 仍是 slot 0 的普通状态变量 | 当前良性（mapping 基槽不被写），但修法要把已部署 Diamond 的存储迁到 keccak 位置，需 diamondCut + 迁移既有提案 |
| 02-P2-9 getDailySpent | `apps/contracts/contracts/facets/AssetComplianceFacet.sol:183` 的 `function getDailySpent(` 仍丢弃第二参数、只返回「今天」的账户总账 | 两种修法都要动已部署 Diamond：按 (account, asset, dayKey) 重建存储，或改接口签名（会破坏 CompliantStableCoin 的调用方） |
| 02-P3-4 BaseFacet role-admin | `apps/contracts/contracts/facets/BaseFacet.sol:45` 的 `modifier onlyRole(bytes32 role) {` 只查 hasRole，从不查 roleAdmin | 让 onlyRole  consult roleAdmin 会改变已部署 Diamond 的访问控制语义 |
| 02-P2-7 桥跨时钟比较 | `apps/contracts/contracts/FidesBridgeReceiver.sol:145` 的 `if (timestamp + SYNC_TOLERANCE < lastSyncTime) {` 仍把源链时间戳与本链 lastSyncTime 比较 | 已由 L-09 NOTE 记录机理；改行为需桥侧语义决策 |

这四条要么触及已部署 Diamond 的存储/访问控制，要么需要桥侧语义决策，都不是「最小必要改进」。

## 78.6 本轮交付物

- `apps/contracts/contracts/RiskOracleResponse.sol`（新增 BatchQueueItemLost 事件与两处发射）
- 本文件（findings/02 全部 18 条逐条终态与 02-P2-3 修复）
