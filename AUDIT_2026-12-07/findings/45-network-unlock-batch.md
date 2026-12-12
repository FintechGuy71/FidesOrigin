# 单元 45 —— 网络解锁批次（约束更正 + 4 项原「无法核实」条目的实测与修复）

- 日期：2026-12-10
- 触发：本轮实测发现「本机无网络」这条长期约束**是错的**，据此被判为「无法核实 / 无法执行」的一批条目全部解锁
- 关联报告：findings/14（⑰、N34）、findings/22（P2-3 依赖审查）、findings/13（P2-14 Digest 头）、findings/10（浮动镜像 tag）
- 范围：`Dockerfile`、`backend/Dockerfile`、`data-sync/Dockerfile`、5 个 `docker-compose*.yml`、`.github/workflows/ci.yml`、`.github/dependabot.yml`、`data-sync/src/services/resilientDownload.js`
- **本轮不做任何链上写操作；唯一的产品代码改动是注释**（`resilientDownload.js`）

## 一、约束更正：本机**可以出网**（2026-12-10 实测）

此前全部归档与 Blockers 清单都把「本机无网络」当作硬约束。**该约束是错的**，
但**不是全网可达** —— 直连与代理的可达性不同：

| 目标 | 直连 | 经 `http://127.0.0.1:7897` 代理 |
|---|---|---|
| `registry.npmjs.org/axios` | HTTP 200 | HTTP 200 |
| `api.github.com` | HTTP 200 | HTTP 200 |
| `github.com` | HTTP 200 | HTTP 200 |
| `hub.docker.com/v2/repositories/library/node` | 超时 | HTTP 200 |
| `auth.docker.io/token?service=registry.docker.io` | 超时 | HTTP 200 |
| `api.vercel.com/v2/user` | curl 超时（Node 内置 fetch 直连曾返回 403，**两次结果不一致**） | HTTP 403（未带 token 的预期响应） |

- 代理 `127.0.0.1:7897` TCP 可连 —— 与 `vercel-control-result.txt` 里记录的
  `PROXY=http://127.0.0.1:7897 REACHABLE=yes` 一致（findings/32 已记录该代理，本次只是复测）。
- **仍然成立的约束**（`Get-Command` 逐个实测）：`docker` / `psql` / `bash` / `kubectl` / `forge` / `pwsh`
  **全部不在 PATH 上**；只有 `curl.exe` 可用。删除命令仍被本机安全策略拒绝。
- ⚠️ **直连结果存在不一致**：`curl.exe` 直连 `api.vercel.com/v2/user` 超时，而 Node 内置 `fetch` 直连同一 URL
  曾返回 403。未复现到稳定结论，**本轮只采信代理路径的结果**；直连可达性按「不稳定」记录，不作为任何结论的依据。
- ⚠️ **本次解锁不含 P0-B**：`k8s/deployment.yaml` / `cronjob.yaml` / `kustomization.yaml` 里的
  `sha256:REPLACE_WITH_REAL_IMAGE_DIGEST` **仍无法替换** —— 它要的是**已发布的 `fidesorigin/*` 镜像**摘要，
  不是基础镜像摘要；仓库里没有任何已发布镜像，本机无 Docker 也无法构建并推送。**该 P0 仍然阻塞。**

**因此以下 4 项从「无法核实」变为「已实测」**：⑰ 镜像 digest、P2-3 依赖审查、
findings/13 P2-14 的 `Digest` 头、N34 的 41-hex 边界影响面。

## 二、⑰ 基础镜像 digest —— findings/14 PARTIAL → **FIXED**

- `data-sync/Dockerfile`：`FROM node:22-alpine` → `FROM node:22-alpine@sha256:4e5e4d771c83a7427bf92fa7706b43a3bb0e0374ff2583319a4af2e46e05e694`
- 摘要来源（**实测，非推测**）：Docker Hub Registry API
  `GET https://registry-1.docker.io/v2/library/node/manifests/22-alpine` 的响应头 `Docker-Content-Digest`。
- **已按该 digest 回取校验**：`mediaType = application/vnd.oci.image.index.v1+json`（多架构索引，10 个 manifest，
  覆盖 `linux/amd64` · `linux/arm/v6` · `linux/arm/v7` · `linux/arm64/v8` · `linux/s390x` + attestation）。
- **交叉验证**：`data-publisher/Dockerfile` 早已被前一批次固定为**完全相同**的摘要
  （findings/09 的 P2 修复）—— 两个独立来源一致，说明该 tag 至今未变。
- 文件内注释同步更新：写明摘要来源、回取校验结果、以及「固定 digest 后不再自动获得安全更新，
  升级必须显式改这一行」的更新步骤。

## 三、同族扩展：仓内其余浮动镜像全部固定（findings/10 的 P2 建议）

findings/14 的 ⑰ 只覆盖 `data-sync/Dockerfile`，但同一缺陷在仓内还有 2 处 Dockerfile 与 5 个 compose 文件。
本轮全部固定，**全部摘要均经「按 digest 回取」二次校验**：

| 文件 | 改动 | 摘要（均已 by-digest 校验） |
|---|---|---|
| `Dockerfile`（根） | `ARG BASE_IMAGE=node:22-alpine` → 加 digest | `node:22-alpine@sha256:4e5e4d77…05e694` |
| `backend/Dockerfile` | 两处 `FROM python:3.11-slim` → 加 digest | `python:3.11-slim@sha256:70328419…a4a8a34`（16 manifest 多架构） |
| `docker-compose.yml`（根） | redis / prometheus / grafana | `redis:7-alpine@sha256:7f7d30b7…287fbe`、`prom/prometheus:v2.53.0@sha256:075b1ba2…1d8bc`、`grafana/grafana:10.4.0@sha256:f9811e4e…2de7d5` |
| `backend/docker-compose.yml` | postgres:15 / redis | `postgres:15-alpine@sha256:4d19eae3…081c2c`、`redis:7-alpine@sha256:7f7d30b7…287fbe` |
| `backend/docker-compose.prod.yml` | postgres:16 / redis / nginx | `postgres:16-alpine@sha256:a0aa83bb…816ffbf`、`redis:7-alpine@sha256:7f7d30b7…287fbe`、`nginx:1.25-alpine@sha256:516475cc…221a00` |
| `data-publisher/docker-compose.yml` | prometheus / grafana | `prom/prometheus:v2.53.0@sha256:075b1ba2…1d8bc`、`grafana/grafana:11.0.0@sha256:0dc5a246…ba66a54` |
| `data-sync/docker-compose.yml` | postgres:16 | `postgres:16-alpine@sha256:a0aa83bb…816ffbf` |

- 合计 **15 处**引用被固定（11 处 compose `image:` + 4 处 Dockerfile `FROM` / `ARG`）；
  PyYAML 复核 5 个 compose **全部可解析、11 处 image 引用全部 `all_pinned: true`**。
- 根 `Dockerfile` 原注释「The default keeps local builds convenient; release pipelines must supply the digest」
  已与新默认值矛盾，**已改写**为说明默认值已固定 + CI 仍可 `--build-arg` 覆盖 + 升级须显式改。

## 四、P2-3 依赖审查 —— 3 项发现

1. **`data-sync` 的 axios 实际锁在 `1.20.0`，不是 `1.21.1`**。
   `pnpm-workspace.yaml:72` 的 `overrides: axios: 1.21.1` **够不到 data-sync** ——
   该 workspace 只含 `packages: ['apps/*', 'packages/*']`，而 `daily-sanctions-sync.yml:50` 用
   `cd data-sync && npm ci` 独立安装。`data-sync/package-lock.json:265` 实测 `version` 为 `1.20.0`、
   `resolved` 指向 `…/axios-1.20.0.tgz`。
   **此前归档「根 pnpm-workspace.yaml 覆盖为 1.21.1」的表述会让人误以为 data-sync 已是 1.21.1 —— 已更正。**
2. **`npm audit` 对 data-sync 整棵树报 0 漏洞**（实测 2026-12-10）：
   info / low / moderate / high / critical **全为 0**，total 0；105 个依赖（104 prod / 1 dev / 2 optional）。
   → **没有升级 axios 的安全紧迫性**；本轮**不改 lockfile**
   （重新解析会改动 105 个依赖的版本，属未经验证的生产变更）。
3. **data-sync 的 npm 依赖树此前从未被任何 CI 审计覆盖**。
   `ci.yml` 的两处 `pnpm audit`（`build` job 的 `--prod --audit-level high` / `security-scan` job 的
   `--audit-level critical`）只覆盖 pnpm workspace，**不含 data-sync**。已补两道闸门：
   - `ci.yml` 新增 `data-sync-audit` job（`npm audit --audit-level=high`，`working-directory: data-sync`）。
     **刻意不放在 `daily-sanctions-sync.yml`**：新增公告不应直接阻断生产制裁同步。
   - 新建 `.github/dependabot.yml`（8 条规则：根 npm / data-sync npm / github-actions / backend pip /
     4 个 Dockerfile 的 docker 生态）。

## 五、findings/13 P2-14 —— `Digest` 头**实测结论：两个端点都不返回**

| 端点 | 方法 | 状态 | `Digest` 头 | 备注 |
|---|---|---|---|---|
| `sanctionslist.fcdo.gov.uk/docs/UK-Sanctions-List.csv`（HMT） | HEAD | 200 | **ABSENT** | `content-length: 50578597` |
| 同上 | GET（range 0-1023） | 200 | **ABSENT** | — |
| `data.opensanctions.org/datasets/latest/sanctions/targets.simple.csv` | HEAD / GET | 307 → 206 | **ABSENT** | 见下 |
| 最终产物 `…/artifacts/sanctions/20261209134707-mma/targets.simple.csv` | GET（range） | 206 | **ABSENT** | `Content-Type: text/csv`，`Content-Range: bytes 0-1023/85103757` |

- OpenSanctions 的 `latest` URL **307 重定向**到版本化产物；`resilientDownload.js:93-110` 的逐跳处理
  （301/302/303/307/308 + 每跳重做 `assertUrl` / 内网复查）**覆盖该情形**。
- 最终响应只有 `ETag`（值 `6dc3234d84e19748119e5f161749634b`）与 `x-goog-hash: md5=bcMjTYThl0gRnl8WF0ljSw==`
  —— 均为 GCS / CDN 私有头，**不是**标准 `Digest`。
- **结论：findings/13 把 P2-14 判为 PARTIAL、拒绝把 `requireDigest` 默认翻成 `true` 的决定是正确的** ——
  若翻默认，HMT 与 OpenSanctions 两条制裁数据抓取会**整体失败**。该决定现在有了实测依据，不再是「无法核实」。
- `resilientDownload.js:241-246` 的注释仍写着「本机无网络无法核实」并引用了**已漂移的行号**
  （`daily-sync.js:310` / `:436`，实际为 `:396` / `:509`）—— **已改写为实测结论与正确行号**
  （纯注释改动，`node --check` exit 0，8 个相关测试全绿）。

## 六、N34 —— 41-hex 边界**在真实数据上零影响**（两轮实测）

用真实 OpenSanctions CSV（**85,103,757 B**，与 `Content-Range` 声明的总长完全一致）流式扫描，不落盘：

| 指标 | 结果 |
|---|---|
| `0x` + **41 位以上**十六进制串 | **0** |
| 贪心 `/0x[0-9a-fA-F]{40}/g` 匹配数 / 唯一地址数 | 325 / **133** |
| 加前瞻 `(?![0-9a-fA-F])` 匹配数 / 唯一地址数 | 325 / **133** |
| 加**完整边界** `(?<![0-9a-fA-F])…(?![0-9a-fA-F])` 匹配数 / 唯一地址数 | 325 / **133** |
| 被完整边界**误拒**的唯一地址数 | **0** |

**结论**：

- 当前正则**不会**产生任何截断地址（`uniqueTruncated = 0`）—— N34 描述的缺陷在当前数据上**未发生**。
- 加完整边界断言在当前 85 MB 真实数据上**行为完全等价**（同样 133 个唯一地址，**0 漏报**）。
- ⚠️ **仍需用户拍板**：本轮**不改** `extractOpenSanctionsAddresses`。理由：这是制裁名单提取，
  边界断言的**未来**风险（真实 40-hex 地址紧邻十六进制字符时被拒 → 漏报）无法用当前快照证伪；
  且 N34 自始被标记为产品决策。**但「无法核实影响面」这一阻塞已解除** ——
  若用户批准，加断言在今日数据上是零行为变更。
- 局限：只覆盖 OpenSanctions CSV；`extractHmtAddresses` 走 `extractCryptoAddresses`（另一条路径，未测）；
  快照为 2026-12-10 的 `20261209134707-mma` 产物，未来数据可能不同。

## 七、findings/41 行号漂移披露

`data-sync/scripts/daily-sync.js` 在 findings/14 批次被改动（抽出 `extractOpenSanctionsAddresses` /
`extractHmtAddresses` 两个纯函数 + `resolveSigner()`），导致 **findings/41 归档里的行号全部失效**：

| findings/41 记录 | 实际（2026-12-10） |
|---|---|
| OFAC SDN_ADVANCED `daily-sync.js:362` | `:362`（`requireDigest: true` 在 `:362`） |
| HMT `daily-sync.js:310` | `:396` |
| OpenSanctions `daily-sync.js:436` | `:509` |

`resilientDownload.js` 内引用旧行号的注释已一并更正。**findings/41 正文未改**（历史归档保持原样），本条为对照表。

## 八、验证（全部实测）

| 项目 | 结果 |
|---|---|
| `data-sync` 逐文件全量测试（findings/14 收尾复跑） | `TOTAL_PASS=246 TOTAL_FAIL=0 TIMEOUTS=1 FILES=23`（219 + **27** = 246，坐实 findings/44 的 +27 更正） |
| `resilientDownload.test.js` + `.security.test.js`（本轮唯一改动的产品文件） | **8 pass / 0 fail** |
| `node --check data-sync/src/services/resilientDownload.js` | exit 0 |
| PyYAML 复核 5 个 compose | 全部 `parsed: true`；11 处 image 引用 `all_pinned: true` |
| PyYAML 复核 `.github/workflows/ci.yml` | 7 个 job（含新增 `data-sync-audit`），步骤结构正确 |
| PyYAML 复核 `.github/dependabot.yml` | `version: 2`，8 条 update 规则 |
| 11 个改动文件行尾 / BOM | 全部纯 LF / 无 BOM / 无孤立 CR |
| `npm audit`（data-sync） | 0 漏洞 / 105 依赖 |
| 两端点 `Digest` 头 | 均 ABSENT（HEAD + GET） |
| 真实 CSV 41-hex 扫描（85,103,757 B，两轮） | 0 截断 / 0 误拒 / 133 唯一地址 |

## 九、行为变更与未验证项

**行为变更（3 项）**：

1. **8 个文件的基础镜像引用从浮动 tag 变为 digest 固定** —— 构建与 `docker compose pull` 不再自动获得
   上游安全更新，**升级必须显式改**（Dockerfile 注释已写明步骤；compose 的 digest 引用**不会**被 Dependabot 更新）。
2. **根 `Dockerfile` 的 `ARG BASE_IMAGE` 默认值改变** —— 此前本地构建用浮动 tag，现在默认固定；
   CI 仍可 `--build-arg` 覆盖。
3. **CI 新增 `data-sync-audit` job** —— 新增高危公告会让 CI 变红（fail-closed，刻意如此）；
   **不影响 `daily-sanctions-sync.yml` 的生产同步**。

**未验证（诚实披露）**：

- **无 Docker**：`docker build` / `docker compose config` / `docker compose pull` **均未执行**；
  digest 固定只做了 Registry API 回取校验 + PyYAML 解析，**不得据此声称容器构建已验证**。
- **CI 工作流未执行**：`ci.yml` / `dependabot.yml` 只做 YAML 解析与结构核对。
  `dependabot.yml` 生效还需**仓库设置里启用 Dependabot**（公开仓库默认开启；私有仓库需手动打开）。
- **`data-sync-audit` job 依赖 `npm audit` 在 CI runner 上的行为** —— 本机实测走的是代理；
  CI runner 直连 registry，行为应一致但**未验证**。
- **该 job 未执行 `npm ci`**：本机实测 `npm audit` 仅凭 `package-lock.json` 即可工作（无需 `node_modules`）。
  若 CI runner 上的 npm 版本要求 `node_modules`，**该 job 首次运行会失败** —— 未在 runner 上验证。
- **OpenSanctions / HMT 端点行为是 2026-12-10 的时点观测**，上游可能变更。

## 十、口径更新

- findings/14 ⑰：**PARTIAL → FIXED**（digest 已固定；容器加固部分此前已补）。
- findings/13 P2-14：**PARTIAL 的依据由「无法核实」变为「已实测：两端点均不返回 `Digest`」**，结论（不改默认）不变。
- findings/22 P2-3：**依赖审查已完成** —— 0 漏洞；CI 覆盖缺口与 Dependabot 缺口已补；
  **axios 版本表述已更正（data-sync 实际为 1.20.0，pnpm override 够不到它）**。
- N34：**「无法核实影响面」阻塞已解除**（实测 0 截断 / 0 误拒），但**仍待用户拍板**是否加边界断言。
- **全局约束更正**：「本机无网络」从 Blockers 清单移除，替换为「直连部分可达 + `127.0.0.1:7897` 代理全可达」。
- 产物：`AUDIT_2026-12-07/findings/45-network-unlock-batch.md`（本文件）、`AUDIT_2026-12-07/SUMMARY.md` §29、
  `.github/dependabot.yml`（新建）、`.github/workflows/ci.yml`（新增 job）。
