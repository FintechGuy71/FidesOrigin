# 审查单元 12 收口：data-publisher 核心链路

- 原报告：`findings/12-data-publisher-core.md`（353 行，5 P1 + 5 P2 + 4 P3 = 14 条）
- 范围：`data-publisher/src/{publisher,message-queue,monitor,cluster-coordinator,scheduler,batch-scheduler,types,riskTier}.ts`
- 排除：`apps/web`（只读证据来源）、`packages/ui`
- 本轮日期：2026-12-10
- 快照：`C:\Users\wesleyyang\Documents\MiniMax\FidesOrigin\.audit-backup-20261207`（本机无 git，快照是唯一回滚手段）

## 0. 结论摘要

原报告 14 条**逐条对当前代码核实**后：

| 判定 | 条数 | 条目 |
|---|---|---|
| 本轮之前已修复 | 13 | P1 全部 5 条、P2 的 #6 #7 #9 #10、P3 全部 4 条 |
| 本轮修复（既有修复的残余） | 1 | #8 的 `recordGas` / `fides_gas_used` 子项 |
| 仍存在（in-scope） | 0 | - |

**必须说清的一点**：这 13 条**不是本轮修的**。原报告撰写之后、快照之后，代码库已经落地了对应修复（含 5 个新模块与 6 个新测试文件）。本轮的工作是（a）逐条取证确认它们确实已修且修得对，（b）补上唯一遗漏的残余。

本轮实际改动 **2 个文件**：

1. `data-publisher/src/scheduler.ts` —— 接口新增**可选**成员 `recordGas?`，`recordPublishResults` 接线 gas 观测。
2. `data-publisher/tests/audit2026-gas-metric.test.js`（新增）—— 3 条回归用例。

未安装依赖、未做删除、未做任何链上写操作。

## 1. 基线核验

### 1.1 原报告的基线声明不适用

`data-publisher/src` 共 29 个 `.ts` 文件，与快照逐个哈希比对：

- **28 / 29 与快照不同**；唯一未变的是 `batch-scheduler.ts`（`712f73274a35`）。
- **5 个模块在快照中不存在**（`bak: MISSING`）：`safe-http.ts`、`plaintext-signer-guard.ts`、`deferred.ts`、`countries.ts`、`chains.ts`。
- 因此原报告的行数与结论**不能直接套用**，本轮按当前代码重新定性。

### 1.2 原报告自述的行数已过时

| 文件 | 报告声称 | 当前实测 bytes | 当前实测行 | EOL |
|---|---|---|---|---|
| `publisher.ts` | 1008 | 46,631 | 1,341 | LF |
| `message-queue.ts` | 514 | 24,688 | 719 | LF |
| `monitor.ts` | 543 | 22,260 | 625 | LF |
| `cluster-coordinator.ts` | 261 | 12,553 | 323 | LF |
| `scheduler.ts` | 332 | 18,827 | 536 | LF |
| `batch-scheduler.ts` | 66 | 1,990 | 65 | LF |
| `types.ts` | 119 | 4,115 | 156 | **CRLF** |
| `riskTier.ts` | 68 | 4,058 | 85 | LF |

`types.ts` 是**纯 CRLF**（156 对 CRLF / 0 裸 LF / 0 孤立 CR），其余 7 个文件是纯 LF。**仓库内 EOL 本就不统一**，且 `types.ts` 本轮未改动 —— 这是既有状况，不是本轮引入。

### 1.3 测试基线（本轮改动前）

```
tsc --noEmit  EXIT=0
jest          18 suites / 188 tests passed, 3.635s
```

**测试从 `../dist/src/...` 导入**，即跑的是编译产物 —— 所以任何源码改动之后必须先 `tsc`（**带产出**）再跑 jest，`tsc --noEmit` 不够。

## 2. 14 条逐条定性（对当前代码）

### 2.1 P1（5 条）—— 全部本轮之前已修

**#1 队列写入静默清空链上制裁标志并抹掉标签 —— FIXED**

报告的根因是 `RiskUpdatePayload` 只带 `{address, score, tier, chain}`，订阅端用 `isSanctioned: false` / `tags: []` 重建 profile，而 `RiskRegistry._updateRiskProfileInternal` 是覆盖语义。当前代码已改为**补丁语义**：

- `types.ts:17-23` 文档明确「Patch semantics: an absent isSanctioned/tags means "keep the on-chain"」。
- `message-queue.ts:20` 与 `:30` 载荷新增 `isSanctioned?: boolean`；`:178` 仅在调用方明确知道时才写入：`if (typeof options.isSanctioned === 'boolean') payload.isSanctioned = options.isSanctioned;`
- `publisher.ts:484-485` 重建时保留 `undefined`：`isSanctioned: typeof payload.isSanctioned === 'boolean' ? payload.isSanctioned : undefined`。
- `publisher.ts:953-954` 写入前回读链上并兜底：`const isSanctioned = profile.isSanctioned !== undefined ? profile.isSanctioned : onChain.sanctioned;`
- 幂等检查已按报告要求**同时比较制裁位与标签**（`publisher.ts:1190-1208` `isSameProfile` / `sameTags`）：
  - `if (effective.isSanctioned !== onChain.sanctioned) return false;`
  - `if (onChain.tagsBytes32 === undefined) return true;`（旧部署读不到标签时只比其余，避免误判）
  - `return this.sameTags(effective.tagsBytes32, onChain.tagsBytes32);` —— 长度 + 逐项大小写不敏感 hex 比对。
  - 方法注释即报告要求：「The tags are compared as well: a differing tag list must still trigger a write, and an identical one must not.」
- `message-queue.ts:179` 确认标签被真正携带：`if (Array.isArray(options.tags)) payload.tags = options.tags.map((tag) => String(tag));`
- 回归测试 `tests/audit2026-queue-sanction-patch.test.js` 存在。

**#2 链闸门对未列入 9 项映射的 CHAIN_ID 硬拒绝 —— FIXED**

报告指出 `!configuredChain` 让「配置链未知」变成硬拒绝，且映射缺 84532 / 421614 / 11155420 / 43114 / 534352 等。当前：

- 新模块 `chains.ts`（快照 MISSING）提供 `resolveChainName`（`:107`）、`chainIdToName`、`chainNameToId`，并已收录报告点名的缺口：`:37 84532: 'base-sepolia'`、`:38 421614: 'arbitrum-sepolia'`、`:40 11155420: 'optimism-sepolia'`、`:74 534352: ['scroll', 'scroll-sepolia']`。
- `publisher.ts:29` 导入这三个函数；`assertChainMatches` 改为**只有两侧都已知且确实不同才拒绝**：
  - `publisher.ts:530-532` 配置链未知时 `effectiveChainName` 为 `undefined`，转而向 provider 查询真实网络；
  - `publisher.ts:548` 消息链名本构建不认识时**接受并告警**（`logger.warn('Unable to verify message chain; accepting it', ...)`），不再抛错。

**#3 延迟写入硬编码 `chain="sepolia"` —— FIXED**

- `publisher.ts:708` `const chain = resolveChainName(config.publisher.chainId);` —— 由配置链 ID 派生，不再是字面量。
- `message-queue.ts:167-176` `chain` 已从「带默认值的可选参数」改为**必填位置参数**并做非空校验：`if (typeof chain !== 'string' || !chain.trim()) throw new Error('chain is required and must be a non-empty string');`
- `publisher.ts:800-812` 实际调用点确实传入派生出的 `chain`，并同时携带 `{ isSanctioned, tags }`。
- `message-queue.ts:159` 的注释记录了旧实现「string 'sepolia', so on CHAIN_ID=1 the publisher produced messages that...」，即该缺陷已被识别并消除。

**#4 本地同步互斥锁在短路路径重复释放 —— FIXED**

报告的根因是 `return job` 仍会跑 `finally`，第二次 `_release()` 在无等待者时把 `_locked` 置 false，而第一次释放已把锁交给一个**仍在运行**的等待者。当前：

- `scheduler.ts:34-42` release 闭包改为**幂等**：`let released = false; return () => { if (released) return; released = true; this._release(); };`
- `scheduler.ts:256` 与 `:293` 两条短路路径现在只 `return job`，注释写明「The lock and the local mutex are released by the finally block.」—— 不再自行释放。
- 仍保留的 `scheduler.ts:209` / `:218` 两处 `release()` 位于 `try` **之外**（集群锁获取失败 / 被他人持有的路径），只释放一次，不构成重复释放。
- `scheduler.ts:345-351` 的 `finally` 是唯一释放点。
- 回归测试 `tests/audit2026-scheduler-mutex.test.js` 断言三个并发任务 `maxActive === 1`，并覆盖「等待者仍在运行时第三个任务不得启动」—— 正是报告指出原测试缺失的场景。

**#5 未尊重合约 1 小时频率限制，队列更新被丢进 DLQ —— FIXED**

- 新模块 `deferred.ts`（快照 MISSING）：`:27 MIN_UPDATE_INTERVAL_SECONDS = 3600`、`:27 UPDATE_TOO_FREQUENT_SELECTOR`（`keccak256("UpdateTooFrequent(address)")[0:4]`）、`:27 isUpdateTooFrequentError()`、`:27 deferDelayForOnChainState()`。
- `publisher.ts:997-1008` **发送前**先判链上 `lastUpdated`，落在频率窗口内直接抛 `DeferredUpdateError`，不浪费 gas。
- `publisher.ts:1045-1051` 捕获到 revert 后按 `MIN_UPDATE_INTERVAL_MS + UPDATE_DEFER_MARGIN_MS` 重排。
- `message-queue.ts:233` 明确「The message is NOT counted as a failed attempt」—— 不再消耗 3 次重试预算。

### 2.2 P2（5 条）

**#6 `chain:write` 整批持锁，队列更新失败并进 DLQ —— FIXED**

- `publisher.ts:1157-1165` 单条路径拿不到锁时**不再**返回 `status: 'skipped'` 的失败结果，而是抛 `DeferredUpdateError(..., LOCK_CONTENTION_DEFER_MS)`：注释写明「The queued update must not fail (and end up in the DLQ) just because a batch currently holds the write lock. Defer it instead.」
- 配合 #5 的延迟通道，锁争用不再消耗重试预算。

**#7 集群同步锁仅咨询式、无围栏 —— FIXED**

- `cluster-coordinator.ts:23-28` 说明围栏令牌动机；`:28-49` 单调围栏计数（Redis 不可用时回落本地计数）；`:28-36` `isLockOwner()` 做精确 token 比对。
- `cluster-coordinator.ts:114-137` 恢复路径收紧为「观测到的 owner token 与陈旧心跳必须在**同一次 Lua 操作内**同时匹配」，注释明确「Never force-delete a changed lock.」
- `scheduler.ts:378-388` `assertClusterLockOwnership()`：失锁时抛带 `fencing = true` 标记的错误。
- `scheduler.ts:305-312` 发布前校验一次，**并把校验函数作为回调传给 `publisher.publish()`**，在每次单笔写入前再校验（注释「Re-checked before every single write.」）。
- `publisher.ts:822` 识别 `error.fencing === true` 并中止整批。

**#8 监控计数器与三条告警规则中的两条是死代码 —— 本轮修残余**

**已修部分（本轮之前）**：

- `scheduler.ts:60-72` 新增 `SchedulerMonitor` 结构化接口；`:89-100` 构造注入 + `setMonitor()`；`src/index.ts:50` 实际传入 `monitor`。
- 全部钩子都有调用方：`scheduler.ts:210` / `:219` / `:351`（`recordSyncOutcome`）、`:232`（`setAddressesTotal`）、`:302`（`setPendingUpdates`）、`:318`（`recordPublishResults`）、`:385-386`（`recordPublish` / `recordFailure`）、`:444`（`setDataSourceDown`）。
- 三条告警规则的数据源**均已接通**（`monitor.ts:314-360`）：
  - `oracle-balance-low` —— 直读 `publisher.getAddress()` + `provider.getBalance()`（`monitor.ts:317-332`），本来就是活代码；
  - `consecutive-sync-failures` —— `consecutiveSyncFailures` 由 `recordSync` 递增（`monitor.ts:588` 成功清零 / `:591` 失败 +1）；
  - `data-source-unreachable` —— `fides_data_source_down` 由 `scheduler.ts:444` 写入。
- `setOracleDeferredCount` 也是活代码：`publisher.ts:1314` 在 `startDeferredCountReporting()` 的轮询里调用。

**残余（本轮修）** —— `recordGas` / `fides_gas_used` 零调用方，见 §3。

**残余（未修）** —— `monitor.ts:55` `lastGasUsed` 是**只写字段**：全仓仅 `:55`（声明）、`:604`、`:605`（赋值），无任何读取方。接线 `recordGas` 并未改变这一点。见 §5。

**#9 RPC 读无超时，挂死时持锁卡住整条流水线 —— FIXED**

- `publisher.ts:579-595` 新增 `withTimeout<T>(promise, label, timeoutMs = RPC_READ_TIMEOUT_MS)`（`Promise.race` + 定时器，`finally` 清理）。
- 已应用于全部报告点名的读路径：`:567 getNetwork`、`:660`、`:893`、`:911`、`:1011 getFeeData`、`:1221 getBlockNumber`、`:1224 hasRole`、`:1258 getFeeData`。

**#10 120 s 确认超时留下 ethers 轮询器（竞速输家从不取消）—— FIXED（另有跨模块残余）**

- `publisher.ts:1063-1069` 改用 ethers 自带超时：`receipt = await tx.wait(1, CONFIRMATION_TIMEOUT_MS);` —— 注释写明「ethers cancels its poller when the timeout fires.」
- `publisher.ts:59` 常量说明：「Confirmation budget; also stops the ethers receipt poller (fixes #10).」
- **跨模块残余**：`batch-collector.ts:800-815` 仍是 `Promise.race([tx.wait(1), setTimeout])`。见 §5。

### 2.3 P3（4 条）—— 全部本轮之前已修

**#11 `getJob(job.id)` 永不可解析、历史上限是死代码 —— FIXED**

- `scheduler.ts:190-193` 注释记录旧实现按 type 存键，改为 `this.jobs.set(uniqueJobId, job);`
- `scheduler.ts:187-191` 裁剪逻辑现在真正会触发（按插入顺序删最旧）。
- `scheduler.ts:490-491` `getJob(id)` 现在能解析。

**#12 发布端 stream 写入无长度上限 —— FIXED**

- `message-queue.ts:71-80` 新增 `STREAM_MAXLEN = 10000` 与 `XADD_TRIM_OPTIONS`（`TRIM: { strategy: 'MAXLEN', strategyModifier: '~', threshold: 10000 }`）。
- **4 个 `xAdd` 调用点全部带 trim**：`:205`、`:253`、`:301`、`:377`（报告只点了 2 处，实际 4 处都已覆盖）。

**#13 处理失败后的 DLQ 分支不可达 —— FIXED**

- `message-queue.ts:545-562` 收敛为**单一 DLQ 决策点**：`const retriesExhausted = (envelope.retry_count ?? 0) >= MAX_RETRY_COUNT;` 之后统一 `sendToDLQ`。
- `message-queue.ts:632` 注释「Once the limit is reached, the single DLQ decision...」确认早期 return 已移除。

**#14 监控 HTTP 端点无鉴权 —— FIXED**

- `data-publisher/src/config.ts:313` `host: getEnv('MONITOR_HOST', '127.0.0.1')` —— **默认只绑环回**（报告建议的两种方案之一）。
- `data-publisher/src/config.ts:314` `authToken: process.env.MONITOR_AUTH_TOKEN || undefined`；`monitor.ts:148-154` 校验 `Authorization: Bearer`。
- `monitor.ts:540` `this.app.listen(config.monitor.port, config.monitor.host, ...)` 真正生效；`:547` 未配置 token 时打告警。
- `types.ts:97-102` 文档说明「set MONITOR_HOST=0.0.0.0 (plus MONITOR_AUTH_TOKEN) when a scraper reaches the pod from outside」。
- 回归测试 `tests/audit2026-monitor-live-endpoint.test.js` 存在。

## 3. 本轮改动

### F1 —— `recordGas` / `fides_gas_used` 接线（#8 残余，P2）

**修复前**：`monitor.ts:603-606` 定义了 `recordGas(gas: bigint)`，`monitor.ts:94-100` 注册了 `fides_gas_used` Histogram（help「Gas used per sync transaction」，buckets 50000 / 100000 / 150000 / 200000 / 300000 / 500000 / 1000000），但**全仓零调用方** —— `SchedulerMonitor` 接口（`scheduler.ts:60-72`）刻意没有声明它，`recordPublishResults` 只调 `recordPublish` / `recordFailure`。结果：直方图永远为空，没有任何面板能反映真实 gas 成本。

**修复后**（`scheduler.ts`，2 处 edit）：

1. 接口新增**可选**成员（`scheduler.ts:64-68`）：

```ts
  /**
   * [Audit 2026-12-07 #12 P2] Optional so an implementer that predates this
   * member keeps compiling; the caller guards with a typeof check.
   */
  recordGas?(gas: bigint): void;
```

2. `recordPublishResults`（`scheduler.ts:384-410`）在计数之后追加 gas 观测：

```ts
      if (typeof monitor.recordGas === 'function') {
        for (const r of results) {
          if (r.status === 'success' && typeof r.gasUsed === 'bigint' && r.gasUsed > BigInt(0)) {
            monitor.recordGas(r.gasUsed);
          }
        }
      }
```

**三个设计决定**：

- **接口成员设为可选 + `typeof` 守卫** —— `SchedulerMonitor` 是 `export` 的，`setMonitor()`（`scheduler.ts:99`）是公开方法。把 `recordGas` 设为必选会让任何早于本轮的外部实现方编译失败。
- **每笔成功交易观测一次** —— 直方图 help 是「Gas used per sync transaction」。**两处都已核实**：
  - `publishSingle`（`publisher.ts:1088-1093`）每笔交易返回恰好一个 `TxResult`，带自己的 `gasUsed`。
  - `runSyncJob` 走的 `publisher.publish()`（`publisher.ts:748` 起）**不是合约批量写** —— 它是 `for (const profile of batch) { const result = await this.publishSingle(profile); results.push(result); }`（`:796-797`），且锁**按地址**获取（`:771-772`）。所以一笔交易 = 一个 profile = 一个 `TxResult`，**不存在「一笔交易覆盖 50 个地址、gas 被重复计数 50 次」的情况**。
  - dry-run 路径（`publisher.ts:698-705`）返回 `status: 'success'` 但**不带 `gasUsed`**，正好被 `typeof r.gasUsed === 'bigint'` 过滤掉，不会把伪造的成功写进直方图。
  - **这是静态推理，本轮无 live RPC，未观测真实 gas。**
- **只观测 `status === 'success'` 且 `gasUsed > 0n`** —— `publisher.ts:988-993` 的跳过 / dry-run 路径返回 `gasUsed: BigInt(0)`，若不过滤会把 0 灌进最低桶；失败交易同样不该计入。`gasUsed` 缺失（`data-publisher/src/types.ts:142` 是 `gasUsed?: bigint`）也一并排除。

## 4. 验证

### 4.1 类型检查与全量测试

```
tsc (emit)   EXIT=0
jest 全量     19 suites / 191 tests passed, 3.823s
jest gas 单跑 1 suite  / 3 tests passed, 0.352s
```

基线（改动前）为 `tsc --noEmit EXIT=0` + `18 suites / 188 tests passed, 3.635s`。
`188 + 3 = 191` —— **逐项吻合，零回归**。

### 4.2 变异验证（确认新测试真的能抓住缺陷）

把 F1 的 gas 观测块整体回退（1 处 edit）后重跑：

```
tsc (emit)   EXIT=0
jest gas     EXIT=1  ->  1 failed, 2 passed

FAIL  observes only successful transactions that report positive gas
      expect(jest.fn()).toHaveBeenCalledTimes(expected)
      Expected number of calls: 2
      Received number of calls: 0
```

**只有第 1 条失败，这是符合预期的** —— 第 2 条（monitor 早于 `recordGas`）与第 3 条（`recordGas` 抛异常）钉的是**可选成员守卫**与**容错**契约，回退接线不影响它们。接线本身由第 1 条守卫。

还原后哈希与变异前**逐字节一致**：`scheduler.ts` `f11681471cba` / 18,827 B。

**注意**：`dist/` 在变异验证中会被编译成变异版，因此还原后**必须重新 `tsc`（带产出）再复跑**。已执行：还原后 `tsc EXIT=0` + 全量 `19 suites / 191 tests passed`。

### 4.3 行尾与编码（改动后）

| 文件 | bytes | 行 | CRLF | 孤立 CR | BOM | 以换行结尾 |
|---|---|---|---|---|---|---|
| `src/scheduler.ts`（改） | 18,827 | 536 | 0 | 0 | false | true |
| `tests/audit2026-gas-metric.test.js`（新增） | 3,298 | 86 | 0 | 0 | false | true |

两个本轮改动文件均为纯 LF / 无 BOM / 无孤立 CR / 以换行结尾。

### 4.4 未做的验证

- **无 live Redis / RPC / 链** —— 锁、DLQ、频率限制、gas 直方图的**运行时**行为均来自代码路径与合约源码的静态推理，不是观测结果。
- **未跑 lint** —— `package.json` 有 `lint`（`eslint src/**/*.ts scripts/**/*.ts`），本轮未执行。
- **未跑 `npm test` 的完整形态** —— `npm test` = `tsc && jest`；本轮用 `tsc`（产出）+ `jest` 等价覆盖。

## 5. 残余与跨模块

### 5.1 in-scope 残余（未修）

**`monitor.ts:55` `lastGasUsed` 是只写字段** —— 全仓仅 `:55`（声明）、`:604`、`:605`（赋值）三处，**无任何读取方**。接线 `recordGas`（F1）让它继续被写入，但仍然没有消费者。它是私有字段，不影响任何对外行为；删除被本机安全策略禁止（`Remove-Item` / `rm` / `del` / `rmdir` / `git clean` 全部被拒），因此只标注不删除。是否改为在 `/status` 暴露、或直接删除，需用户决定。

### 5.2 跨模块残余（findings/12 声明为范围外）

**`batch-collector.ts:800-815` 仍是未取消的 ethers 轮询器** —— 与 #10 同类缺陷：

```ts
    try {
      receipt = await Promise.race([
        tx.wait(1),
        new Promise<never>((_, reject) => {
          timeoutHandle = setTimeout(
            () => reject(new Error("Transaction confirmation timeout after 120s")),
            120_000
          );
        }),
      ]);
    } finally {
      if (timeoutHandle) clearTimeout(timeoutHandle);
    }
```

**精确状态**：**定时器泄漏已修**（`finally` 里 `clearTimeout(timeoutHandle)`，属 `[AUDIT FIX 2026-12-08 P1]`），但**输掉的 `tx.wait(1)` 仍不取消** —— `Promise.race` 不取消输家，ethers 的轮询器会继续按 `pollingInterval` 轮询直到交易被挖出。因此「每个超时的批次留下一个不朽的后台轮询器」这一半缺陷**依然存在**。

`publisher.ts` 已用 `tx.wait(1, CONFIRMATION_TIMEOUT_MS)` 解决（ethers 自带超时会取消轮询器），`fatf-publisher.ts:296` 同样已改为 `tx.wait(1, CONFIRMATION_TIMEOUT_MS)`。`batch-collector.ts` 是**唯一**仍用 `Promise.race` 的路径。

**未修的原因**：`batch-collector.ts`（46,094 B）不在 findings/12 声明的 8 个文件范围内，且修法需连带评估其 `retrySmaller` 分批重试语义。是否纳入本轮修复需用户决定。

### 5.3 环境限制导致无法验证

- **无 live Redis / RPC / 链** —— 锁、DLQ、频率限制、围栏、gas 直方图的**运行时**结论全部停在静态分析。
- **无 git** —— 唯一回滚手段是只读快照 `.audit-backup-20261207`。
- **未跑 lint** —— `package.json` 的 `lint` 脚本本轮未执行。
- **未核对已部署的 RiskRegistry 代理实现** —— `MIN_UPDATE_INTERVAL = 1 hours` 读自 `apps/contracts/contracts/RiskRegistry.sol:73`；已部署代理的实现是否与源码一致未验证（原报告同样标注为未覆盖）。

## 6. 破坏性变更与需用户知悉

### 6.1 行为变更（对外可见）

1. **`fides_gas_used` 直方图开始产生真实观测值** —— 修复前永远为空，修复后每次成功发布都会 `observe()`。**若 Prometheus 告警规则或面板依赖「该指标为空 / 恒为 0」，行为会改变**；反过来说，此前任何「gas 成本」面板都是无数据的。
2. **观测粒度是「每笔成功交易」** —— 不是每次同步的总量。直方图 help 文本「Gas used per sync transaction」与此一致；若面板期望的是每次 sync 的累计 gas，需要改聚合方式。
3. **跳过 / dry-run / 失败 / `gasUsed` 缺失的结果一律不观测** —— `publisher.ts:988-993` 的跳过路径返回 `gasUsed: BigInt(0)`，已显式排除，避免把 0 灌进最低桶（50000 以下）。

### 6.2 不改变契约的部分

- `SchedulerMonitor` 新增成员是**可选**的（`recordGas?`），既有实现方无需改动即可继续编译；调用处有 `typeof` 守卫。
- `recordPublish` / `recordFailure` 的调用顺序与计数**完全不变**（gas 循环在其之后）。
- `recordGas` 抛异常不会中断同步 —— 整个块在既有 `try / catch` 内，失败只打 `logger.debug`（`scheduler.ts:407-409`）。
- 本轮未改动 `publisher.ts` / `message-queue.ts` / `monitor.ts` / `cluster-coordinator.ts` / `types.ts` / `riskTier.ts` / `batch-scheduler.ts`。

## 7. 复现命令

```powershell
$root='C:\Users\wesleyyang\Documents\MiniMax\FidesOrigin'
$node="$root\.tools\node-v22.23.5-win-x64\node.exe"
$env:Path="$root\.tools\package\bin;$root\.tools\node-v22.23.5-win-x64;$env:Path"

# 全量：tsc（必须带产出，测试从 ../dist/src/... 导入）+ jest
& $node "$root\.verify\scratch\run-dp-verify.cjs"

# 只跑本轮新增的 gas 用例
& $node "$root\.verify\scratch\run-dp-gas.cjs"

# 哈希 / 行尾核验
& $node "$root\.verify\scratch\verify-f08-hashes.cjs" $root "data-publisher/src/scheduler.ts"
& $node "$root\.verify\scratch\eol-check-f08.cjs" $root "data-publisher/src/scheduler.ts"
& $node "$root\.verify\scratch\eol-probe.cjs" "$root\data-publisher\src\types.ts"
```

**不要用 `tsc --noEmit` 做改动后的验证** —— 测试从 `../dist/src/...` 导入，`--noEmit` 不会更新产物，jest 会跑旧代码。

**`eol-check-f08.cjs` 的 `lf` 字段是「LF 字节总数」而非「裸 LF 数」** —— 纯 CRLF 文件会同时显示 `lf: N` 与 `crlf: N`（例：`types.ts` 为 `lf: 156 / crlf: 156`）。需要区分时用 `eol-probe.cjs`，它分别报告 `bareLf` 与 `crlfPairs`。

## 8. 全局计数

`findings/06-25` 的 P2/P3 共 **319 条**。本批前累计逐条核实 **234 条**（§35.8）。
本批补上 findings/12 的 **9 条 P2/P3**：

- 累计逐条核实：**234 + 9 = 243 条**
- 剩余未逐条核实：**319 - 243 = 76 条**
- 剩余未核实单元：**5 个** —— 15(13) / 16(17) / 17(16) / 18(14) / 23(16)

核对：`13 + 17 + 16 + 14 + 16 = 76`。
