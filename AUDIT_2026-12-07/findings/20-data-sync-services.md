# 审查单元 20：data-sync 服务层（data-sync/src/services）

## 一、审查范围

本次审查覆盖 `data-sync/src/services/` 目录下的**全部 6 个文件**，逐行读完，无遗漏：

| # | 文件 | 行数 | 读取情况 |
|---|---|---|---|
| 1 | `data-sync/src/services/blockchainService.js` | 1076 | 全文逐行读完 |
| 2 | `data-sync/src/services/scheduler.js` | 408 | 全文逐行读完 |
| 3 | `data-sync/src/services/dlq.js` | 398 | 全文逐行读完 |
| 4 | `data-sync/src/services/databaseService.js` | 319 | 全文逐行读完 |
| 5 | `data-sync/src/services/resilientDownload.js` | 210 | 全文逐行读完 |
| 6 | `data-sync/src/services/chainWriteLock.js` | 158 | 全文逐行读完 |
| | **合计** | **2569** | |

**范围外**（明确排除，未做审查）：`apps/web`、`packages/ui`；`data-sync/src/` 下除 `services/` 外的文件（已在单元 13/14/16/23 审查）。

**只读引用**（仅为验证调用契约、返回值与异常类型而阅读，本身不在本次审计范围内，不对其缺陷另行立项）：`data-sync/prisma/schema.prisma`、`data-sync/sanctions-sync.js`、`apps/contracts/contracts/RiskRegistry.sol`、`packages/shared/src/kms/KmsSigner.ts`。

## 二、方法与约束

- 只使用 read / grep / glob 做静态阅读；**未执行任何测试、构建、lint、迁移、安装或网络请求**；**未修改、创建或删除任何源码文件**（本报告文件为唯一写入）。
- 每条发现均给出 `文件:行号` 与**逐字代码原文引用**；没有代码原文支撑的观察一律不写入报告。
- 结论以代码事实为主；涉及运行时行为、并发时序、第三方库内部行为的判断标注 `Confidence: Low` 并给出验证方法。
- 与既有报告（13 / 14 / 16 / 23）重复的部分在「跨模块说明」中标注关系，不复述。

## 三、发现清单

共 **38** 条：**P0 0 条、P1 3 条、P2 21 条、P3 14 条**。按严重程度排列如下。

---

### [P1-1] `markAsFailedPermanently` 在 `DatabaseService` 上根本不存在 —— 声称的"死信落库防丢失"从未生效

- **Location**: `data-sync/src/services/blockchainService.js:121-132`（优雅停机保存队列）、`data-sync/src/services/blockchainService.js:488-498`（重试耗尽落库）；被调用方 `data-sync/src/services/databaseService.js:39-319` 无该方法。
- **Code**:
```js
// blockchainService.js:121-132
      // [P0] Fix: 优雅停机时保存重试队列到数据库，防止数据丢失
      if (this.retryQueue.length > 0) {
        logger.warn(`[Cleanup] 停机时重试队列中还有 ${this.retryQueue.length} 个批次，正在保存...`);
        try {
          for (const item of this.retryQueue) {
            await this.db.markAsFailedPermanently(item.batch, new Error('Service shutdown - saved for retry'));
          }
          logger.info('[Cleanup] 重试队列已保存到数据库');
        } catch (saveErr) {
          logger.error('[Cleanup] 保存重试队列失败:', saveErr);
        }
      }
```
```js
// blockchainService.js:488-498
    for (const item of this.retryQueue) {
      if (item.retryCount >= RETRY_CONFIG.maxRetries) {
        // [M] Fix: 将彻底失败的批次写入数据库死信记录，防止数据静默丢失
        logger.error(`[RetryQueue] 批次已用尽重试次数: ${item.error}`);
        try {
          await this.db.markAsFailedPermanently(item.batch, item.error);
          logger.info('[RetryQueue] 已将失败批次写入数据库死信记录');
        } catch (dbErr) {
          logger.error('[RetryQueue] 写入数据库失败:', dbErr);
        }
        continue;
      }
```
```js
// databaseService.js:39-42 —— DatabaseService 的起始；全文不存在 markAsFailedPermanently
class DatabaseService {
  constructor() {
    this.prisma = new PrismaClient();
  }
```
- **Root cause**: 全仓检索 `markAsFailedPermanently` 只有上述两处出现，调用方 `blockchainService.js` 把它当作 `this.db`（= `new DatabaseService()`，见 `blockchainService.js:64`）的方法；但 `DatabaseService` 只实现了 `assertAddress` / `clampLimit` / `saveAddresses` / `normalizeAddressData` / `ensureJsonString` / `mergeSources` / `mergeMetadata` / `parseJsonArray` / `parseJsonObject` / `getStats` / `getRecentLogs` / `getUnsyncedAddresses` / `markAsSynced` / `disconnect`，**没有 `markAsFailedPermanently`**。调用必然抛 `TypeError: this.db.markAsFailedPermanently is not a function`，而两处调用都被内层 `try/catch` 吞掉，只留一行"写入数据库失败"的日志。
- **Impact**: 注释宣称的 `[P0] Fix：优雅停机时保存重试队列到数据库，防止数据丢失` 与 `[M] Fix：写入数据库死信记录，防止数据静默丢失` **均从未发生**。批次耗尽 3 次重试后（`:489`）被 `continue` 直接丢弃；进程退出时同样只打一条 error 日志。运维既拿不到失败地址清单，也拿不到任何告警（该路径不经过 `sendAlert`），失败批次在链上同步中静默消失。
- **Fix**: 在 `DatabaseService` 上实现该方法（写入 `SyncFailure` 表，`recordId` 用批次内地址的哈希或逗号连接，`error` 截断），或改为调用已存在的 `DLQService.recordFailure()`；同时把两处 `catch` 中的错误升级为 `logger.error` + 告警，避免"保存失败"本身再被静默。
- **Confidence**: High（方法缺失已用全仓检索 + 文件全文确认）

---

### [P1-2] 合约 ABI 不含 `BatchUpdateSkipped` 事件 —— 被合约跳过的地址仍被标记为"已上链"

- **Location**: `data-sync/src/services/blockchainService.js:45-61`（ABI）、`:641-649`（回执校验）、`:729-741`（标记已同步）；合约侧 `apps/contracts/contracts/RiskRegistry.sol:111, 287-310`。
- **Code**:
```js
// blockchainService.js:45-61
const CONTRACT_ABI = [
  {
    "inputs": [
      { "name": "accounts", "type": "address[]" },
      // [Audit-Fix #3] Fixed: riskScores should be uint8[] not uint256[].
      // Risk scores are 0-100, which fits in uint8. The smart contract expects uint8[].
      { "name": "riskScores", "type": "uint8[]" },
      { "name": "tiers", "type": "uint8[]" },
      { "name": "isSanctioned", "type": "bool[]" },
      { "name": "tags", "type": "bytes32[][]" }
    ],
    "name": "batchUpdateRiskProfiles",
    "outputs": [],
    "stateMutability": "nonpayable",
    "type": "function"
  }
];
```
```js
// blockchainService.js:641-649
    const receipt = await this._safeRpcCall(tx.wait(1));

    // [High] Fix: 必须检查交易回执状态，防止链上 Revert 被误认为成功
    if (!receipt || receipt.status !== 1) {
      throw new Error(`交易在链上执行失败或丢失: ${tx.hash}`);
    }

    logger.info(`   ✅ 交易已确认: ${tx.hash}`);
    logger.info(`   ⛽ Gas Used: ${receipt.gasUsed}`);
```
```js
// blockchainService.js:729-741
          const tx = await this._sendBatchWithGasLimit(contract, batch);
          totalSuccessCount += tx.syncedAddresses.length;
          logger.info(`   ✅ 批次链上成功: ${tx.hash}`);

          // [P0] Fix: DB 标记单独 try-catch，DB 失败不重新上链
          try {
            await this.db.markAsSynced(tx.syncedAddresses);
            logger.info(`   ✅ DB 标记成功: ${tx.syncedAddresses.length} 个地址`);
          } catch (dbError) {
            logger.error(`   ❌ DB 标记失败（链上已成功）: ${dbError.message}`);
            logger.warn(`   ⚠️ 已记录 tx hash ${tx.hash} 供后续对账，不重新发送链上交易`);
```
- **Root cause**: `batchUpdateRiskProfiles` 在 `RiskRegistry.sol` 中对每个地址逐条校验并可能跳过（`:287` `emit BatchUpdateSkipped(i, addrs[i], "Invalid address")`、`:291` "Invalid risk score"、`:295` "Invalid tier"、`:299` "Too many tags"、`:310` "Update too frequent"），但 `CONTRACT_ABI` 只声明了函数、**没有声明任何 event**，代码也从不解析回执日志。链上写成功的唯一判据是 `receipt.status !== 1`（`:644`），而合约对被跳过的地址**不会 revert**——整笔交易照样 `status === 1`。随后 `markAsSynced(tx.syncedAddresses)`（`:735`，重试路径 `:525`）把**批次内全部地址**（含被跳过的）标记为 `syncedToChain = true`。
- **Impact**: 被合约跳过的地址（例如命中 1 小时更新频率限制 `:310`、或 risk score 越界）在本地库被标记为已上链，但链上根本没有该地址的档案。此后 `getUnsyncedAddresses()` 不会再取到它（`databaseService.js:327` `where: { syncedToChain: false }`），**永久静默缺失**，且没有任何日志或告警提示"这笔交易实际少写了 N 条"。
- **Fix**: 在 ABI 中加入事件声明并在回执里解析，把被跳过的地址从 `syncedAddresses` 中剔除后再 `markAsSynced`：
```js
  { "anonymous": false, "inputs": [
      { "indexed": true,  "name": "index",  "type": "uint256" },
      { "indexed": false, "name": "addr",   "type": "address" },
      { "indexed": false, "name": "reason", "type": "string" } ],
    "name": "BatchUpdateSkipped", "type": "event" },
```
```js
    const skipped = new Set();
    for (const log of receipt.logs ?? []) {
      const parsed = contract.interface.parseLog(log);
      if (parsed?.name === 'BatchUpdateSkipped') skipped.add(parsed.args.addr.toLowerCase());
    }
    const synced = tx.syncedAddresses.filter(a => !skipped.has(a.address.toLowerCase()));
    await this.db.markAsSynced(synced);
```
- **Confidence**: High（ABI 与调用点已确认；合约行为由 `RiskRegistry.sol` 静态阅读确认，未做链上回放）

---

### [P1-3] `getUnsyncedAddresses()` 默认只取 100 条且 `syncToChain()` 不分页 —— 每轮最多同步 100 个地址，链上永远追不上本地库

- **Location**: `data-sync/src/services/blockchainService.js:695`（调用）、`:704-709`（分批）；`data-sync/src/services/databaseService.js:285-291`（默认上限 100）。
- **Code**:
```js
// blockchainService.js:694-709
      // 获取未同步的地址
      const unsyncedAddresses = await this.db.getUnsyncedAddresses();

      if (!unsyncedAddresses || unsyncedAddresses.length === 0) {
        logger.info('[Sync] 没有需要同步的地址');
        return;
      }

      logger.info(`[Sync] 开始同步 ${unsyncedAddresses.length} 个地址到链上`);

      // 分批处理
      const batchSize = 50;
      const batches = [];
      for (let i = 0; i < unsyncedAddresses.length; i += batchSize) {
        batches.push(unsyncedAddresses.slice(i, i + batchSize));
      }
```
```js
// databaseService.js:282-291
  /**
   * 获取需要同步到链上的地址
   */
  async getUnsyncedAddresses(limit = 100) {
    const safeLimit = this.clampLimit(limit, 100, 500);
    return this.prisma.riskAddress.findMany({
      where: { syncedToChain: false },
      take: safeLimit,
    });
  }
```
- **Root cause**: `syncToChain()` 调用 `getUnsyncedAddresses()` 时**不传参**，取默认值 `limit = 100`，`clampLimit(100, 100, 500)` → 100，`findMany({ take: 100 })`。服务内没有任何游标/分页循环：`batches` 只是把这 ≤100 条按 50 条一批切分（`:707-709`），处理完即结束；`getUnsyncedAddresses` 全仓仅此一处调用（`blockchainService.js:695`）。
- **Impact**: 待同步地址超过 100 条时，每次运行只能上链前 100 条，其余永远留在库里；由于没有 `orderBy`（`databaseService.js:287-290`），取到的还是不确定的前 100 条。在链上还有速率限制（`RiskRegistry.sol:310` 同一地址 1 小时内不再更新）的前提下，一个上千条的制裁库需要几十次运行才能追平，而 `syncToChain` 每次都要人工触发（`data-sync/scripts/syncToChain.js`）。运行日志却显示"同步完成: 成功 50, 失败 0"，看不出还有多少未同步。
- **Fix**: 在 `syncToChain()` 内实现分页循环，直到 `getUnsyncedAddresses()` 返回空为止（并设置总条数上限熔断）；同时给 `getUnsyncedAddresses` 加 `orderBy: { createdAt: 'asc' }` 保证顺序稳定，并允许显式传入更大的 `limit`。
- **Confidence**: High

---

### [P2-1] 增量游标永不落库 —— 适配器返回体里没有 `cursor` 字段

- **Location**: `data-sync/src/services/scheduler.js:148-151`、`:207-210`；适配器返回结构 `data-sync/sanctions-sync.js:739-748`、`:1169-1174`。
- **Code**:
```js
// scheduler.js:146-151
    try {
      // Step 1: 获取增量数据
      const fetchResult = await this._fetchIncrementalData(sourceKey, config);
      entries = fetchResult.entries || [];
      cursor = fetchResult.cursor;
      fetchError = fetchResult.error;
```
```js
// scheduler.js:207-210
    // Step 4: 更新游标（即使部分失败也更新游标，避免重复拉取）
    if (cursor) {
      await this.updateSourceCursor(sourceKey, cursor, mode);
    }
```
```js
// data-sync/sanctions-sync.js:739-748（增量返回体：没有 cursor 字段）
        return {
          source: 'OFAC',
          total: 0,
          withCrypto: 0,
          entries: [],
          hash: '',
          fetchedAt: new Date().toISOString(),
          notModified: true,
          lastModified: response.lastModified || cursor,
        };
```
- **Root cause**: `cursor` 取自适配器返回体的 `cursor` 字段，但 `SanctionsDataManager.adapters`（`sanctions-sync.js:1169-1174`）中的四个适配器返回的是 `{source, total, withCrypto, entries, hash, fetchedAt, notModified, lastModified}`，**没有 `cursor` 字段**（`sanctions-sync.js:739-748`、`:911-921`、`:1067-1076`、`:1143-1152`）。因此增量路径下 `cursor === undefined`，`if (cursor)` 恒为假，`updateSourceCursor` 永不执行。只有全量路径（`_fetchFullData` 用 `result.fetchedAt` 作游标）会写库。
- **Impact**: 首次全量后 `lastSyncCursor` 存在 → `resolveSyncMode`（`data-sync/src/services/scheduler.js:115-120`）此后永远返回 'incremental' → 游标停在第一次同步的时间点，`If-Modified-Since` 永远是陈旧值。由于 OFAC 的 CSV 本身不提供增量字段，"增量"实际返回全量，表现为**每轮重复下载并重复处理整份名单**（下游 `processRecord` 被重复调用）；同时 `DataSourceConfig.lastSync` 停在旧时间，运维无法用该字段判断"最近一次同步"。
- **Fix**: 用适配器实际提供的字段推进游标：`cursor = fetchResult.cursor || fetchResult.lastModified || fetchResult.fetchedAt`；304 分支要显式沿用旧游标而不是让它变成 undefined。
- **Confidence**: High

---

### [P2-2] `fetchError` 被取出但从不检查 —— 适配器内部的部分失败被当作成功

- **Location**: `data-sync/src/services/scheduler.js:144`、`:151`、`:164`、`:222`。
- **Code**:
```js
// scheduler.js:144
    let fetchError = null;
```
```js
// scheduler.js:151
      fetchError = fetchResult.error;
```
```js
// scheduler.js:162-164
      secureLog.info(`[IncrementalScheduler] ${sourceKey} 拉取到 ${entries.length} 条记录, mode=${mode}`);
```
```js
// scheduler.js:222（SyncHistory 状态：failed 为 0 就是 SUCCESS）
          status: failed === 0 ? 'SUCCESS' : (failed < entries.length ? 'PARTIAL' : 'ERROR'),
```
- **Root cause**: `fetchError` 赋值后在整个 `syncSource` 中**从未被读取**（方法内无其它引用）。适配器若在返回体里带 `error` 字段表示"部分拉取失败"，调度器会把它当成 0 条记录的正常成功。
- **Impact**: 上游部分失败（被截断的名单、被限流的分页、解析残留）会被写成 `SyncHistory.status = 'SUCCESS'`（`:222`），并且因为游标为 undefined（见 P2-1）也不会推进，下一轮重复拉到同样的残缺名单。运维看到的是"SUCCESS"。
- **Fix**: `if (fetchError) { … }` 至少把状态降级为 'PARTIAL' 并把 `fetchError` 写入 `details`；更稳妥的是让适配器在部分失败时抛错，由现有 catch 走缓存回退分支。
- **Confidence**: High

---

### [P2-3] 失败记录仍推进游标，且 DLQ 只存 recordId 不存载荷 —— 失败条目既不会被重拉也无法重放

- **Location**: `data-sync/src/services/scheduler.js:187-199`、`:207-210`；`data-sync/src/services/dlq.js:66-73`。
- **Code**:
```js
// scheduler.js:187-199
      for (const entry of entries) {
        try {
          await processRecord(entry, sourceKey);
          processed++;
        } catch (error) {
          failed++;
          const recordId = entry.uid || entry.sourceId || `unknown-${failed}`;
          failedRecordIds.push(recordId);

          // 记录到 DLQ
          await this.dlq.recordFailure(sourceKey, recordId, error);
          secureLog.warn(`[IncrementalScheduler] ${sourceKey} 记录处理失败: ${recordId}, ${error.message}`);
        }
      }
```
```js
// dlq.js:66-73（DLQ 行只保存标识与错误，不保存业务载荷）
        create: {
          source,
          recordId: String(recordId),
          error: errorMessage.slice(0, 2000), // 限制长度
          retryCount,
          status: retryCount >= MAX_RETRIES ? 'permanent_failure' : 'pending',
          nextRetryAt,
        },
```
- **Root cause**: Step 4 无条件推进游标（注释明确"即使部分失败也更新游标"），而 DLQ 行里只有 `source/recordId/error`——**没有失败条目的业务数据**。`processRetries` 把整行传给 `retryHandler(failure)`（`dlq.js:176`），handler 拿不到原始 payload。
- **Impact**: 失败的名单条目在下一轮增量拉取时因游标已推进而**不会再出现**；DLQ 里虽然有这条记录，但重试处理器无法重建它 → 该条目永久丢失，只能靠 `permanent_failure` 告警人工处理。
- **Fix**: 二选一 —— (a) 仅在 `failed === 0` 时推进游标，失败条目靠下一轮重拉覆盖；(b) 把失败条目的 payload 序列化进 DLQ（新增 `payload` 字段或单独的 `failed_records` 表），让 `retryHandler` 能真正重放。
- **Confidence**: High

---

### [P2-4] 数据源整体失败被汇总成 `failed: 0` —— 汇总日志显示"零失败"

- **Location**: `data-sync/src/services/scheduler.js:272-281`、`:288-293`。
- **Code**:
```js
// scheduler.js:272-281
      } catch (error) {
        secureLog.error(`[IncrementalScheduler] ${sourceKey} 同步异常: ${error.message}`);
        results.push({
          source: sourceKey,
          mode: 'error',
          total: 0,
          processed: 0,
          failed: 0,
          error: error.message,
        });
      }
```
```js
// scheduler.js:288-293
    const totalProcessed = results.reduce((sum, r) => sum + (r.processed || 0), 0);
    const totalFailed = results.reduce((sum, r) => sum + (r.failed || 0), 0);

    secureLog.info(
      `[IncrementalScheduler] ====== 全量同步完成: ` +
      `processed=${totalProcessed}, failed=${totalFailed} ======`
    );
```
- **Root cause**: 数据源整体异常时 push 的结果对象把 `failed` 置为 0，而汇总 `totalFailed` 只累加 `r.failed`；因此该源彻底失败时 `totalFailed` 仍为 0。
- **Impact**: 四个数据源全部挂掉时，最终日志是 `processed=0, failed=0 ======`，即"零失败"；调用方必须逐条检查 `results[].mode === 'error'` 才知道出了事。任何只读 `totalFailed` 的监控/告警都会把本次同步判定为成功。
- **Fix**: 汇总时把 `mode === 'error'` 的结果计入失败，并让 `syncAllSources` 返回 `{ ok: totalFailed === 0 && !results.some(r => r.mode === 'error') }`；错误源应触发 `sendAlert`。
- **Confidence**: High

---

### [P2-5] `dlq.recordFailure` 抛错会中断整个数据源的同步

- **Location**: `data-sync/src/services/scheduler.js:191-199`。
- **Code**:
```js
// scheduler.js:191-199
        } catch (error) {
          failed++;
          const recordId = entry.uid || entry.sourceId || `unknown-${failed}`;
          failedRecordIds.push(recordId);

          // 记录到 DLQ
          await this.dlq.recordFailure(sourceKey, recordId, error);
          secureLog.warn(`[IncrementalScheduler] ${sourceKey} 记录处理失败: ${recordId}, ${error.message}`);
        }
```
- **Root cause**: `recordFailure` 内部会执行 Prisma 写操作（`dlq.js:61-88`），数据库不可用时抛出；这个 `await` 位于 `catch` 块内部，外层 `try/catch` 已结束，异常直接冒泡出 `syncSource`。
- **Impact**: 一次 DB 抖动 → 该数据源**剩余的全部条目不再处理**（连本应成功的记录也丢了），并且 `syncSource` 抛出后被 `syncAllSources` 记为 `mode:'error'`（P2-4）；同时这批失败的记录在 DLQ 里一条都没有。
- **Fix**: 把 `recordFailure` 再包一层 try/catch，失败时降级为内存数组 + `secureLog.error`；并保证循环继续处理剩余条目。
- **Confidence**: High

---

### [P2-6] `syncFailure.upsert` 的 `where` 是空对象 —— 每次写入都先抛 Prisma 校验错误再走 fallback

- **Location**: `data-sync/src/services/dlq.js:60-88`。
- **Code**:
```js
// dlq.js:60-88
    try {
      const failure = await this.prisma.syncFailure.upsert({
        where: {
          // 使用 source + recordId 复合唯一约束
          // Prisma 不直接支持复合唯一 upsert where，改用 findFirst + create/update
        },
        create: {
          source,
          recordId: String(recordId),
          error: errorMessage.slice(0, 2000), // 限制长度
          retryCount,
          status: retryCount >= MAX_RETRIES ? 'permanent_failure' : 'pending',
          nextRetryAt,
        },
        update: {
          error: errorMessage.slice(0, 2000),
          retryCount,
          status: retryCount >= MAX_RETRIES ? 'permanent_failure' : 'pending',
          nextRetryAt,
          updatedAt: new Date(),
        },
      });

      secureLog.warn(`[DLQ] 记录失败: source=${source}, recordId=${recordId}, retry=${retryCount}, status=${failure.status}`);
      return failure;
    } catch (dbError) {
      // 如果 upsert 的 where 不生效（Prisma 限制），fallback 到 findFirst + create/update
      secureLog.warn(`[DLQ] upsert 失败，使用 findFirst fallback: ${dbError.message}`);
      return this._recordFailureFallback(source, recordId, errorMessage, retryCount, nextRetryAt);
    }
```
- **Root cause**: `where` 里只有注释、没有唯一字段。Prisma 的 `upsert` 要求 `where` 至少包含一个唯一键（`SyncFailureWhereUniqueInput` 仅有 `id` 可用，`data-sync/prisma/schema.prisma` 的 `model SyncFailure` 也没有 `@@unique([source, recordId])`，只有 `@@index([source, status])`），因此每次调用都会抛 Prisma 校验错误，被 `:85-88` 的 catch 接住并落到 `_recordFailureFallback`。
- **Impact**: 功能上没有丢数据（fallback 逻辑正确），但每一次死信写入都先制造并吞掉一个异常，并额外打一条 `[DLQ] upsert 失败，使用 findFirst fallback` 警告（`dlq.js:86`）。高频失败场景下这些噪音会淹没真实错误；fallback 的 findFirst+update 本身在并发下还会重复建行。
- **Fix**: 给 `SyncFailure` 增加 `@@unique([source, recordId])` 并把 `where` 写成 `{ source_recordId: { source, recordId } }`；在此之前删掉主路径、只保留 `_recordFailureFallback`，避免每次都走异常路径。
- **Confidence**: High

---

### [P2-7] `processRetries` 异常分支里的 update 自身没有保护 —— 一次 DB 故障会中断整个同步周期

- **Location**: `data-sync/src/services/dlq.js:203-219`；调用方 `data-sync/src/services/scheduler.js:262-265`。
- **Code**:
```js
// dlq.js:203-219
      } catch (error) {
        // 重试处理器本身抛异常
        const newRetryCount = failure.retryCount + 1;
        const newStatus = newRetryCount >= MAX_RETRIES ? 'permanent_failure' : 'pending';

        await this.prisma.syncFailure.update({
          where: { id: failure.id },
          data: {
            retryCount: newRetryCount,
            status: newStatus,
            nextRetryAt: newStatus === 'pending' ? this._computeNextRetryAt(newRetryCount) : null,
            error: `Retry handler error: ${error.message}`.slice(0, 2000),
            updatedAt: new Date(),
          },
        });
        failed++;
        secureLog.error(`[DLQ] 重试异常: ${failure.source}/${failure.recordId}: ${error.message}`);
      }
```
```js
// scheduler.js:262-265
    // 先处理 DLQ 重试
    if (options.retryHandler) {
      await this.dlq.processRetries(options.retryHandler);
    }
```
- **Root cause**: 异常处理分支里的 `update` 没有被自己的 try/catch 包裹；DB 故障时它抛出的异常会逃出 `processRetries`。
- **Impact**: 一次数据库抖动会让 `processRetries` 整体中断，`syncAllSources` 的 `await this.dlq.processRetries(...)`（`scheduler.js:264`）没有 try/catch → 整个 `syncAllSources` 抛错，**本轮四个数据源一个都不会同步**；而且出错的记录停留在 `status: 'retrying'`，要等下一轮才被重新捞出。
- **Fix**: 给该 update 加独立 try/catch（失败只记日志），并在 `syncAllSources` 里用 try/catch 包住 `processRetries`，保证重试失败不影响主同步。
- **Confidence**: High

---

### [P2-8] `getPermanentFailures` / `getPendingFailures` 无上限，一次把整表读进内存

- **Location**: `data-sync/src/services/dlq.js:230-238`、`:243-252`。
- **Code**:
```js
// dlq.js:230-238
  async getPermanentFailures(source = null) {
    const where = { status: 'permanent_failure' };
    if (source) where.source = source;

    return this.prisma.syncFailure.findMany({
      where,
      orderBy: { updatedAt: 'desc' },
    });
  }
```
```js
// dlq.js:243-252
  async getPendingFailures(source = null) {
    const where = {
      status: { in: ['pending', 'retrying'] },
    };
    if (source) where.source = source;

    return this.prisma.syncFailure.findMany({
      where,
      orderBy: { nextRetryAt: 'asc' },
    });
  }
```
- **Root cause**: 两个查询都没有 `take`，与同文件里 `processRetries`（`take: 100`，`dlq.js:159`）和 `reprocessFailures`（`take: 100`，`dlq.js:274`）不一致。`getPermanentFailures` 在每个同步周期末被 `alertPermanentFailures` 调用（`scheduler.js:286`）。
- **Impact**: 死信表持续增长（`cleanupResolved` 只清理 `resolved` 状态），一次告警查询把全表拉进内存；`alertPermanentFailures` 随后只按 `source` 计数，数据量大时白白消耗内存与数据库 IO。
- **Fix**: 给两个查询加 `take`（如 500）与分页；并为 `permanent_failure` 增加归档策略。
- **Confidence**: High

---

### [P2-9] `riskScore` 为 NaN / 非整数时整行被静默丢弃

- **Location**: `data-sync/src/services/databaseService.js:180`、`:141-152`（逐行 catch）、`:160`（syncLog 状态）。
- **Code**:
```js
// databaseService.js:180
      riskScore: typeof addr.riskScore === 'number' ? Math.max(0, Math.min(100, addr.riskScore)) : 0,
```
```js
// databaseService.js:141-152（逐行 catch 吞掉写入错误）
        } catch (error) {
          // 仅记录稳定的错误码与脱敏摘要到数据库
          errors.push({
            address: (addr && addr.address) || 'unknown',
            code: error.code || 'UNKNOWN',
            message: String(error.message || '').split('\n')[0].slice(0, 120),
          });
          // 完整堆栈写入受访问控制的日志系统
          logger.error('Failed to save address', {
            address: addr && addr.address,
            error: error.message,
            code: error.code,
          });
        }
```
- **Root cause**: `typeof NaN === 'number'` 为真；`Math.min(100, NaN)` → `NaN`，`Math.max(0, NaN)` → `NaN`，于是 NaN 被原样写入 `riskScore`。`schema.prisma` 中 `riskScore Int @default(0)`，Prisma 拒绝 NaN / 小数写入并抛错，该错误被 `saveAddresses` 的逐行 catch 吞掉，行被跳过。小数（如 55.5）同理。
- **Impact**: 风险分非法的上游记录**不报错、不告警**，只是安静地少入库一条；`syncLog.status` 记为 'PARTIAL'（`:160`）却未指明是哪些地址。这是典型的"失败被报告为成功"形态。
- **Fix**: `const rs = Number(addr.riskScore); riskScore: Number.isFinite(rs) ? Math.min(100, Math.max(0, Math.trunc(rs))) : 0`，并在 `assertAddress` 中对非整数/越界的 riskScore 直接抛错，让该行进入错误明细而不是被 Prisma 拒绝。
- **Confidence**: High

---

### [P2-10] `sources` 是字符串时来源标签被静默丢弃

- **Location**: `data-sync/src/services/databaseService.js:182`、`:224-234`。
- **Code**:
```js
// databaseService.js:182
      sources: this.ensureJsonString(this.parseJsonArray(addr.sources || [source])),
```
```js
// databaseService.js:224-234
  parseJsonArray(value, fallback = []) {
    if (Array.isArray(value)) return value;
    if (value == null) return fallback;
    if (typeof value === 'object') return fallback; // 非数组的 object 不应当作数组
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed : fallback;
    } catch {
      return fallback;
    }
  }
```
- **Root cause**: `addr.sources` 为普通字符串（如 `'OFAC_SDN'`）时，`addr.sources || [source]` 取到该字符串（非空 → 真值），`parseJsonArray` 对它 `JSON.parse` 失败 → 返回 `fallback`（`[]`），**`source` 参数根本没被用上**，该行 `sources` 变成 `[]`。
- **Impact**: 来源溯源信息丢失——无法判断这条地址来自哪个数据源。与 16 号报告"`metadata.source` 与 `sources` 标签不一致"的跨模块注记相关（`ofacSimpleAdapter.js` 用的是数组形式，因此不受影响；但任何提供字符串来源的下游适配器都会命中）。
- **Fix**: `const rawSources = Array.isArray(addr.sources) ? addr.sources : (typeof addr.sources === 'string' && addr.sources ? [addr.sources] : [source]);` 然后 `this.parseJsonArray(rawSources)`。
- **Confidence**: High

---

### [P2-11] 原型污染防护只作用于 update 路径，create 路径未走 `sanitizeObject`

- **Location**: `data-sync/src/services/databaseService.js:183`（create 路径）对比 `:215-217`、`:21-33`（净化实现）。
- **Code**:
```js
// databaseService.js:183（新增路径：未净化）
      metadata: this.ensureJsonString(this.parseJsonObject(addr.metadata)),
```
```js
// databaseService.js:213-218（更新路径：已净化）
  mergeMetadata(existing, new_) {
    const existingObj = sanitizeObject(this.parseJsonObject(existing));
    const newObj = sanitizeObject(this.parseJsonObject(new_));
    const merged = { ...existingObj, ...newObj, updatedAt: new Date().toISOString() };
    return JSON.stringify(merged);
  }
```
```js
// databaseService.js:21-33
function sanitizeObject(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return {};
  const clean = {};
  for (const key of Object.keys(obj)) {
    if (UNSAFE_KEYS.has(key)) continue;
    const val = obj[key];
    if (val !== null && typeof val === 'object' && !Array.isArray(val)) {
      clean[key] = sanitizeObject(val);
    } else {
      clean[key] = val;
    }
  }
  return clean;
}
```
- **Root cause**: `sanitizeObject`（`:21-33`，含 `UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype'])`）只在 `mergeMetadata`（更新路径）里被调用；`normalizeAddressData`（新增路径，`:183`）把 `parseJsonObject(addr.metadata)` 直接交给 `ensureJsonString` → `JSON.stringify`，不经过净化。
- **Impact**: 新增记录可以把 `__proto__` / `constructor` 键原样写进 metadata 字段。`JSON.parse` 产生的 `__proto__` 是自有属性而非原型，因此不构成经典的原型污染，但与代码声明的"含原型污染防护"不一致——安全控制只覆盖了更新分支，新增分支是缺口。
- **Fix**: `metadata: this.ensureJsonString(sanitizeObject(this.parseJsonObject(addr.metadata)))`，两处共用同一净化入口。
- **Confidence**: High

---

### [P2-12] Serializable 事务内的 N+1 写入，且已知的 P2034 未实现重试

- **Location**: `data-sync/src/services/databaseService.js:93-101`、`:113`、`:164`。
- **Code**:
```js
// databaseService.js:93-101
    // 将循环 + SyncLog 写入合并到同一事务中，保证原子性
    // Serializable 隔离级别消除 TOCTOU 竞态条件
    // [Audit-Fix #22] Note: Serializable isolation can cause serialization failures (Prisma error P2034)
    // under high concurrency. Consider adding retry logic with exponential backoff for P2034 errors:
    //   const MAX_TX_RETRIES = 3;
    //   for (let attempt = 0; attempt < MAX_TX_RETRIES; attempt++) {
    //     try { await this.prisma.$transaction(fn, { isolationLevel: 'Serializable' }); break; }
    //     catch (e) { if (e.code === 'P2034' && attempt < MAX_TX_RETRIES - 1) { await sleep(100 * 2**attempt); continue; } throw e; }
    //   }
```
```js
// databaseService.js:113
          const existing = await tx.riskAddress.findUnique({
            where: { address: normalizedAddr.address },
          });
```
```js
// databaseService.js:164
    }, { isolationLevel: 'Serializable' });
```
- **Root cause**: 一次 `saveAddresses` 最多 10000 条（`:83` 校验上限），每条一次 `findUnique` + 一次 `update|create`，全部包在**一个** Serializable 事务里；注释已指出 P2034 会发生但重试只是注释里的伪代码，没有实现。
- **Impact**: (a) 10000 条 = 20000+ 次串行往返，单事务长时间持锁，SQLite 下还会阻塞其他写者；(b) 一旦触发 P2034，整个事务回滚，异常直接抛给调用方——但逐行 catch 已经把每行的错误收进 `errors` 数组，事务提交失败时这些明细一并丢失，调用方只拿到一个原始异常，看不出是哪些地址失败。
- **Fix**: 拆成每批 200–500 条的小事务并实现 P2034 指数退避重试；或用 `createMany` / `updateMany` 批量 upsert 替代逐行 findUnique。
- **Confidence**: High

---

### [P2-13] `downloadTextWithResume` 把整个文件读进内存

- **Location**: `data-sync/src/services/resilientDownload.js:205-208`、`:11`。
- **Code**:
```js
// resilientDownload.js:205-208
async function downloadTextWithResume(sourceUrl, destination, options = {}) {
  const metadata = await downloadWithResume(sourceUrl, destination, options);
  return { text: fs.readFileSync(destination, 'utf8'), metadata };
}
```
```js
// resilientDownload.js:11
const DEFAULT_MAX_BYTES = 512 * 1024 * 1024;
```
- **Root cause**: 上限 512 MB 的下载在完成后被 `readFileSync(..., 'utf8')` 整体读入 JS 字符串（UTF-16 内存占用再翻倍），期间该字符串与磁盘上的文件并存。
- **Impact**: 一次 512 MB 下载会让进程瞬时占用 1–1.5 GB 内存，在 CI / 容器中容易 OOM；也让 `:156-166` 的"边下边限流"失去意义——限流只保护磁盘，不保护内存。
- **Fix**: 文本下载改为流式读取（`fs.createReadStream` + `setEncoding('utf8')`）或直接返回文件路径；确需字符串时把 `maxBytes` 显式下调到业务实际需要（如 50 MB）。
- **Confidence**: High

---

### [P2-14] 拿不到任何摘要时下载仍被接受 —— 完整性校验静默退化为零校验

- **Location**: `data-sync/src/services/resilientDownload.js:100-107`、`:147-150`、`:171-186`。
- **Code**:
```js
// resilientDownload.js:100-107
    if (!expectedDigest && options.verifyDigest !== false) {
      try {
        const head = await request(url, { method: 'HEAD', allowHttp, inactivityMs: options.inactivityMs });
        head.resume();
        if (head.statusCode < 200 || head.statusCode >= 300) throw new Error(`HEAD failed with HTTP ${head.statusCode}`);
        expectedDigest = digestFromHeader(head.headers.digest);
      } catch { /* GET Digest remains an optional verification source */ }
    }
```
```js
// resilientDownload.js:147-150
        if (options.requireDigest && !responseDigest && !expectedDigest) {
          response.resume();
          throw new Error(`SHA-256 Digest is required for ${path.basename(destination)}`);
        }
```
```js
// resilientDownload.js:171-186
        const sha256 = await sha256File(part);
        const authoritativeDigest = responseDigest || expectedDigest;
        if (authoritativeDigest && sha256.toLowerCase() !== authoritativeDigest.toLowerCase()) {
          throw new Error(`SHA-256 mismatch for ${path.basename(destination)}`);
        }
        fs.renameSync(part, destination);
        const metadata = {
          sourceUrl,
          destination,
          size: fs.statSync(destination).size,
          sha256,
          digestVerified: Boolean(authoritativeDigest),
```
- **Root cause**: HEAD 的错误被空 catch 吞掉；GET 响应没有 `Digest` 头时 `responseDigest` 为 null；`authoritativeDigest` 为 null 时 `if (authoritativeDigest && …)` 整段跳过 → **不比对任何摘要**，文件照常 rename 成最终产物，只在 metadata 里写 `digestVerified: false`。`requireDigest` 默认未开启（`:147` 需显式传入）。
- **Impact**: 完整性校验在"服务端不支持 Digest 头"时静默退化为零校验——这正是 CDN / 代理改写响应体最常见的场景。调用方若不检查 `metadata.digestVerified`，就无法区分"已校验"与"根本没校验"。
- **Fix**: 令 `requireDigest` 默认开启（`options.requireDigest !== false`），或在 `authoritativeDigest` 为空时把 `digestVerified: false` 提升为硬失败；同时把 HEAD 的失败原因记录进 metadata 供审计。
- **Confidence**: High

---

### [P2-15] 跨域重定向不复查目标地址（SSRF 面）

- **Location**: `data-sync/src/services/resilientDownload.js:29-43`、`:14-20`。
- **Code**:
```js
// resilientDownload.js:29-43
      if ([301, 302, 303, 307, 308].includes(response.statusCode)) {
        response.resume();
        if (redirects >= 5) return reject(new Error('Too many download redirects'));
        if (!response.headers.location) return reject(new Error('Redirect without Location'));
        const next = assertUrl(new URL(response.headers.location, url).toString(), options.allowHttp);
        const nextOptions = { ...options, headers: { ...(options.headers || {}) } };
        if (next.origin !== url.origin) {
          // Origin includes scheme, host and port; HTTPS downgrade also strips credentials.
          for (const name of Object.keys(nextOptions.headers)) {
            if (['authorization', 'proxy-authorization', 'cookie', 'x-api-key'].includes(name.toLowerCase())) {
              delete nextOptions.headers[name];
            }
          }
        }
        return resolve(request(next, nextOptions, redirects + 1));
      }
```
```js
// resilientDownload.js:14-20
function assertUrl(value, allowHttp = false) {
  const url = new URL(value);
  if (url.protocol !== 'https:' && !(allowHttp && url.protocol === 'http:')) {
    throw new Error(`Unsupported download protocol: ${url.protocol}`);
  }
  return url;
}
```
- **Root cause**: `assertUrl` 只检查协议、不检查主机；重定向的每一跳都既不做 DNS 解析后的内网地址判定（16 号报告在 `ofacAdapter.js` 里实现了同类防护，此处没有），也不限制回落目标是否为 loopback / 链路本地 / 云元数据地址（`169.254.169.254`）。跨源时虽然剥掉了 `authorization` 等头，但请求本身照发。
- **Impact**: 源 URL 由运维配置，实际风险取决于配置是否受控；但一旦 URL 被劫持或上游返回 302 指向内网服务，下载器会替运维访问内网并把响应体落盘。
- **Fix**: 在 `assertUrl` 中加入内网地址判定（复用 `ofacAdapter` 的 `_isPrivateIp`，并把该逻辑抽到共享工具），重定向每一跳都重新判定；`allowHttp` 仅在明确的本地测试场景开启。
- **Confidence**: Medium（代码事实确定；真实可利用性取决于部署时的 URL 来源，本环境未联网验证）

---

### [P2-16] `this._kmsConfig` 从未赋值 —— 四个 `_init*KMSWallet` 一调用就 TypeError

- **Location**: `data-sync/src/services/blockchainService.js:267-269`、`:299-301`、`:336-338`、`:367-369`；构造函数 `:64-95`。
- **Code**:
```js
// blockchainService.js:267-269
  async _initAWSKMSWallet() {
    const { awsKmsKeyId, awsRegion } = this._kmsConfig;
    logger.info('Initializing AWS KMS wallet adapter', { keyId: awsKmsKeyId.substring(0, 20) + '...' });
```
```js
// blockchainService.js:299-301
  async _initAzureKMSWallet() {
    const { azureKeyVaultName, azureKeyName } = this._kmsConfig;
    logger.info('Initializing Azure Key Vault wallet adapter', { vault: azureKeyVaultName, key: azureKeyName });
```
- **Root cause**: 构造函数（`:64-95`）从未给 `this._kmsConfig` 赋值——全文检索 `_kmsConfig` 只有上述 4 处**读取**、没有 1 处**写入**。四个方法都会在解构 `undefined` 时抛 `TypeError: Cannot destructure property 'awsKmsKeyId' of 'this._kmsConfig' as it is undefined`。
- **Impact**: 这四个方法是死代码——一旦有人按注释把它们接回 `_initWallet`，立即崩溃；`_initVaultKMSWallet` 还依赖 `process.env.VAULT_EXPECTED_ADDRESS`（`:345-350`）这种"人工填地址"的模式。当前实际生效的是 `_ensureWallet()`（`:249-263`）调用 `packages/shared` 的 `createSigner`，因此生产路径不受影响。
- **Fix**: 删除这四个未完成的方法，或补齐 `this._kmsConfig` 的构造（从环境变量读取 provider / region / keyId）并在 `_ensureWallet` 中按 provider 分派；同时真正读入 `KMS_PROVIDER`（见 P3-10）。
- **Confidence**: High

---

### [P2-17] `_processRetryQueue` 没有 `finally` —— 一次异常就让重试队列永久停摆

- **Location**: `data-sync/src/services/blockchainService.js:475-480`、`:539-543`。
- **Code**:
```js
// blockchainService.js:475-480
  async _processRetryQueue(contract) {
    if (this.isProcessingRetryQueue || this.retryQueue.length === 0) {
      return;
    }

    this.isProcessingRetryQueue = true;
```
```js
// blockchainService.js:539-543
    this.isProcessingRetryQueue = false;
    logger.info(`[RetryQueue] 处理完成，剩余 ${this.retryQueue.length} 个批次`);
  }
```
- **Root cause**: 置位与复位之间没有 `try/finally`；循环体内任何未被内层 try 捕获的异常（例如 `this._addToRetryQueue` 里的日志器抛错）都会让 `isProcessingRetryQueue` 永久停在 true。
- **Impact**: 此后每次调用都在 `:476` 直接 return，重试队列再也不会被处理；该标志同时出现在 `getStatus()`（`:804`）里，运维能看出队列"卡住"，但没有自愈路径。
- **Fix**: `try { … } finally { this.isProcessingRetryQueue = false; }` 包裹整个处理体。
- **Confidence**: Medium（异常来源需要具体触发条件，但"缺少 finally"这一代码事实确定）

---

### [P2-18] `runExclusive` 在临界区已经成功之后才抛"锁丢失" —— 调用方会把成功的写入当成失败重做

- **Location**: `data-sync/src/services/chainWriteLock.js:143-155`。
- **Code**:
```js
// chainWriteLock.js:143-155
  async runExclusive(fn) {
    if (typeof fn !== 'function') throw new Error('runExclusive requires a function');
    const acquired = await this.acquire();
    try {
      const result = await fn();
      if (acquired && !this.ownsLock) {
        throw new Error('Shared chain write lock was lost during the exclusive operation');
      }
      return result;
    } finally {
      if (acquired) await this.release();
    }
  }
```
- **Root cause**: `fn()` 已经执行完毕（链上写入已发生）之后才检查锁是否丢失并抛错；抛出的异常与"写入失败"无法区分。
- **Impact**: 调用方（`data-sync/scripts/daily-sync.js:1091-1097`）会把该异常当成整个同步失败并重跑，从而**重复提交同一批链上交易**——在 `RiskRegistry.sol` 的 1 小时更新频率限制下，第二次写入会被跳过（`:310` "Update too frequent"），造成本地库与链上不一致。
- **Fix**: 把锁丢失作为结果的一部分返回而不是异常：`const result = await fn(); return { result, lockLost: acquired && !this.ownsLock };`，由调用方决定是否重试；或在异常信息中明确区分"写入已完成但锁丢失，禁止自动重试"。
- **Confidence**: High

---

### [P2-19] `getStatus()` 在 KMS 路径下永远返回 `walletAddress: null`

- **Location**: `data-sync/src/services/blockchainService.js:800-809`；适配器地址字段 `:823-831`、`:934-942`。
- **Code**:
```js
// blockchainService.js:800-809
  getStatus() {
    return {
      isSyncing: this.isSyncing,
      isShuttingDown: this.isShuttingDown,
      isProcessingRetryQueue: this.isProcessingRetryQueue,
      retryQueueLength: this.retryQueue.length,
      contractAddress: this.contractAddress,
      walletAddress: this.wallet?.address || null,
    };
  }
```
```js
// blockchainService.js:823-831（BaseKMSAdapter 把地址存在 _address）
class BaseKMSAdapter {
  /**
   * @param {string} address - Ethereum address derived from the public key
   * @param {ethers.Provider} provider - Ethers provider
   */
  constructor(address, provider) {
    this._address = address;
    this._provider = provider;
  }
```
- **Root cause**: 签名器把地址存在 `this._address`（`BaseKMSAdapter` 与 `AWSKMSWalletAdapter` 的构造函数），只有 ethers 的 `Wallet` 才有 `.address` 属性；生产走 KMS 时 `this.wallet?.address` 为 undefined。
- **Impact**: 运维 / 健康检查通过 `getStatus()` 判断"到底用哪个钱包在签"时永远得到 null，无法确认 KMS 密钥对应的地址是否正确（地址错了只会表现为交易回滚或写到错误的签名者下）。
- **Fix**: 统一取值：`walletAddress: this.wallet ? await this.wallet.getAddress() : null`（`getStatus` 改为 async），或给各适配器补一个 `address` getter 别名。
- **Confidence**: High

---

### [P2-20] `syncToChain()` 早退分支返回 `undefined`，与成功分支返回类型不一致

- **Location**: `data-sync/src/services/blockchainService.js:662-672`、`:697-700`、`:731-737`。
- **Code**:
```js
// blockchainService.js:662-672
  async syncToChain() {
    // [High] 优雅停机检查
    if (this.isShuttingDown) {
      logger.info('[Sync] 检测到停机信号，跳过本次同步');
      return;
    }

    if (this.isSyncing) {
      logger.info('[Sync] 已有同步任务在运行');
      return;
    }
```
```js
// blockchainService.js:731-737（成功分支）
    return {
      successCount: totalSuccessCount,
      failedCount: totalFailedCount,
      retryQueueLength: this.retryQueue.length,
    };
```
- **Root cause**: 三个早退分支 `return;`（undefined）与成功分支返回对象类型不一致。
- **Impact**: 调用方无法区分"无事可做"、"正在同步"和"同步成功"。与 23 号报告第 6 条（`scripts/syncToChain.js` 读取 `result.success`）相关：那里已表现为脚本在成功写入后打印"❌ 同步失败: undefined"并退出 1。
- **Fix**: 统一返回对象，如 `{ skipped: true, reason: 'shutting_down' | 'already_syncing' | 'nothing_to_sync', successCount: 0, failedCount: 0, retryQueueLength: this.retryQueue.length }`。
- **Confidence**: High

---

### [P2-21] 优雅停机固定 `process.exit(0)` —— 失败或中断的同步也以成功退出

- **Location**: `data-sync/src/services/blockchainService.js:109-143`。
- **Code**:
```js
// blockchainService.js:109-113
    const cleanup = async () => {
      // [High] 设置停机标志，通知正在进行的同步操作停止
      this.isShuttingDown = true;
      logger.info('正在等待当前批次处理完成以优雅停机...');
```
```js
// blockchainService.js:143
    process.exit(0);
```
- **Root cause**: SIGINT / SIGTERM 清理钩子无条件 `process.exit(0)`，不区分退出前是否存在未落库的重试批次或失败计数。
- **Impact**: 被运维 Ctrl-C 或被编排系统终止时，即使当时正处在"批次失败、地址未上链"的状态，进程也以 0 退出；CI / 守护进程据此判断"本次任务成功"，而实际上有一批地址（`retryQueue`，见 P1-1）永远丢失。
- **Fix**: 按退出前状态决定退出码：存在未落库的 `retryQueue` 或 `failedCount > 0` 时 `process.exit(1)`，否则 0；并把退出码写入同步日志。
- **Confidence**: High

---

### [P3-1] `errorStack` 取了不用 —— 堆栈既不入库也不进日志

- **Location**: `data-sync/src/services/dlq.js:55`。
- **Code**:
```js
// dlq.js:54-55
    const errorMessage = error instanceof Error ? error.message : String(error || 'Unknown error');
    const errorStack = error instanceof Error ? error.stack : null;
```
- **Root cause**: `errorStack` 赋值后在 `recordFailure` 内从未被引用（既不入库也不进日志）。
- **Impact**: DLQ 表里只有 message（`dlq.js:69`），排障时拿不到堆栈，而 `processRecord` 抛出的往往是深层错误。
- **Fix**: 把堆栈截断后写入 `error` 字段或新增 `stack` 字段；至少 `secureLog.error` 打印 `error.stack`。
- **Confidence**: High

---

### [P3-2] `unknown-${failed}` 兜底 ID 跨轮次冲突，覆盖上一轮的 DLQ 记录

- **Location**: `data-sync/src/services/scheduler.js:193`；DLQ 键 `data-sync/src/services/dlq.js:97`。
- **Code**:
```js
// scheduler.js:193
          const recordId = entry.uid || entry.sourceId || `unknown-${failed}`;
```
- **Root cause**: 失败计数 `failed` 每个数据源每轮从 1 重新计数，不同轮次的第 N 个失败条目得到同一个 `recordId`；DLQ 的查找键是 `(source, recordId)`（`dlq.js:97` findFirst + update）。
- **Impact**: 第二轮的失败会覆盖第一轮同一序号的死信记录（`error` / `retryCount` 被重置），历史丢失、计数失真。
- **Fix**: 兜底 ID 加上时间戳或内容哈希，如 `unknown-${Date.now()}-${failed}`；更好的做法是保证条目本身有稳定 ID（OFAC 适配器已提供 `uid`，见 `sanctions-sync.js:659`）。
- **Confidence**: High

---

### [P3-3] `getSourceConfig` 在读路径里自动建行，check-then-act 竞态

- **Location**: `data-sync/src/services/scheduler.js:53-67`。
- **Code**:
```js
// scheduler.js:53-67
    // 如果不存在，自动创建
    if (!config) {
      config = await this.prisma.dataSourceConfig.create({
        data: {
          name,
          enabled: true,
          lastSyncMode: 'full',
        },
      });
      secureLog.info(`[IncrementalScheduler] 自动创建数据源配置: ${name}`);
    }

    return config;
```
- **Root cause**: 读方法带写副作用，且是典型的 check-then-act；`DataSourceConfig.name` 是 `@unique`（`schema.prisma`）。
- **Impact**: 两个进程 / 协程同时首次同步同一数据源时，其中一个 `create` 抛唯一约束冲突（Prisma P2002），异常冒泡出 `resolveSyncMode` → 被 `syncSource` 的 catch 吞掉并错误地回退到"缓存数据"（`scheduler.js:166-178`）。
- **Fix**: 用 `upsert`（`where: { name }`）替代 findUnique + create，或把初始化动作移到显式的 `init()`。
- **Confidence**: High

---

### [P3-4] `console.log` 与项目 logger 混用，关键结果行不进日志文件

- **Location**: `data-sync/src/services/databaseService.js:87`、`:166`（对比 `:7-8` 已创建的 `logger`）。
- **Code**:
```js
// databaseService.js:87
    console.log(`[Database] 开始保存 ${addresses.length} 个地址...`);
```
```js
// databaseService.js:166
    console.log(`[Database] 保存完成: 新增 ${newCount}, 更新 ${updatedCount}, 错误 ${errors.length}`);
```
- **Root cause**: 文件顶部已有 `const logger = createLogger('databaseService');`（`:7-8`），但这两处仍用 console（无级别、无时间戳、不进日志文件），而同文件的错误用的是 `logger.error`（`:148-152`）。
- **Impact**: 关键结果行不进结构化日志 / 日志文件，采集侧无法按 level 过滤；风格不一致。
- **Fix**: 统一改为 `logger.info(...)`。
- **Confidence**: High

---

### [P3-5] `sanitizeObject` 对数组返回 `{}` —— 数组型 metadata 被静默清空

- **Location**: `data-sync/src/services/databaseService.js:21-22`、`:215-217`。
- **Code**:
```js
// databaseService.js:21-22
function sanitizeObject(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return {};
```
- **Root cause**: 数组被直接判空返回 `{}`，而 `mergeMetadata`（`:215-217`）用 `sanitizeObject` 处理 metadata。
- **Impact**: metadata 若本身是数组（部分适配器可能给标签数组），更新路径会把它整体清空成 `{}`（仅剩 `updatedAt`），造成元数据丢失。
- **Fix**: `if (Array.isArray(obj)) return obj.map(v => (v && typeof v === 'object' ? sanitizeObject(v) : v));`
- **Confidence**: High

---

### [P3-6] 下载重试退避是线性的，且忽略 `Retry-After`

- **Location**: `data-sync/src/services/resilientDownload.js:193-195`、`:89`。
- **Code**:
```js
// resilientDownload.js:193-195
        if (attempt < attempts) {
          await new Promise(resolve => setTimeout(resolve, Math.min(5000, attempt * 1000)));
        }
```
- **Root cause**: 退避为 1s / 2s / 3s（线性，`Math.min(5000, attempt * 1000)`），且完全不读取响应的 `Retry-After` 头；`attempts` 默认 3。
- **Impact**: 对 429 / 503 的源，每轮只等 1–3 秒就重试，很容易在限流窗口内连续失败三次直接放弃。
- **Fix**: 退避改为指数形式并加抖动，例如 `const wait = Math.min(60000, 1000 * Math.pow(2, attempt)) + Math.random() * 500;`，并在响应含 `Retry-After` 时以其为准。
- **Confidence**: High

---

### [P3-7] 下载成功后 `.part.json` 断点元数据不清理

- **Location**: `data-sync/src/services/resilientDownload.js:109`、`:176-186`。
- **Code**:
```js
// resilientDownload.js:109
    const partMeta = `${part}.json`;
```
```js
// resilientDownload.js:176-186
        fs.renameSync(part, destination);
        const metadata = {
          sourceUrl,
          destination,
          size: fs.statSync(destination).size,
          sha256,
          digestVerified: Boolean(authoritativeDigest),
          resumed: offset > 0,
          fetchedAt: new Date().toISOString(),
        };
```
- **Root cause**: 成功后只把 `part` rename 成 `destination`，`${destination}.part.json` 留在磁盘上。该文件由失败分支写入（`:191`），成功分支从不删除它；只有断点不可复用的分支（`:116-119`）才会 `fs.rmSync` 掉它。
- **Impact**: 缓存目录里堆积陈旧的断点元数据；下一轮若 `part` 已不存在，则 `fs.existsSync(part)` 为 false（`:110`），该元数据既不会被读取也不会被删除，这些文件会长期残留并被后续写入覆盖。
- **Fix**: 成功后 `fs.rmSync(partMeta, { force: true });`
- **Confidence**: High

---

### [P3-8] 陈旧锁清理存在 TOCTOU 竞争

- **Location**: `data-sync/src/services/resilientDownload.js:70-82`。
- **Code**:
```js
// resilientDownload.js:70-82
function acquireDestinationLock(destination) {
  const lockPath = `${destination}.lock`;
  try {
    return { fd: fs.openSync(lockPath, 'wx'), path: lockPath };
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const stat = fs.statSync(lockPath, { throwIfNoEntry: false });
    if (stat && Date.now() - stat.mtimeMs > LOCK_STALE_MS) {
      fs.rmSync(lockPath, { force: true });
      return { fd: fs.openSync(lockPath, 'wx'), path: lockPath };
    }
    throw new Error(`Another download is already writing ${path.basename(destination)}`);
  }
}
```
- **Root cause**: "判定陈旧 → 删除 → 重新创建"之间没有原子性：两个进程可以同时判定陈旧、都执行 `rmSync`、都成功重建。
- **Impact**: 极小概率下两个下载进程同时写同一个 destination，`.part` 文件互相覆盖，产物可能损坏。
- **Fix**: 陈旧锁的删除改用 `rename` 到临时名后再删，并在删除前二次确认 mtime 未变；锁文件内容写入 pid + 时间戳以便判定归属。
- **Confidence**: Medium

---

### [P3-9] `fs.renameSync` 跨文件系统会失败（EXDEV）

- **Location**: `data-sync/src/services/resilientDownload.js:176`。
- **Code**:
```js
// resilientDownload.js:176
        fs.renameSync(part, destination);
```
- **Root cause**: `part` 与 `destination` 通常同目录，不会跨设备；但当 `destination` 指向符号链接或 bind mount 指向别处时，`rename` 会抛 `EXDEV`。
- **Impact**: 下载已完成却在最后一步失败 → 进入重试循环，`.part` 文件被反复重下。
- **Fix**: 捕获 `EXDEV` 后退化为 copy + unlink，或显式校验两者同设备。
- **Confidence**: Low（需要特定部署形态才会触发；本环境未构造该场景验证）

---

### [P3-10] 错误信息让运维设置一个代码并不读取的环境变量

- **Location**: `data-sync/src/services/blockchainService.js:180-183`。
- **Code**:
```js
// blockchainService.js:180-183
      if (!hasKms || process.env.SYNC_PRIVATE_KEY || process.env.PRIVATE_KEY) {
        const errMsg = '❌ [Security] 生产环境密钥配置违规！必须使用 HSM/KMS 且禁止明文私钥。' +
                       '请设置 KMS_PROVIDER=aws 和 AWS_KMS_KEY_ID' +
                       `（当前 NODE_ENV="${process.env.NODE_ENV || ''}"）`;
```
- **Root cause**: 判定条件只读 `AWS_KMS_KEY_ID` / `SYNC_PRIVATE_KEY` / `PRIVATE_KEY`，**从不读 `KMS_PROVIDER`**，提示语却要求设置它。
- **Impact**: 运维按提示设置 `KMS_PROVIDER=aws` 后，仍可能因 `AWS_KMS_KEY_ID` 缺失而继续失败，错误信息把排查方向指偏。`packages/shared` 的 `createSigner` 是否读取 `KMS_PROVIDER` 不在本次范围内（见 23 号报告对 `KmsSigner.ts` 的结论）。
- **Fix**: 统一由 `packages/shared` 暴露"当前 KMS 配置来源"，或在本文件里真正校验并使用 `KMS_PROVIDER`。
- **Confidence**: Medium（代码事实确定；`packages/shared` 的读取逻辑需按 23 号报告复核）

---

### [P3-11] 日志打印 KMS Key ID 的前 20 个字符

- **Location**: `data-sync/src/services/blockchainService.js:269`。
- **Code**:
```js
// blockchainService.js:269
    logger.info('Initializing AWS KMS wallet adapter', { keyId: awsKmsKeyId.substring(0, 20) + '...' });
```
- **Root cause**: KMS Key ID 不是密钥 material，但仍是敏感标识符，且被截断后仍足以定位密钥；该行所在方法当前不可达（见 P2-16）。
- **Impact**: 低。日志若外泄，会暴露 KMS 密钥标识与账户结构。
- **Fix**: 只记录 key id 的哈希前 8 位，或完全不记录。
- **Confidence**: Medium（该方法当前不可达，实际影响取决于是否被重新接线）

---

### [P3-12] Gas 降级逻辑依赖错误文案字符串匹配

- **Location**: `data-sync/src/services/blockchainService.js:615-622`、`:745-747`。
- **Code**:
```js
// blockchainService.js:615-622
    const maxGasLimitBig = BigInt(GAS_CONFIG.maxGasLimit);
    if (estimatedGas > maxGasLimitBig) {
      throw new Error(
        `Gas估算超出硬上限: ${estimatedGas} > ${maxGasLimitBig}. ` +
        `请减少批次大小或优化合约。`
      );
    }
```
```js
// blockchainService.js:745-747
          // [Medium] Fix: 如果是 Gas 超限且批次大小 > 1，拆分批次重试
          if (error.message.includes('Gas估算超出硬上限') && batch.length > 1) {
```
- **Root cause**: 用错误消息中的中文字面量做控制流判断；错误消息一旦被修改、国际化或包装，降级逻辑即失效。
- **Impact**: 批次降级失效 → 整批进入重试队列 → 又因 P1-1（死信不落库）而丢失。
- **Fix**: 定义带 `code` 的自定义错误类（如 `GasLimitExceededError`），用 `error.code === 'GAS_LIMIT_EXCEEDED'` 判断。
- **Confidence**: High

---

### [P3-13] `chainWriteLock` 用 `console.error` 而非项目 logger

- **Location**: `data-sync/src/services/chainWriteLock.js:55-59`。
- **Code**:
```js
// chainWriteLock.js:55-59
        } catch (error) {
          // Keep trying before the bounded TTL; never extend another owner's lock.
          console.error(`[ChainWriteLock] renewal failed: ${error.message}`);
        }
```
- **Root cause**: 该文件未引入 `../utils/logger`，与仓库内其它模块（如 `dlq.js:14`）不一致。
- **Impact**: 续期失败只进 stdout，不进日志文件；错误信息来自 Redis 客户端，理论上可能包含连接串（含口令）。
- **Fix**: 改用 `secureLog.error`，并对消息做 URL / 凭据脱敏。
- **Confidence**: Medium（"不进日志文件"确定；"可能包含连接串"未在本环境构造复现）

---

### [P3-14] `alertPermanentFailures` 吞掉告警发送失败却仍返回 `alerted: true`

- **Location**: `data-sync/src/services/dlq.js:352-363`。
- **Code**:
```js
// dlq.js:352-363
    secureLog.error(`[DLQ] ${message}`);

    try {
      await sendAlert(message);
    } catch (alertError) {
      secureLog.error(`[DLQ] 告警发送失败: ${alertError.message}`);
    }

    return { alerted: true, count: failures.length, bySource };
```
- **Root cause**: `sendAlert` 失败只记日志，但返回值仍然是 `alerted: true`。
- **Impact**: 调用方（`scheduler.js:286` `await this.dlq.alertPermanentFailures();`）拿到的返回值不反映告警是否真的发出；`alerted: true` 会误导监控。同时该告警路径没有备用通道，`sendAlert` 失败即等于死信无人知晓。
- **Fix**: 失败时返回 `{ alerted: false, error: alertError.message }`，并为告警增加降级通道（如落盘待发队列）。
- **Confidence**: High

---

## 四、跨模块说明

1. **与 16 号报告相关**：16 号的跨模块注记指出 `databaseService.assertAddress` / `saveAddresses` 会吞掉单行错误（那是因为 39 位十六进制地址被逐行 catch 静默丢弃）。本报告的 P2-9（riskScore NaN 丢行）、P2-10（sources 字符串丢标签）、P2-11（`sanitizeObject` 只覆盖 update 路径）是同一"逐行 catch 掩盖数据问题"模式在该文件中的另外三个具体实例，不重复 16 号的结论。
2. **与 23 号报告第 6 条相关**：`scripts/syncToChain.js` 读 `result.success` 而 `syncToChain()` 返回 `{successCount, failedCount, retryQueueLength}` 或 `undefined`——脚本侧问题见 23 号；本报告 P2-20 只记录服务侧成因。
3. **与 23 号报告第 3 条相关**：`chainWriteLock` 在未配置 `REDIS_URL` 且 `required=false` 时 `acquire()` 返回 false、`runExclusive` 照常执行回调（CI 即如此运行）——该条已在 23 号报告记录，本报告不重复；本文件自身的其它缺陷见 P2-18、P3-13。
4. **与 23 号报告"`KMS 分支接线正确`"结论不冲突**：23 号核对的是 `daily-sync.js` 的 `createSigner` 用法；本报告 P2-16 只针对 `blockchainService.js` **内部自带**的四个 `_init*KMSWallet` 死方法——该文件实际生效的 `_ensureWallet()` 同样走 `packages/shared` 的 `createSigner`（`blockchainService.js:249-263`），未被本报告认定为缺陷。
5. **`databaseService.js` 曾被 16 号报告作为支撑文件引用**（其 `assertAddress` 拒绝 39 位十六进制地址）；本次已把它作为正式审查对象完整审阅，故上面第 1 条是同一文件的不同缺陷面，不是重复立项。
6. **`data-sync/src/services/` 目录内的六份文件之间存在实际调用链**（`scheduler.js` → `dlq.js` + `sanctions-sync.js`；`blockchainService.js` → `databaseService.js` + `chainWriteLock.js`），本报告的所有跨文件结论均按该调用链核对过契约（返回值字段名、异常类型、Prisma delegate 名、schema 字段名）。

## 五、覆盖确认

| 文件 | 总行数 | 非空行 | 逐行读完 | 说明 |
|---|---|---|---|---|
| `data-sync/src/services/blockchainService.js` | 1076 | 943 | ✅ 是 | 全文读完（含 4 个 KMS 适配器类与 `BaseKMSAdapter`） |
| `data-sync/src/services/scheduler.js` | 408 | 348 | ✅ 是 | 全文读完（`IncrementalSyncScheduler` 全部方法） |
| `data-sync/src/services/dlq.js` | 398 | 348 | ✅ 是 | 全文读完（`DLQService` 全部方法） |
| `data-sync/src/services/databaseService.js` | 319 | 286 | ✅ 是 | 全文读完（`DatabaseService` 全部方法 + `sanitizeObject`） |
| `data-sync/src/services/resilientDownload.js` | 210 | 194 | ✅ 是 | 全文读完（`downloadWithResume` / `downloadTextWithResume` / `request` / `assertUrl` / `digestFromHeader` / `sha256File` / `acquireDestinationLock`） |
| `data-sync/src/services/chainWriteLock.js` | 158 | 148 | ✅ 是 | 全文读完（`ChainWriteLock` 全部方法） |
| **合计** | **2569** | **2267** | | |

- **没有任何范围内的文件被跳过或只读片段**；`glob` 返回的 `data-sync/src/services/` 下文件总数为 6，与上表一致，目录内无其它文件（含子目录）。
- 本次审查**未执行**任何测试、构建、lint、迁移、安装或网络请求；所有结论均来自静态阅读 + 对 `data-sync/prisma/schema.prisma`、`data-sync/sanctions-sync.js`、`apps/contracts/contracts/RiskRegistry.sol` 的只读比对。
- **未修改、创建或删除任何源码文件**；本次唯一的写入是本报告 `AUDIT_2026-12-07/findings/20-data-sync-services.md`。

---

## 六、主会话独立核实与补充发现（2026-12-07 追加）

本节由主会话在子代理报告落盘后**独立复核**得出，不采信子代理自述；每条均以「源码原文 + 行号」为据。

### 6.1 子代理 3 条 P1 的复核结论：全部成立

| 编号 | 结论 | 主会话复核依据 |
|---|---|---|
| P1（`markAsFailedPermanently` 不存在） | **成立** | `databaseService.js` 全部方法为 `saveAddresses` / `normalizeAddressData` / `ensureJsonString` / `mergeSources` / `mergeMetadata` / `parseJsonArray` / `parseJsonObject` / `getStats` / `getRecentLogs` / `getUnsyncedAddresses` / `markAsSynced` / `disconnect`（另有 `assertAddress` / `clampLimit`），**无 `markAsFailedPermanently`**。`blockchainService.js:126` 与 `:493` 的调用必抛 `TypeError`，且两处都在 `try/catch` 内 → 异常被吞成一行 `logger.error`。`:126` 注释自称「防止数据丢失」，实际停机时整个重试队列静默丢失；`:493` 注释自称「写入数据库死信记录」，实际死信记录从未写入，批次用尽重试后静默消失。 |
| P1（ABI 缺 `BatchUpdateSkipped`） | **成立，且比报告描述更严重** | `blockchainService.js:45-61` 的 `CONTRACT_ABI` **只含 `batchUpdateRiskProfiles` 一个 function，没有任何 event 条目**。而 `syncedAddresses` 在 `:579` 于**发交易之前**就 `push` 了全部格式合法地址，`:641-656` 收到回执后只校验 `receipt.status !== 1`，`:735` 直接 `markAsSynced(tx.syncedAddresses)`。链上 `RiskRegistry.sol:285-313` 有 5 类 skip 且**交易仍 status=1**：零地址、分数>100、tier>CRITICAL、标签超限、以及 `:309-311` 的 `Update too frequent`（`MIN_UPDATE_INTERVAL` 1 小时）。→ **所有被合约跳过的地址在 DB 里被永久标记为已同步**，其中「1 小时内重复同步」是最常见触发路径。同仓 `chainProfileSync.js:251-273` 已实现正确范式并留下明确注释「以合约事件为准统计实际更新与跳过，不能把交易 status=1 当作业务写入成功」，`blockchainService.js` 是唯一的例外。 |
| P1（`getUnsyncedAddresses` 默认 100 且不分页） | **成立** | `databaseService.js:285` `async getUnsyncedAddresses(limit = 100)`，`:286` `clampLimit(limit, 100, 500)`；`:62-66` `clampLimit` 对 `undefined` → `Number.parseInt(undefined)` = `NaN` → `!Number.isFinite` → 返回 `def=100`。`blockchainService.js:695` 以**无参**调用，`syncToChain()` 全文无外层循环 → 单次运行最多同步 100 条（2 批 × 50），第 101 条起永远不会被同步，且 `findMany`（`:287-290`）**无 `orderBy`**，每次取到的 100 条不保证相同。 |

### 6.2 新增 P0 级发现（子代理报告未覆盖）

#### [P0-A] data-sync 同步路径无条件擦除链上标签，并可解除已制裁地址

- **Location**: `data-sync/src/services/blockchainService.js:580`、`:583-603`；`apps/contracts/contracts/RiskRegistry.sol:362-369`、`:380-387`；`apps/contracts/contracts/layer1/PreTransactionGuard.sol:28-38`
- **Code**:
```js
// blockchainService.js:578-580 —— tags 对每个地址恒为空数组
accounts.push(addr.address);
syncedAddresses.push(addr);
tags.push([]);

// blockchainService.js:583-603（节选）—— 非 BLACKLIST 一律 sanctioned=false
case 'GRAYLIST':  riskScores.push(50); tiers.push(2); isSanctionedList.push(false); break;
case 'WHITELIST': riskScores.push(0);  tiers.push(1); isSanctionedList.push(false); break;
default:         riskScores.push(30); tiers.push(0); isSanctionedList.push(false);
```
```solidity
// RiskRegistry.sol:362-369 —— 替换语义，先删后建
// [H-02] Fix: 清除旧标签并设置新标签
delete profile.tags;
for (uint256 i = 0; i < tags.length; i++) {
    profile.tags.push(tags[i]);
    emit AddressTagged(addr, tags[i]);
}

// RiskRegistry.sol:380-387 —— sanctioned 由 true 变 false 即移出制裁名单
if (sanctioned && !wasSanctioned) {
    sanctionedIndex[addr] = sanctionedAddresses.length;
    sanctionedAddresses.push(addr);
    totalSanctioned++;
} else if (!sanctioned && wasSanctioned) {
    _removeSanctioned(addr);
}
```
```solidity
// PreTransactionGuard.sol:31-37 —— Guard 的 BLOCK 判定直接依赖被擦除的字段
(uint256 score,,,,, bool sanctioned, bool exists,) = riskRegistry.getProfile(addr);
if (!exists) return RiskAssessment(Action.ALLOW, 0, 0, "No data", block.timestamp, false);
Action a = Action.ALLOW;
if (sanctioned || score >= blockThreshold) a = Action.BLOCK;   // blockThreshold = 80
else if (score >= warnThreshold) a = Action.WARN;              // warnThreshold  = 50
```
- **Root cause**: `_sendBatchWithGasLimit` 把 `tags` 硬编码为 `[]`、把 `sanctioned` 按 `category` 推导（BLACKLIST 之外一律 `false`），而链上 `_updateRiskProfileInternal` 的语义是「`delete profile.tags` 后按入参重建」+「`sanctioned` 转 false 时 `_removeSanctioned`」。调用方与被调用方的契约不匹配。
- **Impact**:
  1. **标签体系整体失效**：任何被 data-sync 写入过的地址，链上 `profile.tags` 被清空。`riskGrading.js:114-145` 定义的 `OFAC_SDN` / `OFAC_SDN_ADVANCED` / `OPEN_SANCTIONS` / `HMT_OFSI` / `Chainalysis` 等标签**从未有任何一枚能到达链上**（写进去的就是 `[]`）。
  2. **可解除链上制裁**：DB 中 `category` 为 `GRAYLIST` / `WHITELIST` / `UNKNOWN` 的地址，写链时 `sanctioned=false`。若该地址此前在链上受制裁，`_removeSanctioned(addr)` 会将其从 `sanctionedAddresses[]` 移除并 `totalSanctioned--`。`ALLOWED_CATEGORIES`（`databaseService.js:12`）显式允许 `UNKNOWN`，`data-sync/src/scheduler.js:182/258` 的 `validateCategory` 默认值为 `'BLACKLIST'`，故非 BLACKLIST 行真实存在。
  3. **链上判定降级**：`PreTransactionGuard.assessAddress` 读 `getProfile` 的 `sanctioned` 与 `score`。二者被抹成 `false` + `50/30/0` 后，`score >= blockThreshold(80)` 不再成立 → 判定从 `BLOCK` 降为 `WARN`（`>= 50`）或 `ALLOW`（`< 50`）。
  4. **子图长期分叉**：`delete profile.tags` **不发射** `AddressUntagged`，而子图只订阅 `AddressTagged` → 子图保留陈旧标签、链上已空。
- **Fix**: 写入前读取链上现有档案并**保留** `tags` 与 `sanctioned`（只升不降）；`tags` 应传 `[encodeBytes32(addr.tag)]` 而非 `[]`。**不要修改合约**：`delete profile.tags` 的替换语义是 `[H-02]` 明确记录的产品决策，缺陷在调用方。
- **Confidence**: High（链上语义、调用方实参、Guard 判定三处均已逐行核对）

#### [P0-B] DB 的 `riskScore` 与 `tag` 在同步路径被完全丢弃

- **Location**: `blockchainService.js:583-603` 对比 `scheduler.js:194`、`:291`、`:297`
- **Code**:
```js
// scheduler.js:194 —— 上游确实取出了 riskScore 与 tag
select: { address: true, riskScore: true, tag: true, category: true, source: true, description: true },

// blockchainService.js:583-603 —— 只读 addr.category，riskScore 变常量，tag 变 []
switch (addr.category) {
  case 'BLACKLIST': riskScores.push(100); tiers.push(4); isSanctionedList.push(true);  break;
  case 'GRAYLIST':  riskScores.push(50);  tiers.push(2); isSanctionedList.push(false); break;
  case 'WHITELIST': riskScores.push(0);   tiers.push(1); isSanctionedList.push(false); break;
  default:          riskScores.push(30);  tiers.push(0); isSanctionedList.push(false);
}
```
- **Root cause**: 同步路径不消费上游算好的 `riskScore` / `tag`，而是用 `category` 反推四个常量。
- **Impact**: `riskGrading.js` 的整套评分与标签体系在链上完全失效。另 `default` 分支 `riskScores.push(30)` 配 `tiers.push(0)`（UNKNOWN）与 `riskGrading.js:57` 的档位定义 `UNKNOWN = 0..29` 冲突（30 应为 `LOW=1`），链上出现「分数 30 但等级 UNKNOWN」的自相矛盾档案。
- **Fix**: 改用 `addr.riskScore` 与 `addr.tag`，tier 按 `riskGrading.js` 档位映射。
- **Confidence**: High

### 6.3 复核过程中排除的误报

- `scripts/upgrade-v2-fix.js`（合约侧）**不可达**：文件第 1 行即 `throw new Error('This deprecated contract script is disabled...')`，且其升级方向是 `RiskRegistryV2 → RiskRegistryV2 v2.1.1`（同布局），不构成 V1→V2 越界。
- `scripts/upgrade-riskregistry-p0-2.js:20` 虽以裸 `upgradeToAndCall(execImpl, '0x')` 升级，但步骤 1（`:32`）部署的是 `RiskRegistry`（V1）自身，升级方向为 V1→V1，**不构成存储布局越界**。

- 本节追加内容由主会话写入；未修改任何源码，未运行测试。
- 报告编码 UTF-8（无 BOM），换行 LF。
