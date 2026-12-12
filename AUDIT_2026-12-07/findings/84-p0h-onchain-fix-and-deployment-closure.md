# findings/84 — P0-H 链上修复与部署闭环

（2026-12-12，主会话串行；承接 findings/73、findings/83）

## 84.1 背景

findings/72 §72.2 与 findings/73 §73.2 都记「findings/01 的 P0 仍在线（待卡片）」——
`PolicyEngine.complianceEngine()` 为 0x0、`FidesCompliance` 未持 Diamond `OPERATOR_ROLE`。
本轮该缺口已上链修复并完成部署闭环，本文件补记。

## 84.2 链上修复

两笔 Sepolia 交易，脚本 `.verify/scratch/fix-p0h-live.cjs`：

1. `PolicyEngine.setComplianceEngine(Diamond)` —— 估算 gas 143324，实际 gasLimit 179155
2. `Diamond.grantRoleWithReason(OPERATOR_ROLE, FidesCompliance, "P0-H remediation")` —— 估算 146378

**关键修正**：原脚本第二笔用 `Diamond.grantRole(bytes32,address)`（选择器 `0x2f2ff15d`），
但线上 Diamond **未注册该选择器**——`eth_estimateGas` 直接 revert
`DiamondComplianceEngine: Function does not exist`。AdminFacet 实际暴露的是
`grantRoleWithReason(bytes32,address,string)`（`0x6259e448`）。脚本同时新增
「两笔交易整体预检，任一笔估算失败即中止且不发送」。

## 84.3 链上回读

| 项 | 修复前 | 修复后 |
|---|---|---|
| `PolicyEngine.complianceEngine()` | `0x0` | `0xdF36A8b16F064308eeDE21A740FAc4e87b724F0E` |
| `FidesCompliance` 持 Diamond `OPERATOR_ROLE` | false | true |

## 84.4 功能验证

授权调用方（部署者）下：

| 场景 | 结果 |
|---|---|
| `previewTransaction` 干净地址 → 干净地址 | `allowed=true, riskScore=0` |
| `previewTransaction` 已制裁地址作为 from | `allowed=false, riskScore=100` |
| `previewTransaction` 已制裁地址作为 to | `allowed=false, riskScore=100` |
| `evaluateTransaction`（写路径）干净 | `allowed=true, riskScore=0` |
| `evaluateTransaction`（写路径）已制裁 | `allowed=false, riskScore=100` |

非授权调用方仍 revert `UnauthorizedCaller(address)`（选择器 `0xd86ad9cf`），
但该错误来自 `FidesCompliance` **自身的调用方门禁**，不再是「合约调引擎被引擎拒绝」。

## 84.5 残留观察

`PolicyEngine.evaluatePolicy` 仍以空 revert data 失败。链上部署的是 2026-09-20 R3 实现
（EIP-1967 实现槽 `0x7e2a41B7…3dd2`），规则集求值器的源码修复未上链。
按 findings/01 的核实，`evaluatePolicy` **不在任何执法路径上**，不影响上表判定结果。
要让它工作需升级实现，是另一笔需要私钥的操作。

## 84.6 部署闭环

审计成果此前只存在于无 `.git` 的本地工作区——167 个文件里 120 个与 main 不同、
69 个只在本地、`AUDIT_2026-12-07/` 在 main 上根本不存在。线上跑的是 main，不含任何一条修复。

- PR #258 合并进 main，合并提交 `d5abe6b1`，605 文件 / +83,021 / −10,514
- **Render 后端**：首次自动部署**失败**——审计把 `TRUSTED_PROXIES` 改为生产必填
  （`backend/app/config.py:376-384` 的 `trusted_proxies_empty_in_production`），而 Render 环境变量未设置，
  `validate_security()` 抛错导致 `Exited with status 3`。
  补 `TRUSTED_PROXIES=10.0.0.0/8,172.16.0.0/12,192.168.0.0/16` 后重建成功
  （`Deploy succeeded | Live`，40.1s）。日志 `client_ip: "10.25.89.40"` 印证 Render 对端是 `10.x`。
- **Vercel 网关**：合并未触发生产部署（限流 `api-deployments-free-per-day`）。
  网关是纯代理，后端修复已通过它对外生效。

## 84.7 上线后验证

| 端点 | 结果 |
|---|---|
| 后端 `/health` | 200 `{"status":"healthy","version":"2.0.0"}` |
| 后端 `/api/v1/public/stats` | 200，`risk_addresses_total` 为 5350 |
| 后端 `/api/version` | 401，响应体已变为 `{"code":"UNAUTHORIZED","message":"Request failed"}` —— 审计的「生产环境不外泄异常详情」修复已生效 |
| 网关 `/v1/public/risk-check`（已制裁地址） | 200 `risk_score:100, risk_level:CRITICAL, risk_factors:[sanctioned_list]` |
| 网关 `/v1/public/risk-check`（干净地址） | 200 `risk_score:0, risk_level:UNKNOWN` |
| 网关 `/v1/risk/check`（无密钥） | 401 `Missing API key` |
| 网关 `/v1/public/risk-check`（非法地址） | 400 `Invalid Ethereum address format` |

## 84.8 TRUSTED_PROXIES 的取值依据与限制

Render 的 socket 对端实测是私有 `10.x` 地址；Render **不公布**代理网段，
故取私有地址空间（业界通行推断）。后端 `_get_client_ip` 从右往左取第一个非可信 IP
（`for ip in reversed(ips)`），客户端伪造的最左端不会被采用。

**限制**：Render 边缘是 Cloudflare，XFF 链形如 `<客户端伪造>, <真实客户端>, <Cloudflare>, <Render 代理>`。
从右往左会跳过 Render 代理、停在 **Cloudflare 边缘 IP**——限流按 CF 边缘粒度而非真实客户端粒度。
要拿真实客户端 IP 需改用 `CF-Connecting-IP`（Cloudflare 拒绝客户端自供值），属代码改动，不在本次部署修复范围。

## 84.9 本轮交付物

- 本文件（P0-H 链上修复、功能验证、部署闭环与上线后验证）
