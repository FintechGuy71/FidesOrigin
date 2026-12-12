# findings/77 — P1 STILL_PRESENT 终态核实（7 条 → 1 条范围外）

（2026-12-12，主会话串行；承接 findings/76）

## 77.1 背景

§14.5 的 P1 口径为「116 FIXED / 13 PARTIAL / 2 STILL_PRESENT / 1 INVALID」，其中 STILL_PRESENT 两条。
该口径只给了结论，没有逐条证据。本轮回到 findings/29 §3.1 的原始 7 条 STILL_PRESENT 清单，逐条核实当前磁盘状态。

## 77.2 七条 P1 STILL_PRESENT 的逐条终态

| # | 发现 | 终态 | 证据 |
|---|---|---|---|
| 1 | apps/api openapi.yaml 响应形态/枚举大小写/路径与后端不符 | 已修 | §14.5 记为「本轮修复」 |
| 2 | SDK ABI 的 setIssuerPolicy / setWalletPolicy 缺 blockedTokens / whitelistedContracts | **已修（本轮核实）** | 见 §77.3 |
| 3 | packages/sdk/on-chain 无法构建（无 tsconfig.cjs.json） | **已修（本轮核实）** | 见 §77.4 |
| 4 | apps/web 单测从未被 CI 执行 | **范围外** | 按用户范围约定不动 |
| 5 | apps/subgraph/deploy-sepolia.sh 假成功 | **已修（本轮核实）** | 见 §77.5 |
| 6 | daily-sanctions-sync.yml 的 npm ci --ignore-scripts | 已修 | §14.5 记为「上一轮已修」 |
| 7 | ensureCacheDir 吞掉 EROFS/ENOENT | **已修** | findings/76 §76.2，含 4 条回归用例 |

**P1 STILL_PRESENT 现为 1 条，且是范围外条目。**

## 77.3 #2 SDK ABI —— 已修

两个 ABI 文件的策略元组都已补齐数组字段：

- `packages/sdk/abis.js:357` 的 `address[] blockedTokens) policy)`
- `packages/sdk/abis.js:360` 的 `address[] whitelistedContracts) policy)`
- `packages/sdk/on-chain/src/abis.ts:149` 的 `address[] blockedTokens) policy)`
- `packages/sdk/on-chain/src/abis.ts:382` 的 `address[] whitelistedContracts) policy)`

## 77.4 #3 on-chain 构建 —— 已修

`tsconfig.cjs.json` 已存在，且构建脚本实际引用它——`packages/sdk/on-chain/package.json:12` 的 `tsc && tsc -p tsconfig.cjs.json && node scripts/write-esm-pkg.cjs`。
包的 `main` / `module` / `types` 分别指向 `dist/cjs`、`dist/esm`、`dist/types`，与双产物构建一致。

## 77.5 #5 subgraph 假成功 —— 已修

脚本头部逐条记录了原 6 处缺陷，其中假成功一条见 `apps/subgraph/deploy-sepolia.sh:14` 的 `无论 sed 是否命中都打印`。
现状是地址同步全部委托给唯一权威实现（写回后逐项校验），且无凭据时显式失败而不是打印成功——见 `apps/subgraph/deploy-sepolia.sh:70` 的 `未找到 Graph Studio 凭据`。

## 77.6 13 条 P1 PARTIAL 是 findings/29 快照，且归档无后续聚合口径

findings/29 §三 按单元组给出 PARTIAL 分布——backend 4 条见 `AUDIT_2026-12-07/findings/29-full-status-rebuild-and-p2p3-verification.md:73` 的 `06/07/10/11 backend`，SDK 与周边 8 条见同文件 `:75` 的 `15/17/18/19/22/24/25 SDK 与周边`，data-sync 1 条。

这 13 条所属的单元此后已被 §26–§41 逐个处理（findings/13、14、15、16、17、18、23 与单元 06–12 的收口件），各节各自报告了本单元的 FIXED / PARTIAL 数。
**但归档里没有一条 post-§29 的 P1 PARTIAL 聚合口径**——与 319 条不同，这一条**本轮未做独立复算**，因为逐单元的 PARTIAL 判定分散在各节且口径不统一。

其中已知的一条被显式判定为「刻意不修」：findings/29 §7.1 的 backend 批量串行 RPC（11-P1-2）——直接并发会撞 SQLAlchemy 异步会话的并发限制，修法需要每任务独立会话（连接池 1→5、批量端点失去统一提交边界），属架构级改动，且本机无 PostgreSQL 无法验证。

## 77.7 结论

- P1 STILL_PRESENT 从 7 条收敛到 1 条，且该条为范围外（apps/web 单测未进 CI）。
- P1 PARTIAL 的 13 条是 findings/29 快照；其单元已被后续各节逐个处理，但归档缺少 post-§29 的聚合口径，本轮未复算。

## 77.8 本轮交付物

- 本文件（P1 STILL_PRESENT 逐条终态与证据）
