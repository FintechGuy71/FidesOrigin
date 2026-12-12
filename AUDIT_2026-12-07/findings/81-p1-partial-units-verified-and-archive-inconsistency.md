# findings/81 — P1 PARTIAL 的单元级核实与一处归档自相矛盾

（2026-12-12，主会话串行；承接 findings/77 §77.6、findings/79 §79.5）

## 81.1 背景

findings/77 与 findings/79 都记「13 条 P1 PARTIAL 未复算」。本轮不再停留在说明为什么难，
而是按单元核到能核的部分，并发现一处归档内部矛盾。

## 81.2 归档内部矛盾：单元 18 的 3 条 P1

findings/56（单元 18 收口件）记「未修复 3 条 P1，全部集中在孤儿包」——
见 `AUDIT_2026-12-07/findings/56-unit18-onchain-sdk-and-legacy.md:13` 的 `3 条 P1，全部集中在孤儿包`。

但 SUMMARY §43.9 记这 3 条**已全部修复并实证**——见 `AUDIT_2026-12-07/SUMMARY.md:3351` 的 `的 3 条 P1 —— 本轮已全部修复并实证`。
§44.8 的待拍板清单也只保留「是否删除整个包」，并注明 3 条 P1 已修——见 `AUDIT_2026-12-07/SUMMARY.md:3733` 的 `是否删除整个包`。

源码侧与 §43.9 一致：孤儿包 `src/compliance.ts` 已引入 `MerkleRiskRegistryABI`，
`isSanctioned(address, options)` 带 options 形参，`validateTransfer` 已重写。

**结论：findings/56 的「3 条未修复」是 §40 时的状态，已被 §43.9 取代。** 该文件未同步更新，是归档自相矛盾，不是当前缺陷。

## 81.3 已核实为「本单元 P1 全部修复」的单元

| 单元 | 收口件 | 依据 |
|---|---|---|
| 05 合约测试 | findings/29 §1.2 | 10 条 P1 全部 FIXED |
| 09 data-publisher 配置 | findings/46 | P1 各条 FIXED |
| 10 backend ops | findings/47 | 见 `AUDIT_2026-12-07/findings/47-unit10-backend-ops-config-tests.md:36` 的 `P1（4 条）—— 全部 FIXED（同上）` |
| 12 data-publisher 核心 | findings/52 | 见 `AUDIT_2026-12-07/findings/52-unit12-data-publisher-core.md:15` 的 `P1 全部 5 条` |
| 16 data-sync adapters | findings/54 | 见 `AUDIT_2026-12-07/findings/54-unit16-data-sync-adapters-syncers.md:7` 的 `8 条 P1 **全部已确认修复**` |
| 17 packages/sdk 客户端 | findings/55 | 6 条 P1 全部已修复 |
| 18 on-chain SDK | SUMMARY §43.9 | 3 条 P1 全部修复并实证 |
| 20 data-sync 服务层 | findings/41 | P1-1 / P1-2 / P1-3 均 ALREADY_FIXED |
| 23 data-sync 主链路 | findings/57 | 见 `AUDIT_2026-12-07/findings/57-unit23-data-sync-main-sync-chain.md:9` 的 `7 条全部已修` |
| 25 guard-sdk 等 | findings/40 | P1-1 早已修好 |
| 01 合约核心 | findings/72 | 4 条 P1 全部已修 |

即 findings/29 §三 里被记为 PARTIAL 的单元中，**单元 10、17、18、20、25 已逐条核实为全部修复**。

## 81.4 仍未核实的单元

findings/29 §三 把 13 条 PARTIAL 分布在三组：backend 06/07/10/11（4 条）、data-sync 13/14/16/20（1 条）、SDK 与周边 15/17/18/19/22/24/25（8 条）。
扣除本轮已核实的单元后，仍未逐条核实的是 **06、07、11、13、14、15、19、22、24** 共 9 个单元。

因此本轮**仍不给出 P1 PARTIAL 的聚合数字**——但性质已经清楚：
与合约 P2/P3 的 51、findings/06–25 的 237 一样，13 是 findings/29 的**过期快照**，其所属单元此后已被 §26–§43 逐个收口，
且至少一个单元（18）的收口件本身都没同步 §43.9 的修复。

## 81.5 结论

- findings/29 §三 的「13 条 P1 PARTIAL」是过期快照；本轮已逐条核实其中 5 个单元全部修复。
- 单元 18 的收口件 findings/56 与 SUMMARY §43.9 矛盾，以 §43.9 与源码为准。
- 仍不给出聚合数字；剩余 9 个单元需逐条重判才能得到确定值。

## 81.6 本轮交付物

- 本文件（P1 PARTIAL 的单元级核实与归档自相矛盾记录）
