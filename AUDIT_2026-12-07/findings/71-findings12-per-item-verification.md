# findings/71 — findings/12（data-publisher 核心链路）逐条核实

（2026-12-12，主会话串行；承接 findings/70 与 SUMMARY §8 决策 1「修复范围：全部，含 P3」）

## 71.1 背景

findings/13 收口后按 §25.2 的顺序继续核实下一个单元。findings/12 共 14 条
（5 条 P1、5 条 P2、4 条 P3），范围是 publisher / message-queue / monitor /
cluster-coordinator / scheduler / batch-scheduler / types / riskTier。

## 71.2 核实结果：14 条全部已修

**P1（5 条）**

1. 队列驱动写入静默清空链上制裁标记与标签 → 已修：`data-publisher/src/publisher.ts:473` 的 `Patch semantics`
   改为只携带显式给出的字段，`resolveEffectiveProfile` 与链上档案合并后再写。
2. 链闸门在 `CHAIN_ID` 不在硬编码 9 项表里时拒绝所有队列写入 → 已修：`data-publisher/src/chains.ts:4` 的 `The publisher used a hard-coded 9-entry map`
   换成完整链注册表，未知链号回落到向节点查询实际网络。
3. 延迟写入无论配置链都戳 `chain="sepolia"` → 已修。message-queue 不再把 `chain` 默认成硬编码字符串。
4. 本地同步互斥锁在短路路径上被释放两次 → 已修：`data-publisher/src/scheduler.ts:27` 的 `The release closure must be idempotent`
   释放闭包改为幂等。
5. 合约 1 小时频率限制未被重试循环尊重、排队更新被丢进 DLQ → 已修：`data-publisher/src/deferred.ts:8` 的 `A queued update that hits the limit`
   改为延迟重排而非硬失败。

**P2（5 条）**

6. `chain:write` 锁整批持有 → 已修（改为逐条加锁）。
7. 集群同步锁仅咨询且无栅栏 → 已修：`data-publisher/src/cluster-coordinator.ts:23` 的 `Fencing tokens per lock`
   引入栅栏令牌，写入前复核归属。
8. 监控计数器与三条告警规则中两条是死代码 → 已修（调度器持有 monitor 引用）。
9. RPC 读取无超时 → 已修：`data-publisher/src/publisher.ts:891` 的 `private async readOnChainProfile`
   全部读取走 `withTimeout`。
10. 120 秒确认超时后 ethers 轮询器仍在跑 → 已修（竞速输家被取消）。

**P3（4 条）**

11. `getJob` 永远取不到、任务历史上限是死代码 → 已修：`data-publisher/src/scheduler.ts:190` 的 `this.jobs.set(uniqueJobId, job);`
    改为按唯一 job id 存，100 条上限随之生效。
12. publisher 侧 stream 写入无长度上限 → 已修：`data-publisher/src/message-queue.ts:75` 的 `const STREAM_MAXLEN = 10000;`
    配合 `XADD_TRIM_OPTIONS`，4 处 XADD 调用点全部带裁剪。
13. 处理失败后的 DLQ 分支不可达 → 已修（收敛为单一 DLQ 判定点）。
14. 监控 HTTP 端点未鉴权 → 已修：`data-publisher/src/monitor.ts:147` 的 `private requireAuth`
    守住 `/metrics` 与 `/status`；`/live` `/health` `/ready` 按设计对探针开放；默认绑回环。

## 71.3 抽查（不依赖注释，只看实现）

- job 历史表：按唯一 job id 存 + 100 条裁剪，`getJob(id)` 可解析。
- stream 上限：`XADD_TRIM_OPTIONS` 在 4 个 XADD 调用点全部生效。
- 监控端点：`requireAuth` 中间件 + `listen(port, config.monitor.host)`，默认回环。

## 71.4 口径更新

findings/12 的 14 条已全部逐条核实为已修（与 §36 findings/52 的单元 12 收口结论一致）。
更正：先前按 §25.2 快照推算的「剩 195 条未核实」是错的——§26–§41 已把单元 06–25 逐个收口，
真正未逐条处理过的只剩合约侧 findings/01（14 条）与 findings/03（17 条）。
