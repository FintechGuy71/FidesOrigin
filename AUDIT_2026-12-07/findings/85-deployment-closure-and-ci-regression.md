# findings/85 — 网关生产上线、链上状态复核与审计引入的 CI 回归

（2026-12-12，主会话串行；承接 findings/84）

## 85.1 背景

findings/84 §84.6 记「Vercel 网关合并未触发生产部署（限流 `api-deployments-free-per-day`）」。
本轮该缺口已解除：网关生产已跑上 main 的最新构建。

## 85.2 阻塞与解除

限流是 Vercel **账号级**配额（24 小时 100 次），Deploy Hook、网页手动触发与 CLI 触发**都计一次**，
没有任何触发方式能绕过。仓库当时有 24 个开着的 PR，每个都产生预览部署，配额被预览挤占。

用户升级 Vercel Pro 后，用既有 Deploy Hook（`manual-main-deploy`，分支 main）触发，
返回 HTTP 201 与 job state PENDING；约 1 分钟后 `fidesorigin-api` 出现 `d5abe6b`（main）的
**Production / Ready** 记录。此后 main 每次前进都自动产出生产部署。

## 85.3 链上状态独立复核

findings/84 记的是修复当时的回读。本轮用独立只读脚本 `.verify/scratch/reverify-p0h-20261212.cjs`
重新读链（不走修复脚本，避免读到过期结论），区块高度 12322237：

| 项 | 读数 |
|---|---|
| `PolicyEngine.complianceEngine()` | `0xdF36A8b16F064308eeDE21A740FAc4e87b724F0E`（Diamond） |
| `FidesCompliance` 持 Diamond `OPERATOR_ROLE` | true |
| `FidesCompliance.guardEnabled()` | true |
| `FidesCompliance.guard()` | `0xf91Aa2Cf580deCee5e17c456a447b62BD5fe7977` |
| `guard.riskRegistry()` | `0x953f985f38f94d6159c0600d1f15D543895cE896` |
| `guard.VERSION()` | `1.0.0` |

功能验证（授权调用方 = 部署者）复跑结果与 findings/84 §84.4 一致：
干净→干净 `allowed=true, riskScore=0`；已制裁作 from 与作 to 均 `allowed=false, riskScore=100`。

`previewTransaction` 对**非授权调用方不 revert**——它是 view，门禁只在写路径 `evaluateTransaction` 上，
与 findings/84 §84.4 记录的写路径行为一致，不构成新缺陷。

## 85.4 部署者 nonce 增长的来源核实

复核时部署者 nonce 为 3612，比 findings/84 记录时多出 130 余笔，需要确认没有异常使用。
Blockscout v2 的 `filter=from` 列表页是**陈旧**的（最新只到 nonce 3476），
改用 v1 `txlist` 接口后确认全部来源正常：

| nonce 区间 | 目标 | 时间（UTC） | 性质 |
|---|---|---|---|
| 3582–3609 | RiskRegistry `0x953f985f38` | 2026-12-12 02:21–02:27 | 数据发布器批量写风险画像 |
| 3610 | PolicyEngine `0xCA12BB2dad` | 2026-12-12 06:31 | P0-H 修复第一笔 |
| 3611 | Diamond `0xdf36a8b16f` | 2026-12-12 06:31 | P0-H 修复第二笔 |

## 85.5 两个 PR 的合并

| PR | 内容 | 必过检查 | 合并提交 |
|---|---|---|---|
| #284 | 02-P2-7 桥跨链时钟比较修复 | 全部通过（含 hardhat、slither、lint-and-typecheck、pytest、Secret Scan） | `bc900d6` |
| #283 | findings/84 + SUMMARY §72 归档补记 | 全部通过 | `5f5d30b` |

两个 PR 上唯一失败的检查都是 Vercel 预览状态检查，报错为「Deployment rate limited - retry in 24 hours」，
是升级 Pro **之前**的配额限流，不属于必过项；升级后新 PR 的预览部署已恢复正常。

## 85.6 上线后验证

对合并后的生产构建重跑 `.verify/scratch/postlaunch-verify.cjs`，7 项全绿，与 findings/84 §84.7 一致
（后端 `/health`、`/api/v1/public/stats`、`/api/version` 的 401 与脱敏响应体；
网关公开风险查询、受保护端点 401、非法地址 400）。

## 85.7 main 上两个与本次改动无关的失败

| 工作流 | 失败原因 | 判定 |
|---|---|---|
| Production UI Verification | 所有页面请求 `api.studio.thegraph.com` 返回 429，脚本断言「No page obtained live metrics」退出 | 第三方限流；属 `apps/web` 范围外；最早一次失败出现在 `3de4b75`（PR #282，非本次合并） |
| Daily Sanctions Sync（手动触发） | 见 §85.8 | 审计自身引入的 CI 回归，已修 |

## 85.8 审计引入的 CI 回归：测试写死本机绝对路径

`data-sync/test/audit2026-scheduler-prisma-columns.test.js:12` 写死本机路径，改为 `require('@prisma/client')`

该文件随 PR #258 进入 main，是审计阶段新增的测试，属审查范围内。原实现用本机 Windows 绝对路径加载
Prisma 客户端，Linux runner 上必然抛 `Cannot find module`，Daily Sanctions Sync 的 `sync` 作业以退出码 1 失败。

已实测两种引入方式导出的 DMMF 完全一致（8 个模型，`RiskAddress` 的 13 个标量与枚举字段逐一相同），测试语义不变。

本地验证：data-sync 全量 21 文件、165 通过、0 失败、2 跳过。

另一个会话同时提交了 PR #286，做了**逐字节相同**的改动（合并提交 `46571b6f`，结果 blob 同为 `cd295d4f`），
先于本会话的 PR #287 进入 main；两次修复互不冲突，main 上该文件最终为 `require('@prisma/client')`。

## 85.9 本轮交付物

- 本文件（网关生产上线、链上状态复核、PR 合并与 CI 回归修复）
