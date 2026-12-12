# 单元 28 —— data-sync 单元 23 的 P1 修复轮（2026-12-09）

> 本单元由主会话独立完成。范围：`findings/23-data-sync-main-sync-chain.md` 记录的 7 条 P1。
> 背景：该批审查由子代理完成，随后的修复轮子代理全部 `lost`，这 7 条一直未被处理。
> 逐条核实后：**2 条是过期条目（2026-12-08 已修），5 条本次修复**。

---

## 〇、逐条状态

| # | findings/23 条目 | 核实结果 |
|---|---|---|
| 1 | `--dry-run` can never succeed（exit 1） | **过期** —— `daily-sync.js` 已于 2026-12-08 实现 `if (dryRun) { summary.runtimeVerification = { pass: null, skipped: true, reason: 'dry-run: …' } } else { … verifyDailyRuntime(summary) }`，`pass: null` 不等于 `false`，原退出判定自然不触发 |
| 2 | `--dry-run` 污染持久状态 | **本次修复** |
| 3 | 链上写入锁在未配 Redis 时被静默跳过 | **本次修复** |
| 4 | 本地兜底数据集无新鲜度上限 | **本次修复** |
| 5 | `update-merkle-root.js` 调用不存在的 `owner()` 且用错角色 | **本次修复** |
| 6 | `switch-db.js` 写入非法 provider `postgres` | **过期** —— 该文件头部已标注 `[FIX 2026-12-08 P1]`，现改为生成独立的 `prisma/postgres/schema.prisma`（`provider = "postgresql"`）+ 独立迁移集 |
| 7 | `syncToChain.js` 四处损坏 | **本次修复** |

---

## 一、`--dry-run` 污染持久状态（findings/23 #2）

### 修复前

`buildMerkleTree(addresses)` 与 `saveDatabase(addresses)` 无条件写盘：

```js
// daily-sync.js
const rootFile = path.join(CONFIG.cacheDir, 'merkle-root-latest.txt');
fs.writeFileSync(rootFile, tree.root);
// …
saveDatabase(addresses) {
  const dbFile = path.join(CONFIG.cacheDir, 'risk-database.json');
  fs.writeFileSync(dbFile, JSON.stringify(addresses, null, 2));
}
```

### 影响

`cache/risk-database.json` 是主源故障时的**后备数据集**（`loadLocalCache()`）；
`cache/merkle-root-latest.txt` 会被 CI 当作「当前根」发布。一轮降级抓取的 dry-run 覆盖这两个文件后，
下一轮真跑会拿到未经核对的名单，且可能发布一个从未与链上核对过的根。

### 修复

两个写入函数都增加 `dryRun` 形参，dry-run 一律写旁路文件：

```js
const suffix = dryRun ? '.dryrun' : '';
const treeFile = path.join(CONFIG.cacheDir, `merkle-tree${suffix}.json`);
const rootFile = path.join(CONFIG.cacheDir, `merkle-root-latest${suffix}.txt`);
// …
const dbFile = path.join(CONFIG.cacheDir, dryRun ? 'risk-database.dryrun.json' : 'risk-database.json');
```

---

## 二、链上写入锁被静默跳过（findings/23 #3）

### 修复前

```js
const chainWriteLock = new ChainWriteLock();   // required 默认 = env.CHAIN_WRITE_LOCK_REQUIRED === 'true' → false
```

未配 `REDIS_URL` 时 `acquire()` 返回 `false`，`runExclusive` 照常执行回调 —— 与 data-publisher 的链上写入
**完全没有互斥**，nonce 竞争 + 撞合约 1 小时限流（`RiskRegistry.sol:73, 345-347`）→ 一方的地址被静默跳过
（`BatchUpdateSkipped`），且运行仍 exit 0。CI job env 两者都没设。

### 修复

```js
const chainWriteLock = new ChainWriteLock({ required: !dryRun });
```

真实写入缺锁直接失败；dry-run 不发交易，不强制。

---

## 三、本地兜底数据集无新鲜度上限（findings/23 #4）

### 修复前

`loadLocalCache()` 只检查文件存在，不检查年龄 —— 而同文件其余兜底都有上限
（OFAC 24h `:222`、HMT / OpenSanctions / ScamSniffer / delist 48h `:388, 483, 571, 951`）。
CI 跨轮次恢复该文件，可任意旧。

### 修复

```js
const LOCAL_CACHE_MAX_AGE_MS = Number(process.env.LOCAL_CACHE_MAX_AGE_MS) || 48 * 60 * 60 * 1000;
const ageMs = Date.now() - fs.statSync(cacheFile).mtimeMs;
if (ageMs > LOCAL_CACHE_MAX_AGE_MS) {
  console.warn(`   ⚠️ Local cache is stale (…) — refusing to use it as fallback`);
  return [];
}
```

拒绝过期兜底后，若主源也失败，`merged` 归零 → 既有逻辑抛
`No sanction addresses collected from any source — aborting` 并以非零码退出。
这比「用过期名单写链并发布根、运行仍 exit 0」安全。

---

## 四、`update-merkle-root.js` 不可用（findings/23 #5 + 两条 P2）

### 修复前

```js
'function updateMerkleRoot(bytes32 newRoot) external',
'function owner() view returns (address)',
…
const owner = await contract.owner();
```

`MerkleRiskRegistry` 继承的是 `AccessControl`（`MerkleRiskRegistry.sol:16`），**没有 `owner()`** → 调用直接 revert；
且 `updateMerkleRoot` 是 `onlyRole(ADMIN_ROLE)`（`:143-146`），而管道实际被授予的是 `ORACLE_ROLE`，
对应入口是 `updateMerkleRootFromOracle`（`:177-180`）。

### 修复

整文件重写：改用 `updateMerkleRootFromOracle` / `merkleRoot` / `lastOracleRootUpdate` / `ORACLE_ROLE` / `hasRole`；
用链上真实授权判定替代 `owner()`；根文件改为 `__dirname` 相对（默认 `cache/merkle-root-latest.txt`，
可用 `MERKLE_ROOT_FILE` 覆盖）并校验 bytes32 格式；RPC 默认值与 `daily-sync.js` 的 `CONFIG.rpcUrl` 一致；
**任何失败都以非零码退出**（原实现 `.catch(console.error)` 吞掉失败后仍 exit 0）。

---

## 五、`syncToChain.js` 四处损坏（findings/23 #7）

| 问题 | 修复 |
|---|---|
| `--check` 调用不存在的 `service.checkChainStatus()` → TypeError | 改用 `service.getStatus()` |
| `syncToChain(20)` 传参被静默丢弃（方法无参） | 改为无参调用 |
| 按 `result.success` / `result.synced` / `result.error` 分支，但服务只返回 `{ successCount, failedCount, retryQueueLength }`，早退路径返回 `undefined` → 成功写入后仍打印「同步失败: undefined」并 exit 1，运维据此重跑会提交重复交易 | 改为按 `failedCount` / `retryQueueLength` 判定；`undefined` 识别为「未执行」而非失败 |
| 构造函数只认 `RISK_REGISTRY_CONTRACT`，部署环境给的是 `RISK_REGISTRY_ADDRESS` | `blockchainService.js` 改为 `RISK_REGISTRY_ADDRESS \|\| RISK_REGISTRY_CONTRACT`（与 `daily-sync.js:73` 一致） |

---

## 六、验证（全部实测）

| 项 | 结果 |
|---|---|
| `node --check` × 4 个改动文件 | 全部 exit 0 |
| data-sync 18 个测试文件逐个运行 | **149 passing / 0 failing** |
| 与本次改动直接相关的 3 个文件 | 11 passing / 0 failing，`TARGETED_EXIT=0` |

### 过程中的一次自我更正

主会话最初照 `findings/23` 的建议，在 `verify-daily-runtime.js` 里让 dry-run 同时跳过 `chain` 与 `public` 两个检查。
这**破坏了既有的契约测试** `test/runtimeVerification.test.js:40`
（「daily verification converts public API failures into a failed check」，传入 `{ dryRun: true }` 并要求
`public` 检查真的执行、失败必须暴露）。逐行追溯后确认：dry-run 跳过在 `daily-sync.js` 层面早已实现
（`verifyDailyRuntime` 在 dry-run 下根本不会被调用），因此 `verify-daily-runtime.js` 本身**不需要**任何 dry-run 分支。
该改动已完整撤回，`runtimeVerification.test.js` 恢复 5/5 通过。

同理，`daily-sync.js` 里新增的 `!dryRun && result?.runtimeVerification?.pass === false` 守卫也是冗余的
（dry-run 下 `pass` 为 `null`，`null === false` 本就是 false），一并撤回以保持 diff 诚实。

---

## 七、附带发现：data-sync 全量测试无法跑完（既有，与本次改动无关）

`npm test`（`node --test`）在本机会**永久挂起**，停在约第 30 个用例后不再输出。
逐文件定位到 `test/audit2026-utils-nonce-contract.test.js`：

- 用 `--test-force-exit` 运行该文件：**6 passing / 0 failing**（`FORCE_EXIT_CODE=0`）—— 断言全部通过；
- 逐行追踪 `NonceManager._acquireLock`（`src/utils/nonceManager.js:196-228`）确认锁超时逻辑**正确**：
  持锁者挂起时，`syncFromChain` 会在 `lockTimeoutMs` 后 reject `NonceManager 锁获取超时`；
- 因此挂起原因是该文件导入链（`src/chainSyncer.js` → `utils/logger` / `alertManager` / `validators`）
  留下的**未关闭句柄**使进程无法自然退出，而非任何断言失败。
- 与本次改动无关：`chainSyncer.js` 的依赖里**没有** `blockchainService.js`，本次也未改动 `nonceManager` / `chainSyncer`。

影响：`data-sync` 的 CI 若直接跑 `node --test` 会超时；需要 `--test-force-exit` 或逐文件运行。
本单元未修改该测试文件（属测试卫生问题，且根因在导入链的句柄清理，超出本次范围）。

---

## 八、本单元未做的事

1. 未执行任何链上写操作；未部署。
2. 未修改 `findings/23` 原文（该文件是审查记录，本单元只做状态标注）。
3. 未修复第七节的测试挂起（既有测试卫生问题）。