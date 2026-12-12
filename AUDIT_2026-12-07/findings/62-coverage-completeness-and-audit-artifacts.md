# findings/62 — 覆盖完整性核对、审计期新增文件核查与范围合规取证

**日期**：2026-12-10（UTC）

**在审范围**：745 个源文件。排除 `apps/web`、`packages/ui`、`node_modules`、`backend/.venv`、`.verify`、`.audit-backup-20261207`、`AUDIT_2026-12-07` 与全部构建产物目录。

**本轮改动**：新增 `k8s/redis-networkpolicy.yaml`；修改 `k8s/kustomization.yaml`、`k8s/README.md`、`.gitignore`。2026-12-10 续轮另修改 `k8s/redis.yaml`（镜像按 digest 固定，见 62.5.4）与 `k8s/README.md`（第 2 节补记）。未执行任何链上写操作，未执行任何删除操作，未改动 `apps/web` 与 `packages/ui`。

## 62.0 结论摘要

| 项 | 实测值 |
| --- | --- |
| 在审源文件总数 | 745（新增策略后为 746） |
| 零提及文件（归档前，语料 = 61 份 findings + SUMMARY） | 77 |
| 零提及文件（本文件归档后重算） | 56，全部为已 gitignore 的构建产物 |
| 其中审计前既存、从未被审查 | 4 |
| 其中审计期新增的源文件与测试 | 16 |
| 其中构建与运行产物 | 57 |
| 本轮已修复 | 3（P3-4 于 2026-12-10 续轮补修，见 62.5.4） |
| 新增 P2 | 4 |
| 新增 P3 | 7（编号 P3-6 空缺） |

## 62.1 方法与判据

1. **提及比对**：把 61 份 findings 与 SUMMARY 拼成语料（归档前 1,776,875 字符），对每个在审文件依次尝试完整相对路径、任意两级以上后缀（长度不小于 8）、纯 basename；三级全不命中即判为零提及。
2. **来源判定**：快照 `.audit-backup-20261207` 的 birthtime 为 2026-12-07 1603 UTC。以此为界，mtime 早于该时刻且存在于快照即审计前既存；mtime 晚于该时刻且不在快照即审计期新增。
3. **判据修正**：首轮比对只用 findings 语料，把 3 个已在 SUMMARY 归档的文件误判为缺口。纳入 SUMMARY 后缺口由 80 降为 77。
4. **方法学限制**：提及不等于已审查。本比对只能证明从未被任何归档文本提到，不能证明已被审查。
5. **basename-only 复核**：上一轮顾问指出「152 个 WEAK 命中里可能藏 basename-only 缺口」。本轮逐个复核后 `BASENAME_ONLY=0`，该风险已排除。

## 62.2 覆盖缺口

### 62.2.1 四个接口文件从未被审查

以下 4 个文件 mtime 均为 2026-12-05 2217 UTC（审计前），存在于快照，且在 61 份 findings 与 SUMMARY 中零提及：

- `apps/contracts/contracts/interfaces/IDiamond.sol`
- `apps/contracts/contracts/interfaces/IDiamondCut.sol`
- `apps/contracts/contracts/interfaces/IDiamondLoupe.sol`
- `apps/contracts/contracts/interfaces/IFidesCompliance.sol`

第 5 个 `apps/contracts/contracts/interfaces/IComplianceErrors.sol` 同样未被任何 findings 提及，仅 SUMMARY 提及，本轮一并补审。

SUMMARY 第 2 节「覆盖缺口已全部补齐」在补审前不成立，已在本轮就地更正（见 SUMMARY §48）。

## 62.3 补审结论（5 个接口文件）

### 62.3.1 三个 Diamond 接口：非死代码，无缺陷

- `apps/contracts/contracts/libraries/LibDiamond.sol:4` 导入时命中 `interfaces`
- `apps/contracts/contracts/facets/DiamondCutFacet.sol:12` 声明 `DiamondCutFacet is IDiamondCut`
- `apps/contracts/contracts/facets/DiamondLoupeFacet.sol:7` 声明 `DiamondLoupeFacet is IDiamondLoupe`
- `apps/contracts/contracts/DiamondComplianceEngine.sol:10` 使用 `FacetCut[] memory`

三个接口是 EIP-2535 的标准子集，结构与签名均无缺陷。`IDiamond.sol` 只声明 `DiamondCut` 事件而不声明函数，由 `IDiamondCut.sol` 继承后补齐 `diamondCut`，符合该模式。

### 62.3.2 IFidesCompliance：编译期一致性成立（推翻本轮自身假设）

本轮曾假设生产合约未继承该接口，依据是 `is IFidesCompliance` 的 grep 无命中。逐行核实后推翻：

- `apps/contracts/contracts/FidesCompliance.sol:14` 导入时命中 `interfaces`
- `apps/contracts/contracts/FidesCompliance.sol:26` 在继承列表末尾出现 `ReentrancyGuardUpgradeable`
- `apps/contracts/contracts/FidesCompliance.sol:313` 有 `Interface Implementation` 分节

grep 漏匹配的原因是继承列表较长，`is` 出现在列表开头而非紧邻接口名。调用侧同样一致：

- `apps/contracts/contracts/examples/CompliantSmartWalletBase.sol:38` 声明 `public fidesCompliance`
- `apps/contracts/contracts/examples/MockFidesCompliance.sol:11` 声明 `MockFidesCompliance is IFidesCompliance`

**结论：接口与生产实现之间存在编译期约束，不构成缺陷。**

### 62.3.3 getRiskProfile 选择器重名：已安全降级

- `apps/contracts/contracts/interfaces/IFidesCompliance.sol:31` 的返回元组含 `isSanctioned`，是三元组
- `apps/contracts/scripts/verify-v2.2.js:35` 声明的 v2.2 版本返回 `uint8,uint8,bytes32[],uint256,bool` 五元组

两者选择器相同（只取决于函数名与参数类型）。唯一按裸选择器调用的是：

- `apps/contracts/contracts/RiskRegistryReader.sol:33` 的 `SELECTOR_RISK_PROFILE`

该合约本身已废弃且解码有兜底：

- `apps/contracts/contracts/RiskRegistryReader.sol:4` 已标 `DEPRECATED`
- `apps/contracts/contracts/RiskRegistryReader.sol:19` 的目标地址 `0x7a41abE5B170085fDe9d4e0a3BaD47A70bAC52bc` 属注册表 deprecated 段
- `apps/contracts/contracts/RiskRegistryReader.sol:141` 注释说明 v0.2.1 返回 `uint8,uint8,bytes32[]`

解码用 try/catch，失败则回退到 `_packedProfiles` 手工解包。**结论：重名被安全降级，不构成缺陷。**

### 62.3.4 IComplianceErrors：错误声明重复与签名不一致

`IComplianceErrors.sol` 是文件级错误声明，被 4 个 facet 与 1 个 mock 导入，非死代码：

- `apps/contracts/contracts/facets/ComplianceCoreFacet.sol:9` 导入时命中 `interfaces`
- `apps/contracts/contracts/facets/AdminFacet.sol:10` 导入时命中 `interfaces`
- `apps/contracts/contracts/test/mocks/MockComplianceEngine.sol:7` 导入时命中 `interfaces`

但它未成为唯一来源：

- `apps/contracts/contracts/interfaces/IComplianceErrors.sol:8` 声明 `address caller` 带参版本
- `apps/contracts/contracts/PolicyEngine.sol:207` 声明 `UnauthorizedCaller` 无参版本
- `apps/contracts/contracts/ComplianceEngine.sol:107` 声明 `error UnauthorizedCaller` 带参版本
- `apps/contracts/contracts/ComplianceViews.sol:305` 声明 `error InvalidAddress` 重复版本

**[P3-1]** `PolicyEngine.sol` 的无参版本与 `IComplianceErrors.sol` 的带参版本签名不同，选择器也不同。任何按错误名做解码的链下工具会在两者之间误判。未修：改签名会改变链上 revert 选择器，属产品行为变更。

本轮进一步定位到已发布的 SDK 代码确实存在名字匹配歧义，因此该条不再是纯理论风险：

- `packages/sdk/on-chain/src/compliance.ts:58` 的 `UNAUTHORIZED_CALLER_SELECTOR` 只对应带参签名
- `packages/sdk/on-chain/src/compliance.ts:88` 的 `/UnauthorizedCaller/i.test(message)` 是不区分大小写的名字回退
- `packages/sdk/abis.js:29` 声明 `error UnauthorizedCaller(address caller)`
- `packages/sdk/abis.js:265` 声明 `error UnauthorizedCaller()`
- `packages/sdk/on-chain/src/abis.ts:49` 声明 `error UnauthorizedCaller(address caller)`
- `packages/sdk/on-chain/src/abis.ts:287` 声明 `error UnauthorizedCaller()`

两个 ABI 数组同时携带两种签名，而第 88 行的名字正则对两者都匹配：

- `packages/sdk/on-chain/src/compliance.ts:453` 以 `isUnauthorizedCaller(error)` 判定后抛出该错误类型
- `packages/sdk/on-chain/src/types.ts:218` 定义 `export class UnauthorizedCallerError`

后果是 SDK 会把「引擎按带参签名 revert」与「策略引擎按无参签名 revert」一律归为同一种错误。

**[P3-2]** `InvalidAddress` / `IndexOutOfBounds` / `NotAContract` / `RiskBlocked` 在三处重复声明，`IComplianceErrors.sol` 的单源意图未落实。未修：合并需同时改动 facet 与引擎的 revert 点，风险高于收益。

## 62.4 审计期新增但未归档的源文件与测试（16 个）

以下文件 mtime 晚于快照创建时刻且不在快照中，同时在 61 份 findings 与 SUMMARY 中零提及。

### 62.4.1 已实读并判定（4 个）

**`k8s/redis.yaml`** —— 见 62.5。

**`backend/app/services/risk_metrics.py`** —— **[P2-3]** 进程内计数器模块。写入侧成立：

- `backend/app/services/risk_engine_service.py:24` 导入时命中 `import risk_metrics`
- `backend/app/services/risk_engine_service.py:736` 唯一写入点为 `transaction_persist_failed_total`
- `backend/app/services/risk_engine_service.py:737` 紧随其后是 `logger.error`

error 级日志这一半成立。读取侧完全缺失：

- `backend/app/services/risk_metrics.py:25` 定义 `def snapshot`，全仓无调用点
- `backend/app/services/risk_metrics.py:31` 定义 `def reset`，全仓无调用点
- `backend/app/main.py:476` 的端点清单只到 `api_v1`，没有 metrics 项
- `backend/app/main.py:483` 的健康检查装饰器命中 `tags=[`，也不返回该计数

**因此该 P0 修复所声明的可被监控抓取的信号并未达成，计数器只写不读。** 另外计数器是进程级全局，多 worker 或多副本部署下任何未来暴露都会低报。

未修：暴露该计数需要新增端点或改动健康检查响应形状，属产品决策。

- `backend/app/core/security.py:1045` 把免鉴权路径判定写在 `request.url.path` 上

新增 `/metrics` 若沿用该免鉴权清单会扩大攻击面，因此本轮不擅自实施。

**`scripts/lib/hardhat.cjs`** —— **[P3-7]** 被 8 个根脚本使用，非死代码：

- `scripts/verify-etherscan.js:29` 导入时命中 `getHre`

但在模块加载时就改写进程环境：

- `scripts/lib/hardhat.cjs:25` 赋值 `HARDHAT_CONFIG`
- `scripts/lib/hardhat.cjs:29` 赋值 `requestedNetwork`

任何 require 它的进程都会被副作用影响。未修：把赋值移进 `getHre()` 可能破坏紧随其后的 `hardhat-runtime.cjs` 加载顺序，本机无法验证。

**`apps/contracts/contracts/test/mocks/MockCheckHistory.sol`** —— 分页边界测试桩。

- `apps/contracts/contracts/test/mocks/MockCheckHistory.sol:17` 的 `setHistoryLength` 无访问控制

对测试桩可接受；但该文件位于 `contracts/` 而非 `test/`，会进入主 artifacts 树，部署脚本若枚举 artifacts 需注意。

### 62.4.2 审计期新增的测试与夹具（12 个，本轮已全部运行）

以下 12 个文件均为 `audit2026-*` 测试或其夹具。上一轮仅登记未运行，本轮已全部补跑，结果见 62.8.2。其中 10 个是测试文件，1 个是 helper，1 个是 fixture：

- `apps/contracts/test/audit2026-checkhistory-pagination.test.js`
- `apps/contracts/test/fixtures/legacy-riskregistry-v1.json`
- `apps/contracts/test/shared/storageLayoutGate.js`
- `apps/contracts/test/upgrade-storage-layout.test.js`
- `apps/guard-sdk/src/guard-sdk.test.ts`
- `data-publisher/tests/audit2026-batch-collector-p1.test.js`
- `data-publisher/tests/audit2026-bytes32-truncation.test.js`
- `data-publisher/tests/audit2026-config-secrets-ops.test.js`
- `data-publisher/tests/audit2026-kms-signer-transaction.test.js`
- `data-publisher/tests/audit2026-opensanctions-pagination.test.js`
- `data-sync/test/audit2026-utils-chainlink.test.js`
- `data-sync/tests/audit2026-blockchain-sync-monotonic.test.js`

## 62.5 k8s Redis：新增清单的审查与修复

`k8s/redis.yaml` 是审计期新增的清单（mtime 2026-12-07 1620 UTC），未被任何 findings 归档。它本身是自洽的：口令为 non-optional secretKeyRef（缺失即 Pending，fail-closed）、`runAsNonRoot` 加 `drop ALL` 加 `seccompProfile`、`noeviction`、headless Service，`k8s/README.md` 有完整 Secret 创建说明。

### 62.5.1 [P2-1] Redis 入向无任何策略约束（已修）

证据（每行一个引用）：

- `k8s/networkpolicy.yaml:49` 的 podSelector 只选中 `fidesorigin-data-publisher`
- `k8s/networkpolicy.yaml:50` 的 `policyTypes` 覆盖 Ingress 与 Egress
- `k8s/networkpolicy.yaml:107` 的 `app: redis` 出现在 publisher 的出向规则里，方向相反
- `k8s/networkpolicy-cilium.yaml:37` 的 `endpointSelector` 同样只选 publisher
- `k8s/networkpolicy-cilium.yaml:100` 的 `app: redis` 同样是出向

没有任何策略选中 `app: redis`。结论：Redis 的 6379 端口对本命名空间内任意 Pod 开放（CNI 默认允许时对整个集群开放），口令是唯一防线。

**修复**：新增 `k8s/redis-networkpolicy.yaml`：

- `k8s/redis-networkpolicy.yaml:29` 的 `redis-ingress` 是策略名
- `k8s/redis-networkpolicy.yaml:46` 的 `fidesorigin-batch-sync` 是第二个放行对象

入向只放行两个已知消费者。两者都持有 REDIS_URL，因此不会误封每日同步：

- `k8s/deployment.yaml:31` 的 `fidesorigin-data-publisher` 是 Deployment 副本标签
- `k8s/deployment.yaml:87` 的 `REDIS_URL` 来自 Secret
- `k8s/cronjob.yaml:50` 的 `fidesorigin-batch-sync` 是 CronJob 副本标签
- `k8s/cronjob.yaml:103` 的 `REDIS_URL` 同样来自 Secret

只选中 `app: redis` 意味着改用托管 Redis 时本策略自动失效，无需删除。readiness 与 liveness 用的是 exec 探针，在容器网络命名空间内执行，不经过 Pod 间网络，因此不需要为 kubelet 开入向例外。

穷举两份既有策略的全部选择器后，上述判断无遗漏：

- `k8s/networkpolicy.yaml:68` 的 `k8s-app: kube-dns` 是该文件唯一的另一个 podSelector
- `k8s/networkpolicy-cilium.yaml:39` 的 `app: fidesorigin-data-publisher` 是其唯一 endpointSelector

`app: redis` 在两份既有策略里只出现在出向 `to` 段，`fidesorigin-batch-sync` 不被任何策略选中。唯一选中 `app: redis` 的策略就是本轮新增的 `k8s/redis-networkpolicy.yaml`。

### 62.5.2 [P2-2] CronJob 的 Pod 不受任何 NetworkPolicy 约束（未修）

- `k8s/cronjob.yaml:50` 的 `fidesorigin-batch-sync` 是批处理 Pod 的标签
- `k8s/networkpolicy.yaml:49` 的选择器只匹配 `fidesorigin-data-publisher`

两者不匹配，因此批处理 Pod 完全没有 NetworkPolicy：出向不受限（含数据源 HTTPS、RPC、KMS 与链上写）。该 Pod 每日 UTC 03 时 30 分运行并持有 KMS 签名权限。

未修：为它补一份镜像 `networkpolicy.yaml` 的策略会改变生产同步的出向边界，本机无 kubectl 也无集群，无法验证不会阻断同步。已列为待决策。

### 62.5.3 [P3-3] 口令进入进程参数（未修）

- `k8s/redis.yaml:71` 用 `requirepass` 把口令作为 redis-server 的命令行参数

容器内 `ps` 与 `/proc` 的 cmdline 可见。同文件已为探针规避同类问题：

- `k8s/redis.yaml:89` 的 `REDISCLI_AUTH` 注释说明探针不走命令行口令

标准不一致。未修：改用挂载配置文件需要重写容器启动命令，本机无法验证。

### 62.5.4 [P3-4] 镜像未按 digest 固定（已修）

- `k8s/redis.yaml:66` 原为 `image: redis:7.2-alpine`，只按 tag 固定

而 `k8s/kustomization.yaml` 对 publisher 镜像强制 digest 并要求占位符 fail-closed，供应链姿态不一致。原未修理由是「不得编造镜像摘要，且本机无法解析 registry 摘要」。

**2026-12-10 阻塞已解除。** 经 `http://127.0.0.1:7897` 代理对 Docker Hub registry 做只读解析，`redis:7.2-alpine` 的 manifest 摘要为 `sha256:2f66de68111e64c3927859f158f8e666066dae2b97d9f82770a6f37a5aa1c335`，响应头 `Content-Type` 为 `application/vnd.oci.image.index.v1+json`（多架构索引；固定索引摘要可保留 kubelet 的平台选择）。该值取自 registry 响应头 `Docker-Content-Digest`，不是编造。

已就地改为按 digest 固定并加行尾注释标注来源；行数不变，同文件其余归档引用不受影响。复跑清单检查后仍只报 publisher 的 3 个占位符，未新增失败项。

**残留取舍**：固定摘要后 `7.2-alpine` 的后续补丁版本不再自动被拉取，需要人工更新摘要。

### 62.5.5 [P3-5] AOF fsync 窗口与分布式锁（未修，已由代码证实）

- `k8s/redis.yaml:76` 的 `everysec` 意味着崩溃最多丢 1 秒写入
- `k8s/redis.yaml:82` 的 `noeviction` 只防驱逐，不防丢失
- `k8s/redis.yaml:73` 的 `--appendonly` 开启 AOF，重启会重放日志

上一轮把「锁依赖 Redis 持久性」记为推断。本轮读实了实现，该判断成立：

- `data-publisher/src/publisher.ts:156` 用单键 `redis.set(lockKey, token, { NX: true, EX: ttl })` 取锁
- `data-publisher/src/publisher.ts:100` 的 `lockTtl` 默认 30 秒
- `data-publisher/src/publisher.ts:270` 的续期脚本以 `== ARGV[1] then` 比对 token 后才延长过期时间

锁是纯内存态，从不回读磁盘。`noeviction` 排除了驱逐向量，重启与 AOF 窗口仍在：键一旦丢失，持有者仍以为自己持锁，另一方可立即取锁。清单注释只考虑了 eviction。未修：改 `appendfsync always` 会影响性能，属运维取舍。

### 62.5.6 [P3-8] `chain:write` 锁所有权丢失被检测但不强制执行（未修）

看门狗每 10 秒续期一次，续期失败即判定所有权丢失：

- `data-publisher/src/publisher.ts:274` 记录 `Watchdog lock ownership lost`
- `data-publisher/src/publisher.ts:275` 随即调用 `this.stopWatchdog(resource, token)`

丢失之后没有任何中止动作，在途写入继续执行。`publisher.ts` 里确实有 fencing，但它属于另一套锁：

- `data-publisher/src/scheduler.ts:373` 的 `isLockOwner` 判定的是集群锁
- `data-publisher/src/publisher.ts:791` 的 `Fencing: the caller` 注释写明该回调由集群调度器传入

集群锁带 fencing token，`chain:write` 锁没有。影响有界，因为锁按地址逐个获取：

- `data-publisher/src/publisher.ts:771` 的 `lockManager.acquireLock` 在每个地址的循环体内重新取锁

因此一次丢锁最多影响一个在途的单地址交易，下一个地址会重新取锁。未修：为 `chain:write` 补 fencing 需在有集群的环境回归，本机无法验证。

另：`setLockEnabled` 全仓无调用方，`lockEnabled` 恒为 true，锁路径默认启用；Redis 不可用时取锁抛错而非静默降级。

## 62.6 范围合规取证

### 62.6.1 packages/ui：未被触碰

14 个源文件 mtime 全部为 2026-12-05 2217 UTC；`packages/ui/dist` 的 mtime 为 2026-12-06 1449 UTC，早于快照创建时刻 2026-12-07 1603 UTC。结论：既未修改也未构建。

### 62.6.2 apps/web：审计窗口内发生修改与构建（需用户处置）

实测 `apps/web` 共 433 个文件，其中 61 个文件的 mtime 晚于快照创建时刻。构建证据：

| 路径 | mtime | 含义 |
| --- | --- | --- |
| `apps/web/.next` | 2026-12-10 0015 UTC | Next.js 构建产物目录 |
| `apps/web/out` | 2026-12-10 0015 UTC | 静态导出目录 |
| `apps/web/tsconfig.tsbuildinfo` | 2026-12-10 0014 UTC | TypeScript 增量编译状态 |
| `apps/web/test-results/.last-run.json` | 2026-12-09 1754 UTC | Playwright 运行产物 |

被修改的源文件包括 `app/(default)/page.tsx`、`app/[lang]/(home)/page.tsx`、`app/_lib/site.ts`、`i18n/registry.ts`（33232 字节）、`i18n/dictionaries/` 四个语言文件、`components/legacy/pages/` 多语言页面与 `css/` 六个样式文件。

**这与 apps/web 只读、不修改、不构建的约定冲突。** 两点必须如实说明：

1. **无回滚路径**：快照 `.audit-backup-20261207` 中 `apps/web` 的文件数为 0，这 61 个文件无法回滚（本机无 git，且删除命令被安全策略拒绝）。
2. **归因无法从仓库内确定**：本会话记录的后台任务中没有任何 apps/web 构建任务；被改文件的特征（四语言内容页、样式系统、i18n 字典）更接近官网重建工作而非本轮审查产物。

### 62.6.3 [P2-4] 快照不完整，被审计修改的文件无回滚路径

快照 697 个文件，当前仓库 1521 个文件。以下被审计修改或新增的文件不在快照中：

- `scripts/lib/` 全部 7 个文件（含被 findings/58 与 findings/59 修改的 `ops.js`）
- `packages/sdk/src/` 的 7 个测试文件与 `vitest.config.ts`
- `k8s/redis.yaml`、`k8s/kustomization.yaml`、`k8s/resolve-image-digest.mjs`
- `.github/dependabot.yml`、`.github/workflows/k8s-manifest-check.yml`
- `docs/`（137 个）、`assets/`（7 个）、`LICENSE`

由于本机无 git 且删除被禁，快照是唯一回滚手段，因此这些文件**没有回滚路径**。未修：快照为只读，且本机禁止删除或移动。

## 62.7 仓库卫生

### 62.7.1 未被 gitignore 的运行产物（已修）

`test-results/.last-run.json`（仓库根）与 `apps/web/test-results/.last-run.json` 此前不被任何规则覆盖（根 `.gitignore` 只有 `**/.latest.json`，不匹配 `.last-run.json`）。本轮已加入 `test-results/` 规则：

- `.gitignore:31` 新增 `Playwright` 注释行

该引用只有人工证据：核验器的扩展名白名单不含 `.gitignore`，因此它不会被自动核验（findings/62 的自动引用数因此是 57 而不是 58）。已用 grep 独立确认第 31 行是注释行、第 32 行是 `test-results/`。

### 62.7.2 已被正确忽略的产物（无需处理）

- `apps/contracts/deployments/*` 覆盖 52 个 `chainId=31337` 的部署产物
- `apps/subgraph/generated/` 覆盖 6 个 codegen 产物
- `*.log` 覆盖 `apps/contracts/.baseline-test.log`
- `__pycache__/` 覆盖 `apps/contracts/scripts/__pycache__/`
- `backend/.gitignore` 的 `.pytest_cache/` 覆盖 `backend/.pytest_cache/`

### 62.7.3 部署产物核实：无任何真实链写操作

部署目录共 54 个 JSON，其中 52 个 `chainId=31337` 且 `network=hardhat`（含 `hardhat-latest.json`），另 2 个为 `r3-redeploy.json` 与 `r3-upgrade-proposals.json`。全目录扫描 `11155111` 命中数为 0。写入点与读取侧均已加固：

- `apps/contracts/test/DeploymentScriptSafety.test.js:37` 用 `mkdtempSync` 写系统临时目录
- `apps/contracts/test/DeploymentScriptSafety.test.js:56` 断言 `record.chainId`
- `apps/contracts/scripts/deploy-merkle-sepolia.js:328` 以 `31337n` 判定本地链
- `apps/contracts/scripts/deploy-merkle-sepolia.js:340` 对非本地链校验 `11155111n`
- `apps/contracts/scripts/deploy-merkle-sepolia.js:112` 的本地候选含 `DiamondComplianceEngine`

## 62.8 本轮修复与验证

### 62.8.1 改动清单

| 文件 | 动作 | 内容 |
| --- | --- | --- |
| `k8s/redis-networkpolicy.yaml` | 新增 | Redis 入向 NetworkPolicy，1969 字节 |
| `k8s/kustomization.yaml` | 修改 | resources 增加一项，1806 字节 |
| `k8s/README.md` | 修改 | 第 5 节补充策略说明 |
| `.gitignore` | 修改 | 新增 `test-results/` 规则 |

### 62.8.2 验证结果（全部实测）

| 验证 | 结果 |
| --- | --- |
| pyyaml 解析新增策略 | 1 个文档，kind=NetworkPolicy，name=redis-ingress，podSelector 为 app=redis，policyTypes 为 Ingress，入向两个 podSelector，端口 6379 TCP；BOM=false，CRLF=0，结尾换行 |
| pyyaml 解析 kustomization | 1 个文档，resources 共 11 项且含新增策略；BOM=false，CRLF=0，结尾换行 |
| 占位符校验 | exit 1，列出同样 3 个文件（cronjob / deployment / kustomization），未引入新失败 |
| 5 个根级测试全量 | 51 passed / 0 failed / 0 skipped，exit 0 |
| 部署产物链 ID 扫描 | 52 个 `chainId=31337`，`11155111` 命中 0 |
| 覆盖缺口重算（本文件归档后） | 56，全部为已 gitignore 的构建产物（51 个 hardhat 部署记录加 5 个 subgraph codegen 产物） |
| 10 个审计期新增测试文件（上一轮仅登记） | 98 个用例全部通过，0 失败，0 跳过，四个运行器均 exit 0；断言 298 条，skip 标记 0，平凡断言 0 |

### 62.8.3 未验证项

- 未在真实集群执行 `kubectl apply -k k8s/`（本机无 kubectl、无集群）
- 未运行 backend pytest（本轮未改 backend 代码，沿用 findings/49 的 222 passed / 3 skipped）
- 10 个审计期新增测试文件已补跑（见 62.8.2）；「断言是否被放宽」无法与审计前版本比对，因为这些文件不在快照中，本轮用的判据是断言密度与零 skip 标记
- 未运行合约全量套件（本轮只跑了 2 个新增文件，见 62.8.2）

## 62.9 未覆盖范围与残余风险

1. **提及比对不是审查证明**：归档前的 77 个零提及文件里，只有 5 个接口文件与 4 个审计期新增源文件被本轮实读；其余为构建产物或仅登记。本文件归档后重算剩 56 个，全部是已 gitignore 的构建产物。
2. **10 个审计期新增测试文件已补跑并全部通过**，但「断言是否被放宽」无法与审计前版本比对（这些文件不在快照中）。本轮判据是断言密度 298 条、skip 标记 0、平凡断言 0。
3. **apps/web 的 61 个被改文件未审查**（范围外），且无回滚路径。
4. **CronJob 的 NetworkPolicy 缺口未修**（P2-2）。
5. **risk_metrics 的可观测性缺口未修**（P2-3）。
6. **快照不完整导致的回滚缺口未修**（P2-4）。
7. **6 条 P3 未修**（P3-1 至 P3-3、P3-5、P3-7、P3-8，编号 P3-6 空缺），原因均为改动会变更链上或生产行为，或本机无法验证。P3-4 已于 2026-12-10 修复，见 62.5.4。

## 62.10 待决策

1. **apps/web 的 61 个被改文件如何处置** —— 是否需要回滚；若需要，回滚源在哪里（快照无 apps/web，本机无 git）。
2. **P2-2 是否补 CronJob 的 NetworkPolicy** —— 需在有集群的环境验证不会阻断每日同步。
3. **P2-3 如何暴露 risk_metrics** —— 新增带鉴权的 metrics 端点、并入现有监控路径，或接受只写不读。
4. **P3-1 是否统一 UnauthorizedCaller 签名** —— 会改变链上 revert 选择器，需确认无链下解码方依赖当前选择器。
5. **P3-3 与 P3-5 是否调整 Redis 清单** —— 口令改为配置文件、appendfsync 策略。P3-4（镜像按 digest 固定）已于 2026-12-10 修复，见 62.5.4。
6. **P3-7 是否把 scripts/lib/hardhat.cjs 的环境赋值移入 getHre** —— 需在有 hardhat 的环境回归 8 个调用方。
7. **P3-8 是否为 `chain:write` 锁补 fencing** —— 需在有集群的环境回归；影响有界（锁按地址获取），但互斥保证目前是建议性的。
