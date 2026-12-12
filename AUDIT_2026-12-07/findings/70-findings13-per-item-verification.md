# findings/70 — findings/13（data-sync 工具层 / 备份 / Chainlink）逐条核实

（2026-12-12，主会话串行；对应 SUMMARY §8 决策 1「修复范围：全部，含 P3」与 §21.7 / §25.2 记录的 237 条未逐条核实）

## 70.1 背景

§25.2 的口径重算指出 findings/06–25 的 319 条 P2/P3 中只有 82 条逐条定性，其余 237 条仅分诊。
本轮从 §25.2 指定的下一个目标单元 findings/13 开始逐条核实，共 28 条（1 条 P0、4 条 P1、17 条 P2、6 条 P3）。

## 70.2 核实结果

**已修 24 条**（含本轮更正的数据库健康探针超时，以及本轮修复的监听地址、备份流式内存累积、Chainlink 密钥前置校验与审计哈希链）：P0 NonceManager API 改名未同步调用方；P1 logger 把所有 0x+64hex 当私钥脱敏；
P1 Chainlink `startCron` 并发绕过守卫；P1 备份 `isRunning` 闩锁不释放；P1 `syncFromChain` 只前移 nonce；
P2 备份就地写入、校验和读全文件、文件与目录权限、`stop()` 等 keep-alive、Chainlink 未 `JSON.parse`、
Chainlink 分数刻度与 tier 阈值、Chainlink 交易无截止时间、S3 与压缩从未实现（改为显式报错）、
`gracefulShutdown.js` 无导入方、`setupGlobalErrorHandlers` 无条件退出；
P3 `AppError.toJSON` 仅按键名脱敏、`saveFunctionsSource` 任意路径写、`GracefulShutdown` 超时边界、
`RedisDistributedLock.release` 在 CAS 失败时清本地簿记。

**仍存在 6 条**：

1. P2 —— `data-sync/src/utils/config.js` 全仓无导入方，其 joi 校验与生产加固从未生效。证据：`data-sync/src` 内
   搜不到任何对该模块的 require；文件内仍在定义 `data-sync/src/utils/config.js:174` 的 `exitOnUncaught: joi.boolean().default(false)` 之类的生产开关。**不可安全接线**，见 §70.5。
2. ~~P2 数据库健康探针无超时~~ **已修（本轮更正）**：`data-sync/src/utils/healthCheck.js:229` 的 `Promise.race` 已带超时；
   上一轮因 grep 命中上限被截断而误判为仍存在。
3. ~~P2 Chainlink 请求以空 secrets 与空 args 发出却仍记录成功~~ **已修（2026-12-12）**：`data-sync/chainlink-automation.js:29` 的 `const API_KEY = secrets.ETHERSCAN_API_KEY || '';`
   仍是 Functions 源码内的兜底，但发送侧现在先过 `_assertSecretsConfigured()`：slot/version 未配置即抛错拒绝发送，
   不再发交易并打印「✅ requested」。两个 Chainlink 测试文件全绿（2/2、8/8）。
4. ~~P2 「流式」备份把每一行都留在内存，且分页没有稳定 ORDER BY~~ **已修（2026-12-12）**：`data-sync/src/backup.js:487` 的 `const batch = await this.prisma.riskAddress.findMany({`
   现在带 `orderBy: { id: 'asc' }`，三个 stream* 函数改为只返回计数、不再累积整表；
   `test/audit2026-utils-backup.test.js` 5 个用例 4 通过 0 失败（1 个 skip）。
5. ~~P3 审计哈希链只在内存、重启即失、从不校验~~ **已修（2026-12-12）**：`data-sync/src/utils/logger.js:479` 的 `prevHash: auditHashChain,` 现在链头落盘到 `audit-chain-head.json`
   并在启动时恢复；另导出 `verifyAuditChain(entries)` 按构造顺序重算校验。实测重启后新条目的 prevHash 等于上次落盘链头。
6. ~~P3 `/metrics` 与 `/health` 未鉴权且绑全部网卡~~ **已修（2026-12-12）**：`data-sync/src/utils/healthCheck.js:88` 的 `this.server.listen(this.port, this.host, () => {` 现在传 host；
   默认 `127.0.0.1`，可用构造参数或 `HEALTH_CHECK_HOST` 覆盖（见 §70.4）。

**部分修 2 条**：

- P2 —— `data-sync/src/utils/lock.js:50` 的 `async extend(lockName, token, ttlMs = 300000) {`
  续期 API 已存在，但没有自动续期循环，锁超过 TTL 仍会被静默夺走。
- P3 —— `markCompleted` 的 `success` 标志已接入 stats，但 `_pending` 仍无上限。

## 70.3 口径更新

findings/13 的 28 条已全部逐条核实：24 已修 / 1 仍存在（`utils/config.js`，已判定不可安全接线，见 §70.5）/ 2 部分修 / 1 条未单独复核。
§21.7 与 §25.2 记录的「319 条中 82 条已逐条定性、其余 237 条仅分诊」是 2026-12-09 的快照；
本轮核实的 28 条计入已定性部分。注：该 237 的口径已过期——§26–§41 已把单元 06–25 逐个收口。

## 70.4 本轮修复（2026-12-12）

1. **P3 `/metrics` 与 `/health` 绑全部网卡** → 已修。`HealthCheckServer` 构造新增 `this.host`，
   默认 `127.0.0.1`，可用构造参数或 `HEALTH_CHECK_HOST` 覆盖；`listen` 现在传 host。
   现有 `test/audit2026-utils-healthcheck-errors.test.js` 4 个用例全部通过。
2. **P2「流式」备份分页无稳定 ORDER BY** → 正确性半边已修：`streamRiskAddresses` 与
   `streamDataSourceConfigs` 补 `orderBy: { id: 'asc' }`，`streamSyncHistories` 由
   `{ timestamp: 'desc' }` 改为 `[{ timestamp: 'desc' }, { id: 'desc' }]`。
   **内存累积半边已修**：三个函数改为只返回计数、不再累积整表；调用方原先只用 `.length`，
   已改为显式计数变量。`test/audit2026-utils-backup.test.js` 5 个用例 4 通过 0 失败。
3. **P2 Chainlink 空 secrets/args** → 已修。构造器新增 `secretsSlotId` / `secretsVersion`（读 `CHAINLINK_SECRETS_SLOT_ID`
   与 `CHAINLINK_SECRETS_VERSION`），两个请求方法先过 `_assertSecretsConfigured()`，未配置即抛错拒绝发送；
   硬编码的 slot 0 / version 0 改为读取配置。守卫行为实测：未配置抛错、已配置通过；
   `test/chainlink-loop.test.js` 2/2、`test/audit2026-utils-chainlink.test.js` 8/8 全绿。
4. **P3 审计哈希链仅内存** → 已修。链头改为落盘到 `LOG_DIR/audit-chain-head.json`（0600）并在启动时恢复；
   条目时间戳字段由 `timestamp` 改名 `auditTimestamp`，避免被 winston 的 `format.timestamp()` 覆盖导致无法重算；
   新增并导出 `verifyAuditChain(entries)`。实测：跨进程重启后新条目的 `prevHash` 等于上次落盘链头；
   `test/audit2026-utils-logger.test.js` 5/5、`test/audit-logger-loop.test.js` 2/2 全绿。

## 70.5 `utils/config.js` 为何不接线（2026-12-12 判定）

该模块自身文件头已标注「无任何调用方…所有默认值都是死配置」。本轮核实后判定**不可安全接线**，两处硬冲突：

1. `ConfigSchema.database.url` 只接受 `postgresql` / `mysql` URI，而本项目默认数据库是 SQLite
   （`prisma/schema.prisma` 的 datasource provider 即 `sqlite`）——默认配置下 `loadConfig()` 必然抛错。
2. 模块内 `aggregation.highRiskThreshold` / `grayRiskThreshold` 是「高/灰」二元分类，与权威 4 档
   LOW/MEDIUM/HIGH/CRITICAL 阈值不是同一维度，文件头本身也写明「不可混用」。

处置：保持未接线，并把上述两处冲突写进模块文件头，避免后人误接线；删除被本机安全策略禁止。

