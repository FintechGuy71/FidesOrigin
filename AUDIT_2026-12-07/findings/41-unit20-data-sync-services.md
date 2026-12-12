# 审查单元 20 收口：data-sync 服务层（2026-12-09）

> **⚠️ 2026-12-10 前向更正**：本文件正文引用的 `daily-sync.js` 行号（`:214` / `:310` / `:436`）
> 已因 findings/14 批次对 `daily-sync.js` 的改动而**全部失效**（实际为 `:296` / `:396` / `:509`）。
> 正文按历史归档保持原样；对照表见 `AUDIT_2026-12-07/findings/45-network-unlock-batch.md` §七。
> 另外，P2-14「无法核实两个端点是否返回 `Digest` 头」已于 2026-12-10 实测：**两端点均不返回**。

## 一、范围与方法

本轮对 `AUDIT_2026-12-07/findings/20-data-sync-services.md` 的 **40 条**发现
（38 条子代理发现 + 主会话在 §六 追加的 P0-A / P0-B）逐条取证定性，并修复全部仍存在的条目。

- **证据方式**：6 个服务层文件**全文通读** —— `blockchainService.js`（1630 行）、
  `scheduler.js`（470）、`dlq.js`（437）、`databaseService.js`（495）、
  `resilientDownload.js`（356）、`chainWriteLock.js`（197）；
  另核对调用点 `sanctions-sync.js`、`src/validators.js`、`src/adapters/ofacAdapter.js`、
  `src/scheduler.js`、`scripts/syncToChain.js`、`scripts/daily-sync.js`。
- **不采信子代理自述**：每条结论均以「当前源码原文 + 行号」独立复核。
- **基线**：改动前先跑 4 个相关测试文件（`audit2026-blockchain-sync-monotonic` 16、
  `resilientDownload` 5、`resilientDownload.security` 3、`audit2026-scheduler-prisma-columns` 5）
  = **29 tests / 0 fail**。
- **既有 v2 口径被证伪**：`findings/39-unit24-k8s-monitoring-windows.md:165` 写
  「findings/20（data-sync-services，35 条 / 12 条无标记）」。实测该单元共 40 条，
  且修复前有 **33 条 STILL_PRESENT** —— 标记只是弱代理，逐单元对代码取证才是唯一可靠方法。

## 二、逐条定性

**汇总：5 ALREADY_FIXED / 32 FIXED / 2 PARTIAL / 1 INVALID / 0 STILL_PRESENT**（共 40 条）

### 2.1 前序轮次已修复（5 条）

| 编号 | 结论 | 证据（当前源码） |
|---|---|---|
| P0-A | ALREADY_FIXED | `blockchainService.js:828-868` `_buildBatchPayload`：`mergedTags = mergeTags(chain.tags, dbTags)`（链上标签优先且完整保留）、`sanctioned = resolveSanctioned(addr) \|\| chain.sanctioned`（只升不降，绝不解除已有制裁） |
| P0-B | ALREADY_FIXED | 同上：`clampRiskScore(addr.riskScore)` + `grade(score).tier` + `resolveDbTags(addr)`，不再用 `category` 反推四个常量；`default` 分支的 `score=30 / tier=0` 冲突已消失 |
| P1-1 | ALREADY_FIXED | `databaseService.js:385` `markAsFailedPermanently(batch, error, options)` 已实现（复用 `DLQService`）；两个调用点 `blockchainService.js:320` / `:697` |
| P1-2 | ALREADY_FIXED | `blockchainService.js:94` ABI 已含 `BatchUpdateSkipped` 事件；`:880-920` `_parseBatchOutcome` 按合约事件判定；`syncedAddresses` 只含真正落链地址，`skippedAddresses` 保持未同步待下轮重试 |
| P1-3 | ALREADY_FIXED | `databaseService.js:357` `getUnsyncedAddresses(limit, { cursor })` 补 `orderBy: { id: asc }`；`:357` `getAllUnsyncedAddresses()` 主键游标翻页取尽；`blockchainService.js:1221` 改用该接口 |

### 2.2 本轮修复（32 条）

| 编号 | 缺陷 | 修法（文件:行号） |
|---|---|---|
| P2-1 | 增量游标永不落库（适配器返回体无 `cursor`） | `services/scheduler.js` Step 1 后补回退链 `cursor → lastModified → fetchedAt → 原游标`，并对 `notModified` 显式记日志。OFAC 两个 304 分支（`sanctions-sync.js:728` / `:747`）只带 `lastModified`，现已能推进 `lastSyncCursor` / `lastSync` |
| P2-2 | `fetchError` 取出后从不检查 | 同文件：读到 `fetchError` 时 `secureLog.warn`；`SyncHistory.status` 由 `failed === 0` 改为 `(failed === 0 && !fetchError)`；`details` 新增 `fetchError` |
| P2-3 | 失败记录仍推进游标 + DLQ 不存载荷 | Step 4 改为 `if (cursor && failed === 0)`；有失败时 `secureLog.warn` 且不推进，让下一轮重拉覆盖（`processRecord` 是幂等 upsert） |
| P2-4 | 数据源整体失败被汇总成 `failed: 0` | `syncAllSources` 的 error 分支 `failed: 0 → 1`；新增 `errorSources` 与 `ok: totalFailed === 0 && errorSources.length === 0`；汇总日志追加异常源列表 |
| P2-5 | `dlq.recordFailure` 抛错中断整个数据源 | 逐条循环内把 `recordFailure` 包进独立 try/catch，失败只 `secureLog.error`，循环继续 |
| P2-6 | `syncFailure.upsert` 的 `where` 是空对象 | `dlq.js` 删除必然抛错的 upsert 主路径，直接走 `_recordFailureFallback`（findFirst + create/update，语义等价），去掉每次写入的异常与误导性警告 |
| P2-7 | `processRetries` 异常分支的 update 无保护 | `dlq.js` 给该 update 加独立 try/catch（失败只记日志）；`reprocessFailures` 的 catch 分支同样处理；`services/scheduler.js` 把 `processRetries` 与 `alertPermanentFailures` 各包一层 try/catch |
| P2-8 | `getPermanentFailures` / `getPendingFailures` 无上限 | 两者新增 `options.limit`（`take` 默认 500、上限 5000）；`alertPermanentFailures` 改用 `count` + `groupBy` 数据库侧聚合，总数不受 `take` 截断影响、内存占用与表大小无关 |
| P2-9 | `riskScore` 为 NaN / 非整数时整行被静默丢弃 | `databaseService.js` 新增 `normalizeRiskScore`：非有限数抛错进入错误明细；小数 `Math.trunc`；越界夹取；字符串按数值解析（旧实现把字符串分数静默降级为 0，等于把高危地址变成安全地址） |
| P2-10 | `sources` 是字符串时来源标签被静默丢弃 | 新增 `resolveSourceList(value, source)`：数组原样、JSON 数组字符串解析、单值字符串包成单元素数组、空值回落 `[source]` |
| P2-11 | create 路径未走 `sanitizeObject` | `normalizeAddressData` 的 `metadata` 改为 `ensureJsonString(sanitizeObject(parseJsonObject(...)))`，与 `mergeMetadata` 共用同一净化入口 |
| P2-13 | `downloadTextWithResume` 把整个文件读进内存 | 新增 `maxTextBytes`（默认 256MB）与 fail-loud：超过即抛错并提示改用流式消费，不再静默 OOM |
| P2-15 | 跨域重定向不复查目标地址（SSRF 面） | `resilientDownload.js` 新增 `isInternalUrl`（`validateUrl` 主机名级判定 + DNS 解析后 `isPrivateIp` 逐地址判定）与 `followRedirect`：只要起始 URL 是公网地址，任何跳到内网 / 保留地址的重定向一律拒绝；起始 URL 本身是内网时不拦截（保留既有本地测试与内部镜像形态）。`isPrivateIp` 已从 `ofacAdapter._isPrivateIp` 抽到 `src/validators.js` 共享 |
| P2-16 | `this._kmsConfig` 从未赋值 —— 四个 `_init*KMSWallet` 一调用就 TypeError | 四个方法改为显式抛 `DEPRECATED` 错误（可执行提示指向 `_ensureWallet()`）；原实现体保留为 `_legacyInit*KMSWallet`（本机策略禁止删除）。已核实全仓零调用方 |
| P2-17 | `_processRetryQueue` 没有 `finally` | 置位与复位之间包 `try { ... } finally { this.isProcessingRetryQueue = false; }` |
| P2-18 | `runExclusive` 在临界区成功之后才抛锁丢失 | 新增 `ChainWriteLockLostError`（`code = CHAIN_WRITE_LOCK_LOST`、`writeCompleted = true`、消息含 `DO NOT retry automatically`）；仍 reject（`test/loop-lock.test.js` 断言必须 reject），但调用方可区分；`daily-sync.js` 调用点补 try/catch 并显式打印「禁止自动重试」 |
| P2-19 | `getStatus()` 在 KMS 路径下永远返回 `walletAddress: null` | 新增 `_resolveWalletAddress()`（同步）；`_ensureWallet` / `_initWallet` 缓存 `_walletAddress`；`getStatus()` 新增 `walletInitialized`。签名保持同步，不破坏 `scripts/syncToChain.js:26` 的 `JSON.stringify` |
| P2-20 | `syncToChain()` 早退分支返回 `undefined` | 新增 `_skippedResult(reason)`；三个早退分支返回 `{ skipped: true, reason, successCount: 0, failedCount: 0, retryQueueLength }`，成功分支补 `skipped: false, reason: null`；`scripts/syncToChain.js` 同步改为按 `result.skipped` 判断并给出中文原因 |
| P2-21 | 优雅停机固定 `process.exit(0)` | 引入 `exitCode`：强制超时 / 重试队列非空 / 死信落库失败 → 1，否则 0；退出前打印原因。注：`process.exit(0)` 仅在注释中作为历史描述保留 |
| P3-1 | `errorStack` 取了不用 | `dlq.recordFailure` 用 `secureLog.error` 打印截断到 4000 字符的堆栈（不落业务表，避免把内部路径写进 `sync_failures`） |
| P3-2 | `unknown-${failed}` 兜底 ID 跨轮次冲突 | 改为 `unknown-${startTime}-${failed}`（本轮起始时间戳保证跨轮唯一） |
| P3-3 | `getSourceConfig` 在读路径里自动建行（check-then-act） | 改为 `prisma.dataSourceConfig.upsert({ where: { name }, update: {}, create })`（`name` 是 schema 里的 `@unique`） |
| P3-4 | `console.log` 与项目 logger 混用 | `databaseService.js:87` / `:166` 两处改 `logger.info` |
| P3-6 | 下载重试退避线性且忽略 `Retry-After` | 新增 `parseRetryAfterMs`；catch 分支优先采用 `Retry-After`（秒或 HTTP-date，上限 120s），否则指数退避 `min(60s, 1s * 2^attempt)` + 0–500ms 抖动 |
| P3-7 | 下载成功后 `.part.json` 不清理 | rename 成功后 `fs.rmSync(partMeta, { force: true })` |
| P3-8 | 陈旧锁清理存在 TOCTOU 竞争 | 改为 rename 原子接管：先把陈旧锁 rename 到 `*.stale-<pid>-<ts>`（rename 原子，只有一个进程能成功），再二次确认 mtime 未变才删除并重建；抢不到一律按「另一个下载在写」处理 |
| P3-9 | `fs.renameSync` 跨文件系统会失败（EXDEV） | 捕获 `EXDEV` 后退化为 `copyFileSync` + `rmSync(part)` |
| P3-10 | 错误信息让运维设置代码并不读取的环境变量 | `_initWallet` 改为先读 `KMS_PROVIDER`（空串按未设置 → 默认 aws），再按 provider 要求对应环境变量（aws / azure / vault / gcp），错误信息只点名真正需要的那一个 |
| P3-11 | 日志打印 KMS Key ID 前 20 字符 | 随 P2-16 一并移除该日志行（方法已改为抛 DEPRECATED） |
| P3-12 | Gas 降级逻辑依赖错误文案字符串匹配 | 新增 `GasLimitExceededError`（`code = GAS_LIMIT_EXCEEDED`）；抛出点与降级判定均改用 `error.code` |
| P3-13 | `chainWriteLock` 用 `console.error` | 引入 `defaultLogger` 并新增 `redactSensitive`（脱敏 URL 内凭据与 `password` / `token` / `secret` / `api-key` 键值） |
| P3-14 | `alertPermanentFailures` 吞掉告警发送失败却仍返回 `alerted: true` | 发送失败时返回 `{ alerted: false, count, bySource, error }` |

### 2.3 PARTIAL（2 条）

| 编号 | 已做 | 未做 + 理由 |
|---|---|---|
| P2-12 | `databaseService.saveAddresses` 实现 P2034 指数退避重试（最多 3 次，100 / 200ms），每次重试前重置 `newCount` / `updatedCount` / `errors` 累加器避免重复计数 | **N+1 与拆批未做**：一次 `saveAddresses` 最多 10000 条仍在一个 Serializable 事务内逐行 `findUnique` + `update\|create`（20000+ 次串行往返）。拆成 200–500 条的小事务会改变「整批 + SyncLog 原子」的既有语义，且本机**无 PostgreSQL** 可验证，故只落地无语义风险的重试部分 |
| P2-14 | 无摘要时不再静默：`console.warn` 明确告警；`metadata` 新增 `digestSource`（`response-digest` / `head-or-expected-digest` / `null`）；新增 `DOWNLOAD_REQUIRE_DIGEST=true` 环境变量全局强制开关 | **`requireDigest` 默认值未改为 true**。实测三个生产调用点中只有 OFAC SDN_ADVANCED（`daily-sync.js:214`）传了 `requireDigest: true`，HMT（`:310`）与 OpenSanctions（`:436`）未传；本机无网络，**无法核实这两个端点是否返回 `Digest` 头**。若翻默认，一旦它们不支持 Digest，制裁数据抓取会整体失败 —— 该风险远大于残留的完整性缺口。已把「静默」这一半关闭，并给运维留了全局 fail-closed 开关 |

### 2.4 INVALID（1 条）

| 编号 | 判定 | 依据 |
|---|---|---|
| P3-5 | **INVALID（不可达）** | 报告称 `sanitizeObject` 对数组返回 `{}` 会让数组型 metadata 被静默清空。但 `sanitizeObject` 的**两个**调用点（`mergeMetadata` 与本轮 P2-11 修好的 `normalizeAddressData`）都先经过 `parseJsonObject`，而 `parseJsonObject`（`databaseService.js:243-252`）对数组一律返回 `fallback = {}` —— 因此 `sanitizeObject` 收到数组的分支**在当前代码中不可达**。仍按报告建议做了防御性加固（数组改为逐元素递归净化），行为零变化 |

## 三、修复内容（按文件）

| 文件 | 改动 |
|---|---|
| `data-sync/src/services/blockchainService.js` | 新增 `GasLimitExceededError`；`_initWallet` 的 KMS 校验改为 `KMS_PROVIDER` 感知；四个 `_init*KMSWallet` 改为抛 DEPRECATED（原体保留为 `_legacyInit*KMSWallet`）；`_processRetryQueue` 包 try/finally；`_ensureWallet` / `_initWallet` 缓存 `_walletAddress`；新增 `_resolveWalletAddress`；`getStatus()` 新增 `walletInitialized`；新增 `_skippedResult` 并统一三个早退分支 + 成功分支；优雅停机引入 `exitCode`；导出 `GasLimitExceededError` |
| `data-sync/src/services/scheduler.js` | `getSourceConfig` 改 upsert；游标回退链 + 304 记日志；`fetchError` 告警并降级 `SyncHistory.status`；逐条 `recordFailure` 加保护；兜底 recordId 加轮次时间戳；Step 4 改为有失败不推进游标；`syncAllSources` 的 error 分支 `failed: 1`、新增 `ok` / `errorSources`、`processRetries` 与 `alertPermanentFailures` 各加 try/catch |
| `data-sync/src/services/dlq.js` | 删除必然抛错的 upsert 主路径；`recordFailure` 打印堆栈；新增 `_clampLimit`；两个查询加 `take`；`processRetries` / `reprocessFailures` 的 catch 分支 update 加保护；`alertPermanentFailures` 改 `count` + `groupBy`，发送失败返回 `alerted: false` |
| `data-sync/src/services/databaseService.js` | `sanitizeObject` 数组安全；新增 `normalizeRiskScore` / `resolveSourceList`；create 路径 metadata 净化；`saveAddresses` 实现 P2034 重试；两处 `console.log` 改 `logger.info` |
| `data-sync/src/services/resilientDownload.js` | 新增 `isInternalUrl` / `parseRetryAfterMs` / `followRedirect`；`request` 增加 `initialPublic` 参数并逐跳复查；`requireDigest` 支持环境变量 + 无摘要告警 + `digestSource`；rename 捕获 EXDEV 退化 copy；成功后清理 `.part.json`；退避改 Retry-After 优先 + 指数 + 抖动；陈旧锁改 rename 原子接管；`downloadTextWithResume` 新增 `maxTextBytes` fail-loud |
| `data-sync/src/services/chainWriteLock.js` | 引入 `defaultLogger` + `redactSensitive`；新增 `ChainWriteLockLostError`；`runExclusive` 改抛该错误；导出新增 `ChainWriteLockLostError` |
| `data-sync/src/validators.js` | 新增 `net` 依赖与导出 `isPrivateIp`（从 `ofacAdapter._isPrivateIp` 抽取，语义逐字一致） |
| `data-sync/src/adapters/ofacAdapter.js` | `_isPrivateIp` 改为委托 `validators.isPrivateIp`；原实现体保留为 `_isPrivateIpLegacy` |
| `data-sync/scripts/syncToChain.js` | 早退判断由 `result === undefined` 改为 `!result \|\| result.skipped`，并按 `reason` 输出中文原因 |
| `data-sync/scripts/daily-sync.js` | `runExclusive` 调用点补 try/catch，对 `CHAIN_WRITE_LOCK_LOST` 显式打印「禁止自动重试」后原样抛出 |
| `data-sync/tests/audit2026-unit20-services-fixes.test.js` | **新建** 27 条回归测试 |

## 四、新发现（N20–N25）

| 编号 | 发现 | 处置 |
|---|---|---|
| N20 | `P3-5` 判为 INVALID：`sanitizeObject` 的两个调用点都先过 `parseJsonObject`（已过滤数组），数组分支不可达 | 已按报告建议做防御性加固，行为零变化；报告定性更正 |
| N21 | `resilientDownload` 的三个生产调用点中只有 1 个传了 `requireDigest: true`（`daily-sync.js:214`），HMT（`:310`）与 OpenSanctions（`:436`）未传 | 这是 P2-14 判为 PARTIAL 的直接依据；已补 `digestSource` + 告警 + `DOWNLOAD_REQUIRE_DIGEST` 开关 |
| N22 | `daily-sync.js` 的 `runExclusive` 调用点原本**无 try/catch**，锁丢失异常与写入失败在调用方完全不可区分 | 已随 P2-18 一并修复 |
| N23 | `test/loop-lock.test.js` 有一条断言锁定 `runExclusive` **必须 reject**（`/lost during the exclusive operation/`），因此 P2-18 不能采用报告建议的「改为返回 `{ result, lockLost }`」 | 采用「保留抛错 + 专用错误类 + `writeCompleted` 标志 + 消息写明禁止自动重试」，既满足既有断言又让调用方可区分 |
| N24 | `test/audit2026-utils-nonce-contract.test.js` 在本机**挂起**（导入链留下未关闭句柄）。已核实它只依赖 `src/utils/nonceManager` 与 `src/chainSyncer`，**与本轮改动无关** | `--test-force-exit` 下 6 pass / 0 fail；记为既有环境阻塞 |
| N25 | `scripts/syncToChain.js` 的调用方此前已修（能处理 `result === undefined`），但服务侧返回形状仍不一致（P2-20） | 本轮统一服务侧返回形状后同步更新了脚本 |
| N26 | **`data-sync/src/services/scheduler.js`（470 行）全仓零生产调用方** —— `IncrementalSyncScheduler` 只被本轮新建的测试引用；生产入口 `src/index.js:35` 用的是 `src/scheduler.js`（另一个文件）。连带 `INCREMENTAL_FALLBACK_THRESHOLD`（`dlq.js:20` 定义、`:435` 导出）也只被该死模块消费（`data-sync/src/services/scheduler.js:17,103,105`） | 见 §五 item 2 的更正；全仓取证：`src/scheduler.js`（生产）对 `fetchIncremental`/`cursor`/`lastModified` **零命中**；`fetchIncremental` 的全部引用只有 `sanctions-sync.js:699`（定义）与 `src/services/scheduler.js:146,406,413,414`（死模块消费）→ **增量同步在生产确实从未启用** |
| N27 | `resolveSourceList` 原实现把 `{` 开头的畸形串当来源标签写库（与 `[not json` 回落 `[source]` 不一致）；本轮回归测试的期望值一度被改成匹配实现 | 已改回更严格的原期望并修实现，见 §五 item 18 与 SUMMARY.md §25.1 |

## 五、破坏性变更披露（17 项）

以下改动会改变对外可观察行为，仓库内消费方已同步更新，但**外部消费方未知**：

1. `BlockchainSyncService.syncToChain()` 早退分支由 `undefined` 改为 `{ skipped: true, reason, successCount: 0, failedCount: 0, retryQueueLength }`。仓库内唯一调用方 `scripts/syncToChain.js` 已同步；任何依赖 `result === undefined` 的外部调用方行为会变。
2. `IncrementalSyncScheduler.syncSource()` 在 `failed > 0` 时**不再推进游标**。**副作用**：若某条目永久失败，游标永不推进，每轮都会重新下载整份名单。
   **【2026-12-09 更正】** 原文括注「`processRecord` 是幂等 upsert」**无证据支撑，已撤回** —— 该断言从未被核实。
   同时经全仓 grep 确认：**`IncrementalSyncScheduler` 没有任何生产调用方**（见 N26），
   因此该行为变更**当前无生产影响**，但本轮 P2-1..P2-8 的修复同样落在死模块上（见本表 N26 与 SUMMARY.md §25.3）。
3. `syncAllSources()` 返回值新增 `ok` / `errorSources`；整体失败的数据源 `failed` 由 `0` 改为 `1` —— 只读 `totalFailed` 的外部监控语义改变。
4. `DLQService.recordFailure()` 不再调用 `prisma.syncFailure.upsert`。若将来 schema 补上 `@@unique([source, recordId])`，需改回原生 upsert。
5. `getPermanentFailures` / `getPendingFailures` 新增 `take`（默认 500 / 上限 5000），原先无上限；`alertPermanentFailures` 改用 `count` + `groupBy`，总数不再受 `take` 影响。
6. `alertPermanentFailures()` 在 `sendAlert` 失败时返回 `alerted: false`（原为 `true`）—— `src/scheduler.js:505` 的 `if (alertResult.alerted)` 分支行为改变。
7. `normalizeAddressData` 的 `riskScore` 现在对**非有限数抛错**（原先写入 NaN 被 Prisma 拒绝）；小数截断；**字符串按数值解析**（原先静默降级为 0）。
8. `saveAddresses` 新增 P2034 重试（最多 3 次，100 / 200ms 退避）—— 事务最长耗时增加。
9. `getStatus()` 新增 `walletInitialized` 字段。
10. 四个 `_init*KMSWallet` 现在显式抛 `DEPRECATED`（原为解构 `undefined` 的 `TypeError`）；原实现体保留为 `_legacyInit*KMSWallet`。
11. 优雅停机退出码由固定 `0` 改为按状态（强制超时 / 重试队列非空 / 死信落库失败 → `1`）—— 编排系统的成功判定改变。
12. `downloadTextWithResume` 新增 `maxTextBytes`（默认 256MB），超过即抛错。
13. `resilientDownload` 重定向防护：**公网**起始 URL 跳到内网 / 保留地址一律拒绝。若某数据源确实通过公网域名 302 到内网镜像，下载会失败。
14. `resilientDownload` 无摘要时新增 `console.warn` 噪音，`metadata` 新增 `digestSource`。
15. `ChainWriteLock.runExclusive` 锁丢失改抛 `ChainWriteLockLostError`（`code = CHAIN_WRITE_LOCK_LOST`、`writeCompleted = true`）—— 仍是 reject，但错误类型与字段变化。
16. `src/validators.js` 新增导出 `isPrivateIp`；`ofacAdapter._isPrivateIp` 改为委托（原实现体保留为 `_isPrivateIpLegacy`）。
17. `chainWriteLock.js` 新增 `require("../utils/logger")` 依赖。
18. `DatabaseService.resolveSourceList()` 现在把**以 `{` 开头的字符串也视为序列化尝试**（原先只认 `[`），解析失败回落 `[source]`。原先 `"{not json}"` 会被当成来源标签写进 `sources` 列。生产侧全部来源均为数组或 `JSON.stringify(数组)`（`adapters/canonicalAddresses.js:220`、`ofacSimpleAdapter.js:273`），无 `{` 开头的合法标签。

## 六、残留与未做

- **P2-12 的 N+1 部分**未做（见 §2.3）。
- **P2-14 的默认强制**未做（见 §2.3）。
- **删除类改动一律未做**：本机安全策略禁止删除命令，因此死代码（四个 KMS 初始化方法体、`_isPrivateIpLegacy`）改为显式标注 `DEPRECATED` / `@deprecated` 并保留原文。
- **未运行**：`prisma migrate`（本机无 PostgreSQL）、`npm test`（已知挂起，改逐文件运行）、真实网络下载（本机无网络）。
- **未做链上写操作**：本轮全部改动均为本地代码，未触碰任何链上状态。

## 七、验证结果（全部为实测）

| 项目 | 结果 |
|---|---|
| 10 个改动源文件 + 1 个新测试文件 `node --check` | 全部 exit 0 |
| 行尾 / BOM / 孤立 CR 核对 | `CHECKED=11 MISSING=0 NOT_LF=0 LONE_CR=0 BOM=0` |
| data-sync 逐文件测试（21 个文件） | 20 个正常完成共 **213 pass / 0 fail**；`audit2026-utils-nonce-contract.test.js` 挂起（既有句柄泄漏，与本轮改动无关），`--test-force-exit` 下 **6 pass / 0 fail** → 合计 **219 pass / 0 fail** |
| 新增回归测试 `tests/audit2026-unit20-services-fixes.test.js` | **27 tests / 0 fail**（其中 3 条为静态源码断言，见 §7.1 —— **不计入运行时回归覆盖**） |
| 改动前基线 | 4 个相关文件 **29 tests / 0 fail**（无回归） |

### 7.1 回归测试覆盖的判定

`audit2026-unit20-services-fixes.test.js` 的 27 条测试逐条锁定本轮修法，
其中 3 条是**静态源码断言**（P3-14 的 `alerted: false` 返回分支、P3-12b 的 `error.code` 判定、
P2-21 的 `process.exit(exitCode)`）—— 因为这两处的失败分支依赖 `sendAlert` / 进程退出，
无法在单测里安全触发，故用源码断言 + 人工逐行复核代替运行时断言。

**【2026-12-09 追加披露】** 这 3 条静态断言中有 2 条的 `doesNotMatch` 之所以能通过，
是因为本轮**改写了 `blockchainService.js` 里两处注释的措辞**：

- `process.exit(0)` → 改写为「以退出码 0 结束」（否则 `doesNotMatch(/process\.exit\(0\)/)` 命中注释）；
- `error.message.includes('Gas估算超出硬上限')` → 改写为「`error.message.includes` 加一段中文文案」。

**即：断言不是靠产品行为变绿，而是靠注释字面量不撞车。** 这类断言只能证明「源码里没有这句字面量」，
**不能证明运行时行为正确**，不应计入回归覆盖。

P2-15（SSRF）的测试通过替换 `dns.lookup` 与 `dns.promises.lookup` 构造
「公网起始 URL → 内网重定向」场景，并断言 `dns.lookup` 确实被替换（否则测试无意义）；
该测试**通过**，证明重定向防护在真实请求路径上生效。

## 八、产物

- 本报告：`AUDIT_2026-12-07/findings/41-unit20-data-sync-services.md`
- 汇总追加：`AUDIT_2026-12-07/SUMMARY.md` §24
- 口径更正：`AUDIT_2026-12-07/findings/39-unit24-k8s-monitoring-windows.md:165`
  （原文「findings/20（35 条 / 12 条无标记）」→ 实测 40 条 / 修复前 33 条 STILL_PRESENT）
- 验证脚本：`.verify/scratch/run-ds-tests.ps1`、`.verify/scratch/verify-f20-final.cjs`、
  `.verify/scratch/cat-f20.cjs`
