# 审查单元 22 收口：CI 工作流与仓库根构建配置（2026-12-09）

## 一、范围与方法

本轮对 `AUDIT_2026-12-07/findings/22-ci-workflows-root-config.md` 的 **15 条** P2/P3 发现
（9 条 P2 + 6 条 P3）逐条取证定性，并修复全部可安全修复的条目。

- **证据方式**：对报告引用的每一处 `文件:行号` 独立复核当前磁盘源码。
  `triage-p2p3-v2.cjs` 实测该单元「8 条无标记」，本轮实测修复前 **15 条全部仍有问题**
  （11 条 STILL_PRESENT + 4 条 PARTIAL）—— 第三次印证「标记只是弱代理」
  （findings/20：标记 12 vs 实测 33；findings/13：标记 11 vs 实测 11）。
- **覆盖文件**：`.github/workflows/` 全部 15 个工作流中的 5 个、
  `.gitignore` / `.dockerignore` / `.vercelignore` / `turbo.json` / `.env.db.example` /
  `.husky/pre-commit` / `scripts/pre-commit` / `apps/contracts/scripts/slither_gate.py`。
- **范围约束**：`apps/web/vercel.json` 是 CSP 的实际生效来源，但 `apps/web` 明确排除在审查范围外，
  本轮**只读作证据、不修改**。

## 二、15 条逐条定性

### 2.1 P2（9 条）

| # | 条目 | 状态 | 证据 |
|---|---|---|---|
| 1 | 仓库根有完整重复快照，无 ignore 排除 | **FIXED（本轮）** | `.gitignore` 新增 `/.audit-backup-*/`；`.dockerignore` 新增 `**/.audit-backup-*/`；`.vercelignore` 新增 `/.audit-backup-*/` |
| 2 | `.dockerignore` 只排除根级 `.env` / `node_modules` | **FIXED（本轮）** | `.dockerignore` 新增 `**/node_modules`、`**/.env`、`**/.env.*`、`**/.pnpm-store` —— Docker 按「相对上下文根」匹配，原 `node_modules` / `.env` 只排除根级，`data-publisher/.env`（含真实 KMS/RPC 凭据）仍会进构建上下文 |
| 3 | 无依赖审查，npm 安装的包逃逸安全覆盖与 `pnpm audit` | **PARTIAL** | `.github/` 仍无 `dependabot.yml`；`ci.yml:75,105` 只有 `pnpm audit`；`data-sync/package-lock.json:13` 仍 `axios ^1.20.0`（根 `pnpm-workspace.yaml` 覆盖为 1.21.1）。**升级需网络，本机无法执行** |
| 4 | 两个生产部署工作流无 concurrency group | **FIXED（本轮）** | `deploy-contracts.yml` 新增 `concurrency: { group: deploy-contracts-${{ github.event.inputs.network }}, cancel-in-progress: false }`；`deploy-subgraph.yml` 新增 `group: deploy-subgraph-production` |
| 5 | `deploy-subgraph` 每次 push main 即发布生产，无 environment gate | **PARTIAL** | token fail-loud、`--deploy-key`、`--version-label`、slug `fidesorigin-sepolia` 此前已修；本轮补 `--config.block-exotic-subdeps=false`。**`environment:` 未加** —— 单独加 YAML 引用不产生保护，必须先在 GitHub 仓库设置里创建环境并配置审批人 |
| 6 | CSP `script-src` 允许 `'unsafe-inline'` | **STILL_PRESENT（范围外）** | 生效来源是 `apps/web/vercel.json:26`（`apps/web` 明确排除在审查范围外，本轮只读不改）；根 `_headers:2` 同样有，但它是死文件 |
| 7 | 根 `_headers` 是第二份分叉的安全头来源（死文件） | **STILL_PRESENT（删除被禁）** | `_headers` 存在且与 `apps/web/vercel.json` 分叉（缺 `fidesorigin-api.vercel.app` / `plausible.io` / `Permissions-Policy`）；`apps/web/public/_headers` 确认不存在。**删除命令被本机安全策略拒绝** |
| 8 | husky pre-commit 自禁用、可执行 registry 代码、从不跑 secret guard | **FIXED（本轮）** | `.husky/pre-commit` 重写：改 `#!/usr/bin/env bash`、fail-closed（缺 `scripts/pre-commit` 或 `node_modules/.bin/lint-staged` 一律 `exit 1`）、先跑 `bash scripts/pre-commit`、用本地 `node_modules/.bin/lint-staged` 替代 `npx` |
| 9 | Slither 闸门无法区分「扫描无产出」与「扫描干净」 | **FIXED（本轮）** | `security-scan.yml` 传 `--min-detectors 1`；`slither_gate.py` 新增该参数与空报告检查（返回 2） |

### 2.2 P3（6 条）

| # | 条目 | 状态 | 证据 |
|---|---|---|---|
| 1 | secret-scan `.env` guard 漏掉所有 `.env.<suffix>` | **FIXED（本轮）** | `secret-scan.yml` 由 `grep -E '^\.env$|^.*\.env$'` 改为 `grep -qE '(^|/)\.env($|\.)'` |
| 2 | secret hook 豁免所有 JSON 与 Markdown | **FIXED（本轮）** | `scripts/pre-commit` 两处 skip 列表由 `*.example|*.template|*.md|*.lock` 收窄为 `*.example|*.template`（`*.json` 此前批次已移除） |
| 3 | `.env.db.example` 发布真实共享密码 | **FIXED（本轮）** | 5 处 `*_secret_2026` 全部改为 `change_me_*` 占位符 |
| 4 | `turbo.json` 把 secret 放进 `globalEnv`、`.env` 放进 `globalDependencies` | **FIXED（本轮）** | `globalDependencies` 改为 `[]`；`globalEnv` 移除 `PRIVATE_KEY` |
| 5 | `.gitignore` 的 `*.env.*` 也匹配 `.env*.example` 模板 | **FIXED（本轮）** | 新增 `!.env.example` 与 `!.env.*.example` 两条否定规则 |
| 6 | 发布未绑定 environment，on-chain publisher 无发布后验证 | **PARTIAL** | 本轮补 on-chain 的发布后版本核对 + 显式 `.npmrc` 写入（见 N30）。**`environment:` 未加**（同 P2-5 理由） |

### 2.3 统计

| 严重度 | 总数 | FIXED | PARTIAL | STILL_PRESENT |
|---|---|---|---|---|
| P2 | 9 | 5 | 2 | 2 |
| P3 | 6 | 5 | 1 | 0 |
| **合计** | **15** | **10** | **3** | **2** |

**本轮实际修复 10 条**（P2-1 / P2-2 / P2-4 / P2-8 / P2-9 / P3-1 / P3-2 / P3-3 / P3-4 / P3-5）+ 新发现 N30。

## 三、新发现 N30

| 编号 | 发现 | 处置 |
|---|---|---|
| N30 | `publish-onchain-sdk.yml` 的 `npm publish` **没有显式写 `.npmrc`** —— 而 `publish-sdk.yml:88-93` 早已因「setup-node 的 scope registry 只配了 registry 行，未可靠注入 authToken → 401 unauthenticated」加了显式写入。两个 publisher 的修复不同步，on-chain 发布大概率长期 401 | 本轮补齐显式 `.npmrc` 写入（`@fintechguy71:registry` + `//npm.pkg.github.com/:_authToken`），与 `publish-sdk.yml` 对齐 |

## 四、破坏性变更披露（5 项）

1. **`.husky/pre-commit` 由 fail-open 改为 fail-closed** —— 未装依赖 / 缺 `scripts/pre-commit` 的检出现在会**拒绝提交**（原先静默放行）。所有开发者必须先 `pnpm install`。同时脚本由 `#!/bin/sh` 改为 `#!/usr/bin/env bash`（`scripts/pre-commit` 依赖 `read -r -d ''` 与进程替换 `< <(...)`，都是 bash 扩展）。
2. **`scripts/pre-commit` 不再豁免 `*.md` 与 `*.lock`** —— Markdown 文档或 lockfile 里的 `private_key=` / `api_key=` / `0x`+64hex 现在会拦截提交。**误报风险**：交易哈希与 Merkle root 也是 `0x`+64hex，届时需 `--no-verify` 并人工确认。
3. **`turbo.json` 的 `globalDependencies` 清空、`globalEnv` 移除 `PRIVATE_KEY`** —— 依赖「`.env` 变更使缓存失效」或「`PRIVATE_KEY` 参与缓存键」的流水线行为改变。Turbo 默认不限制环境变量可用性，此改动只影响缓存键。
4. **`slither_gate.py` 新增 `--min-detectors`** —— 传该参数后，检测项为空的报告由 `GATE PASS` 变为 `GATE ERROR`（退出码 2）。**未传该参数时行为完全不变**（已实测验证向后兼容）。
5. **`.dockerignore` 新增 `**/node_modules` / `**/.env*` / `**/.audit-backup-*/`** —— 构建上下文体积显著缩小。根 `Dockerfile` 只 `COPY data-publisher/{package*.json,tsconfig.json,src,scripts}`，不依赖这些路径。

## 五、残留与未做

- **P2-3**：`.github/dependabot.yml` 未新增（需用户决定是否引入 Dependabot）；`data-sync` 的 axios 仍 `^1.20.0`，**升级需网络，本机无法执行**；`npm audit` 步骤未加（无法验证是否会误判失败）。
- **P2-5 / P3-6 的 `environment:`**：未加。GitHub Environment 的审批人 / 等待计时器必须在**仓库设置**里配置，YAML 里单独引用不产生任何保护；贸然引用一个不存在的环境还可能让部署工作流直接失败。需用户拍板后一并配置。
- **P2-6（CSP `unsafe-inline`）**：生效来源 `apps/web/vercel.json` 落在 `apps/web` —— **明确排除在审查范围外**，本轮只读作证据、不修改。修法（per-request nonce + Next.js middleware）也超出本轮范围。
- **P2-7（根 `_headers` 死文件）**：**删除命令被本机安全策略拒绝**。建议后续删除或改为由 `apps/web/vercel.json` 生成的单一来源。
- **未验证**：GitHub Actions 工作流无法在本机执行（无网络 / 无 runner）；YAML 只做了语法解析与结构核对，**未做语义执行**。

## 六、验证结果（全部为实测）

| 项目 | 结果 |
|---|---|
| `turbo.json` JSON 解析 | `TURBO_JSON_OK` |
| 5 个改动工作流 YAML 解析（PyYAML） | 全部 `YAML_OK`；`deploy-contracts.yml` / `deploy-subgraph.yml` 的 `concurrency` 已生效 |
| `slither_gate.py` `py_compile` | `PY_COMPILE_OK` |
| `slither_gate.py` 行为（4 组） | 全部 PASS —— 空报告+`--min-detectors 1` → 2；有检测项 → 0；High → 1；**不传该参数时行为不变（向后兼容）** |

### 6.1 验证工具链说明

- 本机**无 YAML / JSON 解析库**（workspace 内无 `yaml` / `js-yaml`），系统 `python` 是 WindowsApps 存根（退出码 9009）。
  本轮改用 `backend/.venv/Scripts/python.exe`（uv 管理的 CPython 3.12，**自带 PyYAML**）完成 YAML 与 Python 验证。
- 子进程读取 `slither_gate.py` 的中文输出时遇到 GBK 解码错误，需 `PYTHONIOENCODING=utf-8` + `encoding="utf-8"` ——
  这是验证脚本的编码问题，与被测代码无关。

## 七、产物

- 本报告：`AUDIT_2026-12-07/findings/43-unit22-ci-root-config.md`
- 汇总追加：`AUDIT_2026-12-07/SUMMARY.md` §27
- 验证脚本：`.verify/scratch/verify-f22.py`、`.verify/scratch/verify-f22-gate.py`