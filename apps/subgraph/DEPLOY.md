# FidesOrigin Subgraph 部署指南

## 当前部署状态

| 网络 | 状态 | 版本 | 查询端点 | 说明 |
|------|------|------|----------|------|
| Sepolia | ✅ 已部署并同步 | latest | `https://api.studio.thegraph.com/query/1749664/fidesorigin-sepolia/version/latest` | 2026-10-01 核验：block 11821625，`hasIndexingErrors:false`，riskProfiles 已索引 142 条 |
| Mainnet | ⏳ 占位符 | — | — | 等待合约主网部署后更新 |

> ⚠️ **端点必须用 `version/latest`**：固定版本号（`v0.0.5`、`v0.2.0`）在 Studio 每次
> 重新部署后都会失效并返回 `{"message":"Not found"}`（2026-10-01 实测两者均已 404）。
> `version/latest` 始终指向当前活跃 deployment，与 `apps/web` 前端默认值一致。

## Sepolia 合约地址

> 权威来源：`apps/subgraph/subgraph.yaml` + `networks.json`（本表 2026-10-01 依其校正，
> 原表 startBlock 7,650,000 / FidesCompliance 地址均已过期，且缺 QuarantineVault）。

| 合约 | 地址 | Start Block |
|------|------|-------------|
| RiskRegistry | `0x953f985f38f94d6159c0600d1f15D543895cE896` | 11,550,000 |
| ComplianceEngine | `0xdF36A8b16F064308eeDE21A740FAc4e87b724F0E` | 11,550,000 |
| PolicyEngine | `0xCA12BB2daD2a6D429277823366D8C88a490EDDeA` | 11,550,000 |
| FidesCompliance | `0x2625eA99A0E7D419b8051C4f2B3cC0b5d78d79D5` | 11,550,000 |
| CompliantStableCoin | `0x2245A8FCf6aca017327eA8950Ba510e9596595E9` | 11,550,000 |
| QuarantineVault | `0xa5Db586Fd93F49582405803eaB99C147267EfCbE` | 11,730,000 |

## 实体映射状态

> [P3-2 FIX] 本表已按 `subgraph.yaml` + `schema.graphql` 逐行校正。原表四处错误：
> `PolicyEvaluated` 事件在 6 个 ABI 与合约中都不存在（实际订阅的是 `TransferEvaluated`）；
> 实体名 `FidesRiskProfile` 不存在（实际是 `RiskProfile`，由 RiskRegistry 数据源写）；
> `DailyStats.uniqueAddresses` 的事件源写成 `ComplianceCheck`（实际是 `ComplianceCheckPerformed`）；
> `FidesRule` 的事件源写成 FidesCompliance（实际由 PolicyEngine 的 `RuleCreated`/`RuleUpdated` 写）。

| 实体 | 事件源 | 状态 |
|------|--------|------|
| `RiskProfile` / `RiskProfileUpdate` / `SanctionedAddress` | RiskRegistry.RiskProfileUpdated / RiskProfileRemoved / AddressTagged | ✅ 已映射 |
| `ProtocolStats` | RiskRegistry（`totalSanctioned`）+ ComplianceEngine（检查/拦截/隔离资金） | ✅ 双写入方，见下注 |
| `ComplianceCheck` / `HoldRecord` / `OperationLog` | ComplianceEngine.ComplianceCheckPerformed / TransactionBlocked / TransactionQuarantined / QuarantineReleased / RulePaused / RuleUnpaused | ✅ 已映射 |
| `DailyStats` / `DailyStatsAddress` / `HourlyStats` | ComplianceEngine（同上事件） | ✅ 已映射（uniqueAddresses 由 DailyStatsAddress 去重计数） |
| `Policy` / `PolicyVersion` | PolicyEngine.IssuerPolicySet | ✅ 已持久化 |
| `WalletPolicy` | PolicyEngine.WalletPolicySet | ✅ 已持久化 |
| `PolicyEvaluation` | PolicyEngine.**TransferEvaluated** | ✅ 已持久化 |
| `FidesRule` | PolicyEngine.**RuleCreated / RuleUpdated / RuleActivated / RuleDeactivated** | ✅ 已映射 |
| `FidesComplianceCheck` / `FidesTransactionBlocked` / `FidesTransactionQuarantined` / `FidesAuditLog` | FidesCompliance.TransactionChecked / TransactionBlocked / TransactionQuarantined / EmergencyMode* / RoleGrantedDetailed / RoleRevokedDetailed / WhitelistUpdated | ✅ 已映射 |
| `TokenTransfer` / `TokenTransferBlocked` / `KYCStatus` / `TokenPolicy` | CompliantStableCoin.Transfer / TransferBlocked / KYCStatusUpdated / PolicyUpdated | ✅ 已映射 |
| `QuarantineRecord` / `QuarantineRelease` | QuarantineVault.FundsFrozen / FundsQuarantined / FundsReleased | ✅ 已映射 |
| `GuardCheck` / `GuardBlocked` | — | ⚠️ **schema 中有实体但无任何写入方**：`handleGuardCheck` 只打日志，从不写实体；两者也不在任何数据源的 entities 清单里 |

> **注（`ProtocolStats` 双写入方）**：ComplianceEngine 与 RiskRegistry 的 mapping 都会
> `load('stats') → 改自己负责的字段 → save()`。graph-node 同一区块内 handler 顺序执行且
> `store.set` 立即对后续 `store.get` 可见，故不会互相覆盖（此为静态推理，未实机验证）。
> 两个数据源各自维护不同字段，因此 `ProtocolStats` 已同时声明进两个数据源的 entities 清单。

> **schema 变更（2026-12-09）**：
> - `RiskProfileUpdate.account` 由实体引用 `RiskProfile!` 改为普通字符串 `String!`，
>   并移除 `RiskProfile.updates` 反查 —— 修复物理删除父实体后的悬空引用（P2-7）。
> - `ComplianceCheck.to` / `amount` / `reason` 改为可空 —— `ComplianceCheckPerformed`
>   事件没有这三个字段，原实现写空串/0/复用 checkType（P2-8）。

## 主网部署 Checklist

1. [ ] 部署全部 5 个合约到 Ethereum Mainnet
2. [ ] 记录每个合约的部署地址和部署区块号
3. [ ] 更新 `networks.json` 中 `mainnet` 部分的地址和 startBlock
4. [ ] 在 `subgraph.yaml` 中新增 mainnet 数据源（或复制 sepolia 配置并修改 network 和 address）
5. [ ] 运行 `graph codegen && graph build`
6. [ ] 创建/更新 Subgraph Studio 项目
7. [ ] 部署到 The Graph Network: `graph deploy --studio <subgraph-name>`
8. [ ] 等待同步完成，验证查询端点数据

## 常用命令

```bash
# 生成代码
graph codegen

# 构建
graph build

# 本地测试部署（需要 Graph Node）
graph deploy --node http://localhost:8020/ --ipfs http://localhost:5001 fidesorigin/fidesorigin

# 部署到 Subgraph Studio
graph deploy --studio fidesorigin
```

## 注意事项

- **startBlock**: 设置为合约部署区块号，可加快同步速度
- **主网地址**: 当前 `networks.json` 中 mainnet 地址为 `0x0000...0000` 占位符，部署后必须替换
- **FidesCompliance 地址**: 注意大小写混合（EIP-55 校验），复制时保持原样
- **ABI 文件**: 确保 `./abis/` 目录下的 JSON 与部署合约版本一致

---
*Generated: 2026-06-30*
*Network: Sepolia (active) / Mainnet (pending)*
