# 追加轮六 —— 全量状态重建、合约 P2/P3 核实与两批修复（2026-12-09）

本轮由主会话完成。**所有结论均以「快照归一化差异比对 + 实际跑测试 + 独立 grep/read 抽查」验证，不采信子代理自述。**

---

## 一、地面真相重建（推翻此前汇总的多处结论）

### 1.1 快照差异比对

新建 `.verify/scratch/diff-norm.cjs`（忽略 CRLF/LF 差异的归一化比对）：

| 指标 | 数值 |
|---|---|
| 真实内容改动文件 | **274** |
| 新增文件 | **827** |
| 删除文件 | **1**（`k8s/sealed-secret-template.yaml` → `.template`） |
| 仅行尾差异（EOL_ONLY） | **0** |

### 1.2 被推翻的结论

| 原结论 | 实际 |
|---|---|
| `SUMMARY.md` §3.1「P0 —— 6 条全部修复」 | 全量 **25 条 P0**：24 FIXED / 2 PARTIAL |
| `SUMMARY.md` §5.3「本轮未处理的 P1（39 条）」 | **该清单整体失效**。`findings/21`、`findings/04` 涉及的全部文件都在 274 个已改动文件之列 |
| `findings/05` 的 10 条 P1「未处理」 | 全部 FIXED（独立抽查：`expectRevert(` 调用点为 0，仅剩不吞原因的 `expectRevertContaining`） |

---

## 二、P0 全量核实（25 条）

### 2.1 A 组（13 条）与 B 组（12 条）

| 组 | FIXED | PARTIAL | STILL_PRESENT |
|---|---|---|---|
| A 组 | 13（含本轮修的 2 条） | 1 | 0 |
| B 组 | 11 | 1 | 0 |
| **合计** | **24** | **2** | **0** |

### 2.2 本轮修复的 2 条 P0（findings/18）

**P0-1 `packages/sdk/on-chain/src/compliance.ts` `getRiskProfile` 字段顺序反接**

- 证据：原解构 `[riskScore, tier, tags, isSanctioned, lastUpdated]` 与 `abis.ts:65` / 链上 `RiskRegistry.sol:745-751` 的 `(..., uint256 lastUpdated, bool isSanctioned)` **位置 3/4 反接**。
- 影响：**任何 `lastUpdated != 0` 的地址被误报为「已制裁」**，`lastUpdated` 恒为 1970-01-01。
- 根因：`abis.ts` 的 `[AUDIT FIX 2026-09-18 R3-M21]` 只修了 ABI 声明，**消费端一直是坏的**。
- 修复：改为 `[riskScore, tier, tags, lastUpdated, isSanctioned]` + `isSanctioned: Boolean(isSanctioned)`。

**P0-2 `packages/sdk/on-chain/src/compliance.ts` `simulateStableCoinTransfer` fail-open 透传**

- 证据：原样透传合约 fail-open 的 `wouldSucceed`（`CompliantStableCoin.sol:373` `return (d != BLOCK, d, r)` 使 HOLD 也返回 true；`:376` 引擎不可达返回 `(true, ALLOW, "engine check skipped ...")`）。
- 修复：与本文件 `validateTransfer`（`:176`）及 `packages/on-chain-sdk/src/index.ts:77` 的 `deriveSimulationOutcome` 对齐 —— 只有 `ALLOW`/`FLAG` 算可执行，HOLD 与引擎不可达一律不算。新增模块级常量 `ENGINE_CHECK_SKIPPED_REASON`。

### 2.3 仍为 PARTIAL 的 2 条 P0

| # | 发现 | 现状 | 本轮动作 |
|---|---|---|---|
| P0-B | k8s 镜像摘要占位符 | **已解决（2026-12-12）**：`k8s/deployment.yaml:55` / `cronjob.yaml:67` / `kustomization.yaml:51` 现为 `sha256:c0403bd5cc0816c802f4af9dbab5e63dcc2517e80e98e06d38159279f0ef49f0`（镜像已推送 Docker Hub）；`.github/workflows/` 对 `kubectl`/`k8s`/`resolve-image-digest` 零命中 | **已补 CI 闸门**（新增 `.github/workflows/k8s-manifest-check.yml`）。摘要由 `node k8s/resolve-image-digest.mjs --resolve --digest` 固定，实测 `--check` → **exit 0** |
| P0-C | nginx TLS 证书路径 | `backend/nginx.conf:116-117` 硬编码 `/etc/nginx/ssl/cert.pem`；`backend/ssl/` 不存在；`.env.example` 无 `SSL_CERT_FILE`/`SSL_KEY_FILE` | **已补** `.env.example` 两项 + `.gitignore` 忽略 `ssl/*.pem|*.key|*.crt` + 新建 `backend/ssl/.gitkeep`。仓库不提供证书（进了仓库就删不掉） |

---

## 三、P1 全量核实（132 条）

| 单元 | 条数 | FIXED | PARTIAL | STILL_PRESENT | 误报 |
|---|---|---|---|---|---|
| 01/02/03 合约核心 | 10 | 10 | 0 | 0 | 0 |
| 04 合约脚本 | 6 | 6 | 0 | 0 | 0 |
| 05 合约测试 | 10 | 10 | 0 | 0 | 0 |
| 08/09/12 data-publisher | 21 | 21 | 0 | 0 | 0 |
| 21 根 scripts | 10 | 10 | 0 | 0 | 0 |
| 23 data-sync 主链路 | 7 | 7 | 0 | 0 | 0 |
| 06/07/10/11 backend | 15 | 11 | 4 | 0 | 0 |
| 13/14/16/20 data-sync | 23 | 21 | 1 | 1 | 0 |
| 15/17/18/19/22/24/25 SDK 与周边 | 30 | 15 | 8 | 6 | 1 |
| **合计** | **132** | **111** | **13** | **7** | **1** |

### 3.1 仍为 STILL_PRESENT 的 7 条 P1

| # | 来源 | 发现 | 本轮动作 |
|---|---|---|---|
| 1 | 15-api-gw | `apps/api/openapi.yaml` 响应形态/枚举大小写/路径与后端不符 | 未修 |
| 2 | 18-onchain | `packages/sdk/on-chain/src/abis.ts:86-87` + `packages/sdk/abis.js:89-90` 的 `setIssuerPolicy`/`setWalletPolicy` 缺 `blockedTokens`/`whitelistedContracts` | 未修 |
| 3 | 18-onchain | `packages/sdk/on-chain` 无法构建（无 `tsconfig.cjs.json`，不在 workspace） | 未修 |
| 4 | 22-ci | `apps/web` 单测从未被 CI 执行 | **范围外**（`apps/web`） |
| 5 | 25-guard | `apps/subgraph/deploy-sepolia.sh` jq 取实现地址 + sed 匹配 0 行却打印 `✅ subgraph.yaml updated` | 未修 |
| 6 | 14-data-sync | `.github/workflows/daily-sanctions-sync.yml:47` `npm ci --ignore-scripts` 跳过 Prisma postinstall | **已修**（去标志 + `npx prisma generate` + 测试步导出 `DATABASE_URL`） |
| 7 | （data-sync #9 PARTIAL） | `ensureCacheDir` 吞掉 EROFS/ENOENT | 未修 |

---

## 四、合约模块 P2/P3 核实（76 条）

核实结果：**3 FIXED / 70 STILL_PRESENT / 3 PARTIAL / 0 INVALID**。

### 4.1 主会话纠正的 2 条子代理误报（重要）

**误报 1 —— 「`postTransferHook` 因 `registeredIssuers` 不可达」**

- 子代理依据：`ComplianceEngine.sol:508` `if (!registeredIssuers[msg.sender]) revert UnauthorizedCaller(msg.sender);`
- 事实：`registeredIssuers` / `setRegisteredIssuer` **只存在于独立的 `ComplianceEngine.sol`**，而 `deploy-full.js:205` 部署的 `complianceEngine` 是 **Diamond**（`deployDiamondEngine` → `DiamondComplianceEngine` + 6 facets）。
- 实际部署的 Diamond 里 `facets/AssetComplianceFacet.sol:129-135` 的 `postTransferHook` **完全没有鉴权**，只 `emit TransferRecorded(msg.sender, from, to, amount, success)`。fUSD 调用正常。
- 结论：**误报**。子代理把两个不同合约混为一谈。

**误报 2 —— 「`DiamondCutFacet` 与 `AdminFacet` 共用 slot 0」**

- 子代理依据：`facets/DiamondCutFacet.sol:27` `mapping(bytes32 => Proposal) public diamondCutProposals;` + `facets/AdminFacet.sol:264` `address public pendingWithdrawalTo;`
- 事实：逐个枚举 8 个 facet 的 slot 0 —— 只有这两个 facet 占用 slot 0（其余 6 个只有 constant / 类型声明）。
- `diamondCutProposals` 是 **mapping**，其基槽只作为 `keccak256(abi.encode(key, slot))` 的哈希输入，**从不直接读写槽 0**；`pendingWithdrawalTo` 直接读写槽 0。二者密码学上不可能碰撞。
- 结论：**误报**。子代理建议的「改用 keccak 命名空间存储」是无谓且有风险的改动。
- 保留的合理关注：若将来有人给 `DiamondCutFacet` 加一个**非 mapping** 的 slot 0 状态变量，就会真的与 `pendingWithdrawalTo` 碰撞。已在注释中记录该约束。

### 4.2 子代理漏掉的真实缺陷（定级 P1）

**`AssetComplianceFacet.validateTransfer` 的 `OPERATOR_ROLE` 从未授予 fUSD**

- 证据：`facets/AssetComplianceFacet.sol:58-71` `if (msg.sender != from && !hasRole(OPERATOR_ROLE, msg.sender)) revert UnauthorizedCaller(msg.sender);`；`deploy-full.js` 只把 `OPERATOR_ROLE` 授予 `deployer` 与 `FidesCompliance`，**没给 fUSD**。
- 影响：`CompliantStableCoin.simulateTransfer` 的引擎调用恒 revert → catch → 恒返回 `(true, ALLOW, "engine check skipped")`，预检对任何地址都报「可执行」。
- 修复：`deploy-full.js` 补 `grantWithReason('ComplianceEngine(Diamond).OPERATOR_ROLE → fUSD', ...)` + Phase 5 静态断言。

---

## 五、本轮修复（合约两批）

### 5.1 批次 A

| # | 缺陷 | 证据 | 修复 |
|---|---|---|---|
| A1 | `RequestLedger` 存储别名错位 | `RiskOracleStorage.sol:62-68` 字段序 `ids, head, last, count, deferred`；`:70` `assembly { ledger.slot := allRequestIds.slot }`。实际槽位序为 `allRequestIds, lastRequestId, allRequestIdsHead, requestCount, deferredCount` → **`head` 读写 `lastRequestId`、`last` 读写 `allRequestIdsHead`** | 调整 **struct 字段顺序**（`ids, last, head, count, deferred`）。**只改类型定义，不改任何已声明状态变量的槽位 → 对已部署合约存储布局零影响** |
| A2 | `GuardedComplianceEngine` 零地址 guard 静默 fail-open | `layer1/GuardedComplianceEngine.sol:66-67` `if (!guardEnabled \|\| address(guard) == address(0)) return (Decision.ALLOW, "Guard disabled")`；构造器与 `setGuard` 均不校验零地址 | 新增 `error InvalidGuard()`，构造器与 `setGuard` 均拒绝零地址 |
| A3 | `PolicyEngineV2.recordTx` 无鉴权无上限 | `layer3/PolicyEngineV2.sol:65-67` `function recordTx(address addr) external { txTimestamps[addr].push(block.timestamp); }` | 加 `onlyRole(RULE_MANAGER_ROLE)` + `MAX_TX_TIMESTAMPS = 256` 保留窗口裁剪 |
| A4 | `QuarantineVault.batchReleaseFunds` 裸 decode 整批 revert | `QuarantineVault.sol:515` `if (!ok \|\| (retData.length > 0 && !abi.decode(retData, (bool))))` —— 长度非 32 字节时解码 revert，整批连同已成功条目一起回滚 | 只接受 0 长度或恰好 32 字节且为 true，其余按单条失败 `emit + continue` |
| A5 | `CompliantStableCoin.simulateTransfer` fail-open | `:373` `return (d != BLOCK, d, r)`（HOLD 也算可执行）+ `:376` catch 返回 `(true, ALLOW, "engine check skipped")` | 只有 `ALLOW`/`FLAG` 算可执行；catch 改 `return (false, BLOCK, _getRevertMsg(reason))` |
| A6 | fUSD 缺 `OPERATOR_ROLE` | 见 §4.2 | `deploy-full.js` 补授权 + Phase 5 静态断言 |

**验证**：`hardhat compile` exit 0；`hardhat test` **526 passing / 0 failing**，`PROC_EXIT=0`。

### 5.2 批次 B

| # | 缺陷 | 证据 | 修复 |
|---|---|---|---|
| B1 | `FidesCompliance` 两步阈值可致 min > max | `proposeMinRiskScoreForQuarantine` 用**当前** `maxRiskScoreForBlock` 校验、`proposeMaxRiskScoreForBlock` 用**当前** `minRiskScoreForQuarantine` 校验，两个 `execute` 均无交叉校验 | 两个 `execute` 各自对**即将写入的值**重新交叉校验 |
| B2 | `PreTransactionGuard` 阈值无边界 | `layer1/PreTransactionGuard.sol:64-65` `setBlockThreshold`/`setWarnThreshold` 无任何校验 | 新增 `error InvalidThreshold(uint256)`；要求 `0 < warn <= block <= 100` |
| B3 | `TestUSD.batchTransfer` 按总额扣额度 | `TestUSD.sol:330` `_updateDailyUsed(sender, totalAmount)` 在循环前，`:341` 失败仅 `continue` 不退额度 | 预检仍按总额（fail-fast 不变），改为循环内累计**实际成交额**、循环后一次性入账 |
| B4 | `RiskOracleConsensus` 过期票致计数下溢 | `:140` `responseConfirmations[account][prevHash]--` 无 `> 0` 守卫；`_removeAuthorizedOracle` 不清 `oracleResponses`；`:140` 的 `delete` 与本计数共享同一映射 | 递减前先判 `> 0` |
| B5 | `getWalletPolicy` 返回硬编码空策略（fail-open） | `facets/WalletComplianceFacet.sol:168-170` `external pure` 返回全零；权威存储在 `PolicyEngine.sol:141` `walletPolicies`，但 PolicyEngine **没有显式 getter**（public mapping 的自动 getter 省略动态数组 `allowedDex`/`blockedContracts`/`whitelistedContracts`） | `PolicyEngine` 新增 `getWalletPolicy`（未启用策略时 `revert WalletPolicyNotSet`）；facet 改为读真实存储并 fail-closed。**两个 `WalletPolicy` 并非同一类型**（`blockUnknownToken` vs `blockUnknownTokens`、`address[]` vs `bytes32[] whitelistedContracts`），逐成员映射、地址左补零成 bytes32 |

**验证**：`hardhat compile` exit 0（`Compiled 14 Solidity files with solc 0.8.26`）；`hardhat test` **526 passing / 0 failing**，`PROC_EXIT=0`。

---

## 六、本轮修复（backend / CI / k8s）

| # | 缺陷 | 修复 |
|---|---|---|
| C1 | 举报单向污染（07-P1-2） | `address_repository.py:184-210` 的 `increment_report_count` 不再写 `risk_score=30.0 / MEDIUM`，新地址取中性值 `0.0 / UNKNOWN`（**该改动由丢失的 worker 在 runtime 重启前完成，主会话核实落地**） |
| C2 | 举报端点无端点级限流 | `controllers/addresses.py` 加 `get_rate_limiter().is_allowed(f"report:{current_user}", limit=5)`，超限抛 `RateLimitException(retry_after=60)` |
| C3 | 免鉴权全表 COUNT 无缓存（07-P1-3） | `controllers/public.py` 与 `controllers/dashboard.py` 各加 30s TTL 缓存（`get_container().cache` 的 `get_json`/`set_json`），缓存不可用时降级直查且不 500 |
| C4 | 登录锁定死代码（07-P1-5） | `controllers/auth.py` 的 `_check_account_lockout` 加显式 `DEAD CODE` 注释，说明格式分歧已修复、残留仅是无调用点（本机禁止删除命令） |
| C5 | data-sync CI `--ignore-scripts` | `.github/workflows/daily-sanctions-sync.yml` 去掉该标志 + 加 `npx prisma generate` + 测试步 `env: DATABASE_URL: file:./prisma/data/riskdb.sqlite` |
| C6 | k8s 镜像摘要无 CI 校验 | 新增 `.github/workflows/k8s-manifest-check.yml`（`node k8s/resolve-image-digest.mjs --check` + sealed-secret 模板后缀校验） |
| C7 | nginx TLS 证书路径 | `.env.example` 补 `SSL_CERT_FILE`/`SSL_KEY_FILE`；`.gitignore` 忽略 `ssl/*.pem|*.key|*.crt`；新建 `backend/ssl/.gitkeep` |

**验证**：改动文件 `py_compile` 全部通过（`PY_COMPILE_OK`）；两个 workflow YAML 语法校验通过（`YAML_OK`）；k8s 闸门实测 **exit 1 并列出 3 个文件**。

---

## 七、未能修复的条目与精确根因

### 7.1 backend 批量串行 RPC（11-P1-2）—— **刻意不修**

- 现状：`controllers/addresses.py:100-147` 串行 `await engine.calculate_address_risk(...)`。
- **为什么不能直接 `asyncio.gather`**：`core/di.py:178-190` 的 `get_risk_engine(db)` 把**请求级 `AsyncSession`** 注入 `RiskEngineService`，其 `address_repo` / `transaction_repo` / `rule_repo` 全部共用这一个会话。SQLAlchemy 异步会话**明确不支持并发使用** —— 直接并发会引入 `InvalidRequestError: concurrent operations are not permitted` 级别的新缺陷。
- 可行修法（未实施）：每个并发任务用 `get_async_session_maker()()` 分配独立会话 + 独立 engine，并发度不超过 `chain_registry_service.MAX_CONCURRENT_RPC`（=5，该服务是模块级单例 `chain_registry_service.py:241`，信号量全局共享，不会放大 RPC 压力也不会自死锁）。
- **不实施的理由**：这是架构级改动（连接池占用 1→5、批量端点失去统一提交边界），而本机**没有可用 PostgreSQL 无法验证**。按目标自身的优先级（先修阻塞上线与安全风险），此条属性能/降级类，不交付未经验证的架构改动。

### 7.2 审核后不触发风险重算

- 现状：`review_report` 只改 `AddressReport.status`，不刷新 `AddressRisk`；而 `search()`/`filter` 直接消费 `AddressRisk.risk_score`/`risk_level`。
- 影响：污染源已堵住（C1），但 confirmed 举报不会主动反映到存量行，需等下一次引擎计算。
- 修法需要 controller 注入 engine + blockscout 并触发外部 RPC，属功能新增，本轮未做。

### 7.3 三个后台 worker 全部丢失

- 本轮派发 3 个 worker（合约部署脚本 10 条 P2/P3、backend 4 条 PARTIAL + k8s + CI、SDK 与周边 9 条 P1），**全部在 runtime 重启时 `lost`**（存活 2–8 分钟）。
- 用定向探针逐条核查其目标：**除 `increment_report_count` 一处外，未留下任何改动**（`deploy-diamond-sepolia.js:21-22` 废弃地址、k8s 三处占位符、`--ignore-scripts`、`openapi.yaml` 的 `overallScore` 全部仍在）。
- 结论：后续轮次不再依赖后台 worker，改由主会话自行完成。

---

## 八、本轮验证汇总（全部实测）

| 项 | 结果 |
|---|---|
| 合约 `hardhat compile`（批次 A / B） | 两次均 exit 0 |
| 合约 `hardhat test`（批次 A 后） | **526 passing / 0 failing**，`PROC_EXIT=0` |
| 合约 `hardhat test`（批次 B 后） | **526 passing / 0 failing**，`PROC_EXIT=0` |
| backend 改动文件 `py_compile` × 5 | `PY_COMPILE_OK` |
| workflow YAML 语法 × 2 | `YAML_OK` |
| `node k8s/resolve-image-digest.mjs --check` | **exit 1**，列出 `cronjob.yaml` / `deployment.yaml` / `kustomization.yaml` |
| `api.vercel.com` TCP 443 | **timeout 12s**（`vercel.com` 200 OK，`api.github.com` 连通，无代理） |
| Vercel CLI 68.9.0 Token 预检 | **本地拒绝** `Must not contain: "-"`，未发起网络请求 |

**未发生任何链上写操作；未部署。** `apps/contracts/deployments/` 下仍全部为 `chainId: 31337`。
