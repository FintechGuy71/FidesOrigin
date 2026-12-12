# findings/86 — 终态口径收口与三条证据缺口的核实

（2026-12-12，主会话串行；承接 findings/85）

## 86.1 背景

收口时收到三条针对「是否达到成功上线状态」的证据缺口，逐条用当前权威证据核实。
三条中两条与实测不符，一条是把归档内的历史快照当成了终态。

## 86.2 缺口一：工作区无 `.vercel` 目录，判为未部署

**实测**：全仓递归查找 `.vercel` 目录，结果为空。

**结论：部署不依赖该目录。** 本项目的 Vercel 部署走 GitHub 集成与 Deploy Hook，
没有用 `vercel link` 在本地建立项目关联，因此不会出现该目录。部署证据：

- Vercel `fidesorigin-api` 的部署列表中，`1a8aa99`（main）为 Production / Ready
- 上线后验证脚本对网关与后端实测 7 项全绿

## 86.3 缺口二：链上 `PolicyEngine.complianceEngine()` 仍为 `0x0`

**实测**（独立只读脚本 `.verify/scratch/reverify-p0h-20261212.cjs`，区块 12322404）：

| 项 | 读数 |
|---|---|
| `PolicyEngine.complianceEngine()` | `0xdF36A8b16F064308eeDE21A740FAc4e87b724F0E` |
| `FidesCompliance` 持 Diamond `OPERATOR_ROLE` | true |
| 功能验证 | 干净 `allowed=true / 0`；已制裁 `allowed=false / 100` |

`PolicyEngine` 的 EIP-1967 实现槽仍是 `0x7E2a41B7…3dd2`（2026-09-20 R3），这一点与缺口描述一致；
但**实现槽旧不等于 `complianceEngine` 未接线**——`setComplianceEngine` 写的是代理自己的存储，
P0-H 修复正是通过它完成的。

## 86.4 缺口三：findings/06–25 的 319 条 P2/P3 有 237 条未逐条核实

**实测**：237 是 §25.2 的 2026-12-09 快照，§20–§24 的滚动口径都写着「最新口径见 §25.2 = 237 条」；
终态计数在 §41 —— 319 条全部逐条核实、剩余 0 条。

`findings/75-tally-recomputation-evidence.md:72` 记的终态是 `319 条 P2/P3 全部逐条核实，剩余 0 条`

独立复算脚本 `.verify/scratch/recompute-319.cjs` 只读、可重复运行。

## 86.5 合约 P2/P3 终态更新（02-P2-7 已修）

`findings/83-basefacet-role-admin-reclassified.md:41` 记的仍是 `3 条真缺陷 + 1 条死 API`

02-P2-7（桥跨链时钟比较）已在本轮修复并合并（PR #284，合并提交 `bc900d6`），
因此合约 P2/P3 的 STILL_PRESENT 现为 **2 条真缺陷 + 1 条死 API**：

| 条目 | 状态 |
|---|---|
| 02-P2-7 桥跨链时钟比较 | **已修** —— 新增 `lastSourceTimestamp` 追加在存储末尾，升级安全 |
| 02-P2-8 DiamondCutFacet slot 0 冲突 | 待用户授权 |
| 02-P2-9 `getDailySpent` 忽略 asset 参数 | 待用户授权 |
| 02-P3-4 BaseFacet role-admin | 死 API，不是待修缺陷 |

## 86.6 仍待用户授权的两条及其代价

- **02-P2-8**：修法要把 `diamondCutProposals` 移到 keccak 位置，会让已部署 Diamond 上在飞的 48h 时间锁提案不可达。
- **02-P2-9**：三种修法都有代价 —— 按 (account, asset, dayKey) 重建存储会改已部署布局；
  改接口签名会破坏已部署的 `CompliantStableCoin`；非零 asset 时 revert 会让新旧合约混部署断裂。

两条都属于「改动已部署合约的存储布局或访问控制语义」，不可逆，因此不单方面执行。

## 86.7 本轮交付物

- 本文件（三条证据缺口的核实与合约 P2/P3 终态更新）
