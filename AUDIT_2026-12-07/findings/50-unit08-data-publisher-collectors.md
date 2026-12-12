# 审查单元 08 收口 —— data-publisher 采集器

归档日期：2026-12-10（本地，TZ offset -8）
范围：`data-publisher/src` 的 11 个 in-scope 文件 + 本轮新增的 2 个模块
前置报告：`findings/08-data-publisher-collectors.md`（531 行）

## 50.1 前置报告的基线声明已失效

报告自述「All 11 in-scope files were also diffed against
`.audit-backup-20261207/data-publisher/src/*` — all IDENTICAL」。本轮实测该声明**已不成立**。

`verify-f08-hashes.cjs` 比对 16 个文件（11 个 in-scope + `riskTier.ts` / `config.ts` /
`index.ts` + 2 个新模块），**16/16 与快照不同**；其中
`data-publisher/src/safe-http.ts`（8,739 B）与 `data-publisher/src/countries.ts`（3,300 B）
在快照中**不存在**（新增模块）。

结论：报告撰写之后有一批带 `[Audit 2026-12-07 #08 P2/P3]` 标记的修复落地。本轮按**当前代码**
逐条重新定性，不采信报告的「未修」结论。

## 50.2 报告自身的条目计数不一致

实测 `^### \[P[0-9]` 标题行共 **28 条**：**1 P0 + 9 P1 + 13 P2 + 5 P3**。
报告 VERDICT 写的是「1 x P0, 9 x P1, 12 x P2, 6 x P3」—— P2 / P3 分档各差 1 条。
本轮按标题行实际计数（13 P2 + 5 P3 = **18 条 P2/P3**）。

## 50.3 18 条 P2/P3 逐条定性

**11 条已完全消除 / 7 条部分修复 / 0 条仍存在。**

| 编号 | 报告标题（简） | 判定 | 依据（当前代码 + 实测） |
|---|---|---|---|
| P2-1 `:215` | CSV/JSON 导入恒为 `riskScore` 0（重复 fallback 键） | 已消除 | `collectors-extended.ts` 改为 `parseRiskScore(row.riskScore ?? row.score)` 与 `parseRiskScore(item.riskScore ?? item.score)`；探针 C 实测只有 `score` 列的 CSV 得到 `riskScore 77 / tier 2` |
| P2-2 `:230` | CSV 导入读取任意本地文件并把内容写上链 | 已消除 | 新增 `resolveImportPath()`：导入目录约束 + `fs.realpath` 符号链接解析后再判定。探针 C 实测 `../outside.csv` 抛错；`/etc/passwd` 与 `file:///etc/passwd` 均被重根到导入目录内（真文件读不到） |
| P2-3 `:245` | Elliptic 请求 URL 含字面空格 | 已消除 | 路径改为 `v2/wallet-screening`，并改走 `safeAxiosGet` |
| P2-4 `:263` | `fetchJSON` 绕过 SSRF 守卫且把错误页当数据 | 已消除（本轮补齐形状校验） | 已改走 `safeAxiosGet`（SSRF + 2xx + 32 MiB）。**本轮 U4** 补上形状校验：探针 D 实测 `{message:"Not Found"}` / HTML 字符串 / `null` / `addresses` 非数组 全部抛错；`[]` 仍返回 0 条且不抛错（正确区分「无数据」与「源坏了」） |
| P2-5 `:284` | SSRF 守卫 IPv6 正则永不匹配；十进制 / 短式 IPv4 与重定向绕过 | 已消除 | 新模块 `safe-http.ts` 按数值判定主机（IPv4 八位组 / IPv6 分组）+ `beforeRedirect` 逐跳复检。探针 A 实测 25 个 URL：18 个被拦（含 `127.1` / `2130706433` / `0x7f000001` / `017700000001` / `[::1]` / `[::ffff:127.0.0.1]` / `[fc00::1]` / `[fe80::1]` / `[fd00::1]` / `100.64.0.1` / `169.254.169.254` / `localhost` / `foo.local` / `metadata.google.internal` / `file:`），3 个公网放行（`8.8.8.8` / `data.opensanctions.org` / `[2001:4860:4860::8888]`），`172.32.0.1` 正确放行 |
| P2-6 `:299` | ZIP 回退 `unzipSync` 无解压上限且只支持单条目 | 部分修复（本轮补齐条目选择） | 已改为读中央目录 + `inflateRawSync({ maxOutputLength })` + 64 MiB 声明上限 + 拒绝路径穿越 / 绝对路径条目（探针 C 全部实测通过）。**本轮 U3** 修正「取第一个 .xml」为「`sdn.xml` > `sdn_advanced.xml` > 任意 .xml」，并在 ZIP 分支要求 `<sdnList` 根元素 |
| P2-7 `:314` | 无响应体上限；49 MB OFAC 被缓冲两次 | 部分修复 | 全部上游抓取已加 `maxContentLength`（`safe-http` 32 MiB 默认；`batch-collector` 256 MiB；`opensanctions-collector` 256 MiB 流式限流）。**残余**：`parseFTMResponse` 仍对整段 body 做 `trim()` + `JSON.parse()`，49 MB 会产生 2-3 份完整副本，未改为流式 JSON 解析 |
| P2-8 `:326` | 反向引用索引构建 O(n^2) | 已消除 | `batch-collector.ts` 改为每个 refId 一个 `Set<string>`，最后 `Array.from(set)`；插入顺序保持不变，结果数组与原实现等价 |
| P2-9 `:344` | FATF 在线校验从不解析国家名单 | 部分修复 | 已改为双向结构化比对（`extractStructuralJurisdictions` 只看 strong/b/td/th/li/h2-h5）+ `useFallback=false` 时 fail closed，并修正 `asOf` 分档与灰名单 URL。**残余**：分支 (b) 只能发现已在 `COUNTRY_NAME_TO_ISO2`（65 条）内的辖区，或以大写 2 字母码印出的辖区；新上名单且名字不在该表内的辖区仍会漏检 |
| P2-10 `:360` | 国家选择顺序任意 + 两份漂移的国名表 | 已消除 | 新模块 `countries.ts` 成为唯一映射（65 条，两份旧表的并集）；`pickPrimaryCountry()` 按 FATF 相关度排序（blacklist > greylist > 未列）。探针 B 实测 `['RU','IR']` 判为 `IR` / `fatfLevel blacklist` / `boostedTier CRITICAL`（修复前会判 RU -> MEDIUM） |
| P2-11 `:377` | 合并档案混用加权平均分与最大 tier | 已消除 | `processor.ts` 改为 `consistentScore = Math.max(avgScore, tierToScoreFloor(mergedTier))`。探针 B 实测两条合并记录均 `scoreConsistent: true` 且 `tierFromScore == tier`（修复前 CRITICAL 记录会是 score 92 / tier 4，`scoreToTier(92)` 读出 HIGH） |
| P2-12 `:394` | FATF publisher 每地址一笔交易、无确认超时、在频率窗口内 revert | 部分修复 | 已加 `tx.wait(1, 120_000)` 确认超时，并加发交易前的 `checkRateLimit()` 预检（读 `getRiskProfile` + `MIN_UPDATE_INTERVAL`，命中窗口返回 `status: 'skipped'` 而非白烧 gas）。**残余**：仍是一地址一笔交易（~800 笔 + ~800 x 2 s 间隔），未改用 `batchUpdateRiskProfiles` |
| P2-13 `:414` | `collector.ts` 只查 `schema=Person` 且丢弃非字符串地址 | 已消除 | `OPENSANCTIONS_SCHEMAS = ['Person', 'Organization', 'Company']`（重复 schema 查询参数）+ 接受裸字符串 / `{value}` / `{address}` 三种形状 |
| P3-1 `:431` | tag 数量有界但字节长度无界 | 已消除 | `processor.ts` 每个 tag 过 `truncateUtf8(tag, BYTES32_MAX_BYTES)`；`fatf-publisher.buildTags()` 按字节预算给 `entity:` 前缀留 7 字节。探针 B 实测 8 组输入（含 CJK / emoji / 空串）全部合法 UTF-8 且 `stringToBytes32` 一律不抛错、输出恒为 66 字符 |
| P3-2 `:445` | CSV 回退写入可预测临时文件且缓冲整个响应体 | 已消除 | 改为流式 pipeline + `randomUUID()` 随机文件名 + `flags: 'wx'` 独占创建 + 256 MiB 限流 |
| P3-3 `:459` | 币种推断对所有存活地址不可达 | 部分修复（本轮改正错误注释） | `guessCurrency` 提升为模块级函数，直接调用时 BTC / ZEC / DASH / LTC / UNKNOWN 全部正确。**残余**：5 个调用点仍先过 `normalizeAddress`（只接受 `/^0x[0-9a-f]{40}$/`），非 EVM 分支在这些调用点上依旧不可达；`OpenSanctionsEntry.currency` 实际恒为 `ETH`。探针 C 实测 4 组调用全部只剩 EVM 条目。**本轮 U5** 改正了原注释里「现在在归一化之前对原始值推断」这一与事实不符的断言 |
| P3-4 `:474` | FATF tier->score 与合约自身映射不一致 | 部分修复 | `fatf-publisher.tierToScore()` 改为 `nameToTier` + `tierToScoreFloor`（CRITICAL 95 / HIGH 80 / MEDIUM 50，原为 100 / 80 / 60）。**残余**：`PolicyEngine._tierToRiskScore` 仍是 100 / 75 / 50 —— 三套约定降为两套，合约侧对齐需链上升级授权 |
| P3-5 `:489` | FATF 流水线失败被吞掉、无结果信号 | 部分修复（本轮补齐结果消费） | `runPipeline()` 改为返回 `FATFPipelineResult`（`status` / `error` / 4 个计数 / `elapsedMs`）。**本轮 U6** 让 cron 回调与 `index.ts` 真正消费该结果（非 success 升级为 error 日志）。**残余**：仍只有日志，无持久化、无健康端点字段 |

### 50.3.1 P0 与 P1 的交叉确认（不在本轮 18 条范围内，仅记录）

- P0（`fatf-scheduler.ts` 的 `createTask` 从不 `start()`）：**已消除**，`this.task.start();` 已就位，
  且有 `tests/audit2026-fatf-scheduler-start.test.js` 断言。
- P1「`FATF_RISK_REGISTRY_ADDRESS` 被忽略」：**已消除**，`fatf-publisher.ts` 改为
  `opts?.registryAddress ?? process.env.FATF_RISK_REGISTRY_ADDRESS ?? 硬编码回退`，回退时打 warn。
  注意它直读 `process.env` 而非 `config.fatf.riskRegistryAddress`；因 `data-publisher/src/config.ts:48` 把该变量列为
  **必填**，回退分支与 warn 在正常部署下不会触发。
- P1「`FATF_DRY_RUN` 不门控 FATF 发布」：**已消除**，改为
  `opts?.dryRun ?? (config.fatf.dryRun || config.publisher.dryRun)`，两个开关任一为真即 dry-run。
- P1「`stringToBytes32` 抛错而非截断」：**已消除**，改为先 `truncateUtf8` 再编码（探针 B 实测）。
- P1「实体名 >= 25 字符被静默丢弃」：**已消除**，`buildTags` 按字节预算截断。
- P1「100 地址批次 + 5 M gas 上限 + 无回退分块」：**已消除**，`batch-collector.ts` 现在在超限时
  打 `splitting the batch` 并缩小 chunk。
- P1「OpenSanctions 分页只检测连续重复页」：**已消除**，改为 `seenPageSignatures` 全量 Set +
  `MAX_OPENSANCTIONS_RECORDS` 累积上限 + `getCollectionErrors()` 暴露截断。

## 50.4 本轮实际改动（U1-U7）

### U1 —— `safe-http.ts` `redirectGuard` 由 fail-open 改为 fail closed

原实现：
```ts
const hostname = options?.hostname;
if (!hostname) return;
```
探针 A 实测 `redirectGuard({})` **不抛错** —— 一旦 axios / follow-redirects 改变传给钩子的
options 形状（既无 `href` 也无 `hostname`），整条重定向复检会无声失效。
改为 `throw new Error('Redirect target could not be determined; refusing to follow the redirect')`。
复测：`hostname-missing` 现在 `threw: true`。

### U2 —— `safe-http.ts` 删除失效且误拒的路径穿越检查

原实现：
```ts
if (parsed.pathname.includes('..')) {
  throw new Error('Path traversal detected in URL');
}
```
探针 B / D 实测证明它既无效又有害：

- 真穿越被 WHATWG URL 解析器归一化掉：`http://h/../../x` -> `pathname '/x'`（不拦）；
  `http://h/a/../b` -> `'/b'`（不拦）；`http://h/%2e%2e/%2e%2e/x` -> `'/x'`（不拦）。
  请求发出时路径里已经没有 `..`，这条检查保护不到任何东西。
- 反而误拒合法 URL：`http://h/legit..name` -> `pathname '/legit..name'`（**被拦**）；
  `http://h/report..v2.xml` 同样被拦。上游文件名里带两个连续点就会让整个数据源静默失效。

已删除并留下带实测数据的说明注释。已确认：`data-publisher/tests` 内**零**处引用
`assertSafeUrl` / `Path traversal`；源码内除 `safe-http.ts` 自身与 `collector.ts:12` 的
向后兼容再导出外无其它调用方。SSRF 的防护点在主机判定，路径由 URL 解析器归一化。

### U3 —— `ofac-fetcher.ts` ZIP 条目选择与静默空结果

原实现取「第一个 `.xml` 条目」。探针 C 实测：`add_ids.xml` 排在 `sdn.xml` 之前时，
`extractZipXmlEntry` 返回 `<addList>`，`parseOFACSdnXml` 随后解析出 **0 个条目且不报错**
（日志只有 `OFAC SDN parsed: 0 total entries, 0 with crypto addresses`）—— 整个 OFAC 源静默归零。

本轮改为按名字优先级挑选：`sdn.xml` > `sdn_advanced.xml` > 任意 `.xml` > 任意非空条目；
并在 `fetchOFACXml` 的 ZIP 分支额外要求 `<sdnList` 根元素，不满足则打 warn 并继续走下一个 URL，
全部失败时照旧抛错。复测：`add_ids-first-then-sdn` 现在 `pickedIsSdnList: true`，
`wrongEntryParse.parsedCount` 由 **0 变为 1**。

### U4 —— `collectors-extended.ts` `fetchJSON` 补形状校验

原实现 `data.addresses || data.results || []` 在上游返回 200 但结构不对时静默变成 `[]`。
改为：数组 / `addresses` 数组 / `results` 数组三者都不匹配即抛错，由 `collector.ts` 记进
`collectionErrors` 与 `sourceHealth`。探针 D 实测 8 组载荷：3 组合法形状返回 1 条
（`riskScore 70 / tier 2`），`empty-array` 返回 0 条不抛错，4 组非法形状全部抛错。

### U5 —— `opensanctions-collector.ts` 改正与事实不符的注释

原注释断言「The guess now runs on the raw value, before normalisation」。探针 C 实测该断言
**不成立**：4 组调用（`extractCryptoFromFTM` 字符串 / 对象 / 混合，以及 `parseCryptoField`
分号与 JSON 两种）全部只剩 EVM 条目、`currency` 恒为 `ETH`，BTC 地址被整体丢弃，
上游自带的 `currency: 'BTC'` 也一并丢失。原因是每个调用点都先过 `normalizeAddress`。
已把两处注释改成实测结论，并写明链上无影响（整条 FATF 链路只发布 `0x` 地址）以及
真正支持多链所需的前置改动。

### U6 —— `fatf-scheduler.ts` + `index.ts` 消费 `FATFPipelineResult`

修复前：`runPipeline()` 虽已返回结果对象，但 cron 回调 `await this.runPipeline();` 直接丢弃，
`index.ts` 的 `.catch()` 因 `runPipeline` 从不 reject 而成为死代码 —— 生产路径上结果仍只有日志。

本轮：cron 回调在 `status !== 'success'` 时打结构化 error 日志（含 `status` / `error` / 4 个计数 /
`elapsedMs`）；`index.ts` 用 `.then()` 消费结果并按 success / 非 success 分别打 info / error，
保留 `.catch()` 兜底。

### U7 —— 新增测试 `tests/audit2026-safe-http-and-zip.test.js`

修复前 `data-publisher/tests` 对 `assertSafeUrl` / `isPrivateHostname` / `redirectGuard` /
`extractZipXmlEntry` / `resolveImportPath` / `guessCurrency` 的引用数为 **0** ——
整个新增的 SSRF 守卫模块与 ZIP 提取器没有任何测试。

本轮新增 11,862 B / 283 行测试，覆盖：SSRF 守卫 20 个 URL 的拦 / 放（含全部绕过拼写）、
`isPrivateHostname` 的 fail-open 缺口与其不可达性证明、`redirectGuard` 5 种输入（含 fail closed）、
路径穿越误拒回归、ZIP 6 种归档（含 `sdn.xml` 优先、穿越 / 绝对路径 / 声明炸弹）、
`resolveImportPath` 4 种约束、`guessCurrency` 5 条链、`riskTier` 阈值与名称解析。

**全部期望值均来自对编译产物的运行时探针，不是读代码推导。**

## 50.5 验证（全部为实测）

### 50.5.1 类型检查与测试

```
tsc -p tsconfig.json      ->  TSC_EXIT=0   （零错误）
jest --ci --silent        ->  Test Suites: 18 passed, 18 total
                             Tests:       188 passed, 188 total
                             Time:        3.653 s
                             JEST_EXIT=0
```

基线对比：修复前 **17 套件 / 141 用例**（`JEST_EXIT=0`）；本轮 U7 新增 1 个套件 / 47 条用例，
变为 **18 套件 / 188 用例**，无回归。

### 50.5.2 运行时探针

| 探针 | 覆盖 | 结论 |
|---|---|---|
| `probe-f08-a.cjs` | `assertSafeUrl` 25 个 URL、`isPrivateHostname` 16 个裸主机、`redirectGuard` 6 种输入、`truncateUtf8` / `stringToBytes32` 8 组 | 报告列出的全部 SSRF 绕过形式均被拦；发现 `redirectGuard({})` fail-open（已由 U1 修复，复测 `threw: true`） |
| `probe-f08-b.cjs` | `truncateUtf8` 8 组、路径穿越 6 个 URL、`scoreToTier` 12 值、`tierToScoreFloor` 5 值、`nameToTier` 10 值、`DataProcessor.process` 2 条合并记录、`pickPrimaryCountry` 10 组、`enrich` 端到端 | 合并记录自洽、国家选择按 FATF 相关度、路径穿越检查误拒（已由 U2 修复） |
| `probe-f08-c.cjs` | 合成 ZIP 6 种（含 2 成员 / 穿越 / 绝对路径 / 声明炸弹）、`parseOFACSdnXml` 错条目、`guessCurrency` 直接调用 + 4 组真实调用点、`resolveImportPath` 7 种端点、`fetchCSV` 只有 `score` 列、`verifyList` / `extractStructuralJurisdictions` 2 组 HTML | ZIP 取错条目致静默 0 条（已由 U3 修复，`parsedCount` 0 -> 1）；币种非 EVM 分支在调用点上仍不可达（U5 改注释）；导入路径约束有效；`score` 备用列生效 |
| `probe-f08-d.cjs` | 路径穿越 5 个 URL、`fetchJSON` 8 组载荷、快照 `index.ts` 行尾基线 | `fetchJSON` 形状校验按预期抛错 / 放行；`/legit..name` 与 `/report..v2.xml` 不再被误拒 |

### 50.5.3 改动文件行尾与编码

```
safe-http.ts                    9,931 B /  250 LF / CRLF 0 / LONE_CR 0 / BOM false / endsNl true
ofac-fetcher.ts                14,466 B /  371 LF / CRLF 0 / LONE_CR 0 / BOM false / endsNl true
collectors-extended.ts         11,973 B /  316 LF / CRLF 0 / LONE_CR 0 / BOM false / endsNl true
opensanctions-collector.ts     16,109 B /  444 LF / CRLF 0 / LONE_CR 0 / BOM false / endsNl true
fatf-scheduler.ts              10,711 B /  284 LF / CRLF 0 / LONE_CR 0 / BOM false / endsNl true
index.ts                        7,011 B /  173 LF / CRLF 173 / LONE_CR 0 / BOM false / endsNl true
tests/audit2026-safe-http-and-zip.test.js
                               11,862 B /  283 LF / CRLF 0 / LONE_CR 0 / BOM false / endsNl true
```

`index.ts` 是**全文件 CRLF**。已核对快照 `.audit-backup-20261207/data-publisher/src/index.ts`
基线为 `5,694 B / 147 LF / 147 CRLF / LONE_CR 0` —— 即该文件本来就是 CRLF，本轮编辑保留了原有
行尾约定（147 -> 173 行，全部 CRLF），未引入混用。

## 50.6 本轮新发现（N42-N48）

### N42（P3，本轮已修）—— `redirectGuard` 拿不到跳转目标时静默放行

见 U1。实测 `redirectGuard({})` 不抛错。已改为 fail closed 并加回归测试。

### N43（P3，本轮已修）—— `assertSafeUrl` 的路径穿越检查无效且会误拒合法 URL

见 U2。实测：真穿越被 URL 解析器归一化（不拦），`/legit..name` 与 `/report..v2.xml` 被误拒。
已删除并加回归测试（正向断言这两个 URL 不再被拒）。

### N44（P3，本轮已修）—— 安全关键新模块零测试覆盖

见 U7。修复前 `data-publisher/tests` 对 `assertSafeUrl` / `isPrivateHostname` / `redirectGuard` /
`extractZipXmlEntry` / `resolveImportPath` / `guessCurrency` 的引用数为 0。已新增 47 条用例。

### N45（P3，未修）—— `pickPrimaryCountry` 把任意 2 字母串当作 ISO 3166-1 代码

`address-enricher.ts` 的候选判定为 `/^[A-Za-z]{2}$/.test(trimmed) ? trimmed.toUpperCase() : countryNameToIso2(trimmed)`。
探针 B 实测 `['of']` -> `'OF'`、`['XX']` -> `'XX'`。这与 `countries.ts` 自己写明的契约矛盾：
「Returns undefined when the name is unknown — callers must not fall back to the raw string,
because a non-ISO2 value would silently bypass the FATF jurisdiction lookup.」

影响：非 ISO2 值不会命中 `fatfMap`，因此 `fatfLevel` 仍为 `none` / `boostedTier` 仍为 MEDIUM，
**不改变阻断判定**；但 `fatf-publisher.buildTags()` 会把 `country:OF` / `country:XX` 这类
无意义标签写上链。修复需要完整 ISO 3166-1 名单，而 `countries.ts` 已明确说明这是有意取舍
（「for a complete mapping install `i18n-iso-countries`」）。**刻意未改。**

### N46（P3，未修）—— `isPrivateHostname` 对未加括号的写法 fail-open，但缺少前置条件说明

探针 A 实测：`isPrivateHostname('127.1')` -> `false`、`isPrivateHostname('::ffff:127.0.0.1')` -> `false`。
两者经 `assertSafeUrl` 时**不可达**（WHATWG URL 先把它们归一化成 `127.0.0.1` 与
`[::ffff:7f00:1]`，探针已实测），因此 SSRF 防护无缺口。但该函数是 `export` 的公开 API，
docstring 没有写「只接受 WHATWG 归一化后的 hostname」这一前置条件。**刻意未改**（补文档属低收益，
已在本归档记录）。

### N47（P3，未修）—— `ofac-fetcher.ts` 的 `validateStatus` 覆盖了安全默认值

`ofac-fetcher.ts` 两处上游抓取传 `validateStatus: (status) => status < 400`，而
`safe-http.withSafeDefaults()` 把安全的 `200..299` 放在 `...config` **之前**，因此被调用方覆盖。
结果是 1xx / 2xx / 3xx 响应体都可能被当作内容接受（3xx 在 `maxRedirects: 5` 耗尽或无
`Location` 时不会被跟随）。同时主路径仍把任意长度 > 1000 字符的响应体当作 SDN 列表
（`if (typeof response.data === 'string' && response.data.length > 1000) return response.data;`）。
这正是原报告 P2-6 的第 (c) 小项，**仍未修**。ZIP 回退路径本轮已加 `<sdnList` 根元素要求（U3），
主路径未加。**刻意未改**（会改变既有回退行为，需确认存量部署的上游响应形态）。

### N48（P3，未修）—— 响应体上限三套不一致

`safe-http.MAX_RESPONSE_BYTES` = 32 MiB；`batch-collector.MAX_UPSTREAM_BYTES` = 256 MiB；
`opensanctions-collector.MAX_FTM_BYTES` / `MAX_CSV_BYTES` = 256 MiB。
256 MiB 的两处是为了容纳 ~49 MB 的 OFAC FTM 导出与流式响应（axios 的 `maxContentLength`
对 `responseType: 'stream'` 不生效，所以流式路径必须自带限流）。三套上限没有统一的配置入口，
也没有注释说明各自的取值依据。**刻意未改。**

## 50.7 需用户知悉 / 待决策

### 50.7.1 本轮改动的行为影响

1. `redirectGuard` 现在在拿不到跳转目标时**抛错**（fail closed）。若某上游依赖 axios 传
   不带 `href` / `hostname` 的 options 形状，该请求会失败而不是静默放行。已核实当前
   axios 1.21.1 + follow-redirects 的 `preservedUrlFields` 含 `href`，正常路径不受影响。
2. `assertSafeUrl` 不再拒绝路径里含 `..` 的 URL。已核实真穿越由 URL 解析器归一化，
   无安全回退。
3. `extractZipXmlEntry` 现在优先取 `sdn.xml` / `sdn_advanced.xml`；ZIP 回退路径额外要求
   `<sdnList` 根元素，不满足时**不再返回**内容，而是继续走下一个 URL，全部失败则抛错。
   存量部署若依赖「ZIP 里任意 .xml 都能解析出条目」这一（未文档化的）行为会受影响。
4. `fetchJSON` 现在在载荷形状不匹配时**抛错**。`collector.ts` 会把它记进 `collectionErrors`
   并把该源标记为不健康 —— 之前是静默返回空数组。
5. cron 回调与 `index.ts` 现在会为非 success 的 FATF 流水线打 **error** 级日志。
   若告警规则按 error 日志计数，失败率会从「只有 runPipeline 内部一条 log」上升到两条。

### 50.7.2 待决策（7 项）

1. P2-6 残余：主路径是否也要求 `<sdnList` 根元素（会改变既有回退行为）。
2. P2-7 残余：`parseFTMResponse` 是否改为流式 JSON 解析（消除 49 MB 的 2-3 份副本）。
3. P2-9 残余：是否引入完整 ISO 3166-1 名单（`i18n-iso-countries`）以闭合分支 (b) 的漏检。
4. P2-12 残余：FATF publisher 是否改用 `batchUpdateRiskProfiles`（涉及链上写路径，本轮无法实测）。
5. P3-3 残余：是否放宽 `normalizeAddress` 以真正支持多链（会连带影响
   `address-enricher` / `fatf-scheduler` / `fatf-publisher` 的地址过滤）。
6. P3-4 残余：`PolicyEngine._tierToRiskScore`（100/75/50）是否与 `riskTier.ts`（95/80/50）
   对齐 —— 属合约语义变更，需链上升级授权。
7. P3-5 残余：`FATFPipelineResult` 是否持久化并接到健康端点（当前仍只有日志）。

## 50.8 全局计数

`findings/06-25` 的 P2/P3 共 **319 条**。本批前累计逐条核实 **201 条**（§33.6）。
本批补上 findings/08 的 **18 条**：

- 累计逐条核实：**201 + 18 = 219 条**
- 剩余未逐条核实：**319 - 219 = 100 条**
- 剩余未核实单元：**7 个** —— 11(15) / 12(9) / 15(13) / 16(17) / 17(16) / 18(14) / 23(16)

### 50.8.1 本单元定性汇总

| 类别 | 条数 | 编号 |
|---|---|---|
| 已完全消除 | 11 | P2-1、P2-2、P2-3、P2-4、P2-5、P2-8、P2-10、P2-11、P2-13、P3-1、P3-2 |
| 部分修复 | 7 | P2-6、P2-7、P2-9、P2-12、P3-3、P3-4、P3-5 |
| 仍存在 | 0 | —— |

其中 **本轮实际修复** 覆盖 4 条的部分项（P2-4 形状校验、P2-6 条目选择、P3-3 注释、
P3-5 结果消费）+ 3 条新发现（N42 / N43 / N44）。

## 50.9 未覆盖与限制

- **未做任何网络请求**：OFAC `SDN_XML.ZIP` 的真实成员清单、OpenSanctions API 的
  `properties.cryptoAddress` 实际形状、FATF 页面的真实 HTML 结构均未观测。ZIP 条目选择
  （U3）因此按「名字优先级 + 根元素校验」双重保险实现，而不是照抄某个观测到的成员顺序。
- **未做任何链上操作**：`RiskRegistry` 的 `MIN_UPDATE_INTERVAL` / `ORACLE_ROLE` /
  `batchUpdateRiskProfiles` 的运行期行为未验证；`checkRateLimit()` 与 `tx.wait(1, 120000)`
  属静态实现 + 既有测试覆盖，未在真实链上跑过。
- **`fatf-publisher` / `batch-collector` 的链上写路径未执行**：`tierToScore` 由 100/80/60
  改为 95/80/50 是行为变更，探针只验证了 TS 侧映射自洽，未验证合约侧
  （`RiskRegistry.sol` 的 `wasHighRisk = riskScore >= 80`）对 HIGH=80 / CRITICAL=95 的
  数组归属影响 —— 按数值推算 HIGH(80) 与 CRITICAL(95) 仍 `>= 80`，MEDIUM 由 60 降到 50
  不影响归属，但**未经链上实测**。
- **`data-publisher` 的 `dist/` 已重新编译**（`npm test` = `tsc && jest` 的正常流程），
  测试全部跑在编译产物上。
- **未修改 `apps/web` 与 `packages/ui`**（按既定范围）。
