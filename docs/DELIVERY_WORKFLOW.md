# FidesOrigin 开发、上线与验收

从一次变更开始，按影响范围选择测试和发布路径。每次发布最终交付一份[验收记录](#release-record)，附具体提交、运行、线上版本和业务证据。下列条件来自仓库工作流及应用代码。平台自动部署开关、域名归属和当前运行状态须在每次发布时复核。

## 1. 先界定变更

1. 记录可复现现象、影响路径、预期输出以及相同输入下的回归测试。分类为页面、网关、后台、数据、合约、索引或工具链，允许多选。
2. 在干净副本拉取主线，记录 `git rev-parse origin/main` 和 `git status --short --branch`。原工作区有未提交修改时保留原位，逐文件比对，避免把旧构建、环境文件与新源码混合提交。
3. 记录变更前的部署 ID、提交、数据时间及可回退版本。跨系统修改先部署兼容旧客户端的接口或增量结构，确认旧版本仍可工作，再切换消费者。删除旧字段和地址另开变更。
4. 区分只读检查、可回退的应用发布、会产生外部写入的操作。迁库、生产表单提交、包发布和链上交易逐项核对执行范围。生产凭据由对应的运行环境管理，报告只保留公开链接和脱敏汇总。

```mermaid
flowchart TD
  A[复现问题并锁定基线] --> B[按影响范围开发和离线检查]
  B --> C[PR 当前提交的 CI 与预览]
  C -->|失败| B
  C -->|通过| D[合并并记录主线提交]
  D --> E[官网和网关]
  D --> F[后台及数据服务]
  D --> G[索引与独立发布任务]
  D --> H[合约只读预检]
  H -->|已授权且无冲突| I[签名确认与交易回执]
  H -->|存在冲突| J[暂停相关升级并记录治理决定]
  I --> K[业务读回与索引核对]
  E --> K
  F --> K
  G --> K
  K -->|失败| L[定位边界并按层回退]
  K -->|通过| M[记录证据与下一轮指标]
```

<a id="delivery-map"></a>
## 2. 变更范围与上线入口

| 变更 | 验证与触发 | 上线完成的依据 |
|---|---|---|
| `apps/web`、`packages/ui` | [CI](../.github/workflows/ci.yml)、[视觉](../.github/workflows/visual-regression.yml)、[性能](../.github/workflows/performance.yml)；Vercel 的 `fidesorigin-website` | 生产别名指向目标提交，根域和 www 可用，四语页面、真实指标、下载与公开查询通过 |
| `apps/api`、共享库 | 网关测试和 Vercel 的 `fidesorigin-api` 预览；同时核对同库的 `repo` 项目 | 官网转发与独立 API 的状态、字段、时间和计数一致。分别查域名绑定，勿凭项目名猜测流量归属 |
| `backend` | [Python 测试](../.github/workflows/backend-test.yml)、[Dockerfile](../backend/Dockerfile)，Render 服务 `fidesorigin-backend` 跟踪 `main` 的后台目录 | 部署为 live，核对代码树、健康、就绪和业务样本。未变更后台时允许部署 SHA 不同，见第 5 节 |
| `data-sync` | [数据库兼容](../.github/workflows/sync-databases.yml)；[自然同步](../.github/workflows/daily-sanctions-sync.yml)每日 UTC 07:17 至 14:17 每小时唤醒，一日最多一次实发 | 记录实际触发时间、来源、入库、回执、公开抽样、剩余差异和读取错误 |
| `data-publisher`、本地服务 | [发布器测试](../.github/workflows/data-publisher-test.yml)、[Windows 服务约定](../deployment/windows/SERVICE_ENV.md) | 单独核实运行实例的版本、最近成功周期、失败重试和业务输出。CI 成功不能证明常驻进程已换版 |
| `apps/contracts`、`packages/config` | [合约测试](../.github/workflows/contracts-test.yml)；[全量部署](../.github/workflows/deploy-contracts.yml)只支持手动 Sepolia | 区分已有部署、全量新部署和治理升级。验收按第 7 节执行 |
| `apps/subgraph` | [索引发布](../.github/workflows/deploy-subgraph.yml)由 `main` 上子图目录、工作流自身或 `pnpm-lock.yaml` 变化触发 | Studio 版本 `v-<提交前七位>` 对应目标，索引高度覆盖交易区块，无索引错误，实体与日志一致 |
| 两个 SDK | [普通 SDK](../.github/workflows/publish-sdk.yml) 监听 `v*`，[链上 SDK](../.github/workflows/publish-onchain-sdk.yml) 监听 `onchain-v*` | 先核对包名、版本、打包内容、访问范围，再按已批准的版本发布。发布后从干净目录安装并验证导入。网站标记避免误触包发布 |
| `apps/guard-sdk`、`apps/mempool-watcher`、`packages/shared`、`forta-agents` | 核对各自入口和下游引用；工作区之外的进程单独验证 | 记录实际消费方与运行实例。没有部署记录时保留“未验证” |
| `k8s`、`monitoring`、Cloudflare | [清单检查](../.github/workflows/k8s-manifest-check.yml)、[监控说明](../monitoring/README.md)，核对 DNS、代理、证书及 Workers 路由 | 形成真实集群、服务和流量路径清单。只看到清单或存储选项时，不推断已经启用 |

## 3. 建立可复现环境

根目录使用 Node 22 和 `package.json` 固定的 pnpm 11.6.0。与 CI 一样从锁文件安装，记录 Node、pnpm、Python 和浏览器版本。下面的命令适用于独立副本，按范围选择。安装、测试和构建不加载生产环境文件。

```sh
pnpm install --ignore-scripts --frozen-lockfile --config.block-exotic-subdeps=false
pnpm exec turbo run build --filter=@fidesorigin/shared --filter=@fidesorigin/config
pnpm lint
pnpm typecheck
pnpm test
node --test scripts/lib/ops.test.cjs scripts/ops-libs.test.cjs scripts/verify-sepolia-batch.test.cjs
pnpm --dir apps/api test
pnpm --dir apps/web build
pnpm --dir apps/web verify:style
node --test apps/web/scripts/workflow-alert.test.mjs apps/web/scripts/verify-evidence.test.mjs
pnpm --dir apps/web exec playwright install chromium firefox webkit
pnpm --dir apps/web test:visual
pnpm --dir apps/contracts build
pnpm --dir apps/contracts exec hardhat test --network hardhat
pnpm --filter=subgraph codegen
pnpm --filter=subgraph build
```

视觉基线对应 Linux。先查看差异图和布局断言，确认设计变更后才更新基线。全路由脚本用固定数据隔离视觉噪声，生产核验另跑真实请求。官网构建可能刷新 `i18n/metrics.generated.ts`，提交前区分数据刷新和功能变更。性能测试区分 Lighthouse 实验室结果和真实用户 p75，缺失样本时保留缺项。

**独立运行环境**

- 后台在 `backend` 使用 Python 3.13、隔离虚拟环境和临时 PostgreSQL。按[测试作业](../.github/workflows/backend-test.yml)安装 `requirements-dev.txt` 并执行 `python -m pytest tests/ -q`。用 Linux 验证 Gunicorn 和容器启动。Alembic 迁移先在临时库验证版本路径、旧数据读写与恢复。
- 同步器在 `data-sync` 使用 Node 24、npm 和 Prisma 7。按[双库作业](../.github/workflows/sync-databases.yml)分别验证 SQLite、PostgreSQL、影子库和裁剪后的镜像。仅对临时库执行迁移。不要把后台的 Alembic 与同步器的 Prisma 迁移混用。
- 发布器在 `data-publisher` 使用独立 npm 锁文件，按 Node 20、22 矩阵运行 lint 与测试。工作区根目录执行 `node --test deployment/windows/service-env-contract.test.cjs deployment/windows/service-supervisor.test.cjs`。启动服务前核对命令、工作目录、状态文件和互斥锁，避免并行发布。
  - 分别核对常规全量、增量和 FATF 周任务。单条失败会让当轮失败，保留其余成功的计数。FATF 的 `simulated`、`skipped` 和 `published` 分列，全部跳过时记录 skipped。将每个输入地址与唯一结果对应，缺项也要调查。进程健康和每日同步通过均不能代替周任务验收。
  - FATF 在现有 gas 上限内只读预演，失败时停止该条。核对原回执、失败区块前状态、频率窗口与角色。历史状态不可用时，单列当前区块模拟结果。不要据此自动提高上限或重放已提交交易。

## 4. PR 与发布顺序

1. 提交源码、回归测试及必要的部署说明。查看 `git diff --check`、待提交清单和生成文件变化。PR 写明复现步骤、影响范围、数据迁移和回退策略。
2. 以 PR 当前 head SHA 核对实际触发的 Actions、三个 Vercel 预览和每个必需检查。路径过滤、跳过、取消、失败分别记录。缺少预期作业时核对触发条件，不能以空结果通过。追加提交后重新检查。`test` 会核对 `lint-and-typecheck` 与 `data-sync-test` 两个结果，任一未成功都应阻止合并。
3. 通过后锁定已核验的 head 合并，记录新的主线 SHA。检查主线作业和平台部署，确认别名切换后再测公网。若生产巡检早于切换，等目标上线后单独重验读取步骤。
4. 查明最后失败版本是否已由后续成功版本取代。版本相同但公网故障时，先查平台账户、流量分配和上游健康，避免重复部署遮盖根因。

## 5. 生产逐层验收

| 边界 | 通过条件 | 异常定位 |
|---|---|---|
| 域名到页面 | [首页](https://fidesorigin.com/)、四语首页和验证中心可见，资源完整，www 的最终落点正确 | 对比域名与网关直连。HTTP 402 时保留平台错误码，检查团队订阅、预算与未结发票。READY 只表示构建状态 |
| 业务统计 | [官网统计](https://fidesorigin.com/api/v1/public/stats)与[网关统计](https://api.fidesorigin.com/v1/public/stats)的总数、生成时间合理。两端同查 `onchain-profiles` | 记录首访和缓存命中耗时。跨缓存窗口先核时间，禁止把异常响应或缺字段转换成 0 |
| 后台 | [健康](https://fidesorigin-backend.onrender.com/health)为 healthy，[就绪](https://fidesorigin-backend.onrender.com/ready)为 ready，数据库样本时间与同步批次吻合 | 就绪端点实际检查 Redis。结合 Render 日志区分验证页、服务启动、网关超时与数据库故障 |
| 页面业务 | 四语验证页链接和版本相同，证据 ZIP 可以下载且摘要匹配；公开查询返回预期结果 | 最新网站标签可能没有附件。同步修改[证据版本和摘要](../apps/web/lib/verification-release.mjs)，核对发布说明和实际下载。旧版归档仅代表对应版本 |

Render 若未重新部署，先确认服务根目录及其构建输入。用 `git diff --exit-code <线上提交> <主线提交> -- backend` 比对后台文件，另行核对外部构建设置、环境变更和迁移。业务样本见[运行校验](../data-sync/scripts/verify-daily-runtime.js)。不要仅凭健康接口推断数据库正常。

冷启动验收覆盖新库和已有库。先读取 Render 的 Docker Command，存在覆盖时把实际参数纳入[启动回归](../backend/tests/test_production_command.py)。分别以非 root 用户启动镜像默认的四个 worker 和 Render 覆盖命令的两个 worker。生产阶段用 `GUNICORN_CMD_ARGS` 禁用控制套接字。核实实际启动日志中没有权限错误和建表冲突，单次健康探针通过仍可能伴随该错误。容器内用回环地址和受信任的 Host 检查健康，容器外另测 Render 正式域名的健康、就绪和业务样本。记录部署切换时间、首次响应、后续耗时和错误日志。将平台唤醒耗时和应用启动耗时分开记录。

从 `apps/web` 执行以下只读验收。以下为 POSIX shell 写法。先完成本地构建以提供路由清单。Windows 可在 PowerShell 中用进程级环境变量设置同名选项。

```sh
GLOBALPING=false MONITOR_ALERT_WEBHOOK='' node scripts/verify-production-health.mjs
UI_BASE_URL=https://fidesorigin.com UI_TEST_CONTACT=false UI_TEST_LIVE_QUERY=true node scripts/verify-release-ui.mjs
UI_BASE_URL=https://fidesorigin.com UI_A11Y=true node scripts/verify-all-routes.mjs
```

主线每次推送后，先在四个正式首页检查构建提交标记、规范链接和语言。使用浏览者实际访问的无参数路径，等待 CDN 切换再做浏览器测试。若超时，分别比对 Vercel 生产别名、源页面及 Cloudflare 的缓存时间，逐个核对页面引用的脚本是否可取。较新的主线推送会取代过时的推送巡检，手工和定时任务分组执行，告警更新串行处理。

本地健康命令不覆盖跨区域网络。检查[线上巡检](../.github/workflows/production-ui-verification.yml)的分区结果、页面截图与告警。查看 `production-health.json` 的本地与区域结果。匿名 Globalping 测量在创建时被明确拒绝且其他检查正常，报告为 `status=degraded`、`pass=false`。保留未测地区和原有告警。实际区域探测失败仍使作业失败，已有告警只能在完整测量和页面检查全部通过后关闭。联系表单测试会写入真实请求，单独授权后再开启。

发布筛查两端使用 `risk-observation` 和唯一的 `read_only=true`，要求成功响应有 `X-FidesOrigin-Read-Only: true` 与 `Cache-Control: no-store`。旧网关或旧后台缺少独立路径时停止校验。先部署只读后台，再上线网关和观测脚本。每个样本都须和同一份活动清单核对。完整性审计按两端校验至少三对纯历史零分样本，合法独立风险另行验证。指标中的未核验、零命中和已确认风险须分开。

## 6. 同步、数据库与数据发布器

1. **确定唯一执行者。** 先核对 GitHub Actions、常驻进程、Kubernetes CronJob 的实际启用情况、网络和锁域。每日同步与定时周任务共用 GitHub 仓库内的并发组。多个实例各自使用本地 Redis 时，不能据此认定跨平台互斥。
2. **演练。** 在隔离的 `data-sync` 环境用 `node scripts/daily-sync.js --dry-run` 验证抓取、合并、建树和链上差异。手工工作流的 `dry_run` 默认为布尔值 `true`。演练不接收签名或后台写库凭据，且与正式运行分开保存缓存。取消勾选会被拒绝。GitHub 手工按钮没有实发入口。外部命令另有显式 `--live` 模式，须按[唤醒器说明](../ops/daily-wake/README.md)核对来源及当日认领，缺省为演练。
3. **自然运行。** 查 `main`、首次尝试、实际运行时间和提交。自然日更允许 GitHub 的 `schedule` 或 `repository_dispatch` 的 `daily-wake` 事件，后者须核对原始 UTC 时间、`source=cloudflare-worker`、`rehearsal=false` 与平台定时调用。手工发出的 `manual` 另列。逐项核对测试、实发前依赖检查、同步、最终确认和日志上传。预检使用真实写入角色检查数据库权限和公开样本，随后还须核对实际入库结果。手工成功、重跑成功和计划时间分别列出。工作流延迟时按运行 ID 去重。检查[每日两窗和连续 30 天记录](SCREENING_WINDOW.md)，并按来源交叉核验。Redis 镜像切换只发生在认领前，主源与备用源必须采用同一个固定摘要。共享锁明确要求的环境不得回落至作业本地 Redis。日更作业总上限为 86 分钟，已含 Redis 准备的 4 分钟。周任务作业总上限为 90 分钟。Redis 准备阶段失败时尚未认领。日更实发已经认领后，同一 UTC 日禁止补签。
4. **业务核对。** 在当次归档 `logs/sync-*.json` 中核对 `dryRun`、各来源健康位、输入与去重数、下架、`backendDb`、`chainDiff` 和 `runtimeVerification`。入库计数是成功批次的输入条数。另查样本更新时间和风险分，注明抽样范围。附加来源缺缓存时标记覆盖缺口。
5. **验收条件。** 真实运行时数据库成功，chain 与 public 均有未跳过的通过记录，最终差异和读取错误均为 0。再从官网与网关读取业务数据。若只知道作业成功，写“门禁通过”，不要虚构统计数字。独立读取交易和索引见下节。
6. **故障恢复。** 先查同批是否已经提交、部分成功或等待最终确认。按交易哈希、事件和最后更新时间定位失败边界。只补缺失环节。数据库回退使用已演练的兼容版本、增量修复或备份恢复，禁止盲目重放已成功的链上批次。

[普通发布器](../data-publisher/README.md)的容器健康探针使用 IPv4 回环地址。CI 只运行断网、无签名的演练镜像并核对容器健康与就绪状态。正式消费者切换前应确认旧消费者均已退出，保留待处理和延迟消息。延期或死信移交结果未知时只对账。队列拒绝、业务执行失败与计数服务不可用分别处置。

### 每日同步与周任务交接

每日同步与 FATF 增量由 GitHub Actions 串行实发。本地周任务使用[独立演练配置](../data-publisher/docker-compose.preview.yml)，启动前设置 `COMPOSE_DISABLE_ENV_FILE=1` 并指定已核验的本地镜像。检查 `/health` 的 `mode=fatf-only`、`dryRun=true`、`readOnly=true` 和本机端口绑定。切换前核对消息积压、待确认记录、旧容器、登录自启和失败重试，避免开启第二个发布端。

1. 先核对来源时间和覆盖。静态名单只作降级证据。[Chainalysis 批次](../data-sync/CHAINALYSIS_API_GUIDE.md)须有独立可信摘要、原始时间、明确阴性及阳性，精确覆盖本轮审核后的非降级名单范围。记录筛查数、阳性数和命中数。缺失、过期和零匹配分别记录，不能推断地址安全。
2. 按地址检查周任务合并前后的制裁状态、评分、等级和来源。连续验证每日、周、再每日的结果，保留有效周标签并检查撤销路径。容器内逐条调用的费用配置仅适用于本地程序。云端批次遵守下节的周预算。
3. 若另行批准启用第二个写入者，先在 GitHub 设置 `CHAIN_WRITE_REDIS_REQUIRED=true` 和受保护的 `CHAIN_WRITE_REDIS_URL`，并按[周任务说明](../data-publisher/README.md)配置同一 Redis 实例、逻辑库和键。只在隔离环境做双向抢锁、续期、失锁与释放测试。生产任一侧无法验证共享锁时停写。每日演练不占共享锁。
4. 记录实发意图、哈希和逐笔回执。失锁或回执不明时先对账，禁止重新派发原批。周任务的单笔回执与最终确认分开报告，在两个节点的 finalized 区块覆盖原交易后再核对规范区块、事件和档案。

### FATF 周核验与自动实发

[GitHub 周任务](../.github/workflows/weekly-fatf.yml)每周一 03:17 UTC（北京时间 11:17）自动执行，首个可签名周期始于 2026-12-21，无需本机在线或逐笔确认。只有原仓库所有者的定时事件、当前 `main`、本周唯一的一次定时运行及首次尝试可签名。延迟投递仍计入同一 UTC 周。推送、PR、手动触发和重跑只做核验。GitHub 可能延迟或停用[定时任务](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule)，缺少运行记录时不能据此认定当周增量为零。

先在线核验 FATF 两类名单、日期和响应时间。2026-10-30 版遇到明确的 Cloudflare 验证页时，须同时核对[英国财政部通告](https://www.gov.uk/government/publications/money-laundering-advisory-notice-high-risk-third-countries--2/money-laundering-advisory-notice-high-risk-third-countries--2)与[安圭拉金融情报部门公告](https://www.fiu.gov.ai/notices/fatf-and-fsrbs-updates)，并与已核准的官方名单匹配。此版于 2027-02-22 00:00 UTC 停用。换版必须直接取得 FATF 两份声明的官方索引、日期和链接，并与两政府来源一致。每期到下一次全会开始即停用。从 2028-10-23 起还须在线核对[官方日历](https://www.fatf-gafi.org/en/calendars/events.html)的当期和下期全会。来源不全、名单撤销、改类或日期冲突均停止，禁止沿用过期数据。

本机 [Docker 预演](../data-publisher/docker-compose.preview.yml)与 GitHub 预演均核对 OpenSanctions 的版本、文件长度、校验和及实体总数。按地址合并全部持有人及各项国家信息。只有持有人均可解析且合并后只有一个有效辖区时，才生成国家或地区及 FATF 分类标签。多辖区和资料不全的地址保留本地风险信号，跳过写入。来源顺序或风险高低都不能证明归属。

本机逐条诊断。GitHub 仅对已有 OFAC 制裁且分数 100、等级 4 的档案生成增量批次，保留来源、已有标签、分数、等级和制裁标记。不在新标签或公开工件中附带主体名称。已有标签冲突、双节点读取不一致、更新未满一小时、标签超限或费用超限均停止。不得直接用这个流程处置撤销、降级或更换辖区。

1. 下载 `weekly-preview-*` 核对取数时间、网页摘要、输入摘要、节点高度、档案数和每批调用摘要。零增量直接结束。只读模拟可覆盖 124 条、7 批、0.01 测试 ETH。该报告没有广播权限。
2. 有增量时重新采集，核对整份导出、辖区、分类及全部档案，重建每笔调用。任一限制超出时整轮拒签，不截取前几批。实发只允许 Sepolia（11155111）的 `0x5F6Ae278e7a62E64F9F467a91B693f372b84a374` 对下方 RiskRegistry 调用 `batchUpdateRiskProfiles`。每笔 0 ETH、最多 20 条。每周最多 77 条、4 笔、合计最高 **0.003 Sepolia ETH**。估算上浮 20% 向上取整，每笔最多 1600 万 gas，最高费率 0.1 Gwei，最高优先费 0.01 Gwei。
3. 仅签名步骤接收已有仓库签名凭据。每笔先核实锁、代理实现、角色、余额、nonce 及双节点同块模拟前后档案。先记意图和签名哈希，再广播一次。每笔回执核实后才继续。丢锁、应答不明或状态变化立即停发，只按原哈希对账。禁止补发或自动重放。
4. `weekly-submission-*` 保存审批摘要和逐笔记录。`weekly-finality-*` 保存独立验收，要求两个节点确认交易终局、签名、费用、事件、规范区块和全部档案，逐笔匹配子图索引。只有 `complete=true`、`remaining=0`、已索引条数等于变更数且工作流成功才算实发通过。个别哈希验收失败时继续查其余哈希，余额和档案只核算从第一笔开始连续确认的批次。工件排除原始签名交易、凭据、姓名及完整地址清单。
5. 当周首次定时运行零增量或完整通过后，归档 `weekly-checkpoint-*`，保存已接受的名单版本、来源、运行标识与计划摘要 90 天。下周只检查历次定时运行的首次尝试，验证上次工件摘要和名单连续性。每次签名前重新核对运行唯一性和主线版本。历史不全、前次签发尚未对账、名单缺期或工件失效均停签。仅在首版有效期内且此前无未决签发记录时允许首次建立基线。修改任务名、签发、验收和归档步骤名时须同步更新 `weeklyHistory.js` 并兼容已有记录。

若首次签名前遇到临时故障，只有发布端明确记录尚未签名且独立检查未发现意图、签名和收录记录，下周才可从前一份已确认记录继续。末笔发送应答或收录查询超时时，交由只读验收从原哈希补查。全部原始交易、费用、档案和索引核对一致才可归档。失锁、部分成功、记录缺失或交易状态不明时，先用 `weekly-submission-*` 核对原哈希，禁止重跑补发、删记录或跳过未决周次。

#### 2026-12-16 的 Sepolia 单次补充

[本次执行](https://github.com/FintechGuy71/FidesOrigin/actions/runs/49825477916)使用 [FATF 公告索引](https://www.fatf-gafi.org/en/countries/black-and-grey-lists.html)的 2026-10-30 版与 OpenSanctions 的 OFAC SDN 导出 `20261216141856-ntk`。四笔均由同一地址向 [RiskRegistry](https://sepolia.etherscan.io/address/0x953f985f38f94d6159c0600d1f15D543895cE896) 调用 `batchUpdateRiskProfiles`，转账金额均为 0 ETH。一次性入口已移除，该周额度已使用。

| Nonce | Sepolia 区块及回执 | 更新档案 | Gas 用量 | 网络费（wei） |
|---|---|---|---|---|
| 3995 | [12350172](https://sepolia.etherscan.io/tx/0x83ff14eff1ca2f3d6772580aeb1e21f0af478ff1faf23d8b3d469200ab711505) | 20 | 4851380 | 54449880648680 |
| 3996 | [12350173](https://sepolia.etherscan.io/tx/0x146a14f182b720ff021b6e0c485abcb6e61dd916a763e8ef9733f823c7100af8) | 20 | 5531632 | 62518665281328 |
| 3997 | [12350174](https://sepolia.etherscan.io/tx/0xc5672f53030dbd1bc2c1349e0324777636b3b645c5a9e7ecc97b4adab1e48d29) | 20 | 5304885 | 60512828499885 |
| 3998 | [12350175](https://sepolia.etherscan.io/tx/0x0d60c56097124c151746afdca9b560a8b7e9352e0b972786176d2898a01de8e6) | 17 | 4788256 | 54653331149472 |

共消耗 20476153 gas，实际网络费 0.000232134705579365 Sepolia ETH。31 条补辖区和 FATF 分类，46 条只补辖区。原分数、等级、置信度、制裁标记及已有标签均保留。其余 50 条保持原状。按原始输入重新核验，新增批次为 0。

复查时对上表每笔原始哈希执行 `node scripts/verify-sepolia-batch.cjs <交易哈希>`，核对签名、终局区块、更新事件和索引。四笔共应匹配 77 个更新事件。按 nonce 顺序对四笔调用数据分别取 Keccak-256，拼接四个 32 字节结果后再取 Keccak-256，应得到 `0x0f96197d78ed279863a3fb99c8ad438de3d8e3e95cb8cbbf7e82d088a3ac5099`。后续日同步可能改变当前状态，复核本次档案应使用区块 12350175。

核对 50 条排除项时，按[本次录入的输入与初态摘要](https://github.com/FintechGuy71/FidesOrigin/blob/0769f3e37f6a5a734a7ffa876c738893356a6375/data-sync/scripts/fatf-77-check.js)校验原始 127 条有序记录。使用保留历史状态的 Sepolia 节点，在区块 12350171 与 12350175 分别调用每个地址的 `getProfile`。对辖区不明确的档案比较所有字段，包含时间戳和标签顺序。对其余档案核对追加标签、写入区块的时间戳及所有保留字段。

### 每日同步的自动签名范围

[Daily Sanctions Sync](../.github/workflows/daily-sanctions-sync.yml) 每日 UTC 07:17 至 14:17 每小时唤醒。[同一 UTC 日最多认领一次](DAILY_FRESHNESS.md)，认领后失败停止，重复唤醒不重签。仅本仓库 `main` 的首次正式运行使用既有 GitHub Actions 签名配置，核对原地址 `0x5F6Ae278e7a62E64F9F467a91B693f372b84a374`、Sepolia 网络 11155111、合约代码和代理实现。OFAC、HMT、OpenSanctions 均须有有效记录且通过一致性检查。

| 合约 | 放行方法 | 参数约束 |
|---|---|---|
| RiskRegistry | `batchUpdateRiskProfiles` | 每批最多 50 个不同地址，评分、等级、标记和标签须与本轮合并结果一致 |
| MerkleRiskRegistry | `updateMerkleRootFromOracle` | 只发布本轮计算的非零树根，未变化时跳过 |
| RiskRegistry | `updateRiskProfile` | 仅对链上仍受制裁、已从本轮名单移除且通过下架检查的地址逐个清零 |

[签名检查](../data-sync/src/sepoliaPermissions.js) 拒绝转账、授权、升级和任意调用。每笔金额为 0 ETH，须无待处理交易并通过模拟。最高费率 1 Gwei，批量交易 gas 上限 1600 万，根更新和单笔下架各 100 万。每轮按各笔最高费用累计，最多 0.05 Sepolia ETH。若部署或费用条件变化，先复核再修改。这些限制仅适用于此工作流，不能收回原账户在其他环境中的权限。

签名前把操作类型、参数哈希、nonce 和最高费用写入 `logs/sepolia-submissions.jsonl`。签名后先记录原交易哈希并确认持久化，再核对租约和广播。收到回应后记录已提交。日更在独立终局核验后才能原子激活新版本。参见[同步恢复步骤](../data-sync/README.md)。若只留下意图，按地址和 nonce 查明是否已广播。若已有哈希但等待超时，保留原哈希并停止后续提交。不要重跑正式同步来补验收。

从本轮归档还原 `data-sync/logs/sepolia-submissions.jsonl` 后，在 `data-sync` 目录执行 `node scripts/verify-daily-finality.js` 可单独复查。此步骤只读两个公开节点，核对签名、区块、费用、成功事件和最终确认，输出 `logs/sepolia-finality.json`。空记录代表本轮没有提交交易。缺失日志、意图未配对或两节点不一致时，先查原始记录。

## 7. Sepolia 的三条路径

### A. 核验已有部署

从仓库根目录执行。合约 ABI 由上文的合约构建生成。下列核验不需要签名凭据。

```sh
node apps/contracts/scripts/verify-onchain-readonly.js
node scripts/check-sepolia-overlap.cjs
```

第一项从[地址注册表](../packages/config/deployments.json)读取 Sepolia 的部署，在同一个 finalized 区块查代码、三组代理实现、Merkle 根、角色、Diamond facets 与选择器。只忽略注册表说明字段，实际地址损坏就停止。输出在 `apps/contracts/deployments/sepolia-readonly-latest.json`，请记录区块号与区块哈希，避免沿用上轮报告。

第二项独立核对两份已登记的 DiamondCut 提案。退出码 2 表示维持暂停，1 表示读取或解析失败，0 只说明已知组合未触发拦截。存在重叠时列出双方目标、动作和涉及的选择器，明确保留、取消或重提决定及复核依据。时间锁到期不自动解决冲突，不能用单个脚本成功替代治理批准。

2026-12-15 UTC 的[两份重叠提案](../AUDIT_2026-12-07/findings/89-diamondcut-proposal-onchain.md)已按批准顺序完成。运行 `node data-sync/scripts/verify-cut-89.js` 可由两节点复核该版本的运行字节码、存储和 80 个选择器归属。既有提案查询已切换存储位置，不能单凭空的查询结果推断其处置方式。若版本此后发生变化，结合新提案和历史区块核验。

### B. 现有数据同步交易验真

从同步归档取 `chain.results[].hash`，对每个已成功提交的哈希执行下列命令。参数只接受公开的 32 字节交易哈希。下面使用一笔已公开的历史样本，复核其他批次时替换为对应哈希。

```sh
node scripts/verify-sepolia-batch.cjs 0x0e9dac35fcaea14f0c1f26ec4eab17621b50eaaf8cc3d0effa796efb94781b00
```

本命令只覆盖当前 RiskRegistry 的 EIP-1559 批量档案更新。它重算交易哈希并从公开签名恢复发送者，核对目标、零转账、成功回执、规范区块、最终确认高度，再逐条比对输入、事件与子图。按 `txHash-logIndex` 区分档案更新和标签事件，不能把整笔交易的索引行数当成更新地址数。历史交易与新广播分开列示。若子图落后，只重查索引。当前链上状态由路径 A 和本次业务抽样补充。

### C. 新部署、升级或业务写入

| 阶段 | 要记录的证据 | 停止条件 |
|---|---|---|
| 意图 | 网络 11155111、目标合约、公开签名地址、方法、参数摘要、预期事件、授权范围与 gas 预算 | 网络、目标、角色、预算或授权不匹配 |
| 预演 | 构建与字节码大小检查、Hardhat 隔离交易、预期状态差、模拟结果、代理存储布局及选择器差异 | 模拟回退、目标代码不同、治理冲突、签名器不可用 |
| 提交 | 由受保护的签名器按获批内容签名，记录交易哈希和提交时间。遇到超时先查已提交交易 | 无法确认前一笔状态或请求内容变化 |
| 确认 | 交易进入规范区块，回执成功，目标和事件与预演一致，达到最终确认，再读合约业务状态 | 缺回执、事件缺失、读取失败、最终差异非零 |
| 对外生效 | 核对注册表、代理与实现、ABI、子图地址和 startBlock、SDK、网关、四语网站及区块浏览器 | 任一消费者仍使用旧地址或索引未追平 |

[Deploy Contracts](../.github/workflows/deploy-contracts.yml) 调用 `deploy-full.js` 创建全新合约。仅在获批后从 `main` 手动选择 `sepolia`，填写 `DEPLOY` 和链 ID `11155111`。输入不一致或重跑同一任务会在签名前失败。中断时先查原始交易、回执和已部署地址，确认影响范围后再决定是否发起新的部署。

成功后只上传本次的 `sepolia-latest.json`，保留 7 天。Etherscan 验证允许单独失败，报告里需单列源码验证结果。对已有 Diamond、代理或权限做治理变更时单独核对提案、时间锁、当前实现和角色。链上写入没有 Git 式撤销，修正需要另一次获批操作。

## 8. 故障与回退

| 症状 | 先查什么 | 恢复和复测 |
|---|---|---|
| 预览成功，线上仍旧版 | 主线 SHA、平台部署状态、域名别名、缓存与路由 | 等待当前部署终态；确需回退时恢复上一份已验证部署并同步回退源代码 |
| 官网和独立网关均失败 | 团队限制、网关、Render 日志、就绪状态 | 保留首次失败及恢复后样本。确认平台限制解除，再决定是否需要重发 |
| 首次统计慢或 502 | 冷启动时间、网关超时、重试、缓存、数据库查询 | 对照同一时段的请求与启动日志，分开报告首访和复访。应用回退前确认数据库结构兼容 |
| 数字不一致 | 响应生成时间、同步归档、样本更新时间、链上差异、子图高度 | 从第一处不一致开始排查，补齐读回后复测，不能手改前端数字 |
| SDK 或索引错误 | 发布标签、安装结果、子图版本、实体和事件 ID | SDK 切回兼容版本并发布补丁，索引切回已验证版本或重建并等追平 |
| 新部署有问题 | 是否已发生外部写入、谁仍在消费旧版本 | 管理流量与写入范围，先保护已确认数据，分别验收应用、数据和链上恢复 |

<a id="release-record"></a>
## 9. 可复制的验收记录

每行使用“通过、失败、未执行、待证据、不适用”之一，写清判定依据。若涉及公网写入或付费动作，记录批准范围和执行结果。未通过项目写明下一次检查条件，不用再次部署替代调查。

| 项目 | 结果与证据 |
|---|---|
| 目标、复现输入、影响层、原版本和回退点 | |
| PR、受测 head、合并 SHA、CI 与跳过原因 | |
| 三个预览、生产部署、域名、Render 提交或目录哈希 | |
| 迁移版本、兼容验证、备份与恢复演练 | |
| 官网、网关、后台健康和就绪、四语、附件摘要、首访与复访 | |
| 自然同步 ID、时间和时区、成功批次、来源缺口、数据库样本 | |
| 链 ID、操作类型、授权、模拟、交易哈希、区块、回执、事件与最终差异 | |
| 子图版本与高度、SDK 发布、独立服务版本 | |
| 故障、回退结果、未验证项、后续负责人和触发条件 | |

下一轮优化用相同口径比较 PR 到生产耗时、失败发布比例、恢复时间、冷启动与热缓存延迟、真实用户 p75、同步延迟及索引落后区块数。实验室单次成绩与真实流量分开，设计的主观评分另附独立复评样本。
