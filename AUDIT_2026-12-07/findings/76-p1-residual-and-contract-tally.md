# findings/76 — P1 残留 #7 修复与合约 P2/P3 口径重算

（2026-12-12，主会话串行；承接 findings/75）

## 76.1 背景

归档自记两处残留：§14.5 的 P1 口径为「2 STILL_PRESENT」，§18 的合约 P2/P3 口径为「51 STILL_PRESENT」。
本轮逐条核实这两处的当前状态：前者有一条是真缺陷且在范围内，本轮修掉；后者是快照，两批之后的收口没有更新累计链。

## 76.2 P1 #7 —— ensureCacheDir 吞掉真实故障（本轮修复）

§14.5 记的 2 条 P1 STILL_PRESENT 中，#4 是 apps/web 单测未进 CI（**范围外**，按用户范围约定不动），#7 是本条。

原实现是 `catch {}` 吞掉一切错误。关键事实是 `fs.mkdir` 的 `recursive: true` 对已存在目录**不会**抛 EEXIST（直接 resolve），
因此那个 catch 实际吞掉的只有真实故障——EROFS（只读文件系统）、EACCES、ENOTDIR、ENOSPC。
后果是运行时缓存（上游制裁源故障时的静态快照后备）静默失效，运营方拿不到任何信号。

修法（只容忍 EEXIST，其余记含错误码的告警后上抛）：

- `data-sync/sanctions-sync.js:1199` 的 `async ensureCacheDir() {`
- `data-sync/sanctions-sync.js:1203` 的 `if (e && e.code === 'EEXIST') return;`
- 告警文本含缓存目录路径与错误码，见 `data-sync/sanctions-sync.js:1205` 的 `缓存目录不可用`

两处写入调用点移入各自既有的 try，使目录不可用时走既有的清理与上抛路径，而不是在 try 之外形成新的未处理异常路径：

- `data-sync/sanctions-sync.js:1298` 的 `await this.ensureCacheDir();`
- `data-sync/sanctions-sync.js:1444` 的 `await this.ensureCacheDir();`

调度器 `init()` 的调用点保持在外——启动阶段目录不可用应当显式失败，而不是静默降级。

## 76.3 新增回归测试

`data-sync/test/audit2026-ensure-cache-dir.test.js`，4 条用例全通过：

- 已存在目录不抛错
- 缺失的嵌套目录会被创建
- 真实故障必须上抛，见 `data-sync/test/audit2026-ensure-cache-dir.test.js:34` 的 `test('真实故障必须上抛而不是静默吞掉', async () => {`
- 失败时输出含错误码的告警，见 `data-sync/test/audit2026-ensure-cache-dir.test.js:50` 的 `test('失败时输出含错误码的告警，而不是静默', async () => {`

## 76.4 验证

| 项目 | 结果 |
|---|---|
| `node --check data-sync/sanctions-sync.js` | 退出码 0 |
| 新增回归测试 | 4 通过 / 0 失败 |
| data-sync 全量逐文件 | 21 个文件 / **165 通过 / 0 失败 / 2 跳过**，全部退出码 0 |
| 其中新增文件贡献 | 4 条 |

## 76.5 合约 P2/P3 的「51 STILL_PRESENT」是 §18 快照

归档里最后一次计数停在 §18——`AUDIT_2026-12-07/SUMMARY.md:748` 的 `18 FIXED / 4 PARTIAL / 1 PARTIALLY_INVALID / 1 ACCEPTED_RESIDUAL / 1 RESOLVED / 51 STILL_PRESENT`。
此后有两批收口，但都没有更新这条累计链：

1. 批次 D（findings/04）——`AUDIT_2026-12-07/findings/36-contract-deploy-ops-batch-d.md:346` 的 `findings/04 的 12 条 P2/P3 现为：10 FIXED / 2 ALREADY_FIXED / 0 STILL_PRESENT / 0 PARTIAL`
2. 本会话 findings/73（findings/03 剩余 7 条全部收口）

按这两份批次记录推导（**这是推导，不是像 319 那样的独立复算**）：

| 口径 | FIXED | PARTIAL | PARTIALLY_INVALID | ACCEPTED_RESIDUAL | RESOLVED | STILL_PRESENT |
|---|---|---|---|---|---|---|
| §18 快照 | 18 | 4 | 1 | 1 | 1 | 51 |
| 批次 D 后 | 28 | 4 | 1 | 1 | 1 | 41 |
| findings/73 后 | 35 | 3 | 1 | 1 | 1 | 35 |

合计校验——35 加 3 加 1 加 1 加 1 加 35 等于 76，与合约 P2/P3 总数一致。

## 76.6 结论

- P1 的 2 条 STILL_PRESENT 现为 1 条（#4，范围外）+ 0 条在范围内的真缺陷——#7 已修并有回归测试。
- 合约 P2/P3 的 51 是快照；当前推导值为 35 条 STILL_PRESENT。
- 剩余的 35 条主要来自 findings/02 §16 明确列为「均需产品或架构决策」的 6 条（死信队列 vs 队头阻塞、桥 quorum 分桶键、时钟同类比较、存储迁移 vs ABI 破坏、簿记剪枝、role-admin 层级实现 vs 移除），以及 findings/05 与其余合约单元中同类需要拍板的条目。

## 76.7 本轮交付物

- `data-sync/sanctions-sync.js`（ensureCacheDir 只容忍 EEXIST + 两处调用点移入既有 try）
- `data-sync/test/audit2026-ensure-cache-dir.test.js`（4 条回归用例）
- `.verify/scratch/ds-suite.cjs`（逐文件统计 runner）
- 本文件（P1 残留修复与合约 P2/P3 口径重算）
