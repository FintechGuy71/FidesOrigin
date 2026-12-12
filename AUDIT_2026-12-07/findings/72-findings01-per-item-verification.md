# findings/72 — findings/01（合约核心）逐条核实

（2026-12-12，主会话串行；承接 findings/70、findings/71 与 SUMMARY §8 决策 1「修复范围：全部，含 P3」）

## 72.1 背景

findings/12 与 findings/13 收口后，剩下未逐条处理过的是合约侧 findings/01（14 条）与 findings/03（17 条）。
本轮先核实 findings/01 的 P0 与全部 P1、以及三条 P2。

## 72.2 P0：仍在线，待一张卡片

`FidesCompliance` → engine 调用在已部署系统里恒定 revert —— 生产部署脚本漏了 `OPERATOR_ROLE` 授权。
链上只读实测：`FidesCompliance` **未持有** Diamond 的 `OPERATOR_ROLE`，部署者持有。
这正是本次 P0-H 线上补救卡片要发的第二笔交易（`Diamond.grantRole(OPERATOR_ROLE, FidesCompliance)`）；
与 `PolicyEngine.complianceEngine() == 0x0` 是同一批线上缺口。**卡片未执行前本条仍在线。**

## 72.3 P1（4 条）：全部已修

1. `ComplianceEngine.getCheckHistoryPaginated` 恒定 revert（公开 getter 与 `IComplianceHistory` 对同一选择器声明了不同返回编码）
   → 已修：`apps/contracts/contracts/ComplianceEngine.sol:49` 的 `CheckRecord[] internal _checkHistory;`
   改为 internal 存储 + 显式 struct getter，存储槽位与顺序不变。
2. PolicyEngine 规则集从不被任何执行路径评估（`createRule` / `activateRule` / `rulesHash` 惰性）
   → 已修：`apps/contracts/contracts/PolicyEngine.sol:440` 的 `规则集匹配`
   现在由 `evaluatePolicy` 与唯一执行路径 `_evaluateTransfer` 共用同一份扫描实现。
3. 策略引擎钩子 fail-open（`PolicyEngine.evaluateTransaction` 任何 revert 都会静默关闭执法）
   → 已修：`apps/contracts/contracts/ComplianceEngine.sol:73` 的 `bool public policyEngineHooksEnabled;`
   改为显式开关、默认 false，ADMIN 开启后才接线；不再有「静默失效」路径。
4. `RiskRegistry` / `PolicyEngine` / `RiskRegistryV2` 允许把 UUPS 代理升级到无代码地址而永久砖化
   → 已修：`apps/contracts/contracts/PolicyEngine.sol:290` 的 `require(newImplementation.code.length > 0, "Not a contract");`
   在提案时校验，执行时再复核一次（防提案后 selfdestruct）。

## 72.4 P2（抽查 3 条）

- 环形缓冲写索引差一 → PolicyEngine 侧已修：`apps/contracts/contracts/PolicyEngine.sol:897` 的
  `uint256 writeIdx = (newVersion - 1) % MAX_HISTORY_VERSIONS;`。
  MerkleRiskRegistry 侧经复核本来就是对齐的（`historyIndex` 每次写入都自增，写满后 `% MAX` 命中 index 0 即最旧条目）。
- FidesCompliance 两步阈值 setter 可能以最小值大于最大值收场 → 已修：`apps/contracts/contracts/FidesCompliance.sol:834` 的 `pendingMinRiskScoreForQuarantine < maxRiskScoreForBlock,`
  在 execute 时对即将写入的值重新交叉校验。
- 未鉴权调用方可通过冷却路径增长无上限隔离列表 → **已评估的残留风险**，源码内明确记录不改的理由：`apps/contracts/contracts/ComplianceEngine.sol:36` 的 `读取侧分页、单条写入由调用方自付 gas、无资金风险`
  （未改环形缓冲是因为会改变既有长度查询与分页语义）。

## 72.5 未本轮核实

P2 剩余 2 条（`TestUSD.batchTransfer` 对被跳过的转账仍扣全额日配额、`ComplianceEngine.postTransferHook` 在 UUPS 部署下不可达）
与 P3 全部 5 条，本轮未逐条核实。

## 72.6 口径

findings/01 的 14 条中：P0 仍在线（待卡片）、P1 4 条已修、P2 3 条已核实（2 已修 + 1 已评估残留）、7 条未核实。
