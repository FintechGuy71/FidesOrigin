# 审查单元 23：data-sync 同步主链路 —— 逐条核实与修复闭环

## 结论

原报告 `findings/23-data-sync-main-sync-chain.md`（39,974 B / 489 行）共 **23 条**（7 P1 + 14 P2 + 2 P3），VERDICT = FAIL。本轮按当前代码逐条重新取证，不采信其基线声明。

| 类别 | 条数 | 判定 |
|---|---|---|
| P1 | 7 | **7 条全部已修**（本轮之前已落地，本轮逐条给依据） |
| P2 | 14 | 2 条已修 / 1 条部分修 / **11 条本轮修复** |
| P3 | 2 | **2 条本轮修复** |

本轮交付：

- 改动 **9 个文件**：7 个源文件 + 1 个既有测试文件（1 处断言修正）+ 1 个新增测试文件。
- 新增回归测试 **26 用例全通过**；data-sync 既有套件 **26 文件 / 287 用例全通过，0 失败**。
- 解析器重写经 **16 项新旧实现等价性断言**验证：无长令牌时输出逐字节一致（含顺序与去重）。
- **6 项变异复核全部被捕获**，还原后源文件哈希逐一复现、测试复绿。
- 本轮无新增依赖、无链上写操作、无删除操作。

## 基线核验

原报告自述「No file was created, modified, or deleted. No script was executed」—— 它是一份纯静态只读报告，其行号与「当前状态」判断必须重新取证（与单元 08 / 11 / 12 / 15 / 16 / 17 / 18 同一做法）。

递归枚举 `data-sync`（排除 `node_modules` / `dist` / `.turbo` / `coverage` / `.git` / `logs` / `cache` / `.verify`），比 SHA-256 前 12 位：

```
TOTAL=109  SAME=28  CHANGED=59  NEW=22  REMOVED=0
```

报告引用的源文件**过半已变**。关键差异：

| 文件 | 报告引用 | 核实当时 | 说明 |
|---|---|---|---|
| `scripts/daily-sync.js` | 1301 行 | 1462 行 | 已变，报告行号全部失效 |
| `scripts/update-merkle-root.js` | 53 行 | 90 行 | 已重写 |
| `scripts/syncToChain.js` | 47 行 | 62 行 | 已重写 |
| `scripts/switch-db.js` | 55 行 | 157 行 | 已重写 |
| `scripts/checkStatus.js` | 58 行 | 59 行 | 微变 |
| `scripts/batch-verify.js` | 40 行 | 41 行 | 微变 |
| `sanctions-sync.js` | 1443 行 | 1443 行 | 未变，报告行号仍有效 |
| `src/merkleBuilder.js` | 163 行 | 163 行 | 未变，报告行号仍有效 |
| `src/scripts/push-to-backend-db.js` | 报告引用其 `:26-30` | **文件不存在** | 已迁到 `scripts/push-to-backend-db.js` |

22 个新增文件中与本单元直接相关的：`test/audit2026-daily-dryrun-verification.test.js`（锁定 dry-run 跳过链上验收的行为）、`src/utils/atomicWrite.js`、`scripts/verify-migrations.js`、`src/adapters/canonicalAddresses.js`、`prisma/postgres/*`。

`data-sync/cache/` 存在但为**空**（0 项）—— 原报告「`cache/merkle-tree-v91.json` 等文件不存在」的判断仍然成立。

## P1 逐条核实（7 条，全部已修）

以下 7 条均在本轮之前落地；本轮只做取证，不冒充本轮修复。

### P1-1 `--dry-run` 永远不可能成功

**已修。** `scripts/daily-sync.js:1472-1480` 在 dry-run 时跳过链上验收，只写入占位结论：

```js
// daily-sync.js:1472
    if (dryRun) {
// daily-sync.js:1473
      summary.runtimeVerification = {
// daily-sync.js:1476
        reason: 'dry-run: nothing was pushed on-chain, so the chain/public/local comparison is meaningless',
// daily-sync.js:1479
      const { verifyDailyRuntime } = require('./verify-daily-runtime');
```

`main()` 的判定是严格 `=== false`（`daily-sync.js:1551`），dry-run 的 `pass: null` 不会触发 exit 1。行为由 `test/audit2026-daily-dryrun-verification.test.js` 锁定（本轮实测 1 用例通过）。

### P1-2 `--dry-run` 覆盖持久状态

**已修。** 三处写入全部按 dry-run 分流到旁路文件：

- `daily-sync.js:979` `buildMerkleTree(addresses, dryRun = false) {`
- `daily-sync.js:991` `const suffix = dryRun ? '.dryrun' : '';`
- `daily-sync.js:994` ``const treeFile = path.join(CONFIG.cacheDir, `merkle-tree${suffix}.json`);``
- `daily-sync.js:998` ``const rootFile = path.join(CONFIG.cacheDir, `merkle-root-latest${suffix}.txt`);``
- `daily-sync.js:1227` `saveDatabase(addresses, dryRun = false) {`
- `daily-sync.js:1230` `const dbFile = path.join(CONFIG.cacheDir, dryRun ? 'risk-database.dryrun.json' : 'risk-database.json');`
- 调用点 `daily-sync.js:1315` `const tree = this.buildMerkleTree(merged, dryRun);` 与 `daily-sync.js:1377` `this.saveDatabase(merged, dryRun);`

### P1-3 「独占」链上写锁在未配 Redis 时被静默跳过

**已修。** `daily-sync.js:1325`：

```js
const chainWriteLock = new ChainWriteLock({ required: !dryRun });
```

真跑时 `required: true` —— 未配 `REDIS_URL` 直接抛错，不再静默无锁写链；dry-run 不写链，故不强制。

### P1-4 本地兜底数据集无新鲜度上限

**已修（范围窄于报告建议）。** `daily-sync.js:848` `loadLocalCache() {` 起，`:848` 引入上限：

```js
// daily-sync.js:858
    const LOCAL_CACHE_MAX_AGE_MS = Number(process.env.LOCAL_CACHE_MAX_AGE_MS) || 48 * 60 * 60 * 1000;
```

超龄时 `daily-sync.js:863` 打印 `— refusing to use it as fallback` 并 `return []`。

**未采纳的部分**：报告建议「兜底被启用时跳过 Merkle 推送 + 标记降级 + 非零退出」。当前实现只拒绝过期缓存；主源故障时仍会用当日次源产出继续推根并 exit 0（`sourceHealth.ofac=false` 触发告警）。理由见「残留与待决策」R1。

### P1-5 `update-merkle-root.js` 调用不存在的方法与错误角色

**已修。** 文件已重写为 90 行：

- `update-merkle-root.js:46` `function updateMerkleRootFromOracle(bytes32 newRoot) external`（原为 ADMIN 侧 `updateMerkleRoot`）
- `update-merkle-root.js:57` `const oracleRole = await contract.ORACLE_ROLE();`
- `update-merkle-root.js:58` `const authorized = await contract.hasRole(oracleRole, wallet.address);`（原为不存在的 `owner()`）
- `update-merkle-root.js:34` `if (!privateKey) fail(` —— 缺密钥 fail-fast

### P1-6 `switch-db.js` 写入非法 Prisma provider `postgres`

**已修。** 不再改写 canonical schema，改为生成独立 PostgreSQL 副本与迁移集：

- `switch-db.js:36` `const PG_SCHEMA =`（指向 `prisma/postgres/schema.prisma`）
- `switch-db.js:37` `const PG_MIGRATIONS =`（指向 `prisma/postgres/migrations`）
- `switch-db.js:94` `'provider = \"postgresql\"'`（合法字面量）
- `switch-db.js:155` `console.error('Usage: node scripts/switch-db.js <sqlite|postgres> [--force]');`（未知参数 fail-fast）

### P1-7 `syncToChain.js` 四处独立损坏

**已修。** 脚本侧：

- `syncToChain.js:26` `const status = service.getStatus();`（原调不存在的 `checkChainStatus`）
- `syncToChain.js:33` `const result = await service.syncToChain();`（不再传被静默丢弃的 `20`）
- `syncToChain.js:37` `if (!result || result.skipped) {`（早退路径不再返回 `undefined`）
- `syncToChain.js:51` `if (failedCount > 0 || retryQueueLength > 0) {`（按真实返回字段判定，不再「成功写入后 exit 1」）

服务侧 `src/services/blockchainService.js:285`：

```js
const contractAddress = process.env.RISK_REGISTRY_ADDRESS || process.env.RISK_REGISTRY_CONTRACT;
```

## P2 中本轮之前已修的 2 条

### P2-1 `update-merkle-root.js` 吞掉所有失败仍 exit 0

**已修。** `update-merkle-root.js:87` `updateMerkleRoot().catch((e) => {` 改为调用 `fail()`（内部 `process.exit(1)`）。

### P2-2 `update-merkle-root.js` 读不存在的 CWD 相对根文件 + 默认错网络

**已修。**

- `update-merkle-root.js:20` `const ROOT_FILE = process.env.MERKLE_ROOT_FILE` —— 默认 `path.join(__dirname, '..', 'cache', 'merkle-root-latest.txt')`，与管道实际写出的文件一致且不依赖 CWD。
- 默认 RPC 改为 `https://rpc.sepolia.org`，与 `daily-sync.js` 的 `CONFIG.rpcUrl` 默认值一致（已核实）。

## P2 / P3 中本轮修复的 13 条 —— 修复前的当前状态依据

每条都先用当前代码取证确认缺陷仍然成立，再实施修复。行号标注「修复前」的是本轮基线探针在改动前实测得到的行号。

### P2-3 下架走单条 setter，撞 1 小时频率限制即整笔 revert

修复前 `daily-sync.js:1094`：

```js
const tx = await this.contract.updateRiskProfile(addr, 0, 0, [], false);
```

逐地址循环调用单条入口，无 `lastUpdated` 预检。合约侧证据：`apps/contracts/contracts/RiskRegistry.sol:354` `if (profile.exists && block.timestamp - profile.lastUpdated < MIN_UPDATE_INTERVAL) {` → `:355` `revert UpdateTooFrequent(addr);`；只有批量入口有预检（`:318` `emit BatchUpdateSkipped(i, addrs[i], "Update too frequent");`）。常量定义在 `:73` `uint256 public constant MIN_UPDATE_INTERVAL = 1 hours;`。

### P2-5 chain id 硬编码 11155111

修复前：

- `daily-sync.js:238` `const providers = rpcUrls.map(url => new ethers.JsonRpcProvider(url, 11155111));`
- `daily-sync.js:240` `? new ethers.FallbackProvider(providers, 11155111, { quorum: 1 })`
- `verify-daily-runtime.js:43` `const provider = new ethers.JsonRpcProvider(rpcUrl, 11155111, { staticNetwork: true });` —— `staticNetwork: true` 让 ethers 完全跳过链探测
- `verify-daily-runtime.js:61-63` 公开 API 探针 URL 写死 `chainId=11155111`

### P2-6 Merkle 叶子排序用 localeCompare

`src/merkleBuilder.js` 在基线核验中**未变**，报告行号仍有效。修复前 `merkleBuilder.js:73`：

```js
    a.address.toLowerCase().localeCompare(b.address.toLowerCase())
```

### P2-7 地址提取无 token 边界 / P2-14 整体物化

修复前四处：

- `daily-sync.js:38` `const chunks = xml.split(/<Feature\s/i);`（整体物化）
- `daily-sync.js:47` `const m = chunk.match(/0x[a-fA-F0-9]{40}/g);`
- `daily-sync.js:64` `const matches = String(text).match(/0x[a-fA-F0-9]{40}/g) || [];`（68 MB CSV 整体物化匹配数组）
- `daily-sync.js:599` `const matches = response.data.match(/0x[a-fA-F0-9]{40}/g) || [];`
- `daily-sync.js:657` `const ethMatch = str.match(/0x[a-fA-F0-9]{40}/);`

### P2-8 「数据源可能被篡改」检测不可达

`sanctions-sync.js` 在基线核验中**未变**，报告行号仍有效。修复前 `:1270` `const cached = await this.readCache(sourceKey);` 命中即 `:1272` 打印 `Using cached data` 并 `return cached`，因此 `:1282` 的 `ANOMALY` 分支里的 `cached` 恒为 `null` —— 死代码。

### P2-9 缓存 HMAC 默认关闭 + 空签名 fail-open

`sanctions-sync.js` 未变。修复前：

- `:21` `const CACHE_HMAC_KEY = process.env.CACHE_HMAC_KEY || '';`（默认空串 → 校验整体失效）
- `:290` `function verifyHmac(data, signature) {`
- `:284` `if (!CACHE_HMAC_KEY || !signature) return true; // no verification if key not set` —— 无 key 或**空签名**一律放行
- `:300` `return crypto.timingSafeEqual(` —— 两侧按 ASCII 编码 hex 串，长度不等时直接抛错

### P2-10 `npm run sanctions` 是静默空转

`data-sync/package.json:8` `"sanctions": "node sanctions-sync.js",`；`sanctions-sync.js` 全文无 `require.main` / `process.argv`（本轮 grep 零命中）→ `node sanctions-sync.js` 什么都不做却 exit 0。

### P2-11 `checkStatus.js` 检查失败仍 exit 0

修复前 `checkStatus.js:52` `console.error('检查失败:', error.message);` —— catch 吞错后 `main()` 正常 resolve，进程 exit 0；且 `main()` 无 `.catch`。

### P2-12 `batch-verify.js` 无法运行且校验的是另一棵树

修复前 41 行：`require('@openzeppelin/merkle-tree')`（不在 `package.json` 依赖里，本轮已核实）、读 `cache/merkle-tree-v91.json` / `cache/address-labels-v91.json`（`data-sync/cache/` 实测 0 项）、用 `StandardMerkleTree` 的单哈希 leaf（与链上类型化双哈希 leaf 不兼容）。

### P2-13 调度重试快于 oracle 间隔 + 时区字段失真

`scripts/daily-sync-scheduler.js` 在基线核验中**未变**，报告行号仍有效：

- `:15` `const retryDelayMs = Number(process.env.DAILY_SYNC_RETRY_DELAY_MS || 15 * 60 * 1000);` —— 15 分钟 < `apps/contracts/contracts/MerkleRiskRegistry.sol:166` `uint256 public constant MIN_ORACLE_UPDATE_INTERVAL = 1 hours;`
- `:46` `timezone: process.env.TZ || 'Asia/Shanghai',` —— `TZ` 未设时（Windows 常态）记录的是常量而非实际调度基准

### P3-1 调度日志无轮转

`daily-sync-scheduler.js` 未变：`log()` 只 `fs.appendFileSync(logFile, line)`；`liveLogFile` 以 `{ flags: 'a' }` 无限追加。

### P3-2 Chainalysis 与本地兜底没有健康位

修复前 `daily-sync.js:1302-1307` 的 `sourceHealth` 只有 `ofac` / `hmt` / `openSanctions` / `scamSniffer` 四项；`loadChainalysisCache()` 缺文件或解析失败时静默 `return []`。

## 本轮修复明细

### F1 · P2-3 下架频率限制预检（`scripts/daily-sync.js`）

在逐地址下架前先读 `lastUpdated`，落在 1 小时窗口内的地址跳过并记入 `summary.delist.rateLimited`：

- `daily-sync.js:1175` `const MIN_UPDATE_INTERVAL_S = 3600; // RiskRegistry.MIN_UPDATE_INTERVAL = 1 hours`
- `daily-sync.js:1178` `const rateLimited = [];`
- `daily-sync.js:1181` `const profile = await this.contract.getRiskProfile(addr);`
- `daily-sync.js:1187` `rateLimited.push({ address: addr, lastUpdated, retryInSeconds });`

写后核对与返回结构同步调整，避免「被跳过的地址」被误判为失败、并避免后端库与链上不一致：

- `daily-sync.js:1204` `const rateLimitedSet = new Set(rateLimited.map(item => item.address));`
- `daily-sync.js:1217` `addresses: delisted.filter(addr => !rateLimitedSet.has(addr)),` —— `push-to-backend-db` 用该数组清零后端库，只传真正对链上发起下架的地址
- `postWriteRemaining` 过滤掉 `rateLimitedSet` 内的地址，`ok` 因此保持 true
- `daily-sync.js:1450` 起新增 `sendAlert`：跳过数量进告警，避免静默降级

**行为变化**：原实现撞窗口会整笔 revert → `delistFailures` → exit 1；现改为跳过 + 告警 + exit 0，地址留在链上制裁名单，下一轮重试。

### F2 · P2-5 chain id 走 env + 链上探测断言（两个文件）

`scripts/daily-sync.js`：

- `daily-sync.js:168` `  chainId: Number(process.env.CHAIN_ID) || 11155111,`
- `daily-sync.js:286` `const probe = new ethers.JsonRpcProvider(rpcUrls[0]);`（不带 network，强制向节点实取）
- `daily-sync.js:293` `if (detectedChainId !== CONFIG.chainId) {` → 抛错，**错误信息刻意不含 RPC URL**（URL 可能带 API key）

`scripts/verify-daily-runtime.js`：

- `verify-daily-runtime.js:15` `const CHAIN_ID = Number(process.env.CHAIN_ID) || 11155111;`
- `verify-daily-runtime.js:33` `const probe = new ethers.JsonRpcProvider(rpcUrl);`
- `verify-daily-runtime.js:40` `if (detectedChainId !== CHAIN_ID) {`
- `verify-daily-runtime.js:43` `const provider = new ethers.JsonRpcProvider(rpcUrl, CHAIN_ID, { staticNetwork: true });`
- `verify-daily-runtime.js:77-79` 公开 API 探针改用 `chainId=${CHAIN_ID}`

**行为变化**：RPC 指向非预期链时 `init()` 立即失败（原实现会照常写链，并在事后拿另一条链的状态给出 pass/fail 结论）。

### F3 · P2-6 Merkle 叶子字节序排序（`src/merkleBuilder.js`）

- `merkleBuilder.js:77` `const sorted = [...entries].sort((a, b) => {`
- `merkleBuilder.js:80` `return ax < bx ? -1 : ax > bx ? 1 : 0;`

**迁移安全性已实证**：对 300 组随机小写十六进制地址，字节序与 `localeCompare` 在本运行时给出同一顺序（单元 23 用例 3）。即对当前真实数据（纯小写 hex）**root 不变**。

### F4 · P2-7 token 边界 + P2-14 去整体物化（`scripts/daily-sync.js`）

新增模块级常量（`daily-sync.js:37` / `:39`）：

```js
const EVM_ADDRESS_RE = /0x[a-fA-F0-9]{40}(?![0-9a-fA-F])|0x[a-fA-F0-9]{40}(?=0x)/g;
const EVM_ADDRESS_SINGLE_RE = /0x[a-fA-F0-9]{40}(?![0-9a-fA-F])|0x[a-fA-F0-9]{40}(?=0x)/;
```

设计取舍（**与报告建议不同，理由已写入源码注释**）：

- **加尾部边界** `(?![0-9a-fA-F])`：直接消除被报告的截断缺陷（`0x`+64hex 交易哈希被截成前 40 位当制裁地址写链）。
- **刻意不加前置 lookbehind** `(?<![0-9a-fA-F])`：报告建议的写法会把 `ffff0x<40hex>` 这类前面紧邻十六进制字符的真实地址一并拒掉（制裁漏报），而前置边界并不解决截断缺陷 —— `0x` 之后的十六进制串里不可能再出现 `x`，截断只可能发生在尾部。
- **补 `(?=0x)` 分支**：`0x<40hex>0x<40hex>` 首尾相接时，第一个地址后一个字符是 `0`，会被第一分支的边界拒掉；不补这一支就会漏掉它。

四处提取点全部改为 exec 循环直接进 `Set` / 结果数组，不再产生中间数组：

- `daily-sync.js:49` `function extractEvmAddresses(xml) {` → `:60` `const marks = [];` / `:63` `while ((fm = featureRe.exec(xml)) !== null) {`
- `daily-sync.js:92` `function extractOpenSanctionsAddresses(text) {`
- `daily-sync.js:663` Scam Sniffer 内联循环（`const addrRe = new RegExp(EVM_ADDRESS_RE.source, 'g');`）
- `daily-sync.js:723` `const ethMatch = str.match(EVM_ADDRESS_SINGLE_RE);`

另新增导出 `daily-sync.js:1589` `  extractEvmAddresses,` —— 与仓库既有「导出纯提取函数供测试断言产品代码」约定一致（本轮变异复核发现它未导出时无法被行为测试锁定）。

**等价性已实证**（`.verify/scratch/f23-extractor-equivalence.cjs`，16 项断言全通过）：

```
PASS XML(clean) 新旧一致          PASS XML(clean) 数量=5
PASS XML(64hex) 旧实现会截断      PASS XML(64hex) 新实现拒绝
PASS CSV(clean) 新旧完全一致（含顺序）
PASS CSV(64hex) 新实现拒绝        PASS CSV(41hex) 新实现拒绝
PASS CSV(40hex) 新实现产出        PASS CSV(相邻两地址) 两个都产出
PASS CSV(前置 hex 邻接) 不得漏报
PASS Scam(clean) 新旧一致         PASS Scam(64hex) 新实现拒绝
PASS CSV 空串 / null / undefined  PASS XML 空串
ALL_EQUIVALENCE_OK
```

**未采纳的部分**：报告还建议「把 OpenSanctions 扫描限制到地址/标识符列，而不是整份 CSV」。本轮**未做** —— 仓库内没有缓存的上游 CSV 可核对列结构，限制列会引入无法验证的制裁漏报风险。理由见「残留与待决策」R3。

### F5 · P2-8 数据源骤降检测可达化（`sanctions-sync.js`）

`syncSource` 在缓存过期 / 缺失时改取一份**忽略 TTL** 的旧缓存作基线：

- `sanctions-sync.js:1257` `async readCacheIgnoringTtl(sourceName) {` —— 签名校验规则与 `readCache` 完全一致，不可信基线一律不用
- `sanctions-sync.js:1328` `const stale = await this.readCacheIgnoringTtl(sourceKey);`
- `sanctions-sync.js:1334` `if (stale && stale.total > 100 && data.total < stale.total * 0.1) {` —— 返回 `stale`，不覆盖缓存

**行为变化**：原实现该分支不可达（缓存命中即早退），任何骤降都会直接覆盖缓存并进入合并后的制裁名单；现骤降 >90% 时保留旧缓存。单元 23 用例 15 / 16 已行为验证（含「降幅 <90% 照常更新」的对照组）。

### F6 · P2-9 缓存 HMAC fail-closed（`sanctions-sync.js`）

- `sanctions-sync.js:26` `const CACHE_HMAC_REQUIRED = process.env.CACHE_HMAC_REQUIRED !== undefined` —— 默认在非 `development` / `test` 环境 fail-closed
- `sanctions-sync.js:290` `function verifyHmac(data, signature) {`
- `sanctions-sync.js:295` `if (!CACHE_HMAC_KEY) return !CACHE_HMAC_REQUIRED;`
- `sanctions-sync.js:296` `if (typeof signature !== 'string' || signature.trim() === '') return false;`
- `sanctions-sync.js:297` `const expected = Buffer.from(computeHmac(data), 'hex');` —— 改为按原始字节比较，长度不等显式返回 false 而非抛错
- `sanctions-sync.js:1219` `if (!CACHE_HMAC_KEY && CACHE_HMAC_REQUIRED) {` —— `readCache` 在「要求签名但未配 key」时拒绝使用缓存

**刻意不在模块加载时抛错**：`daily-sync.js` 在模块级 `require` 本文件，缺 key 就抛错会连带打挂整条日更管道。

**行为变化**：非开发 / 测试环境下未配 `CACHE_HMAC_KEY` 时，`sanctions-sync` 的缓存**不再被使用**（每次重新抓取）。恢复旧行为需显式设置 `CACHE_HMAC_REQUIRED=false`。单元 23 用例 8-14 覆盖 7 种组合（缺签名 / 空签名 / 空白签名 / 错签名 / 正确签名 / 无 key 且要求 / 无 key 且放行）。

### F7 · P2-10 `npm run sanctions` 补 CLI 入口（`sanctions-sync.js`）

- `sanctions-sync.js:1505` `if (require.main === module) {` —— 跑 `syncAll()`；抛错、或 `summary.failedSources` 非空（有源失败且无缓存可回退）都以非零码退出

用 `require.main` 守卫，模块级 import（`daily-sync.js:13`、`src/services/scheduler.js:18`）不受影响 —— 已由单元 23 用例 17 行为验证（子进程 `require` 后不出现 `Starting sanctions list sync`）。

### F8 · P2-11 `checkStatus.js` 失败必须非零退出

- `checkStatus.js:55` 与 `:65` `process.exitCode = 1;`
- `checkStatus.js:63` `main().catch((error) => {` —— 顶层 promise 补 catch，避免 `finally` 里 `db.disconnect()` 抛错变成 unhandled rejection

**实测**：无 `DATABASE_URL` 与指向不存在的 sqlite 两种情形，均打印 `检查失败:` 并以 exit 1 结束（修复前为 exit 0）。单元 23 用例 18 行为验证。

### F9 · P2-12 `batch-verify.js` 重写（41 行 → 140 行）

- `batch-verify.js:27` `const { buildMerkleTree, getProof, computeLeaf, scoreToTier } = require('../src/merkleBuilder');`
- `batch-verify.js:40` `function rootFromProof(leaf, proof) {` —— 本地按 OZ `MerkleProof.verify` 同构复算 root
- `batch-verify.js:87` `function verifyAddress(address addr, uint256 riskScore, uint8 riskTier, bytes32[] proof) view returns (bool)` —— 配了 `MERKLE_REGISTRY_ADDRESS` + `RPC_URL` 时与链上交叉核对
- `batch-verify.js:135` `if (failures.length > 0) fail(` —— 任何不一致都以非零码退出（原实现失败也 exit 0）

不再依赖未安装的 `@openzeppelin/merkle-tree`，不再读不存在的 v91 文件，leaf 格式与链上 `MerkleRiskRegistry._leaf` 的类型化双哈希一致。缺文件 / root 不一致 / 证明失败均已由单元 23 用例 19-21 行为验证。

### F10 · P2-13 调度重试间隔与时区字段（`scripts/daily-sync-scheduler.js`）

- `daily-sync-scheduler.js:18` `const retryDelayMs = Number(process.env.DAILY_SYNC_RETRY_DELAY_MS || 70 * 60 * 1000);` —— 由 15 分钟改为 70 分钟（oracle 1 小时间隔 + 10 分钟余量）
- `daily-sync-scheduler.js:24` `const resolvedTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone` —— 记录实际调度基准时区
- `daily-sync-scheduler.js:52` `timezone: resolvedTimezone,`

**刻意不改 `src/dailySchedule.js` 的默认参数**（仍是 15 分钟）：`test/dailySchedule.test.js` 的「失败超过重试间隔后允许受控重试」用例依赖该默认值，且生产唯一调用方 `daily-sync-scheduler.js` 已显式传参。

**未修的部分**：报告还建议「调度器与 CI 统一用 UTC 排程」。本轮**未改排程基准** —— `dailySchedule.js` 用本地 `setHours`，`test/dailySchedule.test.js` 9 个用例全部以本地时间构造输入；改为 UTC 会翻转既有语义。且即使统一到 UTC，本地调度 03:37 与 CI cron 03:47 仍相距 10 分钟、落在同一个 oracle 窗口内 —— 真正的解法是二选一停用，属部署决策。见 R4。

### F11 · P3-1 调度日志轮转（`scripts/daily-sync-scheduler.js`）

- `daily-sync-scheduler.js:64` `const LOG_MAX_BYTES =`（默认 10 MB，可用 `DAILY_SYNC_LOG_MAX_BYTES` 覆盖）
- `daily-sync-scheduler.js:67` `function rotateLogIfNeeded() {` —— 保留 3 个轮转文件；轮转失败只写 stderr，不打挂调度器
- `daily-sync-scheduler.js:85` `  rotateLogIfNeeded();`
- `daily-sync-scheduler.js:105` `const output = fs.createWriteStream(liveLogFile, { flags: 'w' });` —— live 日志每次运行截断重写

### F12 · P3-2 `sourceHealth` 补 chainalysis / localCache（`scripts/daily-sync.js`）

- `daily-sync.js:228` / `:883` / `:901` `this.chainalysisOk = false;`（构造器默认 + 两个降级分支）
- `daily-sync.js:229` `this.localCacheOk = true;` —— 主源健康时根本不读本地兜底，不算降级
- `daily-sync.js:1417` `chainalysis: this.chainalysisOk,`
- `daily-sync.js:1418` `localCache: this.localCacheOk,`

**破坏性变更（需知悉）**：CI 缓存清单里有 `data-sync/cache/chainalysis-sanctions.json`（`.github/workflows/daily-sanctions-sync.yml:73`），但工作流**没有任何步骤生成它**。因此在 CI 上 `chainalysisOk` 会为 false，**每轮日更都会新发一条「Risk data sources unhealthy: chainalysis」告警**。这正是本条要暴露的覆盖缺口，但告警量会上升，直到 Chainalysis 缓存被真正供给。

### F13 · P2-4 后端库「跳过」告警与来源记录（`scripts/daily-sync.js`）

- `daily-sync.js:1362` `const backendUrlSource = process.env.BACKEND_DATABASE_URL` —— 只记变量名，**绝不记值**
- `daily-sync.js:1459` `if (summary.backendDb.status === 'skipped') {` → `sendAlert`

**刻意不改退出码**：`daily-sync.js` 的既有设计是「链上已是事实源，后端库失败明日重试」，把后端库跳过变成整轮失败会推翻该设计。见 R2。

## 验证

### 闸门

| 闸门 | 命令 | 结果 |
|---|---|---|
| 语法 | `node --check` × 7 个源文件 + 2 个测试文件 | 全部 EXIT=0 |
| 新增回归 | `node --test tests/audit2026-unit23-main-sync-chain.test.js` | **26 用例全通过，0 失败** |
| 既有套件 | 逐文件 `node --test`（26 个文件） | **287 用例全通过，0 失败** |
| 解析器等价性 | `.verify/scratch/f23-extractor-equivalence.cjs` | **16 项断言全通过** |
| 变异复核 | 6 项定向变异 | **6 项全部被捕获**，还原后复绿 |
| 仓库完整性 | `data-sync/prisma/data/riskdb.sqlite` | 哈希与快照一致（`e852c9a75f85`），测试运行未改动 |
| 行尾 | 9 个改动文件 | 全部 0 CRLF / 0 孤立 CR / 无 BOM；8 个以换行结尾，`sanctions-sync.js` 保持原有的「无结尾换行」 |

既有套件明细（节选与本轮相关者）：

```
ok  test\csv.test.js pass=23 fail=0
ok  test\runtimeVerification.test.js pass=5 fail=0
ok  test\dailySchedule.test.js pass=9 fail=0
ok  test\daily-signer-path.test.js pass=3 fail=0
ok  test\audit2026-daily-dryrun-verification.test.js pass=1 fail=0
ok  test\provenance.test.js pass=59 fail=0
ok  tests\audit2026-adapters-sanctions-correctness.test.js pass=27 fail=0
ok  tests\audit2026-unit14-scripts-fixes.test.js pass=25 fail=0
ok  tests\audit2026-unit23-main-sync-chain.test.js pass=25 fail=0
=== FILES=26 BAD_FILES=0 TOTAL_PASS=287 TOTAL_FAIL=0
```

（上表是补入 P2-7 行为断言**之前**的那一轮全量运行；补断言后 `unit23` 为 26 用例，单独复跑 26/26 通过。）

### 变异复核

| 变异 | 注入 | 捕获 |
|---|---|---|
| M1 | `MIN_UPDATE_INTERVAL_S = 0` | 单元 23 用例 5 失败 |
| M2 | `verifyHmac` 空签名改回 `if (!signature) return true` | 单元 23 用例 8、9 失败 |
| M3 | `const stale = null` | 单元 23 用例 15 失败 |
| M4 | `EVM_ADDRESS_RE` 改回无边界正则 | unit14 用例 11 失败（据此在本单元补了行为断言） |
| M5 | 排序改回 `ax.localeCompare(bx)` | 单元 23 用例 2 失败 |
| M6 | 移除 `checkStatus` 的 `process.exitCode = 1` | 单元 23 用例 18 失败 |

6 项变异全部还原，7 个源文件哈希与变异前逐一相同。

## 破坏性变更需知悉

1. **P2-7 地址提取加 token 边界** —— `0x`+41/64 hex 的令牌不再产出地址。`tests/audit2026-unit14-scripts-fixes.test.js` 里原本把「41 hex 取前 40」固化为「已知边界行为」的断言已改为断言新行为。**这是本轮唯一推翻既有断言的改动**，理由：该断言锁定的是被单元 23 判定为缺陷的行为（误封真实钱包），且原注释本身已标注「待产品决策」。
2. **P2-9 HMAC fail-closed** —— 非 `development` / `test` 环境未配 `CACHE_HMAC_KEY` 时，`sanctions-sync` 缓存不再被使用。恢复旧行为需显式 `CACHE_HMAC_REQUIRED=false`。
3. **P2-3 下架频率限制** —— 撞窗口不再整笔 revert + exit 1，改为跳过 + 告警 + exit 0；`summary.delist.addresses` 现在只含真正发起下架的地址（影响 `push-to-backend-db` 的清零集合）。
4. **P2-5 chain id** —— RPC 指向非预期链时 `init()` 立即失败；新增 `CHAIN_ID` env（默认 11155111）。
5. **P2-13 重试间隔** —— 调度器默认重试延迟 15 分钟 → 70 分钟（`DAILY_SYNC_RETRY_DELAY_MS` 可覆盖）。
6. **P3-1 live 日志** —— `daily-sync-live.log` 每次运行截断重写，不再保留历史。
7. **P3-2 sourceHealth** —— 新增 `chainalysis` / `localCache` 两个健康位；CI 上 `chainalysis` 预计为 false，会新增每轮告警（见 F12）。
8. **P2-10 `npm run sanctions`** —— 从空转变为真正执行 `syncAll()`；有源失败且无缓存可回退时以非零码退出。
9. **P2-12 `batch-verify.js`** —— 依赖从 `@openzeppelin/merkle-tree` 改为 `src/merkleBuilder`；缓存文件从 v91 改为 `cache/merkle-tree.json`；新增 `MERKLE_TREE_FILE` / `BATCH_VERIFY_SAMPLE` / `CHAIN_ID` env。
10. **`extractEvmAddresses` 新增导出** —— `scripts/daily-sync.js` 的 `module.exports` 增加一项（纯加法）。

## 残留与待决策

### R1 · P1-4 的「降级时跳过 Merkle 推送 + 非零退出」未采纳

主源故障时，管道仍会用当日次源产出继续推根并 exit 0。改为非零退出会让上游抖动直接让 CI 变红；改为跳过推根会让当天完全没有新根。两者都是产品 / 运维决策，不是缺陷修复。**需用户拍板**：(a) 保持现状（仅告警）；(b) 主源故障时跳过推根 + 标记降级；(c) 主源故障时非零退出。

### R2 · P2-4 的「把后端库跳过当作失败」未采纳

现有设计是「链上已是事实源，后端库失败明日重试」。本轮只补了告警与 URL 来源记录。**需用户拍板**：(a) 保持现状（告警 + exit 0）；(b) `BACKEND_SYNC_REQUIRED=true` 时让整轮失败。

### R3 · P2-7 的「限制 OpenSanctions 扫描到地址列」未做

仓库内没有缓存的上游 CSV 可核对列结构，限制列会引入无法验证的制裁漏报风险。**需用户提供一份 `targets.simple.csv` 样本**才能安全实施。

### R4 · P2-13 的「调度器与 CI 统一 UTC 排程」未做

改为 UTC 会翻转 `dailySchedule.js` 的既有语义并需要改 `test/dailySchedule.test.js` 的 9 个用例；且统一到 UTC 后本地调度 03:37 与 CI cron 03:47 仍落在同一个 1 小时 oracle 窗口内。**真正的解法是二选一停用**，属部署决策。**需用户拍板**。

### R5 · `sanctions-sync.js` 的 `writeCache` 临时文件清理路径不一致（顺带发现，未修）

`writeCache` 的 catch 里清理的是 `tempPath + '.sig'`，而实际写入的签名临时文件是 `hmacPath + '.tmp'`。签名写入失败时会遗留一个 `.sig.tmp`。属本单元范围外的既有小缺陷，本轮未改。

### R6 · 未做链上验证

本机无 RPC、无签名密钥。P2-3 的 `getRiskProfile` 字段顺序（`lastUpdated` 为第 4 个返回值）依据 `data-sync/scripts/daily-sync.js:192` 的既有 ABI 声明与 `apps/contracts/contracts/RiskRegistry.sol:749` 的返回签名，**未在链上实跑验证**。
