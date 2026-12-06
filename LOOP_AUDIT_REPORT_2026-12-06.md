# FidesOrigin Loop 三轮完整审计报告

- 日期：2026-12-06（Asia/Shanghai）
- 分支：`fix/contact-receipt-import-20261206`
- 基线提交：`2911c6d7`
- 范围：后端 Redis Streams/锁/WebSocket/lifespan，data-publisher 队列/锁/调度/监控，data-sync 共享锁/Chainlink/审计缓冲，SDK 重连/心跳/订阅/轮询，Web 分页与管理台刷新，Windows 守护与 keeper 循环。
- 不包含：第三方包源码、生成代码和构建产物内部的循环；未对生产或测试链发送真实交易。

## 1. 结论摘要

| 项目 | 结果 |
|---|---|
| 分级发现 | 41 项：P1 27 项、P2 12 项、P3 2 项；P0 0 项 |
| 修复状态 | 41/41 已修复并验证 |
| 已知 loop 上线阻断项 | 0 |
| 最终自动化验证 | 359 项测试通过；另含类型检查、构建、静态检查和依赖扫描 |
| 生产依赖已知漏洞 | backend、publisher、data-sync 均为 0 |
| Loop 范围上线结论 | **GO（代码与本地验证层面）** |
| 全仓发布结论 | **GO（代码与本地验证层面）**：两个既有门禁已修复，待远端 CI 与生产验证确认 |

> “GO”表示未发现影响本次 loop 变更上线的问题，不代表对生产环境、外部 RPC、真实 Redis 集群或链上交易作绝对保证。上线前仍需按发布流程完成 CI 和预发 smoke test。

## 2. 审计方法与轮次

### 第一轮：功能正确性与边界条件

检查消息状态机、ACK/DLQ、重试终止、消费者身份、锁 TTL/所有权、调度互斥、SDK 与服务端协议、分页推进。使用 fakeredis、可控 WebSocket、Redis 接口替身和异常输入复现。

### 第二轮：异常处理与资源安全

检查启动失败、认证异常、慢/断开连接、停机、在途任务、Redis 连接失败、watchdog 重叠、超时清理、日志缓冲和守护进程恢复。重点验证所有早退路径均能释放配额和资源。

### 第三轮：性能、并发与安全

检查串行广播、重复/重叠定时任务、长链上确认的健康判定、重连风暴、非法时间配置、依赖漏洞和 Node 运行时兼容性。增加并发广播、50 路锁竞争、50 条真实后台循环消费及重连上限测试。

### 持续复测

全量回归后又覆盖“业务完成但尚未 ACK 时停止”的竞态，以及 SDK `subscribe/unsubscribe` 在服务端静默无效的问题；修复后重新执行相关测试和全量后端套件。

## 3. 完整发现与修复清单

等级定义：P0=直接重大资产/安全损失；P1=上线阻断或高可用/数据正确性风险；P2=重要边界、性能或可维护性问题；P3=低风险健壮性改进。

### 第一轮：19 项

| ID | 级别 | 根因与影响 | 修复与验证 |
|---|---|---|---|
| R1-01 | P1 | 后端 XAUTOCLAIM 后仅增加内存中的 `retry_count`，下次重投又从原消息读回 0，DLQ 阈值不可达。 | 用带 24h TTL 的 Redis key 原子持久化次数；验证首次+两次重试后进入 DLQ、ACK 清理计数。 |
| R1-02 | P1 | 后端所有进程共用 `consumer-1`，多实例 PEL 所有权混淆。 | 消费者名加入 hostname、PID、随机 UUID；验证同进程两个实例名称不同。 |
| R1-03 | P1 | `start_subscriber` 在建组前设置运行状态，建组失败后无法重试；初始 Redis 获取在循环异常保护外。 | 生命周期锁串行化启动；建组成功后再置位；整个循环纳入异常恢复。验证故障后状态可重试。 |
| R1-04 | P2 | 新消息与 reclaim 消息的 ACK/无处理器/解析失败语义不一致；单个毒消息可中断整批 reclaim。 | 统一 `_process_stream_message`；毒消息单独 poison-ACK；无处理器一致 ACK；验证多处理器失败与 reclaim 路径。 |
| R1-05 | P2 | `is_message_pending` 只检查组内是否存在任意 pending，不能判断指定消息。 | 用 stream ID 的精确 XPENDING_RANGE；由 DLQ/ACK 用例验证。 |
| R1-06 | P1 | publisher 在每个 handler 成功后立即 ACK，后续 handler 失败时消息已从 PEL 删除，形成处理丢失。 | 所有 handler 完成后仅 ACK 一次；验证首个成功、第二个失败时不 ACK。 |
| R1-07 | P1 | publisher 将自身完成通知再次作为写入命令消费，造成重复链上写入和 gas 消耗。 | 对 `source=publisher` 的完成通知直接成功返回；验证不发生第二次写链。 |
| R1-08 | P1 | publisher 重试计数同样只存内存，自动重投无法可靠耗尽。 | 与后端相同的 Redis 持久计数；验证处理三次后 DLQ，且清理重试元数据。 |
| R1-09 | P1 | 后端固定 10 秒 watchdog 对 TTL<=10 秒的锁可能到期后才首次续租。 | 间隔调整为 `min(10s, ttl/3)`，最低 100ms；验证 TTL=1s 时 1.2s 后仍持有。 |
| R1-10 | P1 | 错误 token 调用释放也会停止真实持有者的 watchdog。 | watchdog 记录 token，停止前校验；验证错误 token 不影响续租，正确 token 可释放。 |
| R1-11 | P2 | 锁等待使用墙钟且最后一次 sleep 可能越过 deadline；TTL/timeout 缺少非有限值校验。 | 使用单调时钟、按剩余时间 sleep；非法 TTL/NaN 快速失败。 |
| R1-12 | P1 | 集群锁用实例名前缀判断所有权，GET/PEXPIRE/DEL 非原子，旧实例可续租或删除新实例锁。 | 随机 token + Lua 精确校验续租/释放；陈旧锁恢复同时校验旧 token 与心跳。 |
| R1-13 | P1 | 调度器集群锁异常发生在 `try/finally` 外，本地 mutex 永不释放；正常路径先释放本地锁再释放集群锁。 | 异常转成失败任务并释放；正常路径先集群后本地；验证第二次任务不被卡死。 |
| R1-14 | P1 | 当前实例不在活跃分区列表、且只有其他实例时仍返回全量地址，造成多实例重复写入。 | 先校验当前实例成员资格，缺失时 fail-closed 返回空分区。 |
| R1-15 | P2 | data-sync 内存锁等待超时后递归重试，等待队列和递归链可无限增长。 | 与 Redis 实现统一为非阻塞原子获取；Node 测试验证立即失败、过期、续租和错误 token。 |
| R1-16 | P1 | SDK 发送嵌套 `data.apiKey`，服务端要求顶层 `api_key`，认证必然失败。 | 发送精确协议帧；可控 WebSocket 验证 JSON 内容。 |
| R1-17 | P1 | SDK 从 `message.data.type` 分发，服务端事件类型在外层，业务回调不触发。 | 按外层类型分发并兼容旧嵌套格式；验证回调和异常隔离。 |
| R1-18 | P2 | 指标分页未拒绝空/非字符串游标及非连续重复游标，可能重复计数或失去推进保证。 | 非空字符串校验 + 全游标集合去重；3 项 Web 测试通过。 |
| R1-19 | P1 | OpenSanctions 上游若忽略 offset 或返回重复满页，会无限请求并累积内存。 | 1000 页硬上限、重复页签名检测、payload 数组校验；新增两项终止测试。 |

### 第二轮：11 项

| ID | 级别 | 根因与影响 | 修复与验证 |
|---|---|---|---|
| R2-01 | P1 | FastAPI lifespan 的 `yield` 不在 `try/finally` 中，请求异常或部分启动失败会跳过资源回收。 | 启动失败与运行期异常统一清理；测试两种异常路径均调用 shutdown。 |
| R2-02 | P1 | DI 关闭不调用 WebSocket `close_all`，连接与索引依赖进程退出被动回收。 | DI shutdown 主动关闭全部连接；慢 close 有 5 秒上限并清理索引。 |
| R2-03 | P1 | WebSocket accept、认证存储异常、非对象 JSON 等路径会泄漏 pending-auth 配额；初始地址数无上限。 | 单一 finally 释放配额；认证存储故障返回 1011；初始/更新均限制 100 地址；限制认证与普通消息大小。 |
| R2-04 | P1 | WebSocket 发送/关闭无超时；入站活动不刷新；重复 client ID 可残留旧地址索引。 | 发送 10 秒、关闭 5 秒上限；入站/出站均刷新活动；重建前清除旧索引。慢连接测试通过。 |
| R2-05 | P2 | publisher 监控禁用仍创建后台 timer，重复 start 可叠加，慢任务可重叠，stop 不等待在途任务。 | start 时启动、启动幂等、同名任务单flight、stop 等待任务并有受控服务器关闭。 |
| R2-06 | P2 | deferredCount 轮询无句柄、可重叠、关闭后仍运行；数值和查询时间缺少边界。 | 可停止的串行轮询、15 秒查询超时、数值校验、close 等待在途读取。 |
| R2-07 | P1 | data-sync 共享链写锁复用 token，连接/超时清理不足，watchdog 可重叠且忽略 ownership 丢失。 | 每次获取新 UUID、非重入保护、失败/超时关闭客户端、串行续租、锁丢失显式报错。 |
| R2-08 | P2 | Chainlink cron 可重复启动和重叠 tick；履约轮询最后一次 sleep 可超过 deadline。 | 启动去重、tick 防重叠、停止接口、单调时钟和剩余时间 sleep。 |
| R2-09 | P1 | Windows 守护的 spawn error 不触发重启；健康检查可重叠、响应体无限、仅支持 HTTP 且缺少总时长上限。 | error/exit 去重后重启；检查单flight；64KiB 上限、15 秒总超时、HTTP/HTTPS 支持。既有 6 项测试与语法检查通过。 |
| R2-10 | P2 | 审计日志 DB 失败时同时回灌内存并写文件，造成增长和重复；停机不等待在途 flush。 | 单flight flush、兜底落盘后出队、2 倍批量硬上限、停机等待；用临时文件和 DB 替身验证。 |
| R2-11 | P3 | Blockscout 使用 `get_event_loop`，运行上下文不明确。 | 改为 `get_running_loop` 单调时钟；后端全量测试覆盖。 |

### 第三轮：9 项

| ID | 级别 | 根因与影响 | 修复与验证 |
|---|---|---|---|
| R3-01 | P2 | WebSocket 广播逐客户端串行等待，100 个超时客户端理论上可拖延约 1000 秒。 | 并发发送，保留每客户端 10 秒上限；屏障测试证明两个客户端同时进入发送。 |
| R3-02 | P1 | publisher 在 10 秒无完成批次时即不健康，会把正常的长链上确认误判为卡死。 | 在途批次卡死预算调整为 180 秒，空闲轮询仍为 10 秒；验证 20 秒正常、181 秒异常。 |
| R3-03 | P1 | SDK 在 socket open 时清零重连计数，认证反复失败会形成无限重连；非法 timer 配置可形成热循环。 | 仅收到 `connected` 后清零；重连去重；校验 URL、间隔与次数；验证认证不完成时到达上限即停止。 |
| R3-04 | P2 | SDK/React 与管理台固定 setInterval 可叠加慢请求，并在卸载后更新状态。 | 改为上一轮完成后安排下一轮；增加 active 清理与状态写入门禁。Web/SDK 类型检查通过。 |
| R3-05 | P1 | ethers 固定的 `ws@8.21.0` 存在 GHSA-37g9-w4hg-h9qr 高危内存耗尽 DoS。 | 两个独立 npm 包 override 到 8.23.0；publisher/data-sync 生产扫描均 0 漏洞。 |
| R3-06 | P1 | data-sync 使用但未声明 `node-cron`；其 4.6.0 要求 Node 20，包却声明 Node 18。 | 补齐依赖与锁文件；publisher/data-sync 引擎均调整至 Node>=20，与 Node 20/22 镜像一致。 |
| R3-07 | P3 | keeper 定时扫描/保存异常可逃逸；模拟交易在单地址列表时可能陷入选择循环。 | 定时任务显式 catch；仅当候选地址数大于 1 时循环重选。语法检查通过。 |
| R3-08 | P1 | DI 导入的风险同步工厂被同名 FastAPI 依赖函数覆盖，实际调用会发生参数冲突。 | 工厂以 `create_risk_sync_service` 别名导入；新增容器实例化回归。 |
| R3-09 | P1 | SDK 的 subscribe/unsubscribe 帧在服务端无处理分支，调用静默无效；局部更新会重置未提供的状态。 | 增加事件白名单、订阅/退订处理、事件广播过滤和状态保留；SDK/服务端协议测试通过。 |

### 持续复测新增：2 项

| ID | 级别 | 根因与影响 | 修复与验证 |
|---|---|---|---|
| R4-01 | P1 | 实际循环中 handler 完成业务后、ACK 前停止任务，会留下 pending 并在重启后重复执行。 | 停止时优先等待当前消息完成并 ACK，超时后才取消；停止后不再处理下一条。50 条真实后台循环消费后 PEL=0。 |
| R4-02 | P2 | 原测试主要验证发布/单例，不覆盖真实循环、多实例、慢连接、并发锁和失败重投。 | 新增确定性测试文件与压力用例；50 路锁竞争仅 1 个成功者，50 条消息无 pending 残留。 |

## 4. 最终验证结果

| 模块 | 最终验证 | 结果 |
|---|---|---|
| backend | 隔离 PostgreSQL 上运行完整 `pytest -q` | **147 passed**；仅 anyio 的 pytest 10 弃用预警 |
| backend loop 文件 | Ruff 检查本次 loop 文件与新增测试 | **All checks passed** |
| backend 依赖 | `pip-audit -r requirements.txt`（UTF-8） | **No known vulnerabilities found** |
| data-publisher | `tsc` + Jest 全套 | **77 passed / 7 suites** |
| data-publisher 生产依赖 | `npm audit --omit=dev` | **0 vulnerabilities** |
| data-sync | Node 原生完整测试 | **110 passed** |
| data-sync 依赖 | `npm audit` | **0 vulnerabilities** |
| SDK | Vitest、TypeScript、tsup | **16 passed**；类型与构建通过 |
| Web | 指标分页 Vitest、Web `tsc`、本次文件 ESLint | **3 passed**；类型与静态检查通过 |
| Windows 守护/keeper | Node 测试与语法检查 | **6 passed**；语法通过 |
| 差异完整性 | CRLF 感知的 `git diff --check` | 通过；未修改既有前端未跟踪产物 |

合计：**359 项测试通过**。

### 验证边界

- Redis Streams 使用 fakeredis 和接口替身做确定性测试；未执行真实 Redis 集群故障转移。
- 未访问生产服务、未执行真实链上交易、未做外部 RPC 压测。
- 性能结论来自并发模型、超时上界和确定性压力用例，不代替生产负载测试。
- 后端隔离测试库仅监听 `127.0.0.1:55432`，用于本次验证。

## 5. 依赖与非生产残留

publisher 完整 `npm audit`（含开发依赖）仍报告 **18 个中危**传递项，均位于 Jest/glob 测试工具链；`npm audit --omit=dev` 为 0，生产镜像通过 `npm ci --omit=dev` 安装。它们不进入生产运行依赖，但应在有兼容修复版本时继续升级，不能通过降级 Jest 或 ethers 的方式盲目消除数字。

## 6. 全仓门禁补充修复

1. **subgraph typecheck**：不再使用与 AssemblyScript 不兼容的普通 `tsc`，改为自包含的 `graph codegen && graph build`。干净 checkout 无 `generated/` 时全部 6 个 WASM 数据源仍编译成功，全仓 `npm run typecheck` 通过；CI 已改为对全部 workspace 执行 typecheck。
2. **publisher lint**：新增本地 ESLint 9 flat config，清理全部 24 个未使用导入/变量问题，`npm run lint` 通过；独立 publisher workflow 已加入 lint 步骤。
3. **全仓验证**：monorepo 官方 `pnpm test` 共 9 个任务通过，其中合约测试 450 项通过；Web 及其依赖生产构建成功。
4. 直接从 monorepo 根无筛选运行 Vitest 会收集嵌套依赖和 Playwright 用例，因此 loop 专项验证采用各包自己的测试入口；发布门禁采用仓库官方 Turbo 测试任务。

## 7. 上线就绪结论

### Loop 变更：GO

- 41 项发现全部完成根因修复。
- 消息重试/DLQ、锁所有权/续租、WebSocket 生命周期、调度停止、重连与分页终止均有回归验证。
- 未发现剩余 P0/P1/P2/P3 loop 上线阻断项。
- 生产依赖已知漏洞为 0。

### 全仓发布：GO（待远端 CI 与生产验证）

两个既有门禁均已完成修复并通过本地验证。后续按 `main` 分支 PR 流程发布，并以远端 CI、Vercel 生产部署及线上健康检查作为最终确认。

## 8. 主要修复文件

- `backend/app/core/message_queue.py`、`lock_manager.py`、`di.py`
- `backend/app/controllers/monitor.py`、`services/websocket_manager.py`、`main.py`、`schemas.py`
- `data-publisher/src/message-queue.ts`、`publisher.ts`、`cluster-coordinator.ts`、`scheduler.ts`、`monitor.ts`、`collector.ts` 及各调度器
- `data-sync/src/services/chainWriteLock.js`、`utils/lock.js`、`index.js`、`chainlink-automation.js`
- `packages/sdk/src/websocket.ts`、`react/useRiskCheck.ts`
- `apps/web/lib/live-metrics.ts`、`app/admin/dashboard/page.tsx` 及对应测试
- `deployment/windows/service-supervisor.cjs`、`scripts/quarantine-keeper.js`
- 两个 npm 包的 `package.json`/`package-lock.json`
- `apps/subgraph/package.json`、`data-publisher/eslint.config.mjs` 及对应 CI workflows

本报告随修复代码一并提交；远端 CI 与生产验证结果见最终发布记录。
