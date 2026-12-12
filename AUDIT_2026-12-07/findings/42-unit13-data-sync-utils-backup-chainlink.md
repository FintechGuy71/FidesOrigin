# 审查单元 13 收口：data-sync 工具层 / 备份 / Chainlink（2026-12-09）

## 一、范围与方法

本轮对 `AUDIT_2026-12-07/findings/13-data-sync-utils-backup-chainlink.md` 的 **24 条**发现
（1 条 P0 + 16 条 P2 + 7 条 P3）逐条取证定性。

- **证据方式**：对报告引用的每一处 `文件:行号` 独立复核当前磁盘源码，
  不采信归档里的「修复标记」（`triage-p2p3-v2.cjs` 实测该单元 11 条无标记，
  与本轮实测的 11 条 STILL_PRESENT 完全吻合 —— 再次印证标记只是弱代理）。
- **覆盖文件**：`src/utils/{config,errors,healthCheck,logger,lock,nonceManager,gracefulShutdown}.js`、
  `src/backup.js`、`chainlink-automation.js`。
- **P0 先验**：`NonceManager` API 失配（`getNonce`/`confirmNonce`/`syncNonce` 在实现中不存在）
  已在此前批次修复，本轮复核确认。

## 二、24 条逐条定性

### 2.1 P0（1 条）

| # | 条目 | 状态 | 证据 |
|---|---|---|---|
| P0 | `NonceManager` API 失配 → Merkle root 永不发布 | **ALREADY_FIXED** | `chainSyncer.js:477` `getNextNonce()`、`:526` `markSubmitted(tx.hash, nonce)`、`:539` `syncFromChain()`、`:544` `markCompleted(tx.hash, true)`；`data-sync/src/scheduler.js:582` `nm.syncFromChain()`；契约测试 `test/audit2026-utils-nonce-contract.test.js` 6 条 |

### 2.2 P2（16 条）

| # | 条目 | 状态 | 证据 |
|---|---|---|---|
| 1 | 备份原地写入 → 失败留下截断文件 | **FIXED** | `backup.js:364`「原子写入：先写临时文件」、`:364`「校验和基于完整的临时文件」、`:364` `fs.rename(tmpFilepath, filepath)`、`:364` 清理残留临时文件 |
| 2 | 「流式」备份保留全部行 + 无稳定 ORDER BY | **STILL_PRESENT** | `backup.js:463/487/495` `allAddresses`、`505/530/538` `allHistories`、`549/575/583` `allConfigs` 仍累积全部行；`:472-475` `riskAddress.findMany({skip,take})` 与 `:558-561` `dataSourceConfig.findMany({skip,take})` **均无 orderBy** |
| 3 | `calculateChecksum` 整文件读入 | **FIXED（本轮）** | `backup.js:110-121` 改为 `createReadStream` 流式哈希 |
| 4 | 备份文件 / 目录世界可读 | **FIXED** | `backup.js:148` `mkdir(..., { mode: 0o700 })`、`:148` `createWriteStream(filepath, { mode: 0o600 })` |
| 5 | S3 / 远程备份目标从未实现 | **FIXED** | `backup.js:229-231` 对非 `local` 目标显式报错 |
| 6 | 数据库健康探针无超时 | **FIXED** | `healthCheck.js:222-240` `Promise.race` + `dbProbeTimeoutMs` + `finally { clearTimeout }` |
| 7 | `stop()` 等待 keep-alive 连接 | **FIXED** | `healthCheck.js:118-119` `closeAllConnections()`、`:131-132` `closeIdleConnections()` |
| 8 | Chainlink 交易等待无截止 | **FIXED** | `chainlink-automation.js:397-412` `_waitForTx` + `txConfirmTimeoutMs`（默认 300000） |
| 9 | 空 secrets / 空 args 仍打印成功 | **STILL_PRESENT** | `chainlink-automation.js:340-349` 仍传 `'0x'` / `0` / `0` / `args[0]=''`；config 无 `secretsUrl` / `donHostedSecretsSlotID` 字段；无提交前校验 |
| 10 | 链下源码从不 `JSON.parse` | **FIXED** | `chainlink-automation.js:135`「旧实现从未 JSON.parse」、`:157` `parsed = JSON.parse(data)` |
| 11 | 分数刻度 / 等级阈值与链上不一致 | **FIXED** | `chainlink-automation.js:243-249` 阈值 95/80/50/30，tier 0=UNKNOWN 1=LOW 2=MEDIUM 3=HIGH 4=CRITICAL |
| 12 | nonce 互斥锁无超时 | **FIXED** | `nonceManager.js:18-19` `lockTimeoutMs`、`:198` `_acquireLock(timeoutMs = this.lockTimeoutMs)` |
| 13 | `utils/lock.js` 无续期循环 | **STILL_PRESENT** | `lock.js:46`（Redis）与 `:100`（Memory）的 `extend()` 全仓唯一调用方是 `test/loop-lock.test.js:23` |
| 14 | `utils/config.js` 无导入方 | **STILL_PRESENT** | `config.js:302` `loadConfig` 定义、`:330` 导出，全仓零 `require` |
| 15 | `utils/gracefulShutdown.js` 从未导入 | **FIXED** | `src/index.js:30` `require('./utils/gracefulShutdown')`、`:30`「用 utils/gracefulShutdown.js 统一管理关闭顺序与超时」 |
| 16 | `setupGlobalErrorHandlers` 对任何 rejection 直接退出 | **FIXED** | `errors.js:313-358` `exitOnUnhandled` 默认 `false`、仅 `isFatal` 才退出、`exitDelayMs` 留告警窗口 |

### 2.3 P3（7 条）

| # | 条目 | 状态 | 证据 |
|---|---|---|---|
| 1 | 审计哈希链仅内存、重启即重置、无验证器 | **STILL_PRESENT** | `logger.js:254-260` 模块级 `auditHashChain` + 固定 genesis；`:406-409` `prevHash` / `computeAuditHash` / 链头推进；全仓 `verifyAuditChain` / `verifyChain` / `recompute` **零命中** |
| 2 | `AppError.toJSON()` 仅按键名脱敏 | **FIXED（本轮）** | `errors.js:8-40` 新增 `SECRET_VALUE_PATTERNS` + `redactSecretValues`；`:toJSON` 对 `message` 与 details 的字符串值做形状扫描 |
| 3 | `saveFunctionsSource` 任意路径 + mode 仅创建时生效 | **FIXED（本轮）** | `chainlink-automation.js:553-566` 限定在 `./chainlink` 内（逃逸抛错）+ 显式 `fs.chmod(resolvedPath, 0o600)` |
| 4 | `/metrics` 与 `/health` 无认证且绑全接口 | **STILL_PRESENT** | `healthCheck.js:85` `this.server.listen(this.port, ...)` 无 host 参数；四个端点均无鉴权 |
| 5 | `GracefulShutdown` 超时边界 + `process.exit(0)` | **FIXED（本轮补齐后半）** | 退出码此前已修为 `process.exit(failed ? 1 : 0)`；本轮补 `timeout` 校验（`0` / 负值 / `NaN` 回落 30000） |
| 6 | `_pending` 无界增长 + `success` 死参数 | **FIXED（本轮补齐后半）** | 无界增长此前已由 `nonceManager.js:151-154` `stalePendingMs` 过期清理解决；本轮 `markCompleted` 改为返回命中布尔 + `stats` 计数并由 `getStatus()` 暴露 |
| 7 | `RedisDistributedLock.release()` 无条件清本地簿记 | **FIXED（本轮）** | `lock.js:41-46` 改为 `if (result === 1) { this.locks.delete(lockName); }` |

### 2.4 统计

| 严重度 | 总数 | FIXED | STILL_PRESENT | PARTIAL |
|---|---|---|---|---|
| P0 | 1 | 1（ALREADY_FIXED） | 0 | 0 |
| P2 | 16 | 12 | 4 | 0 |
| P3 | 7 | 5 | 2 | 0 |
| **合计** | **24** | **18** | **6** | **0** |

**本轮实际修复 6 条**：P2-3、P3-2、P3-3、P3-5（后半）、P3-6（后半）、P3-7。

## 三、新发现（N28–N29）

| 编号 | 发现 | 处置 |
|---|---|---|
| N28 | 报告 §Cross-module notes 自述 `src/backup.js`（`BackupService`）、`chainlink-automation.js`、`utils/lock.js`、`utils/config.js` 均**无生产导入方**。本轮独立复核确认：`BackupService` 只被 `test/audit2026-utils-backup.test.js` 引用；`ChainlinkFunctionsAutomation` 只被测试 + `package.json` 的 `cl:save` / `cl:sync` / `cl:check` 脚本引用；`createDistributedLock` 零调用方；`loadConfig` 零调用方 | 因此 P2-2 / P2-9 / P2-13 / P2-14 四条 STILL_PRESENT 均为**潜在缺陷**（当前不可触发），但一旦有人接线即生效。本轮未删除（本机策略禁止删除命令） |
| N29 | `BackupService` 只有 `createBackup` / `listBackups` / `deleteBackup` / `verifyBackup`，**全仓无 `restoreBackup`**（`restore` 在 `data-sync/src` 零命中） | 备份链路没有恢复实现，P2-1 的「截断文件被当作正常备份」风险在恢复侧无校验兜底；本轮未新增恢复功能（超出修复范围） |

## 四、破坏性变更披露（4 项）

1. `RedisDistributedLock.release()` 在 CAS 失败时**不再**清本地 `locks` 集合 —— 依赖「release 后 `locks` 必为空」的调用方行为改变（仓库内无生产调用方）。
2. `NonceManager.markCompleted()` 现在**返回布尔**（命中 `true` / 未命中 `false`），且 `getStatus()` 新增 `stats: { completed, failed }` 字段 —— 严格比对 `getStatus()` 形状的外部消费方会看到新字段（仓库内唯一消费方是 `test/audit2026-utils-nonce-contract.test.js`，只读 `.localNonce`）。
3. `saveFunctionsSource(filePath)` 现在**拒绝逃逸出 `./chainlink` 目录的路径**（抛错）—— 此前可写任意路径。仓库内零调用方。
4. `AppError.toJSON()` 现在对 `message` 与 details 里的字符串值做形状脱敏 —— `0x`+64 位十六进制（同时匹配私钥与交易哈希 / Merkle root）会被脱敏。**这是刻意的过度脱敏**：凭据安全优先于可观测性。`AppError` 各子类在 `data-sync` 内零实例化，当前影响面为零。

## 五、残留与未做

- **P2-2**（流式备份保留全部行 + `riskAddress` / `dataSourceConfig` 无 `orderBy`）未修 —— 需改 `streamRiskAddresses` / `streamDataSourceConfigs` 的分页语义（`skip`/`take` → keyset），且 `allAddresses` 等返回值被 `createBackup` 的 `stats` 块消费，改动面较大；该模块当前零生产实例化。
- **P2-9**（Chainlink 空 secrets 仍打印成功）未修 —— 修法是「未配置 secrets 时拒绝提交」，但本机无网络无法核实 DON secrets 的正确配置形态，贸然 fail-fast 可能让 `cl:sync` 脚本彻底不可用。
- **P2-13**（`lock.js` 无续期循环）未修 —— 续期需要调用方配合（`setInterval` 心跳 + 所有权丢失时中止临界区），属 API 设计而非单点缺陷；该模块零生产调用方。
- **P2-14**（`utils/config.js` 无导入方）未修 —— 接线 `loadConfig()` 会让服务在配置不合规时**启动即失败**（fail-fast），属于生产行为变更，需用户拍板。
- **P3-1**（审计哈希链仅内存、无验证器）未修 —— 需要新增「持久化链头 + 遍历文件重算校验」的验证器，属新增功能。
- **P3-4**（`/metrics` 无认证 + 绑全接口）未修 —— 改为绑 `127.0.0.1` 会**打断 K8s 探针**（kubelet 连 Pod IP 而非 loopback），而 `/health` / `/ready` 必须对探针免鉴权；需先确认部署形态。
- **删除类改动一律未做** —— 本机安全策略禁止删除命令。
- **未运行**：`prisma migrate`（本机无 PostgreSQL）、真实网络下载（本机无网络）、`chainlink-automation.js` 的真实链上调用。

## 六、验证结果（全部为实测）

| 项目 | 结果 |
|---|---|
| 6 个改动源文件 `node --check` | 全部 exit 0 |
| 新增回归测试 `tests/audit2026-unit13-utils-fixes.test.js` | **6 tests / 0 fail** |
| data-sync 逐文件全量（22 个文件） | **219 pass / 0 fail**（1 个文件既有挂起，与本轮改动无关） |

### 6.1 回归测试的三处平台 / 精度说明

- **P3-3 的 chmod 断言**在 Windows 上被跳过：Windows 的 `fs.chmod` 只支持只读位，
  POSIX mode 位不生效（实测 `mode & 0o777 === 0o666`）。断言用 `process.platform !== "win32"` 包裹，
  **未放宽为恒真** —— POSIX 平台上仍会真实校验。
- **`process.chdir()` 在 `node:test` 下不可用**：回归测试首版用 `process.chdir()` 切到临时目录验证
  `saveFunctionsSource`，runner 报 `Unable to deserialize cloned data`（文件级失败，但 6 个子测试全过）。
  改为直接用绝对逃逸路径后恢复正常。**与产品代码无关，但会掩盖真实失败。**
- **P2-3 的两条断言是静态源码断言**（`createReadStream` 存在 / `await fs.readFile(` 不存在）。
  首版写成 `doesNotMatch(/readFile/)`，被**本轮自己写的注释**里的 `fs.readFile` 字面量命中而失败 ——
  改为匹配真实调用形态 `await fs.readFile(`。**这类断言只证明源码形态，不证明运行时内存行为**，
  与 findings/41 §7.1 披露的同类弱点一致，不计入运行时回归覆盖。

## 七、产物

- 本报告：`AUDIT_2026-12-07/findings/42-unit13-data-sync-utils-backup-chainlink.md`
- 汇总追加：`AUDIT_2026-12-07/SUMMARY.md` §26
- 新建测试：`data-sync/tests/audit2026-unit13-utils-fixes.test.js`（6 条回归）
- 验证脚本：`.verify/scratch/run-ds-tests.ps1`、`.verify/scratch/verify-closeout.cjs`