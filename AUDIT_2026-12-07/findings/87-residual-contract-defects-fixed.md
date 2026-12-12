# findings/87 — 残留两条合约缺陷的修复（02-P2-8 / 02-P2-9）

（2026-12-12，主会话串行；承接 findings/86）

## 87.1 背景

findings/86 §86.5 记合约 P2/P3 终态为 2 条真缺陷 + 1 条死 API，两条都涉及已部署 Diamond，
当时归档为待授权项。本轮按授权完成源码修复。

## 87.2 修复前的链上现状核实

读链确认修复不会破坏线上状态：

| 项 | 读数 | 含义 |
|---|---|---|
| Diamond slot 0 / 1 / 2 | 全为 0 | 提现三字段未设置，无在飞提现 |
| `DiamondCutProposed` / `DiamondCutExecuted` | 1 / 1 | 历史上唯一提案已执行，无在飞提案 |
| `AppStorage` base+0 / base+1 | RiskRegistry / PolicyEngine | 已部署布局与当前源码一致 |

## 87.3 02-P2-8 的真实性质

`diamondCutProposals` 是 mapping，数据落在 `keccak256(abi.encode(key, slot))` 派生槽，
**从不直接读写槽 0**；`pendingWithdrawalTo` 直接读写槽 0。二者密码学上不可能碰撞。
所以这不是现存的数据损坏，而是**布局隐患** —— 任一方新增状态变量即会真实碰撞。

## 87.4 02-P2-8 修复

- `DiamondCutFacet`：提案表移到 `keccak256("fidesorigin.diamond.cut.facet.storage")`
- `AdminFacet`：提现三字段移到 `keccak256("fidesorigin.admin.facet.withdrawal.storage")`
- 两侧都用显式 getter 保留原 public 状态变量的选择器与返回类型

## 87.5 02-P2-9 修复

`dailySpent` 按 (account, dayKey) 累加，但限额 `dailyLimit` 按 `issuerPolicies[token]` 配置，
多发行方共用同一个累加器。

- `AppStorage` **末尾**追加 `dailySpentByAsset(account, asset, dayKey)`，不移动任何既有槽位
- `ComplianceCoreFacet` / `AssetComplianceFacet` / `WalletComplianceFacet` 的读写路径改为按 asset 维度
- `dailySpent` 继续写入，作为 `AdminFacet.dailySpent(account, dayKey)` 的账户总账兼容视图
- `getDailySpent(account, asset)` 按 asset 返回；asset 为零地址时回退账户总账
- `AdminFacet` 新增 `dailySpentByAsset(account, asset, dayKey)` 视图

## 87.6 ABI 保持不变

逐项核对编译产物：

| 选择器签名 | 状态 |
|---|---|
| `diamondCutProposals(bytes32) -> (uint256,uint8)` | 未变 |
| `pendingWithdrawalTo() -> (address)` | 未变 |
| `pendingWithdrawalAmount() -> (uint256)` | 未变 |
| `pendingWithdrawalExecuteAfter() -> (uint256)` | 未变 |
| `getDailySpent(address,address) -> (uint256)` | 未变 |
| `dailySpent(address,uint256) -> (uint256)` | 未变 |
| `dailySpentByAsset(address,address,uint256) -> (uint256)` | 新增 |

## 87.7 验证

- `hardhat build` exit 0
- `check-bytecode-size` —— 34 个可部署产物全部在 24576 runtime / 49152 initcode 限额内
- `hardhat test` —— 548 passing / 0 failing

## 87.8 链上未应用及其理由

已部署 Diamond 要应用需 diamondCut（48 小时时间锁 + 部署者私钥）。本轮**不上链**：

- 02-P2-8 当前无数据损坏，应用只换来布局洁净
- 02-P2-9 会改变执法语义并清空当日累计；当前 Sepolia 只有一个发行方
  （`CompliantStableCoin` 自带本地 `dailySpent`，自身限额执法正确），收益低于风险

链上实测无在飞提案，因此若日后决定上链，不会孤立任何提案。

## 87.9 合约 P2/P3 终态

| 条目 | 状态 |
|---|---|
| 02-P2-7 桥跨链时钟比较 | 已修（PR #284） |
| 02-P2-8 DiamondCutFacet slot 0 冲突 | 已修（本轮，源码） |
| 02-P2-9 `getDailySpent` 忽略 asset 参数 | 已修（本轮，源码） |
| 02-P3-4 BaseFacet role-admin | 死 API，不是待修缺陷 |

合约 P2/P3 的 STILL_PRESENT 现为 **0 条真缺陷 + 1 条死 API**。

## 87.10 本轮交付物

- 本文件（两条残留合约缺陷的修复、ABI 核对与验证）
