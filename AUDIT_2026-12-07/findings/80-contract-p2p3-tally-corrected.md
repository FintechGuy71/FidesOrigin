# findings/80 — 合约 P2/P3（76 条）逐单元重算：STILL_PRESENT 实为 4 条

（2026-12-12，主会话串行；**更正 findings/76 §76.5**）

## 80.1 被更正的推导

findings/76 §76.5 用「§18 快照往下减」的方式推导合约 P2/P3 的终态，得出 STILL_PRESENT 为 35 条，
见 `AUDIT_2026-12-07/findings/76-p1-residual-and-contract-tally.md:63` 的 `| findings/73 后 | 35 | 3 | 1 | 1 | 1 | 35 |`。

**该推导的前提是错的。** §18 的 51 条 STILL_PRESENT 本身来自各 findings 文件自记的状态，而那些状态已过期。
findings/78 逐条核实 findings/02 的 18 条后，发现其中 11 条其实早已修好——见
`AUDIT_2026-12-07/findings/78-findings02-full-status-and-p2-3-fix.md:33` 的 `已修 11 条、本轮部分修 1 条、已实质缓解 1 条、部分修 1 条、仍存 4 条`。
也就是说 **§18 的 51 在当时就已被高估**，从它往下减得不到真实值。

§18 原始口径见 `AUDIT_2026-12-07/SUMMARY.md:748` 的 `18 FIXED / 4 PARTIAL / 1 PARTIALLY_INVALID / 1 ACCEPTED_RESIDUAL / 1 RESOLVED / 51 STILL_PRESENT`。

## 80.2 逐单元重算

| 单元 | P2/P3 条数 | 终态分布 | STILL_PRESENT |
|---|---|---|---|
| findings/01 合约核心 | 9 | FIXED 6 / ACCEPTED_RESIDUAL 1 / PARTIALLY_INVALID 1 / 误报 1 | **0** |
| findings/02 oracle 与 facets | 18 | 已修 11 / 本轮部分修 1 / 已实质缓解 1 / 部分修 1 / 仍存 4 | **4** |
| findings/03 示例与 mock | 16 | 全部收口（findings/73） | **0** |
| findings/04 部署运维脚本 | 12 | 10 FIXED / 2 ALREADY_FIXED | **0** |
| findings/05 合约测试套件 | 21 | 19 FIXED / 2 PARTIAL | **0** |
| **合计** | **76** | | **4** |

findings/04 的终态依据 `AUDIT_2026-12-07/findings/36-contract-deploy-ops-batch-d.md:346` 的 `findings/04 的 12 条 P2/P3 现为：10 FIXED / 2 ALREADY_FIXED / 0 STILL_PRESENT / 0 PARTIAL`。

## 80.3 聚合口径（逐条核实，非推导）

| 类别 | 条数 |
|---|---|
| FIXED | 62 |
| ALREADY_FIXED | 2 |
| 本轮部分修 | 1 |
| 已实质缓解 | 1 |
| 部分修 | 1 |
| PARTIAL | 2 |
| ACCEPTED_RESIDUAL | 1 |
| PARTIALLY_INVALID | 1 |
| 误报 | 1 |
| **STILL_PRESENT** | **4** |
| **合计** | **76** |

合计校验——62 加 2 加 1 加 1 加 1 加 2 加 1 加 1 加 1 加 4 等于 76，与合约 P2/P3 总数一致。

## 80.4 仍存的 4 条

全部在 findings/02：

| 条目 | 现状 | 不改的理由（findings/78 §78.5） |
|---|---|---|
| 02-P2-7 桥过期判定跨时钟比较 | 已由 L-09 NOTE 记录机理，行为未改 | 改行为需桥侧语义决策 |
| 02-P2-8 DiamondCutFacet slot 0 与 AdminFacet 同槽 | 潜在，当前良性 | 修法要迁移已部署 Diamond 的存储，需 diamondCut |
| 02-P2-9 getDailySpent 忽略 asset 参数 | 仍只返回「今天」的账户总账 | 两种修法都要动已部署 Diamond |
| 02-P3-4 BaseFacet role-admin 层级未强制 | onlyRole 只查 hasRole | 改动会改变已部署 Diamond 的访问控制语义 |

## 80.5 结论

- 合约 P2/P3（76 条）的 STILL_PRESENT 实为 **4 条**，不是 findings/76 §76.5 推导的 35 条。
- 这 4 条**全部**要么触及已部署 Diamond 的存储/访问控制，要么需要桥侧语义决策。
- 与 findings/06–25 的 319 条一样，§18 的 51 是**过期快照**；归档里凡是从该快照往下推的聚合值都不可靠。

## 80.6 本轮交付物

- 本文件（合约 P2/P3 逐单元重算与对 findings/76 §76.5 的更正）
