# 审查单元 16 收口：data-sync adapters / syncers

本文件是 `AUDIT_2026-12-07/findings/16-data-sync-adapters-syncers.md` 的收口归档。原报告列出 25 条（8 P1 + 12 P2 + 5 P3）。本轮逐条对当前代码重新取证，不采信原报告的基线声明。

## 1. 结论

- 8 条 P1 **全部已确认修复**，均为「本轮之前已落地」，本轮不冒充为本轮修复。
- 17 条 P2/P3：**12 条已修**（本轮之前）、**3 条本轮修完**（P2-9 / P2-12 / P3-2）、**2 条部分修复**（P2-7 / P3-4，残余只归档）。
- **本轮改动 7 个文件**：3 个产品文件（`src/index.js` / `src/chainSyncer.js` / `src/riskGrading.js`）+ 1 个既有测试文件补 keep-alive + 2 个新增回归测试 + 1 个还原（`test/provenance.test.js`，零净改动）。
- 验证：25 个测试文件逐个运行，**262 pass / 0 fail / 0 个非零退出**；基线为 23 个文件 252 pass / 0 fail，252 + 10 个新增用例 = 262，原有 23 个文件零回归。
- 6 项变异验证全部双向命中（施加回退变异 → 目标用例失败 → 还原后哈希逐字节一致）。
- **纠正原报告 3 处事实错误**，见 §7。

## 2. 基线核验

原报告自述「complete line-by-line」并给出各文件行数。逐项核对当前仓库（改动前实测）：

| 文件 | 原报告行数 | 实测行数 | 变化 |
|---|---|---|---|
| `src/adapters/chainalysisAdapter.js` | 149 | 225 | 变大 |
| `src/adapters/etherscanAdapter.js` | 212 | 279 | 变大 |
| `src/adapters/ofacAdapter.js` | 637 | 775 | 变大 |
| `src/adapters/ofacSimpleAdapter.js` | 174 | 297 | 变大 |
| `src/adapters/openSourceAdapter.js` | 203 | 234 | 变大 |
| `src/adapters/openSourceEnhancedAdapter.js` | 311 | 216 | **唯一变小** |
| `src/chainSyncer.js` | 465 | 597 | 变大 |
| `src/chainProfileSync.js` | 372 | 430 | 变大 |
| `src/provenance.js` | 307 | 471 | 变大 |
| `src/riskGrading.js` | 181 | 353 | 变大 |
| `src/syncService.js` | 128 | 182 | 变大 |
| `src/index.js` | 177 | 212 | 变大 |
| `src/dailySchedule.js` | 63 | 82 | 变大 |
| `src/alertManager.js` | 51 | 62 | 变大 |
| `src/validators.js` | 52 | 139 | 变大 |

行数口径：`eol-check-f08.cjs` 统计的 LF 字节数（文件均以换行结尾，N 行 = N 个 LF）。

快照比对（`.audit-backup-20261207`，覆盖全部 15 个源文件）：**14/15 与快照不同**，唯一未变的是 `src/alertManager.js`（`45cd3d94:1551`）。**0 个快照缺失**（无新增源模块）。

因此原报告的行号与结论一律按当前代码重新取证，不沿用。

## 3. 逐条定性（25 条）

### 3.1 [P1] Provenance 的 EIP-55 校验不可达 —— 声称的篡改检查永远不会触发

**判定：已修复（本轮之前）。**

`src/provenance.js:157-172` 现为：`canonical = ethers.getAddress(rawAddr)`，捕获后转成 `address checksum invalid`；mismatch 判定用 `canonical !== rawAddr && /[A-F]/.test(...) && /[a-f]/.test(...)` —— 对比的是**原始大小写**，而不是先小写化的中间变量（原实现正是先小写再比较，导致条件恒假）。

### 3.2 [P1] `ofacSimpleAdapter` 的 `[Audit-Fix #2]` low-confidence 标记是 no-op

**判定：已修复（本轮之前）。**

`src/adapters/ofacSimpleAdapter.js:172-173` 保留原始大小写后再判定；`hasValidChecksum` 已从全文件删除（n=0）。`:117` / `:199` / `:205` / `:225` / `:248` 五处正则抓取行全部带 `low_confidence: true`。

### 3.3 [P1] `ofacSimpleAdapter` 用 11 个硬编码地址静默替换失败的 OFAC 抓取

**判定：已修复（本轮之前）。**

`:121-127` 的 catch 现在是 `throw new Error('OFAC SDN fetch failed (...); refusing to substitute a stale local list')` —— 拒绝静默替换。兜底改为**显式**调用 `fetchFallbackAddresses()`（`:139-141`），返回行带 `OFAC_SDN_FALLBACK` 来源标记与 degraded / stale 标记。

### 3.4 [P1] `ChainalysisAdapter` 把 API 全量失败转成「成功的空制裁名单」

**判定：已修复（本轮之前）。**

`src/adapters/chainalysisAdapter.js:67` 新增 `let failures = 0`，`:80` 每次失败 `failures++`，`:87-91` 在全部失败时抛错，不再返回空列表。

### 3.5 [P1] 失败/空轮次把 `accepted: 0` 写进 provenance 基线，永久关闭跨轮跌幅检测

**判定：已修复（本轮之前）。**

`src/provenance.js:381-386` 基线只接受正数；`:425-434` 的 `writeProvenance` 在 `accepted === 0` 且存在非零基线时**保留最后已知良好基线**，并写入 `acceptedThisRound` / `baselineKept` / `baselineNote` 三个可观测字段。

### 3.6 [P1] `chainSyncer` 的 ORACLE_ROLE 预检永远跑不了 —— ABI 缺 `hasRole`

**判定：已修复（本轮之前）。**

`src/chainSyncer.js:39-41` 的 `RISK_REGISTRY_ABI` 已补 `'function hasRole(bytes32 role, address account) view returns (bool)'`；`initBlockchain` 里对 `hasRole` 返回 false、合约未实现 AccessControl、其它失败三种情况分别处理，不再静默跳过。

### 3.7 [P1] 三个适配器里的 39-hex 畸形地址字面量 —— Tornado Cash router 条目永远匹配不上

**判定：已修复（本轮之前）。**

该字面量在三个适配器中 **n=0**。`src/adapters/chainalysisAdapter.js:46` 改为 `CANONICAL_SANCTIONED_ADDRESSES.map()`，`:50` 追加 `assertValidAddress()` 守卫。

### 3.8 [P1] 加固版 OFAC XML 适配器（`ofacAdapter.js`）不可达 —— 生产导入的是正则抓取版

**判定：已修复（本轮之前）。**

`src/syncService.js:15` 已改为 `require('./adapters/ofacAdapter')`，`:28` 注册 `ofac: new OFACAdapter()`。`OFACSimpleAdapter` 在 `syncService.js` 中 n=0。

### 3.9 [P2] `syncSingleSource` 对未实现 `fetchSanctions()` 的适配器直接调用 —— 四个源里两个崩溃

**判定：已修复（本轮之前）。**

`src/syncService.js:47-51` 改为能力分派：`typeof` 检查目标方法是否存在，缺失时抛明确错误，不再无条件调用。

### 3.10 [P2] Provenance 的 `category` 只看第一个来源，而 `tagsForEntry` 用「sanction 优先」—— 同一条记录拿到两种分类

**判定：已修复（本轮之前）。**

`src/provenance.js:237` 改用 `categoryOfSources(srcs)`；该函数在 `src/riskGrading.js:241` 定义并于 `:350` 导出，与 `tagsForEntry` 同源。

### 3.11 [P2] Provenance 把兜底/静态数据盖章成「实时官方抓取」

**判定：已修复（本轮之前）。**

`src/provenance.js:227-238` 改为 realSource 优先，并新增 `degraded` 字段（由 `DEGRADED_RE` 判定）。

### 3.12 [P2] Provenance 存储时对 `riskScore` 取整，却用未取整的分数推导 `tier` —— 边界上 score 与 tier 会互相矛盾

**判定：已修复（本轮之前）。**

`src/provenance.js:184` 先 `Math.round`，再由 `:267` 的 `grade(score)` 用同一个已取整值推导 tier。

### 3.13 [P2] `etherscanAdapter` 把每个 API 错误都当成「地址干净」

**判定：已修复（本轮之前）。**

`src/adapters/etherscanAdapter.js:9` / `:60` / `:65` 引入三态 `isContract: null`（未知），不再二值化；`:143` / `:167` / `:179` 记录 `lastScreen.failed` 与 `failedAddresses`。

### 3.14 [P2] `openSourceAdapter` 的 MetaMask 钓鱼源什么也不贡献 —— 黑名单域名被解析后丢弃

**判定：已修复（本轮之前）。**

`src/adapters/openSourceAdapter.js:180-181` 现在返回 `{ reason, count }` 而不是静默丢弃。

### 3.15 [P2] `ofacSimpleAdapter` 的 BTC/TRON 正则未锚定且接受非 base58 字符 —— 任意文本被存成制裁地址

**判定：已修复（本轮之前）。**

`src/adapters/ofacSimpleAdapter.js:164` / `:168` 改为 lookbehind / lookahead 锚定，字符集改为正确的 base58。`:216` `isBitcoinAddress(raw)` 与 `:239` `isTronAddress(raw)` 通过 base58check 校验后才入库；BTC / TRON 行同时带 `low_confidence: true` 与 `checksum_verified: true`（已逐行核实属实）。

### 3.16 [P2] 流式 OFAC 解析器把整个文档缓存在一个未使用的变量里 —— O(n^2) 复制与最多 80 MB 死内存

**判定：已修复（本轮之前）。**

`src/adapters/ofacAdapter.js:21` / `:348` 改用 `StringDecoder`；`Buffer.concat` 与 `let buf` 已从文件删除（n=0）。

### 3.17 [P2] OFAC SSRF 守卫漏掉 IPv4-mapped IPv6 与 CGNAT / benchmark 网段

**判定：已修复（本轮之前）。**

`src/adapters/ofacAdapter.js:736-739` 归一化 IPv4-mapped IPv6；`:728` 补 CGNAT `100.64.0.0/10`；`:729` 补 benchmarking `198.18.0.0/15`。

### 3.18 [P2] `openSourceEnhancedAdapter` 完全不做 I/O —— `this.sources` 声明后从未使用，并把近失地址与 WHITELIST 行当风险数据发布

**判定：部分修复（本轮之前），残余本轮只归档不修。**

已落地：`axios` 导入已删；三条与仓库其它处不一致的近失地址已删（n=0）；伪造地址 `0xdf231d99...` 仅剩注释；WHITELIST 已移出风险集合（`:66-68` 计算但不 push）。

残余：`this.sources`（`:25-29`）声明后从未被读取，产出全部来自内嵌静态列表。该现状已由文件头 `:4` 与 `this.extractionMethod = 'embedded_static_list'`（`:34`）文档化，但**未修复**。原报告要求「实现抓取或删除适配器」—— 实现三个上游抓取无法在本机验证，删除被本机安全策略禁止，故本轮只归档。见 §8 待决策 1。

### 3.19 [P2] `chainSyncer` 在确认超时后不回收 nonce，且链上写失败从不告警

**判定：本轮修复（4 项）。**

改动前（`src/chainSyncer.js:530-541`）：

```js
  const receipt = await Promise.race([
    tx.wait(MIN_CONFIRMATIONS),
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error(`Transaction confirmation timeout after 5 minutes (waiting for ${MIN_CONFIRMATIONS} confirmations)`)), 300000)
    ),
  ]);

  if (receipt === null || receipt.status !== 1) {
    await nonceManager.syncFromChain(); // Re-sync nonce from chain
    throw new Error(`交易回滚: ${tx.hash}`);
  }
```

本轮修掉四项：

1. **超时分支不回收 nonce**：超时 reject 时交易可能稍后仍会上链，本地 nonce 留在链上之后会让下一轮复用已消费 nonce（`nonce too low` / `replacement transaction underpriced`），链上发布静默停滞。现在超时与 `tx.wait()` 抛错都走 `syncFromChain()` + 告警，与回滚分支一致。
2. **`sendAlert` 自 `:17` 导入后全文件零调用**（n=1，仅导入）：链上写失败此前不产生任何通知。现在超时与回滚两条路径都发 `[CRITICAL]` 告警，且告警失败不会替换原始错误（`.catch((alertError) => secureLog.error(...))`）。
3. **`300000` 与「5 minutes」硬编码**：现由 `MIN_CONFIRMATIONS` 推导。**默认值保持 300000**（`MIN_CONFIRMATIONS=6` → `Math.max(60000, 6 * 50000)` = 300000），零行为变更；错误消息改用实际秒数。
4. **附带修复（timer 泄漏，原报告未提）**：`setTimeout` 直接写在 `Promise.race` 里，`tx.wait()` 先完成时计时器不会被清除，每轮成功同步都在事件循环里留一个 5 分钟句柄。现在 `waitForConfirmations()` 在 `finally` 里 `clearTimeout`。

新增 `CONFIRMATION_TIMEOUT_MS` 带正整数守卫：`MIN_CONFIRMATIONS` 非法时（`parseInt('abc')` 得 `NaN`）直接 `Math.max(60000, NaN)` 会得到 `NaN`，`setTimeout(fn, NaN)` 立即触发，每笔链上写入都会被判「确认超时」。守卫让非法值回退到旧默认 300000，**不引入新的立即超时**。

### 3.20 [P2] 进程守护吞掉致命异常并让同步守护进程继续运行

**判定：原报告定性错误 + 2 个真实缺陷本轮修复。**

原报告称「两个 handler 都只 log + alert，没有 `process.exit`，进程继续运行」。逐条核实后**该定性不成立**：

- 改动前 `src/index.js:182` 调用 `setupGlobalErrorHandlers()`（无参）。`src/utils/errors.js:341-343` 显示默认是 `exitOnUncaught = options.exitOnUncaught !== false`（**true**）与 `exitOnUnhandled = options.exitOnUnhandled === true`（**false**）。
- 因此 `uncaughtException` **已经会终止进程**：`errors.js:359-363` 延迟 `exitDelayMs` 后 `process.exit(1)`。guardian 的 handler 只是额外补一条告警。
- `unhandledRejection` 的「记录后继续」是 `errors.js:339-340` 的**既定策略**（仅 `isFatal(reason)` 才退出），并被 `test/audit2026-utils-healthcheck-errors.test.js:69-90` 的两个子进程断言锁定。原报告 Fix 要求「apply the same to `unhandledRejection`」会推翻该设计并破坏既有测试，本轮不采纳。

但无参调用确实带来**两个真实缺陷**，已用探针实证（见 §5.2）：

1. **日志通道绕过**：`logger` 为 `undefined` → `errors.js:348` 的 `const log = logger || console` 退回 `console.error`，绕过 winston 的脱敏（`sanitizeForLog` / `redactObject`）、时间戳、pid / hostname 与文件轮转。探针实测：无参调用时错误走 stderr 的 `util.inspect` 格式；传 `secureLog` 后走 winston 结构化格式。
2. **告警被 `process.exit` 截断**：`exitDelayMs` 默认 1000ms 小于 `src/alertManager.js:15` 的 `alertAxios.timeout` 10000ms。guardian 在 `uncaughtException` 时 fire-and-forget 的 `sendAlert` 会在请求完成前被 `process.exit(1)` 杀死。探针实测：无参调用时 webhook 响应时刻 `socketAliveAtResponse=false`；传 `exitDelayMs: 11000` 后为 `true`。

本轮修法：把 `main()` 里的注册调用提取为具名函数 `configureGlobalErrorHandlers()`（并导出为测试接缝），改为 `setupGlobalErrorHandlers(secureLog, { exitDelayMs: parseInt(process.env.ALERT_EXIT_DELAY_MS || '11000', 10) })`。guardian 本身保持「只补告警、不退出」的分工，并在注释中写明退出策略由 `errors.js` 单点决定。

### 3.21 [P3] `writeProvenance` 吞掉写失败且调用方忽略返回值 —— 缺失的审计记录完全静默

**判定：已修复（本轮之前）。**

`src/provenance.js:437-440` 现在先 `logger.error` 再 `return { error }`，不再静默返回。

### 3.22 [P3] `riskGrading` 的「逐值一致」声明为假 —— `packages/shared` 仍在 30 处拆分 `unknown` / `low`

**判定：本轮修复（注释级，阈值不动）。**

改动前 `src/riskGrading.js:65` 写「全站展示分级阈值 —— 与 packages/shared/src/constants RISK_THRESHOLDS 逐值一致」，`:72-73` 写「⚠️ 本表必须与 packages/shared RISK_THRESHOLDS 逐值一致（test/provenance.test.js 有断言锁定）」。

两个声明都是假的。实测两侧：

| 侧 | 档位 |
|---|---|
| `packages/shared/src/constants/index.ts:178-184` | `unknown {0-29}` / `low {30-49}` / `medium {50-79}` / `high {80-94}` / `critical {95-100}` —— **5 档** |
| `data-sync/src/riskGrading.js` `SHARED_RISK_THRESHOLDS` | `LOW {0-49}` / `MEDIUM {50-79}` / `HIGH {80-94}` / `CRITICAL {95-100}` —— **4 档** |

`low.min` 在 shared 是 30、在 data-sync 是 0，且 shared 多一个 `unknown` 档。差异只落在 score 0-29：data-sync 写 `risk_level = 'LOW'`，按 shared 常量计算的消费方得到 `'unknown'`。

本轮把两处注释改为如实描述分歧，**不动阈值**（漂移方向属 N35，需用户拍板）。**本轮不修改 `test/provenance.test.js`**：该文件的测试名与注释同样是假声明，但 `tests/audit2026-unit14-scripts-fixes.test.js:119` 的 N36 固化用例断言其源码必须包含旧测试名，改名会破坏该固化用例；且 N36 的注释明确写了「本轮不改测试语义」。本轮曾尝试改名，验证时发现该回归后已还原（哈希 `930d0076766d` 与改动前逐字节一致）。见 §8 待决策 3。

### 3.23 [P3] `resolveSchedule` 会在上一轮（补跑）跨过边界完成时抑制当前轮次

**判定：已修复（本轮之前）。**

`src/dailySchedule.js:33-35` 现为 `lastFor ? lastFor === scheduledIso : (hasFinished && lastFinished >= scheduledFor)` —— 有 `scheduledFor` 时按窗口身份比较，不再被时间比较误抑制。

### 3.24 [P3] `validateUrl` 的 SSRF 黑名单只有正则、可被绕过

**判定：部分修复（本轮之前），残余本轮只归档不修。**

已落地：`src/validators.js:100-102` 拒绝数值 IP 字面量；`:110-118` 归一化 IPv4-mapped IPv6（含 WHATWG 十六进制形式）；`:126-127` 补 CGNAT 与 benchmarking；`isPrivateIp` 已抽到共享工具并于 `:137` 导出。DNS 解析已由 `src/services/resilientDownload.js:29-34` 的 `isInternalUrl()` 实现（属单元 20，超出本单元范围）。

残余：`validateUrl` 本身仍是同步 / 纯主机名正则。三个调用方中只有 `src/services/resilientDownload.js:31` 走 DNS 检查（`:29-34` 的 `isInternalUrl()`），另两个同步调用方 `src/chainSyncer.js:427`（`RPC_URL`）与 `src/scheduler.js:238`（`source.url`）**不走 DNS 检查**。改为异步会改变这两个同步调用方的签名。见 §8 待决策 2。

### 3.25 [P3] `chainProfileSync` 文档化了不存在的 `sanctionedDefault` 选项，并静默把每条记录默认成 `sanctioned = true`

**判定：已修复（本轮之前）。**

`src/chainProfileSync.js:106` 改为 `const fallback = opts && opts.sanctionedDefault !== undefined`，`:106` 使用该值，不再无条件默认 `true`。

## 4. 本轮改动

| 文件 | 改动前 | 改动后 | 性质 |
|---|---|---|---|
| `data-sync/src/index.js` | 7,853 B / `e79f56d275ce` | 10,484 B / `0afb25e23435` | P2-12 修复 + 测试接缝 |
| `data-sync/src/chainSyncer.js` | 20,096 B / `1acee4e09cbe` | 22,386 B / `3c08a1456735` | P2-9 修复 + 附带 timer 泄漏 |
| `data-sync/src/riskGrading.js` | 16,547 B / `fe763d4e03c5` | 17,178 B / `3f7af40f4125` | P3-2 注释级 |
| `data-sync/test/audit2026-utils-nonce-contract.test.js` | 快照缺失（本轮之前已存在） | 7,387 B / `e404a3b17997` | 用例 6 补 keep-alive |
| `data-sync/test/audit2026-chainSyncer-confirm-timeout.test.js` | 不存在 | 7,414 B / `0189ba1a0fb9` | **新增** 6 个用例 |
| `data-sync/test/audit2026-index-guardian-exit-window.test.js` | 不存在 | 6,416 B / `7d634ee692fa` | **新增** 4 个用例 |
| `data-sync/test/provenance.test.js` | 33,398 B / `930d0076766d` | 33,398 B / `930d0076766d` | **已还原**（零净改动） |

### 4.1 `src/chainSyncer.js`

- `:26-30` 注释说明超时推导与 NaN 风险；`:31-35` 新增 `CONFIRMATION_TIMEOUT_MS` 常量（`Number.isSafeInteger` 正整数守卫，非法值回退 300000）。
- `:37-42` JSDoc；`:43-60` 新增 `waitForConfirmations(tx, confirmations)`，在 `finally` 里 `clearTimeout`（`:58-59`）。
- `:566-570` 注释；`:571-580` 超时与 `tx.wait()` 抛错统一走 `syncFromChain()` + `sendAlert(...)`，告警失败不替换原始错误。
- `:582-588` 回滚分支补 `sendAlert(...)`。
- `:638-640` `module.exports` 增加 `CONFIRMATION_TIMEOUT_MS` 与 `waitForConfirmations`（测试接缝，只增不改）。

### 4.2 `src/index.js`

- `:157` `setupProcessGuardian()`；`:158-169` 增加分工注释：只补告警，退出策略由 `errors.js` 单点决定。
- `:179-192` JSDoc；`:193-206` 新增 `configureGlobalErrorHandlers()`。
- `:196-202` **非法 `ALERT_EXIT_DELAY_MS` 守卫**：`parseInt('abc')` 得 `NaN`，若直接传给 `errors.js:345` 的 `Number.isFinite` 判定会失败并**静默回退到 1000ms**，重新引入「告警被 `process.exit` 截断」的缺陷。这里显式校验，非有限或非正值一律回退 11000ms 并留 `secureLog.warn`。
- `:203-204` 打印实际采用值（`全局错误处理器退出延迟: Nms`），既供运维核对，也让回归测试不必依赖墙钟时间。
- `:216` `main()` 改为调用 `configureGlobalErrorHandlers()`。
- `:387-388` `module.exports` 增加 `configureGlobalErrorHandlers`（测试接缝）。

提取为具名函数的原因：`main()` 受 `require.main === module` 保护，任何测试都进不去；不提取则该修复永远无法被回归测试覆盖。

### 4.3 `src/riskGrading.js`

- `:65-70` 把「与 packages/shared 逐值一致」改为如实描述：shared 5 档 vs 本表 4 档，差异落在 score 0-29，并标注漂移方向属待决策项 N35。
- `:76-78` 把「本表必须与 packages/shared 逐值一致（test/provenance.test.js 有断言锁定）」改为「档位边界（50/80/95）一致，但【不是】逐值一致；该断言只锁定本表自身，并未真读 packages/shared」。

### 4.4 `test/audit2026-utils-nonce-contract.test.js`

用例 6（`P2：nonce 互斥锁有超时`）在 `:188` 补 `setInterval` keep-alive 句柄、`:193` `clearInterval`，**断言完全不变**。

原因：`_acquireLock` 的超时计时器是 `unref()` 的（`src/utils/nonceManager.js:220`），这是有意设计（锁超时不该拖住进程退出）。但该用例单独运行时事件循环里没有别的 ref'd 句柄，Node 会在 80ms 超时触发前判定「事件循环已空」并把用例标成 `cancelledByParent`。

**此前能通过，是因为同文件用例 1 的 `syncMerkleRootToChain` 遗留了一个 300 秒 ref'd 计时器** —— 也就是 §3.19 第 4 项修掉的那个 timer 泄漏。本轮修复移除了这个意外 keep-alive，从而暴露了用例 6 自身的时序缺陷。做法与 `test/audit2026-utils-healthcheck-errors.test.js:20-28` 的既有 keep-alive 完全一致。

因果关系已用变异验证确认：临时去掉 `clearTimeout` → 用例 6 恢复通过（6 pass / exit 0）；还原 `clearTimeout` → 用例 6 再次 `cancelledByParent`（三次重跑稳定复现，非间歇）。

## 5. 验证

### 5.1 逐文件测试

data-sync 的全量 `npm test` 在本机永久挂起（`test/audit2026-utils-nonce-contract.test.js` 的导入链留下未关闭句柄），必须逐文件运行并带 `--test-force-exit`。

| 阶段 | 文件数 | pass | fail | 非零退出 |
|---|---|---|---|---|
| 基线（改动前） | 23 | 252 | 0 | 0 |
| 最终（改动后） | 25 | **262** | **0** | **0** |

252 + 10 个新增用例 = 262。原有 23 个文件全部 `exit=0 / fail=0`，**零回归**。

新增的 10 个用例：`test/audit2026-chainSyncer-confirm-timeout.test.js` 6 个（超时推导常量、`clearTimeout`、确认失败回收 nonce + 告警、回滚回收 nonce + 告警、成功路径不告警不残留计时器、非法 `MIN_CONFIRMATIONS` 不产生 NaN）+ `test/audit2026-index-guardian-exit-window.test.js` 4 个（告警在退出前送达、全局错误走 winston、`ALERT_EXIT_DELAY_MS` 覆盖生效、非法 `ALERT_EXIT_DELAY_MS` 回退 11000ms）。

### 5.2 探针实证（`probe-f16-guardian-v2.cjs`）

起一个延迟 3 秒响应的本地 webhook 作为假 Slack 端点，异步 `spawn` 子进程注册与 `src/index.js` 等价的 handler 后触发 `uncaughtException`：

| 场景 | 退出耗时 | webhook 收到请求 | 响应时 socket 存活 | 全局错误日志通道 |
|---|---|---|---|---|
| 无参调用（改动前） | 1,143 ms | true | **false** | stderr 的 `util.inspect`（console） |
| `secureLog` + `exitDelayMs: 11000` | 11,157 ms | true | **true** | stdout 的 winston 结构化格式 |

两个结论都是实测而非推断：告警在无参调用下确实被 `process.exit(1)` 截断；全局错误日志确实绕过了 winston。

第一版探针用同步 `spawnSync`，会阻塞 webhook server 的事件循环，结果不可作为证据，已改异步 `spawn` 重跑（v2）。

### 5.3 语法 / 行尾 / 哈希

- 语法：`node --check` 对 6 个改动/新增文件全部 `SYNTAX_OK`。
- 行尾：`index.js` / `chainSyncer.js` / `riskGrading.js` / `audit2026-utils-nonce-contract.test.js` / 两个新增测试均为纯 LF（`crlf=0`）；`test/provenance.test.js` 保持原有纯 CRLF（`lf=765 / crlf=765`）。全部无 BOM、无孤立 CR、以换行结尾。
- 哈希：见 §4 表格；`test/provenance.test.js` 还原后与改动前逐字节一致（`930d0076766d`）。
- 依赖前提：`test/audit2026-index-guardian-exit-window.test.js` 的子进程 `require('../src/index')` 会构造 `PrismaClient`，逐文件运行跳过 `pretest: prisma generate`。已确认 `data-sync/node_modules/.prisma/client/index.js` 存在。

## 6. 变异验证

六个回退变异逐个施加 → 跑目标测试 → 还原 → 核验哈希：

| 变异 | 目标用例 | 结果 | 还原后哈希 |
|---|---|---|---|
| m1 超时分支去掉 `syncFromChain()` | chainSyncer 用例 3 | 失败 | `3c08a1456735` 一致 |
| m2 回滚分支去掉 `sendAlert` | chainSyncer 用例 4 | 失败 | `3c08a1456735` 一致 |
| m3 去掉 `CONFIRMATION_TIMEOUT_MS` 的 NaN 守卫 | chainSyncer 用例 6 | 失败 | `3c08a1456735` 一致 |
| m4 `exitDelayMs` 默认 11000 → 1000 | index 用例 1 + 4 | 失败 | `0afb25e23435` 一致 |
| m5 改回无参调用 | index 用例 1 + 2 | 失败 | `0afb25e23435` 一致 |
| m6 去掉非法 `ALERT_EXIT_DELAY_MS` 守卫 | index 用例 4 | 失败 | `0afb25e23435` 一致 |

补充说明：

- m3 只让用例 6 失败是**预期**的 —— 默认 `MIN_CONFIRMATIONS=6` 时有无守卫都得 300000，只有非法 env 才暴露差异。
- m5 只命中用例 1 + 2、**不命中用例 3** 是**正确**的：m5 只改「传给 `errors.js` 的参数」，而用例 3 断言的是本进程解析 env 并打印的值，两者正交。用例 1（告警截断）与用例 2（console 绕过）已足够捕获 m5。
- m4 同时命中用例 1 与 4：把默认改成 1000 既截断告警，也让「非法值回退到 11000ms」的断言失效。
- 用例 3 的断言已从墙钟耗时改为子进程打印的显式标记（`退出延迟: 3000ms`），避免在负载高的 CI 上 flake；墙钟只保留一个 20 秒的防挂起上界。
- 另有一次针对 §4.4 的因果变异：临时去掉 `clearTimeout` → nonce 契约用例 6 恢复通过（6 pass / exit 0）。

## 7. 纠正原报告的事实错误

### 7.1 P2-12 的定性不成立

原报告称 guardian「swallows fatal exceptions and keeps the sync daemon running」，并要求「exit after alerting」+「apply the same to `unhandledRejection`」。

实测：`uncaughtException` 已经会终止进程 —— `src/utils/errors.js:342` 的 `exitOnUncaught = options.exitOnUncaught !== false` 默认为 `true`，`:359-363` 延迟 `exitDelayMs` 后 `process.exit(1)`。guardian 的 handler 只是额外补一条告警。

`unhandledRejection` 的「记录后继续」是 `errors.js:339-340` 的既定策略（仅 `isFatal` 才退出），并被 `test/audit2026-utils-healthcheck-errors.test.js` 的两个子进程断言锁定。原报告的 Fix 会推翻该设计并破坏既有测试，本轮不采纳。

真正残留的是另外两个缺陷（console 绕过 + 告警被 `process.exit` 截断），见 §3.20。

### 7.2 P3-4 的「唯一调用方」说法错误

原报告 Impact 写「the only caller is `chainSyncer.initBlockchain` for the operator-supplied `RPC_URL`/`ETHEREUM_RPC_URL`」。实测 `validateUrl` 有 **3 个**调用方：

- `src/chainSyncer.js:427`（`RPC_URL`）—— 不走 DNS 检查
- `src/scheduler.js:238`（`source.url`）—— 不走 DNS 检查
- `src/services/resilientDownload.js:31` —— 走 `:29-34` 的 `isInternalUrl()` DNS 检查

因此「影响面低」的判断只对前两个成立；第三个已在单元 20 补齐。

### 7.3 交叉备注已过时

原报告 `:658` 称 `data-sync/scripts/importComprehensive.js:8` 导入不存在的 `OpenSourceAdapter`、`new OpenSourceAdapter()` 会抛 `TypeError: OpenSourceAdapter is not a constructor`。

实测该文件已修复：`:18` 现在是 `const { OpenSourceEnhancedAdapter } = require('../src/adapters/openSourceEnhancedAdapter');`，`:29` 注册 `new OpenSourceEnhancedAdapter()`。文件头 `:8-9` 记录了这次修复。

## 8. 待决策项

1. **`openSourceEnhancedAdapter` 的去留（P2-7 残余）**：实现三个上游抓取（`ethereum-lists` / `kleros-curate` / `samczsun`）无法在本机验证；删除被本机安全策略禁止。当前已文档化 + `extractionMethod = 'embedded_static_list'`。是否实现抓取、删除适配器，还是保持现状？
2. **`validateUrl` 是否改为异步 + DNS 解析（P3-4 残余）**：会改变 `src/chainSyncer.js:427` 与 `src/scheduler.js:238` 两个同步调用方的签名。
3. **`test/provenance.test.js` 的假测试名与注释是否修正（P3-2 关联）**：该文件的测试名 `grade: 展示阈值表与 packages/shared RISK_THRESHOLDS 逐值一致` 与注释「low 0-49」同样是假声明，但 `tests/audit2026-unit14-scripts-fixes.test.js:119` 的 N36 固化用例断言其源码必须包含旧测试名。改它需要连带改 N36 的断言，而这属于「改测试语义」，N36 的注释明确写了「本轮不改」。本轮已还原，零净改动。

## 9. 需用户知悉

1. **崩溃到退出的时间从约 1 秒变为约 11 秒**。原因是要覆盖 `src/alertManager.js:15` 的 `alertAxios.timeout` 10000ms，让 `uncaughtException` 时的告警真的发得出去。设 `ALERT_EXIT_DELAY_MS=1000` 即可完全还原旧行为。进程管理器（K8s / PM2）会照常重启。
2. **非法 `ALERT_EXIT_DELAY_MS` 现在会回退到 11000ms 并留 warn**。此前若直接把 `parseInt` 的结果交给 `errors.js:345` 的 `Number.isFinite` 判定，`ALERT_EXIT_DELAY_MS=abc` 会静默回退到 1000ms，重新引入告警截断。本轮显式守卫掉了这条路径。
3. **`chainSyncer` 现在在确认失败与交易回滚时会 `await sendAlert(...)`**。配置了 `SLACK_WEBHOOK_URL` 或 `PAGERDUTY_KEY` 时最多多等 10 秒（axios 超时）；未配置时立即返回（`Promise.all([])`）。告警失败不会替换原始错误。
4. **新增 2 个测试文件**（共 10 个用例），`test/provenance.test.js` 零净改动。测试总数 252 → 262。
5. **`test/audit2026-utils-nonce-contract.test.js` 用例 6 补了 keep-alive 句柄，断言未变**。这不是放宽断言 —— 该用例此前依赖一个意外的 300 秒 ref'd 计时器（正是本轮修掉的 timer 泄漏）才得以通过。

## 10. 复现命令

```powershell
$node="C:\Users\wesleyyang\Documents\MiniMax\FidesOrigin\.tools\node-v22.23.5-win-x64\node.exe"
$scr="C:\Users\wesleyyang\Documents\MiniMax\FidesOrigin\.verify\scratch"

# 全量逐文件测试（25 个文件，必须带 --test-force-exit）
& $node "$scr\run-ds-tests.cjs"

# 指定文件
& $node "$scr\run-ds-tests-args.cjs" "test/audit2026-chainSyncer-confirm-timeout.test.js"

# 守护探针（告警截断 + console 绕过）
& $node "$scr\probe-f16-guardian-v2.cjs"

# 变异验证（6 项，自动还原并核验哈希）
& $node "$scr\mutate-f16.cjs"

# 语法 / 行尾 / 哈希
& $node "$scr\check-f16-syntax2.cjs"
& $node "$scr\eol-check-f08.cjs" "C:\Users\wesleyyang\Documents\MiniMax\FidesOrigin" "data-sync/src/index.js" "data-sync/src/chainSyncer.js"
& $node "$scr\verify-f08-hashes.cjs" "C:\Users\wesleyyang\Documents\MiniMax\FidesOrigin" "data-sync/src/index.js" "data-sync/src/chainSyncer.js"
```
