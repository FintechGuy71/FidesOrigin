# 39 — findings/24 批次：14 条 P2/P3 全部核实 + N9/N10 两条新缺陷 + 分诊口径修正

- 审查单元：`findings/24-archive-k8s-monitoring-windows.md`
  （`k8s/`、`monitoring/`、`scripts/archive/`、`deployment/windows/`）
- 日期：2026-12-09（承接 §21 的「21 → 24 → 25」顺序）
- 结论：**14 条 P2/P3 全部按当前磁盘代码取证定性** —— 13 ALREADY_FIXED / 1 PARTIAL；
  本轮另发现并修复 **2 条新缺陷（N9 P0 级 / N10）**，补齐 **1 条 PARTIAL 的残余（N11）**，
  并修正了分诊脚本的标记口径（N12）

## 1. findings/24 的 14 条逐条定性

编号沿用报告自身的约定（其 Cross-module notes 引用了 P2-6 / P2-8 / P2-11 / P3-14）。

| # | 条目 | 最终状态 | 关键证据 |
|---|---|---|---|
| P2-6 | CronJob 标签与 Service/PDB 选择器冲突 | **ALREADY_FIXED** | `k8s/cronjob.yaml` pod 标签改为 `app: fidesorigin-batch-sync`；`k8s/pod-disruption-budget.yaml` 选择器带 `[P2-1 Fix]` 注释 |
| P2-7 | base ConfigMap `DRY_RUN: "false"` | **ALREADY_FIXED** | `k8s/configmap.yaml` 现为 `DRY_RUN: "true"` + `FATF_DRY_RUN: "true"`，头部写明生产 overlay 必须显式改 false |
| P2-8 | liveness 指向依赖检查的 `/health` | **ALREADY_FIXED（但引出 N10）** | `k8s/deployment.yaml` liveness 已改 `/status`；本轮发现 `/status` 受鉴权，见 §3 |
| P2-9 | 3 副本但 `CLUSTER_ENABLED: "false"` | **ALREADY_FIXED** | `CLUSTER_ENABLED: "true"` + `CLUSTER_LOCK_TTL: "7200000"` |
| P2-10 | CronJob `configMapKeyRef` 键不存在 | **ALREADY_FIXED** | `[P2-5 Fix]`：冗余 env 块改为 `envFrom` + 非可选 `secretKeyRef` |
| P2-11 | Prometheus 无 Alertmanager 目标 | **ALREADY_FIXED** | `monitoring/prometheus.yml` 已有 `alerting: alertmanagers:` 块 |
| P2-12 | 归档脚本仍可对活网执行 | **ALREADY_FIXED** | `scripts/archive/archived-deploy-guard.js` + `archived-paths.test.cjs` 的「每个归档脚本无 opt-in 即拒绝运行」用例 |
| P2-13 | 移入 `scripts/archive/` 后相对路径全错 | **ALREADY_FIXED** | 14 个脚本改用 `path.resolve(__dirname, '..', '..')`，测试断言不得再出现 `path.join(__dirname, '..')` |
| P3-14 | 无 `unhandledRejection` 处理器 | **ALREADY_FIXED** | 已注册 `process.on('unhandledRejection', …)`，`alert(...).catch(() => {})` |
| P3-15 | 磁盘满时 `log()`/`writeState()` 抛错 | **ALREADY_FIXED** | 三个写函数均 try/catch 降级到 stderr；测试「a failing log or state write does not stop the restart」 |
| P3-16 | PID 守卫默认关闭 + 仓库无服务定义 | **PARTIAL → 本轮补齐后半** | `DEFAULT_HEALTH_PID_FIELD = 'pid'` 已修；「无服务定义」本轮补 `SERVICE_ENV.md` + 漂移测试，见 §4 |
| P3-17 | `redactText` 只遮 `0x`+64hex | **ALREADY_FIXED** | `REDACTION_RULES` 覆盖 PEM 私钥块、bearer、authorization、`*_KEY=/_TOKEN=/_SECRET=/_PASSWORD=` 赋值、AWS 键前缀、`0x`+64hex、裸 64hex、URL |
| P3-18 | 四项 supervisor 修复无测试覆盖 | **ALREADY_FIXED** | `createSupervisor({ spawn, now, httpGet, fs })` 已导出并注入依赖；测试覆盖 spawn error→重启、单飞、>64 KiB、15 s 总超时、PID 守卫、日志写失败 |
| P3-19 | 归档脚本潜在缺陷（`hre` 未定义 / 零地址 router / 失败退出 0） | **ALREADY_FIXED** | `deploy-timelock.js:6` 改 `const { ethers, network: hardhatNetwork } = require("hardhat")`，`hre.` 零命中；`deploy-multichain.js:53-67` `[P3-6 Fix]` 在 router 缺失或为零地址时抛错；`scripts/` 内 `.catch(console.error)` 零命中 |

## 2. N9（P0 级新缺陷）：K8s 清单未设 `MONITOR_HOST`，监控绑在 pod 内的 loopback

**证据**

- `data-publisher/src/config.ts:313` — `host: getEnv('MONITOR_HOST', '127.0.0.1')`
- `data-publisher/src/monitor.ts:522` — `this.app.listen(config.monitor.port, config.monitor.host, …)`
- `k8s/configmap.yaml` 的 `MONITOR_` 键只有 `MONITOR_ENABLED` / `MONITOR_PORT` /
  `MONITOR_METRICS_PATH` / `MONITOR_HEALTH_PATH` —— **`MONITOR_HOST` 零命中**
- `k8s/deployment.yaml` 与 `k8s/cronjob.yaml` 的 env 块同样没有 `MONITOR_HOST`
- 对照：`data-publisher/docker-compose.yml:39` **设了** `MONITOR_HOST=0.0.0.0` ——
  只有 K8s 路径漏了

**影响**

监控服务器绑在 pod 内的 `127.0.0.1:9090`，而 kubelet 的 liveness/readiness 探针与
Prometheus 的 pod-IP 抓取都连 **pod IP:9090**。探针永远失败 → liveness 连续 3 次失败
→ kubelet 反复杀掉容器，**Pod 无限重启、永不 Ready**。`monitoring/prometheus.yml` 的
`kubernetes_sd_configs: role: pod` 抓取同样打不通。

这与「镜像摘要占位符」是**两个独立的上线阻塞点**：运维按 `k8s/README.md` 解析完摘要后
会立刻撞上这个。

**修法**：`k8s/configmap.yaml` 增加 `MONITOR_HOST: "0.0.0.0"`，并注明
`MONITOR_AUTH_TOKEN` 属 Secret、需与 `monitoring/prometheus.yml` 的抓取鉴权配套改动，
故本轮不在 ConfigMap 里放令牌。

## 3. N10：liveness 目标 `/status` 受鉴权保护 —— P2-8 的修复不完整

**证据**

`data-publisher/src/monitor.ts` 的 `requireAuth` 在 `config.monitor.authToken` 为空时
直接 `next()`，否则要求 `Authorization: Bearer <token>`，不匹配即 `401`。
`/status`（`:225`）与 `/metrics`（`:190`）都挂在 `requireAuth` 后面；
只有 `/health` 与 `/ready` 是开放的。

按出厂清单 `MONITOR_AUTH_TOKEN` 未设置，`/status` 因此是开放的，P2-8 的修复
**在出厂配置下可用**。但 `config.ts:311` 与 `monitor.ts:519-520` 的注释都明确要求
「绑宽地址时同时设置 `MONITOR_AUTH_TOKEN`」—— 运维一旦照做，kubelet（**不带凭据**）
就会拿到 401，liveness 连续 3 次失败 → **Pod 重启循环**。

**运行时取证**（`.verify/scratch/probe-monitor-live.cjs`，`PROBE_EXIT=0`）：

| 场景 | 结果 |
|---|---|
| `/live` 未配置令牌 | **200** |
| `/live` 已配置令牌 | **200** ← liveness 不受鉴权影响 |
| `/status` 已配置令牌、无 Authorization 头 | **401** ← kubelet 探针会撞上这个 |
| `/status` 已配置令牌 + 正确 Bearer | 200 |

**修法**：新增**无依赖且免鉴权**的 `/live` 端点（`monitor.ts`），`k8s/deployment.yaml`
的 `livenessProbe` 指向 `/live`。`readinessProbe` 继续用 `/ready`（依赖检查、免鉴权）。

**回归闸门**：新增 `data-publisher/tests/audit2026-monitor-live-endpoint.test.js`
（6 个断言），钉住五组不变量 —— `/live` 免鉴权、`/status` 与 metrics 路由仍受保护、
`/ready` 与 health 路由保持开放、`k8s/deployment.yaml` 的 liveness 目标是 `/live`、
`k8s/configmap.yaml` 含 `MONITOR_HOST: "0.0.0.0"`。任何人把探针改回受鉴权端点或删掉
`MONITOR_HOST` 都会让测试失败。

## 4. N11：`deployment/windows/` 无服务定义 → 补环境变量契约 + 漂移测试

findings/24 P3-16 的后半段仍成立：`deployment/windows/` 只有 `service-supervisor.cjs`
与其测试，没有任何产物设置 `SERVICE_*`，所以直接运行会以 `Missing SERVICE_NAME` 退出。

本轮**不发明服务名与路径**，而是补上可验证的契约：

- 新增 `deployment/windows/SERVICE_ENV.md` —— 逐项列出 6 个必填与 6 个可选变量、
  默认值、语义，以及一份标注「路径需按实际布局调整」的 nssm 安装模板。
- 新增 `deployment/windows/service-env-contract.test.cjs`（3 个测试）——
  从 `service-supervisor.cjs` 抽取 `required('X')` / `env.X` / `process.env.X`，
  断言**代码读的每个变量都在文档里**、**文档里没有代码不读的变量**、
  **6 个必填变量都列在 Required 段而非 Optional 段**。

实测：3 pass / 0 fail，`CONTRACT_EXIT=0`；既有 `service-supervisor.test.cjs` 回归
13 pass / 0 fail。

## 5. N12：分诊脚本的标记正则过窄（口径修正）

**我先前的假设是错的，已更正。** 我曾以为 `triage-p2p3.cjs` 统计的是报告文档里的标记，
读源码后确认它**确实读源码**（`fs.readFileSync(abs)` 后匹配 `FIX_RE`）。真正的问题是
正则只认两种日期戳格式：

    const FIX_RE = /\[FIX 2026-12-0[89]|\[AUDIT FIX 2026-12-0[89]/;

而 findings/24 的修复用的是另一套约定：`[P2-1 Fix]`、`[P3-1]`、`[K3-Audit Fix]`、
`[HA-Fix]`、`[Sec-Fix]`、`[Medium Fix #56]`、`[D1-AUDIT1-092 fix]`、`[Audit-Fix #26]`
—— **一条都不匹配**，于是 13 条已修项被判成「无标记」，整个单元看起来像没动过。

**修法**：`.verify/scratch/triage-p2p3-v2.cjs` 改为识别任何含 `fix` 词的方括号注解
外加 `[Pn]` / `[Pn-n]` 严重度标记，并同时输出 v1 与 v2 计数以便看到差值。

**重跑结果**（条数解析不变，仍为 319）：

| 口径 | 带标记 | 仍无标记 |
|---|---|---|
| v1（仅日期戳） | 148 | 171 |
| v2（含全部约定） | **247** | **72** |

**+99 条**此前被误判为「无标记」。v1 从上一轮的 141 升到 148，是因为本会话与上一会话
新增的 `[AUDIT FIX 2026-12-09]` 标记被计入。

**剩余 72 条的分布**（v2 口径，按「仍无标记」降序）：
20(12) · 13(11) · 21(9) · 22(8) · 14(7) · 25(5) · 09(4) · 10(4) · 18(3) · 23(3) ·
07(2) · 08(1) · 12(1) · 15(1) · 16(1) · 06/11/17/19/24(0)

**findings/21 显示 9 条全无标记，但其中 5 条本会话已修** —— 因为那批 `main().catch` 修复
（11 个文件）与 `argValue()` 改动**没有写入 `[AUDIT FIX …]` 注释**。这说明标记只是弱代理：
findings/24 证明「别的格式的标记会被漏掉」，findings/21 证明「真修了也可能没有标记」。
**唯一可靠的方法仍是逐单元对代码取证。**

## 6. 验证结果

| 检查 | 结果 |
|---|---|
| `data-publisher` 全量 jest（含新增契约测试） | **16 suites / 136 tests passed**，`JEST_ALL_EXIT=0` |
| 新增探针契约测试 | 6 断言通过 |
| `tsc` 重新编译 `dist` | `TSC_BUILD_EXIT=0`（`--noEmit` 基线亦为 0） |
| 运行时探针（`/live` vs `/status` 鉴权行为） | `PROBE_EXIT=0`，见 §3 表 |
| `deployment/windows/service-env-contract.test.cjs` | 3 pass / 0 fail |
| `deployment/windows/service-supervisor.test.cjs` 回归 | 13 pass / 0 fail |
| 9 份 K8s / Prometheus YAML 解析 | `YAML_BAD=0`（含新增 `MONITOR_HOST` 的 configmap） |
| 分诊 v2 | `SUM=319`，`WITH_MARKER_V2=247`，`STILL_UNMARKED_V2=72` |

## 7. 局限与未验证风险

- 本机**无 kubectl / 无集群**：清单改动只做了 YAML 解析与语义核对，**未 apply**。
- `k8s/networkpolicy.yaml` 的 `policyTypes` 含 `Ingress`，入站只放行来自 `monitoring`
  命名空间的 9090 端口。kubelet 探针源自**节点**而非该命名空间，是否被这条策略拦截
  **取决于 CNI**（Calico / Cilium 行为不同，部分 CNI 豁免 kubelet 探针流量）。
  本轮**未改动该策略**（改它会削弱既定安全姿态，且本机无法验证），记为**未验证风险**。
- `k8s/README.md` 已逐键列出 4 个 Secret 的创建命令，`sealed-secret-template.yaml.template`
  与 `role.yaml` 也都覆盖，因此「Secret 缺失」属**运维按文档创建的既定设计**，不是缺陷。

## 8. 下一步优先级（按 v2 口径的「仍无标记」排序）

`findings/20`（data-sync-services，实测 40 条 / 修复前 33 条 STILL_PRESENT；已由 findings/41 全量收口）与 `findings/13`
（data-sync-utils-backup-chainlink，23 条 / 11 条无标记）是当前最高价值目标；
`findings/22`（CI workflows，8 条）与 `findings/14`（data-sync scripts，7 条）次之。
`findings/24` 本轮已闭环，`findings/25` 剩 5 条。
