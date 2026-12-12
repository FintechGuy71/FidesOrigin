# findings/60 —— 根 scripts/ 测试的 CI 覆盖缺口与 ops-libs 跨包依赖

生成时间：2026-12-10

范围：`.github/workflows/ci.yml`、`scripts/` 根级测试、`scripts/lib/`、`data-sync/src/merkleBuilder.js`、`pnpm-workspace.yaml`、`package.json`

范围外：`apps/web`、`packages/ui`（既定排除，本轮未读未改）

---

## 60.1 触发

本轮在核实用户回传的 Vercel 令牌校验结果时，顺带核对 `.github/workflows/` 对根级测试的覆盖，发现 `scripts/` 下 5 个 `.test.cjs` 只有 1 个被 CI 执行。

## 60.2 取证

### 60.2.1 根级测试不在 turbo 范围内

根 `package.json:11` 的测试脚本是 `"test": "node scripts/turbo-run.cjs test"`。

`pnpm-workspace.yaml:2` 声明的只有 `- 'apps/*'`。

`pnpm-workspace.yaml:3` 声明的只有 `- 'packages/*'`。

因此根级测试文件不属于任何 workspace 包，`pnpm test` 不会执行它们。CI 自身也承认这一点：`.github/workflows/ci.yml:55` 跑完 `pnpm test` 之后，`.github/workflows/ci.yml:56` 又单独补了一条 `node --test scripts/lib/ops.test.cjs`。

### 60.2.2 五个根级测试文件的实际覆盖

| 文件 | 本地实测 | 改动前是否在 CI |
|---|---|---|
| `scripts/lib/ops.test.cjs` | 23 用例全通过 | 是 |
| `scripts/turbo-run.test.cjs` | 3 用例全通过 | 否 |
| `scripts/seed-data.test.cjs` | 8 用例全通过 | 否 |
| `scripts/archive/archived-paths.test.cjs` | 4 用例全通过 | 否 |
| `scripts/ops-libs.test.cjs` | 13 用例全通过 | 否 |

`.github/workflows/` 下全部工作流中，命中这 5 个文件名的只有 `ci.yml` 的 1 处。

### 60.2.3 ci.yml 注释与实测用例数不符

`.github/workflows/ci.yml:56` 的行内注释 `上链前链/合约代码闸门的离线回归` 原写「8 用例」，而该测试文件实测为 23 用例。

### 60.2.4 ops-libs 的跨包依赖

`scripts/ops-libs.test.cjs:20` 用的是 `const { ethers } = requireDep('ethers');`。

`requireDep` 的回退目标包含 `scripts/lib/deps.js:29` 的 `path.join(REPO_ROOT, 'apps', 'contracts')`。

但 `scripts/ops-libs.test.cjs:185` 是直接 `require('../data-sync/src/merkleBuilder')`。

而 `data-sync/src/merkleBuilder.js:27` 是裸的 `const { ethers } = require('ethers');`。

`data-sync` 不在 workspace 内，CI 的 `test` job 只做根 `pnpm install`，不会安装 `data-sync/node_modules`；Node 从 `data-sync/src/` 向上解析不到 `ethers`，该用例会以 `MODULE_NOT_FOUND` 失败。

同一文件其余依赖均可解析：`scripts/lib/merkle.js:23` 的 `const { ethers } = requireDep('ethers');` 与 `scripts/lib/asn1.js:21` 的同名语句都走 `requireDep`，`scripts/build-merkle-tree.js:35` 的 `require('./lib/merkle')` 只引本地模块。

### 60.2.5 仓库既有的环境缺口处理写法

`scripts/lib/ops.test.cjs:221` 的 `signature strings are converted to selectors` 用例在 ethers 不可解析时不会失败。

它走的是 `scripts/lib/ops.test.cjs:226` 的 `t.skip('ethers is not resolvable in this environment');`。

## 60.3 缺陷清单

| 编号 | 级别 | 描述 |
|---|---|---|
| P2-1 | P2 | 4 个根级测试文件共 28 个用例从未被任何 workflow 执行 |
| P2-2 | P2 | `scripts/ops-libs.test.cjs` 若原样加入 CI，会因跨包依赖在 CI 上失败 |
| P3-1 | P3 | `ci.yml` 行内注释「8 用例」与实测 23 用例不符 |

## 60.4 修法

### 60.4.1 ci.yml

`.github/workflows/ci.yml:56` 的 `上链前链/合约代码闸门的离线回归` 注释改为「23 用例」，并补充说明 ethers 不可解析时该用例自动 skip。

`.github/workflows/ci.yml:66` 新增一条 `node --test` 步骤，一次执行 4 个根级测试文件。

### 60.4.2 ops-libs 的环境守卫

`scripts/ops-libs.test.cjs:182` 的 `merkle: 与 data-sync/src/merkleBuilder.js 的实现结果一致` 用例改为先 `try` 加载 data-sync 实现。

失败时只对「`MODULE_NOT_FOUND` 且缺失模块名为 `ethers`」这一种已知环境缺口 skip，见 `scripts/ops-libs.test.cjs:193` 的 `t.skip('data-sync deps are not installed in this environment');`。

其余错误（模块路径写错、导出缺失、语法错误）一律在 `scripts/ops-libs.test.cjs:196` 的 `throw err;` 重新抛出，不掩盖真实故障。

## 60.5 验证

| 项 | 结果 |
|---|---|
| `node --check scripts/ops-libs.test.cjs` | exit 0 |
| `node --test scripts/lib/ops.test.cjs` | 23 / 23 通过 |
| `node --test` 四个根级测试文件合并调用 | 28 / 28 通过，exit 0 |
| 守卫判据三情形探针 | 裸 `require('ethers')` 判 SKIP；模块路径缺失判 RETHROW；模块内部抛错判 RETHROW |
| skip 分支真实触发（临时用例） | tests 1 / pass 0 / fail 0 / skipped 1，exit 0 |
| `ci.yml` pyyaml 解析 | 7 个 job 完整，`test` job 由 7 步增至 8 步 |
| `ci.yml` 编码 | LF，CRLF 0，无 BOM，结尾换行 |

## 60.6 行为变更

1. CI 的 `test` job 由 7 步增至 8 步，新增 28 个用例的执行。

2. `scripts/ops-libs.test.cjs` 的跨实现一致性用例在 data-sync 依赖缺失时 skip。该文件此前完全不在 CI 中，故不构成覆盖回退。

## 60.7 未改动与仍待拍板

1. 未在 CI 中安装 data-sync 依赖。理由：`npm ci` 加 prisma 会进入关键路径，且本机无 Docker、无 ubuntu 环境，无法验证该改动在 CI 上的实际行为。

2. 未改动 `data-sync/src/merkleBuilder.js:27` 的裸 `require('ethers')` —— 它在 data-sync 自身语境下是正确的。

3. Vercel 令牌仍未验证，与本 findings 无关。

4. 本轮加的环境守卫只覆盖 data-sync 加载这一处，即 `scripts/ops-libs.test.cjs:185` 的 `require('../data-sync/src/merkleBuilder')`。

5. `scripts/ops-libs.test.cjs:20` 是模块顶层的 `const { ethers } = requireDep('ethers');`，若它解析失败，整个文件会加载失败而不是 skip。

6. CI 侧可解析：`pnpm-lock.yaml:237` 的 `specifier: ^6.16.0` 表明 `apps/contracts` 是根 workspace importer，根 `pnpm install` 会装出 `apps/contracts/node_modules/ethers`。
