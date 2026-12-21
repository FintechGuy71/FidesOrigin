# FidesOrigin 风险数据同步系统

## 概述

整合制裁名单数据接入 + Chainlink Functions 自动化的完整解决方案。

## 模块组成

```
data-sync/
├── sanctions-sync.js           # 制裁名单数据抓取与标准化
├── chainlink-automation.js     # Chainlink Functions 自动化
├── scripts/daily-sync.js       # 每日同步主管道（GitHub Actions 日更，见下方）
└── chainlink/

> 注：旧主控 risk-sync-master.js 已删除（引用了不存在的方法，属废弃编排器）；
> 现役管道为 scripts/daily-sync.js + .github/workflows/daily-sanctions-sync.yml。
    └── risk-functions-source.js # Chainlink Functions 源代码
```

## 功能特性

### 1. 制裁名单数据接入

支持数据源：
- **OFAC (美国财政部)** - SDN List + 加密货币地址清单
- **UN (联合国)** - Consolidated Sanctions List
- **HMT (英国财政部)** - UK Sanctions List
- **EU (欧盟)** - Financial Sanctions

数据标准化输出：
```javascript
{
  uid: "OFAC-12345",
  source: "OFAC",
  entityName: "...",
  entityType: "INDIVIDUAL|ENTITY",
  cryptoAddresses: {
    ethereum: ["0x..."],
    bitcoin: ["..."],
    tron: ["..."]
  },
  riskLevel: "CRITICAL",
  listType: "SDN"
}
```

### 2. Chainlink Functions 自动化

支持请求类型：
- **制裁名单同步** - 验证链上制裁名单完整性
- **风险评分** - 基于链上行为的动态评分
- **批量更新** - 高效的多地址更新

## 快速开始

### 1. 安装依赖

```bash
cd data-sync
npm install
```

### 2. 配置环境变量

```bash
cp .env.example .env
# 编辑 .env 填入你的配置
```

`.env` 示例：
```bash
# 区块链连接
SEPOLIA_RPC_URL=https://rpc.sepolia.org
PRIVATE_KEY=0x...

# 合约地址
RISK_ORACLE_ADDRESS=0x...

# Chainlink
CHAINLINK_SUBSCRIPTION_ID=123
CHAINLINK_DON_ID=fun-ethereum-sepolia-1

# API Keys (可选)
ETHERSCAN_API_KEY=...
CHAINALYSIS_API_KEY=...
```

### 3. 测试数据抓取

```bash
# 仅获取制裁名单数据（不发送到链上）
node sanctions-sync.js
```

### 4. 预演与正式发布

```bash
node scripts/daily-sync.js --dry-run
```

正式日更入口是主分支的 [Daily Sanctions Sync](../.github/workflows/daily-sanctions-sync.yml)。手动触发只允许预演。预演不签名、不连写锁、不写后端库，允许使用缓存。三源在线且可读取链上名单时，预演与正式发布采用相同的待复核筛选规则。降级预演的 `review_candidates` 为 `null`，不能据此推断待复核地址为零。

日更脚本和本地调度器不自动读取上面的 `.env`。本地运行必须加 `--dry-run`。如需比对链上名单，请在启动环境中显式设置只读 `RPC_URL` 和 `RISK_REGISTRY_ADDRESS`。本地调度器的 `DAILY_SYNC_*` 选项也只从启动环境读取。它固定使用公开 Sepolia 节点，并仅向预演子进程传入所需参数。预演脚本不发送告警。父调度器仍可按已有配置报告自身故障。

正式发布只接受[主分支八次计划唤醒](../docs/DAILY_FRESHNESS.md)中第一个通过认领的任务。迁移 009 至 011、首轮执行号、数据库当日认领状态、签名前后日志和独立终局核对均须满足。正式运行在签名及广播前重新核对认领。恢复只能核对原哈希，禁止重新签署。

### 4b. 管道行为说明（来源注册表 / 校验 / 增量写入）

管道按 `src/provenance.js` 的 **SOURCE_REGISTRY** 抓取。正式发布还会检查 `src/dailyRelease.js` 的来源清单、交易权限和终局证据。增加可写链的来源需要同步审核这些约束。

| 阶段 | 行为 |
|---|---|
| 采集 | 独立抓取各源。正式日更要求三份制裁资料均为本轮在线取得。文件结构、摘要或发布信息校验失败时停止，静态名单只可提供降级覆盖 |
| 校验 | 逐条检查地址、分数、来源标识、`fetchedAt` 时间戳、风险等级和标签。**不合格条目不入库**。正式运行将拒绝计数和最多 10 条样本写入 `cache/provenance/rejected-<源>.json`。排查时核对文件时间和当次日志 |
| 一致性比对 | 正式日更要求 OFAC、英国名单和 OpenSanctions 在线且校验通过。低于 `expectMin` 或比缓存基线、数据库活动版本骤降 ≥50% 时停止。全新且仅见于聚合源的地址进入待复核集合。已在链上的限制保留，直至取得足够的撤销依据 |
| 分级 | 链上 tier `30/50/80/95`（`src/riskGrading.js` RISK_TIERS，进 Merkle leaf、被 PolicyEngine 阻断逻辑消费）。展示 level 已于 2026-10-02 **对齐链上**（50/80/95，无 UNKNOWN 共 4 档，链上 UNKNOWN+LOW 并入展示 LOW），单一事实源在 `packages/shared` RISK_THRESHOLDS，后端两引擎与前端均已对齐。对齐后同一 score 两端同档。⚠️ 改展示阈值需同步 `packages/shared` + `backend/app/services/risk_engine*.py` + `apps/web` 硬编码 + 本文件 `SHARED_RISK_THRESHOLDS` 四处 |
| 写链 | 按链上差异预估整轮费用并固定调用摘要和 nonce。无变化时零交易。每笔先记意图，再持久化签名哈希，然后广播。提交结果不明时停止，只查原哈希 |
| 写库 | 双节点确认终局后，独立的无签名密钥步骤写入制裁及下架记录。历史社区名单只保存在版本清单中，不生成评分行。所有批次、版本切换、回执及 outbox 在同一事务中提交，实际返回记录不匹配即回滚 |

正式清单以递归排序键的 UTF-8 JSON 的 SHA-256 为版本号。清单保存源文件摘要、观察时间、记录引用、成员增减、待复核地址、冷却期内待撤销地址和原交易计划。来源未声明生效时间时该值为空。证据从最早观察时间起有效 26 小时。Merkle 根只覆盖地址、分数和等级，不能单独证明来源、标签或未命中。

#### 如何核验本轮文件

预演的 `daily-preview.json` 和日更统计中的 `sourceIntegrity[源]` 对应正式清单的 `sources[源].integrity`。核对 `sourceHealth`、`provenance[源].consistencyOk` 和文件证据。旧版本或静态快照可能没有文件证据。原文 SHA-256 用于重算和追溯，`observed_at` 是本轮下载完成时间。两者都不能证明发布方签名。公开摘要排除查询参数、ETag 原值、地址和原文。

| 源 | 默认 HTTPS 入口的核验方式 | 时效与回退 |
|---|---|---|
| [OFAC](https://ofac.treasury.gov/specially-designated-nationals-list-sdn-list/hash-values-for-ofac-sanctions-list-files) | 必须匹配官方 XML 的 SHA-256 Digest。ZIP 解压后核对同一摘要。仅允许发布服务跳到指定 GovCloud 桶的对应文件 | 解析 XML 中的 `DateOfIssue`，记录为 `issued_on`。比对发布服务的修改时间，避免把对象复制时间当作新版 |
| [英国 UKSL](https://www.gov.uk/government/publications/the-uk-sanctions-list) | 核对文件长度、[表头](https://www.gov.uk/guidance/format-guide-for-the-uk-sanctions-list)、列数和报告日期。HEAD 和 GET 均有 ETag 或修改时间时须一致。ETag 只用于检测传输期间的变化 | `reported_on` 按英国日历判断。和 OFAC 一样允许多日无更新，拒绝未来日期和已知版本回退 |
| [OpenSanctions](https://www.opensanctions.org/docs/bulk/updates/) | 只读取 sanctions 索引指定版本的 `targets.simple.csv`，核对导出状态、文件大小和索引中的 SHA-1。记录索引和 CSV 各自的 SHA-256。SHA-1 仅用于比对发布记录 | 导出和版本时间均须在最近 48 小时内。拒绝已知版本回退、同版本改换文件或日期。继续遵守发布方的授权范围 |

上游未提供摘要时，`upstream_algorithm` 与 `upstream_checksum` 为空。只有 HTTP SHA-256 核验成功时 `http_sha256_verified` 才为真。显式镜像标记为 `mirror`，已有官方版本后禁止降级到镜像。本地基线可用于预演，正式发布还会比对数据库活动版本。没有既往版本的首次下载只能核验当前发布信息。

Chainalysis 是可选的独立交叉核验。仅在授权范围内交付[完整筛查批次和独立摘要](CHAINALYSIS_API_GUIDE.md)。仅已认领的正式任务可接收批次。校验原始字节、48 小时时限和本轮实际成员，任何漏项或多项均保留覆盖缺口。结果不改变名单、标签或评分。未接入与明确全阴性须分别检查。

**Scam Sniffer 历史档案**

[上游说明](https://github.com/scamsniffer/scam-database#phishing-domain-list)明确日更的是域名。[地址文件](https://github.com/scamsniffer/scam-database/blob/6765d64f3f573ad45949d1c97046d7bf2302395c/blacklist/address.json)最后修订于 2024-02-28 UTC。2023-12-02 首版 2,531 条，末版撤回 1 条。文件没有每个地址的案件证据或复核时间。当前没有持续更新的诈骗地址订阅。

每日获准的正式任务核对完整文件。原文变化时，取该文件最近一次提交并按不可变版本重读核对。发布清单的 `community.scope` 为 `historical_only`，`healthy` 仅指本轮核验成功。分别查 `archive.updated_at`、`observed_at`、`archive.document_sha256` 和 `archive.sha256`，最后一项对小写、去重、排序后的地址以 LF 连接并计算 SHA-256，末行不补 LF。

核对 `daily-publication.json` 的 `community.added` 和 `withdrawn` 可识别同量换址。0 表示比对无变化，null 表示没有可比的两版。先比较全文件再排除注册表重叠项。空表、重复地址、不明版本、回退、单边变化超过上次总量 10%（至少允许 1 条）时暂停采纳，保留原证据与核验时间并告警。先核对路径提交与完整文件，确认原因后再由代码审查调整基线。首次发布没有可验证基线时在签名前退出。制裁撤销的 `complete` 与社区档案的核验结果独立。

正式预检从数据库读取当前活动版本并确认写入能力。所有公开筛查样本须返回一致的 SHA-256 策略版本。策略读取失败、必需规则缺失、规则超限、条件或权重不可执行、返回未知原因时，均在签名前停止。首次没有数据版本时，同样核验策略，并要求筛查结果明确报告尚未确认。数据过期或有未完成版本时，公开结果须准确报告降级原因且不能放行，才可继续刷新。

激活后，公开验收按本轮名单选取官方及社区样本，历史参考地址按当前归属核对。逐个校验 `screening.v1` 的地址、链、分数字符串、决策摘要、来源、版本、根、区块号及哈希、操作和禁止放行的依据。摘要用于检查内容一致性，不能证明签署权。

**只读完整性核对**

在仓库的 `data-sync` 目录运行 `node --test test/screening-integrity-audit.test.js`，仅使用离线样本。数据库兼容作业另外运行 `node scripts/check-screening-integrity.cjs`，只接受本机一次性 `sync_test`，以临时表核验正式成员、待复核候选、来源摘要和与后端共用的异常案例。两项测试都不需要生产凭据。

线上 `Screening integrity audit` 只读有效版本和汇总，不写入候选或清理历史。按[运维手册](../docs/SCREENING_OPERATIONS.md)解释原始行数、历史空行、异常新行和公开发布数。缺少证据时不能推定零异常。

**故障恢复**

- 每轮查看 `logs/sync-<run_id>.json` 的输入与去重数、各源健康状态、Chainalysis 缺口、下架结果、实际写库计数、各阶段差异及读取错误。验收须在 `runtimeVerification.checks` 中分别确认 chain 与 public 未跳过且通过。`null` 表示未获数据。工件按运行编号上传，只含获准的统计字段，排除原始地址和报错文本。
- 先查 `daily-publication.json`。只有 `active` 表示数据库已激活，`finalized` 仅表示在两个节点的同一终局区块核对过交易、名单、根和档案。存在待撤销地址时 `complete=false`。缓存或后续公开端点检查失败时，先核对已提交的版本和回执。
- 在隔离目录将归档的 `sepolia-submissions.jsonl` 放入 `data-sync/logs/`，从 `data-sync` 执行 `node scripts/verify-daily-finality.js` 可只读复核原交易。单凭归档无法恢复私有清单或激活版本。原始证据和签名交易正文不上传到 Actions 工件。
- 应用后端迁移 009 后，下一轮会先核实所有未完成版本的原始哈希，再按链上差异补全。只有意图、哈希缺失或终局不确定时会阻止新签名，需要核对原账号和 nonce。已经链上撤销但库内仍有旧标记的记录会在终局确认后修复。
- 档案变更在准备前按最新区块时间检查一小时冷却。若并发更新导致历史批次触发冷却跳过，恢复步骤须由两个节点核实原交易、跳过索引、原因和该区块内每项档案的实际结果。仅恢复计入旧交易，残缺版本不能激活。新计划按重新读取的链上状态计算。
- 正式日更必须先应用迁移 009，并为同步角色授予对应表的必需权限。版本表缺失或不完整、权限不足、日志回读不符和事务提交失败都会停止实发。旧库可供只读诊断，预演仍可在没有数据库凭据的环境执行。

### 只读核对 FATF 辖区分类

在 `data-sync` 目录运行 `node scripts/weekly-classification-report.js daily-active.json [weekly-files trusted-checkpoint-hash]`。输入是已获准的 `daily_sync_releases` 活动行 JSON，须带完整清单、激活回执和终局日志。报告仅输出官方列名数和两类 FATF 标签及其他辖区标签的有效、待复核计数。程序不访问网络、不写库、不改链上标签，也不会按辖区新增列名。

可选目录包含同轮 `weekly-checkpoint.json`、`weekly-preview.json`、`weekly-input.json`、`weekly-before.json`。本轮有变更时还需 `weekly-signed.jsonl` 和 `weekly-finality.json`。最后一个参数是独立可信的已确认检查点摘要，使用周任务 `sha(checkpoint)` 的编码。私有输入不在公开工件中，不能仅凭同一文件自算摘要认定可信。到达 `verification.validUntil`、缺少时效证据、无法绑定原始来源或未确认结果时，相应分类只计入待复核，已有官方列名保留。

### 4c. 关键日志与验证方式

**跑批日志中应关注这几行**（GitHub Actions → Daily Sanctions Sync → Run daily sync）：

```text
🔏 ofac: 124 validated / 124 fetched (rejected 0, dup 0, warn 0)     ← 逐源校验结果
🔏 scamSniffer: 2530 validated / 2530 fetched (rejected 0, dup 0, warn 0)
📊 Total unique: 139                                                  ← 制裁名单合并去重后
🔎 Reading on-chain state for 139 addresses...
📊 Diff: 0 to write, 139 already in sync, 0 read errors               ← 增量：幂等则 0 to write
✅ All addresses already in sync — no chain write needed (idempotent)
✅ Root unchanged, skip                                               ← Merkle 根未变，跳过写链
⛓️ Chain write: 0 written, 139 already in sync                        ← 汇总
🌲 Merkle Root: 0xab5b151d…9b128ed0
```

判读要点：

- `rejected` 非 0 时，查看正式任务的 `cache/provenance/rejected-<源>.json` 中的 `rejectedSamples`。演练只将拒绝数量写入日志。
- 首次回填 tags 后，`Diff` 应长期为 `0 to write`；若每日都非 0，说明有字段抖动
- 交易结果不明、Merkle 推送失败或下架异常都会令工作流失败。按原哈希排查，避免重复签名。

**四端一致性抽查**

按本版成员核对。历史地址单独命中应提示复核，独立制裁和举报仍按各自证据处理。档案不加分，不写链。若示例已被移除，须按新版本核验其归属。

```bash
# ① 链上（getRiskProfile；0xbaf1e57f = keccak("getRiskProfile(address)")[:4]）
listed=0x252a8bd2319d8a555b872990601221b3a2053bce
curl -s -X POST -H 'Content-Type: application/json' --data '{"jsonrpc":"2.0","id":1,"method":"eth_call","params":[{"to":"0x953f985f38f94d6159c0600d1f15D543895cE896","data":"0xbaf1e57f000000000000000000000000'"${listed#0x}"'"},"latest"]}' https://ethereum-sepolia-rpc.publicnode.com
# 期望 result 前 64 位含 ...64（=100 分）、次段 ...04（=tier 4 CRITICAL）

# ② 后端端点（制裁地址）
curl -s 'https://fidesorigin-api.vercel.app/v1/public/risk-check?address=0x252a8bd2319d8a555b872990601221b3a2053bce&chainId=11155111'
# 期望 risk_score:100, risk_level:"CRITICAL", tags:["OFAC_SDN_ADVANCED","OPEN_SANCTIONS","sanctioned"]

# ② 后端端点（scam 地址 —— 独立通道，不应被当制裁）
curl -s 'https://fidesorigin-api.vercel.app/v1/public/risk-check?address=0x101ce0cedd142f199c9ef61739ae59b6611a0fc0&chainId=11155111'
# 仅命中档案时，community_scope 为 historical_only，原因含 scam_sniffer_historical，action 为 review，档案贡献 0 分
#   （后端重新部署前旧值为 "HIGH"，部署后为 "MEDIUM"）

# ③ subgraph（必须用 version/latest：固定版本号会随重新部署失效并返回 Not found）
curl -s -X POST -H 'Content-Type: application/json' --data '{"query":"{ riskProfile(id:\"0x252a8bd2319d8a555b872990601221b3a2053bce\"){riskScore tier isSanctioned tags} _meta{block{number} hasIndexingErrors} }"}' https://api.studio.thegraph.com/query/1749664/fidesorigin-sepolia/version/latest
# 期望 tags 为可读字符串（非 0x… 十六进制），hasIndexingErrors:false

# ④ scam 地址不应写链（sanctioned=false）
community=0x101ce0cedd142f199c9ef61739ae59b6611a0fc0
curl -s -X POST -H 'Content-Type: application/json' --data '{"jsonrpc":"2.0","id":1,"method":"eth_call","params":[{"to":"0x953f985f38f94d6159c0600d1f15D543895cE896","data":"0xdf592f7d000000000000000000000000'"${community#0x}"'"},"latest"]}' https://ethereum-sepolia-rpc.publicnode.com
# 期望 result 全 0（false）
```

**CI 缓存**：`data-sync/cache/` 不入 git，workflow 用 `actions/cache` 滚动持久化
（`sanctions-cache-<run_id>` + `restore-keys: sanctions-cache-`），否则静态快照后备、
跨轮次比对、主源故障后备三项机制在生产会静默失效。注意 `permissions.actions: write`
不可省 —— 缺它时 save 步骤**不报错**只打印一次 warning，缓存静默不落盘。

### 4d. 部署形态、签名器守卫与数据库（本地 compose / 生产 PostgreSQL）

#### 部署形态

| 形态 | 入口 | 签名方式 | 数据库 |
|---|---|---|---|
| 本地 / 开发 | `docker compose up --build`（`data-sync/docker-compose.yml`） | 明文私钥（需双重 opt-in，见下） | 默认 SQLite（`DATABASE_URL` 覆盖） |
| 生产（CI 日更） | `.github/workflows/daily-sanctions-sync.yml` | **AWS KMS**（`KMS_PROVIDER=aws`） | 由 CI 步骤决定 |
| 生产（自建容器） | `docker compose` + `DB_PROVIDER=postgres` | **AWS KMS** | PostgreSQL（`prisma/postgres/`） |

> `data-sync/docker-compose.yml` 是**开发/本地编排**（`build: .`、postgres 兜底弱口令、
> 宿主机目录绑定、无任何 KMS 变量）；生产路径是 GitHub Actions 或显式配置 KMS 的自建容器。

#### 明文私钥守卫（packages/shared 双重显式 opt-in）

`packages/shared` 的明文私钥签名器需要**同时**满足两个条件，缺一即抛错（fail-closed）：

1. `NODE_ENV ∈ {development, test}`（**未设置一律按生产处理** —— `prod` / `Production` 同样被拒）
2. `ALLOW_LOCAL_SIGNER=true`（或调用方显式传 `allowLocalSigner: true`）

生产请改用 KMS：`KMS_PROVIDER=aws` + `AWS_KMS_KEY_ID`，并**不要**设置 `SYNC_PRIVATE_KEY` / `PRIVATE_KEY`。

本地 compose 已显式补上 `NODE_ENV=development` + `ALLOW_LOCAL_SIGNER=true`（此前只注入私钥而没有 `NODE_ENV`，
容器里的同步服务会被判为生产环境并被守卫拒绝 —— data-sync 起不来）。

#### 数据库：SQLite（默认）与 PostgreSQL（生产）

Prisma 要求 datasource `provider` 是字面量，且**迁移历史按 provider 锁定**（`migration_lock.toml`）。
因此仓库里有两套彼此独立的 schema + 迁移集：

```
prisma/schema.prisma          + prisma/migrations/           → SQLite（本地 / CI / 单机）
prisma/postgres/schema.prisma + prisma/postgres/migrations/  → PostgreSQL（生产）
```

生产 PostgreSQL 引导（此前文档承诺的路径【根本跑不通】：迁移被锁在 sqlite，
`prisma migrate deploy` 对 `postgresql://` 直接报 provider mismatch，生产库建不出来）：

```bash
cd data-sync

# 1) 生成/刷新 PostgreSQL 那套 schema + 迁移集（从 canonical schema 派生，勿手改）
node scripts/switch-db.js postgres

# 2) 迁移与 schema 一致性校验（SQLite 影子库实跑 + PostgreSQL 静态表覆盖检查）
npm run db:verify-migrations

# 3) 建库（迁移历史按 provider 锁定，必须带 --schema）
export DATABASE_URL="postgresql://user:password@host:5432/fidesorigin?schema=public&sslmode=require"
npx prisma migrate deploy --schema prisma/postgres/schema.prisma

# 4) 生成与 provider 绑定的客户端（sqlite 生成的客户端连不上 postgresql://）
npx prisma generate --schema prisma/postgres/schema.prisma
#    容器：docker compose build --build-arg DB_PROVIDER=postgres
```

> 两份 schema 的模型定义必须完全一致（仅 datasource 块不同）：
> `scripts/switch-db.js` 负责派生，`scripts/verify-migrations.js` 负责校验。

#### Node 24 LTS 与 Prisma 7

同步镜像和定时任务均使用 Node 24。CLI、客户端、SQLite 和 PostgreSQL 适配器固定在相同的 7.x 版本。
保留 CommonJS 入口，连接地址通过 `prisma.config.js` 与客户端共用的解析器读取。
SQLite 相对路径仍相对于 `prisma/`，旧数据文件无需搬迁。空库先设置 `DATABASE_URL=file:./data/riskdb.sqlite`，
再运行 `npm run db:migrate:prod` 和 `npm run db:generate`。已有文件不会被截断。

PostgreSQL 使用 `npm run db:migrate:prod:pg` 和 `npm run db:generate:pg`。
升级前核对已有迁移历史及备份。新增迁移复用关联表的唯一索引，保留历史数据。
仅对**独立可清空**的 PostgreSQL 影子库设置 `MIGRATION_SHADOW_DATABASE_URL` 后运行
`npm run db:verify-migrations`。构建、日常同步及测试不会自动迁移任何生产数据库。

#### 容器内的可写目录

compose 以 `read_only: true` 运行，只有 `/tmp`（tmpfs）、`./logs`、`./cache`（制裁名单缓存）
与 `/app/data`（SQLite 文件）可写。`sanctions-sync.js` 的缓存目录是 `./cache/sanctions`，
**必须**落在可写挂载点上，否则「源故障时的静态快照后备」会静默失效。

### 5. 触发 Chainlink Functions

```bash
# 保存 Functions 源代码到文件
node chainlink-automation.js --save-source

# 请求制裁名单验证
node chainlink-automation.js --sanctions

# 请求风险评分
node chainlink-automation.js --scoring 0xAddress1 0xAddress2 ...

# 检查请求状态
node chainlink-automation.js --check [requestId]
```

## 定时任务配置

本地调度和自建 cron 二选一，均为预演用途。本地调度器默认按本机时区 03:37 执行一次，不重跑失败批次。可用 `DAILY_SYNC_PREVIEW_LOG_FILE` 指定预演日志，默认文件为 `daily-sync-preview.log`。

### 使用 cron

```bash
# 正式日更由 GitHub Actions 在 UTC 07:17 至 14:17 每小时唤醒
# 同一 UTC 日期只认领一次，认领后失败禁止重签。手工与本地只允许预演。
# node data-sync/scripts/daily-sync.js --dry-run

# 每4小时检查一次待处理的 Chainlink 请求
0 */4 * * * cd /path/to/fidesorigin-demo && node data-sync/chainlink-automation.js --check >> /var/log/fidesorigin-check.log 2>&1
```

### 使用 PM2

```bash
# 安装 PM2
npm install -g pm2

# 创建配置文件
cat > ecosystem.config.js << 'EOF'
module.exports = {
  apps: [{
    name: 'fidesorigin-sync',
    script: './data-sync/scripts/daily-sync.js',
    args: '--dry-run',
    cron_restart: '0 2 * * *',
    autorestart: false,
    log_file: './logs/sync.log',
    error_file: './logs/sync-error.log',
    out_file: './logs/sync-out.log'
  }]
}
EOF

# 启动
pm2 start ecosystem.config.js
```

## 架构说明

### 数据流

```
┌─────────────────┐     ┌─────────────────┐     ┌─────────────────┐
│   OFAC/UN/HMT   │     │   Chainlink     │     │   FidesOrigin   │
│   Data Sources  │────>│   Functions     │────>│   Smart Contract│
└─────────────────┘     └─────────────────┘     └─────────────────┘
         │                       │                       │
         ▼                       ▼                       ▼
   sanctions-sync.js    chainlink-automation.js   RiskOracle.sol
```

### 关键流程

1. **每日同步**
   ```
   sanctions-sync.js → 获取最新制裁名单
        ↓
   提取以太坊地址
        ↓
   chainlink-automation.js → 同步到链上
        ↓
   触发 Chainlink Functions 验证
   ```

2. **风险评分**
   ```
   用户地址列表
        ↓
   Chainlink Functions → 链下分析
        ↓
   RiskOracle → 更新 RiskRegistry
   ```

## API 参考

### SanctionsDataManager

```javascript
const { SanctionsDataManager } = require('./sanctions-sync');

const manager = new SanctionsDataManager();
await manager.init();

// 获取所有数据
const result = await manager.fetchAll();

// 获取以太坊制裁地址
const ethList = await manager.getEthereumSanctionsList();
```

### ChainlinkFunctionsAutomation

```javascript
const { ChainlinkFunctionsAutomation } = require('./chainlink-automation');

const automation = new ChainlinkFunctionsAutomation(config);

// 请求制裁名单更新
await automation.requestSanctionsUpdate();

// 批量更新风险评分
await automation.requestBatchRiskUpdate(addresses);

// 直接更新（不通过 Chainlink）
await automation.directRiskUpdate(address, score, tier, tags, isSanctioned);

// 检查请求状态
await automation.checkRequestStatus(requestId);
```

## 监控与日志

### 日志位置

```
cache/
├── sanctions-cache.json       # 制裁名单缓存
├── chainlink-requests.json    # 请求历史
└── reports/
    └── sync-report-YYYY-MM-DD.json  # 每日同步报告
```

### 关键指标

- **制裁名单覆盖率** - 每日新增/变更的制裁地址数
- **链上同步成功率** - 批量更新的成功率
- **Chainlink Functions 响应时间** - 请求到完成的平均时间

## 故障排查

### 常见问题

**Q: 制裁名单获取失败**
```bash
# 检查网络连接
curl -I https://www.treasury.gov/ofac/downloads/sdn.csv

# 使用备用数据源
# 代码会自动切换到 GitHub 镜像
```

**Q: 链上同步失败**
```bash
# 检查 RPC 连接
node -e "require('ethers').getDefaultProvider('sepolia').getBlockNumber().then(console.log)"

# 检查合约地址是否正确
echo $RISK_ORACLE_ADDRESS
```

**Q: Chainlink Functions 请求超时**
```bash
# 检查 subscription 余额
# https://functions.chain.link/

# 检查 gas 限制设置
```

## 安全注意事项

1. **私钥保护** - 永远不要将私钥提交到 git
2. **API Key 轮换** - 定期更换 Etherscan/Chainalysis API Key
3. **访问控制** - 确保 ORACLE_ROLE 只授予可信地址
4. **Rate Limiting** - 遵守数据源和 RPC 的速率限制

## 许可证

MIT - 参见主项目 LICENSE
