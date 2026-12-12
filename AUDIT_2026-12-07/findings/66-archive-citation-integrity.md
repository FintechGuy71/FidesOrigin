# findings/66 — 归档引用完整性全量核验（首次覆盖 findings 01–58）

**日期**：2026-12-10（UTC）

**范围**：`AUDIT_2026-12-07/` 全部 65 份 findings 与 `SUMMARY.md` 全部章节。

**本轮改动**：无产品代码改动。新增本文件与 `SUMMARY.md` 的第 56 节。

## 66.0 结论

归档的核心承诺是「每条发现给出文件行号加代码原文，作为可核验依据」。此前只有 findings 59–65 与 SUMMARY 的第 42–53 节做过机器核验，结论是 mismatch 为零。本轮首次用同一判据覆盖全部 65 份 findings 与 SUMMARY 全章节，结果如下。

**下表是修复前的基线。** 本轮随后修复了其中候选行唯一的 218 条，修复后的分类见 66.7。

| 分类 | 条数 | 占比 | 含义 | 可否修复 |
| --- | --- | --- | --- | --- |
| pass | 1436 | 26.1% | needle 就在引用行区间内 | 无需 |
| noNeedle | 1407 | 25.6% | 该归档行没有可判定的代码片段 | 需补写证据 |
| relocatable | 1213 | 22.1% | needle 仍在该文件里，但行号已变 | 改号可修 |
| needleGone | 819 | 14.9% | 被引用的代码在该文件里任何位置都不存在 | 不可机械修复 |
| 越界 | 96 | 1.7% | 引用行超出文件当前长度 | 需重新取证 |
| 无法解析 | 521 | 9.5% | basename 歧义、文件不存在或第三方路径 | 需补全路径或本就不可核验 |
| 合计 | 5492 | 100% | | |

findings 合计 4741 条引用，SUMMARY 合计 751 条引用。

## 66.1 分界非常清晰

**完全可核验（relocatable、needleGone、越界、无法解析四项全为 0）** —— findings 共 10 份：32-vercel-deploy-blocker-and-proxy、34-contract-p2p3-batch-c3、58-root-scripts-chain-guard、59-root-scripts-deprecated-addresses、60-root-script-tests-ci-coverage、61-supplementary-review-no-new-defects、62-coverage-completeness-and-audit-artifacts、63-backend-n-plus-1-and-response-model、64-backend-lint-debt-and-ci-gap、65-test-sweep-and-blockscout-pending-500。

**存在失效** —— findings 共 55 份，SUMMARY 中除第 42–53 节与第 54、55 节（无引用）以外的章节。

也就是说：采用「每行一个引用加同行必须有代码片段」约定之后写出的归档完全可核验，此前的归档从未在该判据下被机器核验过。

### 66.1.1 逐 findings 分布

| findings | 引用 | pass | noNeedle | relocatable | needleGone | 越界 | 无法解析 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 01-contracts-core | 73 | 25 | 14 | 25 | 6 | 2 | 1 |
| 02-contracts-oracle-layers-facets | 89 | 18 | 31 | 28 | 7 | 5 | 0 |
| 03-contracts-examples-mocks-config | 38 | 2 | 24 | 5 | 7 | 0 | 0 |
| 04-contracts-deploy-ops-scripts | 72 | 7 | 18 | 40 | 7 | 0 | 0 |
| 05-contracts-test-suite | 93 | 16 | 39 | 26 | 11 | 0 | 1 |
| 06-backend-core-security | 152 | 13 | 59 | 29 | 21 | 0 | 30 |
| 07-backend-controllers-models | 101 | 9 | 37 | 7 | 19 | 0 | 29 |
| 08-data-publisher-collectors | 181 | 14 | 40 | 66 | 28 | 7 | 26 |
| 09-data-publisher-config-secrets-ops | 67 | 1 | 30 | 4 | 19 | 1 | 12 |
| 10-backend-ops-config-tests | 86 | 9 | 38 | 16 | 9 | 0 | 14 |
| 11-backend-services-repositories | 108 | 5 | 39 | 38 | 19 | 0 | 7 |
| 12-data-publisher-core | 60 | 7 | 13 | 21 | 18 | 0 | 1 |
| 13-data-sync-utils-backup-chainlink | 112 | 8 | 51 | 26 | 18 | 0 | 9 |
| 14-data-sync-scripts-tests-ops | 93 | 3 | 37 | 11 | 38 | 1 | 3 |
| 15-apps-api-gateway | 118 | 17 | 18 | 54 | 27 | 2 | 0 |
| 16-data-sync-adapters-syncers | 107 | 11 | 65 | 17 | 8 | 5 | 1 |
| 17-packages-sdk-client | 143 | 5 | 59 | 26 | 37 | 3 | 13 |
| 18-sdk-onchain-examples | 136 | 23 | 41 | 46 | 22 | 1 | 3 |
| 19-packages-shared-config | 62 | 9 | 5 | 24 | 16 | 0 | 8 |
| 20-data-sync-services | 248 | 9 | 96 | 52 | 63 | 1 | 27 |
| 21-root-scripts-ops | 135 | 8 | 88 | 19 | 4 | 11 | 5 |
| 22-ci-workflows-root-config | 43 | 8 | 8 | 9 | 18 | 0 | 0 |
| 23-data-sync-main-sync-chain | 177 | 17 | 45 | 57 | 44 | 1 | 13 |
| 24-archive-k8s-monitoring-windows | 120 | 9 | 39 | 53 | 10 | 4 | 5 |
| 25-guard-sdk-mempool-subgraph-forta | 277 | 32 | 89 | 61 | 73 | 10 | 12 |
| 26-main-session-serial-fixes | 18 | 8 | 6 | 2 | 2 | 0 | 0 |
| 27-live-sepolia-deployment-and-p0h | 43 | 9 | 2 | 10 | 21 | 0 | 1 |
| 28-datasync-unit23-p1-fixes | 9 | 3 | 1 | 1 | 4 | 0 | 0 |
| 29-full-status-rebuild-and-p2p3-verification | 37 | 14 | 0 | 14 | 8 | 0 | 1 |
| 30-openapi-contract-and-gateway-pagination | 49 | 15 | 5 | 6 | 0 | 0 | 23 |
| 31-contract-p2p3-batch-c1 | 19 | 7 | 10 | 1 | 1 | 0 | 0 |
| 32-vercel-deploy-blocker-and-proxy | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| 33-contract-p2p3-batch-c2 | 1 | 0 | 0 | 0 | 1 | 0 | 0 |
| 34-contract-p2p3-batch-c3 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| 35-contract-test-suite-batch-c4 | 46 | 25 | 3 | 10 | 4 | 4 | 0 |
| 36-contract-deploy-ops-batch-d | 18 | 2 | 8 | 5 | 0 | 0 | 3 |
| 37-noncontract-p2p3-triage-and-unit19 | 18 | 8 | 0 | 3 | 1 | 0 | 6 |
| 38-root-scripts-ops-batch | 16 | 5 | 7 | 2 | 2 | 0 | 0 |
| 39-unit24-k8s-monitoring-windows | 9 | 4 | 1 | 2 | 1 | 0 | 1 |
| 40-unit25-guard-sdk-mempool-subgraph-forta | 6 | 2 | 3 | 0 | 1 | 0 | 0 |
| 41-unit20-data-sync-services | 38 | 8 | 8 | 18 | 3 | 0 | 1 |
| 42-unit13-data-sync-utils-backup-chainlink | 41 | 15 | 2 | 19 | 4 | 0 | 1 |
| 43-unit22-ci-root-config | 4 | 0 | 0 | 3 | 1 | 0 | 0 |
| 44-unit14-data-sync-scripts-tests-ops | 76 | 24 | 9 | 26 | 17 | 0 | 0 |
| 45-network-unlock-batch | 16 | 1 | 9 | 3 | 3 | 0 | 0 |
| 46-unit09-data-publisher-config-secrets-ops | 30 | 5 | 8 | 2 | 8 | 1 | 6 |
| 47-unit10-backend-ops-config-tests | 48 | 10 | 9 | 10 | 7 | 2 | 10 |
| 48-unit06-backend-core-security | 36 | 9 | 1 | 3 | 5 | 0 | 18 |
| 49-unit07-backend-controllers-models | 50 | 16 | 1 | 8 | 0 | 0 | 25 |
| 50-unit08-data-publisher-collectors | 25 | 2 | 0 | 6 | 3 | 13 | 1 |
| 51-unit11-backend-services-repositories | 38 | 14 | 10 | 5 | 5 | 0 | 4 |
| 52-unit12-data-publisher-core | 112 | 39 | 13 | 28 | 21 | 0 | 11 |
| 53-unit15-apps-api-gateway | 150 | 71 | 18 | 19 | 24 | 13 | 5 |
| 54-unit16-data-sync-adapters-syncers | 113 | 58 | 1 | 29 | 24 | 1 | 0 |
| 55-unit17-packages-sdk-client | 230 | 106 | 41 | 17 | 23 | 4 | 39 |
| 56-unit18-onchain-sdk-and-legacy | 162 | 37 | 17 | 42 | 9 | 0 | 57 |
| 57-unit23-data-sync-main-sync-chain | 126 | 92 | 12 | 9 | 13 | 0 | 0 |
| 58-root-scripts-chain-guard | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| 59-root-scripts-deprecated-addresses | 89 | 76 | 13 | 0 | 0 | 0 | 0 |
| 60-root-script-tests-ci-coverage | 24 | 24 | 0 | 0 | 0 | 0 | 0 |
| 61-supplementary-review-no-new-defects | 15 | 15 | 0 | 0 | 0 | 0 | 0 |
| 62-coverage-completeness-and-audit-artifacts | 76 | 76 | 0 | 0 | 0 | 0 | 0 |
| 63-backend-n-plus-1-and-response-model | 32 | 32 | 0 | 0 | 0 | 0 | 0 |
| 64-backend-lint-debt-and-ci-gap | 14 | 14 | 0 | 0 | 0 | 0 | 0 |
| 65-test-sweep-and-blockscout-pending-500 | 16 | 16 | 0 | 0 | 0 | 0 | 0 |

### 66.1.2 逐 SUMMARY 章节分布

| 章节 | 引用 | pass | noNeedle | relocatable | needleGone | 越界 | 无法解析 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 3 | 8 | 4 | 0 | 4 | 0 | 0 | 0 |
| 5 | 36 | 20 | 0 | 13 | 1 | 0 | 2 |
| 8 | 3 | 2 | 0 | 1 | 0 | 0 | 0 |
| 9 | 2 | 1 | 0 | 1 | 0 | 0 | 0 |
| 10 | 7 | 1 | 0 | 0 | 4 | 0 | 2 |
| 11 | 1 | 0 | 0 | 0 | 0 | 0 | 1 |
| 12 | 1 | 1 | 0 | 0 | 0 | 0 | 0 |
| 13 | 2 | 1 | 0 | 1 | 0 | 0 | 0 |
| 14 | 3 | 1 | 0 | 0 | 0 | 0 | 2 |
| 18 | 4 | 0 | 0 | 2 | 2 | 0 | 0 |
| 19 | 5 | 0 | 2 | 0 | 1 | 0 | 2 |
| 20 | 1 | 1 | 0 | 0 | 0 | 0 | 0 |
| 21 | 4 | 1 | 3 | 0 | 0 | 0 | 0 |
| 22 | 5 | 0 | 2 | 0 | 2 | 0 | 1 |
| 23 | 2 | 1 | 0 | 0 | 1 | 0 | 0 |
| 24 | 5 | 0 | 3 | 2 | 0 | 0 | 0 |
| 25 | 11 | 7 | 2 | 2 | 0 | 0 | 0 |
| 26 | 2 | 0 | 0 | 0 | 1 | 0 | 1 |
| 27 | 1 | 0 | 1 | 0 | 0 | 0 | 0 |
| 28 | 24 | 4 | 6 | 6 | 6 | 0 | 2 |
| 29 | 6 | 0 | 6 | 0 | 0 | 0 | 0 |
| 30 | 3 | 1 | 0 | 1 | 0 | 0 | 1 |
| 32 | 5 | 0 | 2 | 0 | 0 | 0 | 3 |
| 33 | 1 | 0 | 0 | 0 | 1 | 0 | 0 |
| 35 | 25 | 1 | 2 | 3 | 4 | 0 | 15 |
| 36 | 16 | 9 | 1 | 5 | 1 | 0 | 0 |
| 37 | 41 | 22 | 3 | 9 | 4 | 2 | 1 |
| 38 | 67 | 23 | 3 | 31 | 4 | 1 | 5 |
| 39 | 138 | 58 | 2 | 33 | 11 | 1 | 33 |
| 40 | 55 | 4 | 13 | 19 | 2 | 0 | 17 |
| 41 | 92 | 3 | 63 | 17 | 9 | 0 | 0 |
| 42 | 6 | 3 | 3 | 0 | 0 | 0 | 0 |
| 43 | 69 | 37 | 32 | 0 | 0 | 0 | 0 |
| 44 | 20 | 20 | 0 | 0 | 0 | 0 | 0 |
| 45 | 44 | 29 | 15 | 0 | 0 | 0 | 0 |
| 46 | 7 | 5 | 2 | 0 | 0 | 0 | 0 |
| 47 | 3 | 3 | 0 | 0 | 0 | 0 | 0 |
| 48 | 4 | 4 | 0 | 0 | 0 | 0 | 0 |
| 49 | 5 | 5 | 0 | 0 | 0 | 0 | 0 |
| 50 | 7 | 7 | 0 | 0 | 0 | 0 | 0 |
| 51 | 4 | 4 | 0 | 0 | 0 | 0 | 0 |
| 52 | 4 | 4 | 0 | 0 | 0 | 0 | 0 |
| 53 | 2 | 2 | 0 | 0 | 0 | 0 | 0 |

## 66.2 为什么 needleGone 不能用改号掩盖

样例：findings/01 把鉴权条件 `msg.sender == from || hasRole(OPERATOR_ROLE, msg.sender)` 引用为 `ComplianceEngine.sol` 的第 246 至 247 行。该表达式在当前仓库的**任何 Solidity 源码里都不存在** —— 它只出现在归档文本、`apps/contracts/scripts/` 下三处注释，以及 `apps/contracts/REAUDIT_REPORT_2026-07-26.md`。

代码被后续修复改写了。此时只有两种可能：

1. 缺陷已被修掉 —— 该发现已经过期，应标注为已解决，而不是把引用改到别处。
2. 代码被改写成等价但不同的写法 —— 引用应改为新写法，但这属于重新取证，不是改行号。

把这类引用机械改号，会让「证据已不存在」显示为「证据已核验」，比诚实的失效标记更糟。

## 66.3 为什么 relocatable 也不宜自动改号（已量化）

对 1213 条 relocatable 逐条统计候选行数（该归档行的全部 needle 在目标文件中命中行的并集）：

| 候选行数 | 条数 | 占比 |
| --- | --- | --- |
| 恰好 1 行 | 221 | 18.2% |
| 多行 | 992 | 81.8% |

样例：`ComplianceEngine.sol` 原引用第 246 至 247 行，候选 26 行；`FidesCompliance.sol` 原引用第 418 行，候选 34 行；`validAddress` 在 `RiskRegistry.sol` 与 `ComplianceEngine.sol` 各有 14 至 18 个候选。

更麻烦的是，候选行数多并不只是「选哪一行」的问题。归档行的 needle 是该行**全部**反引号片段，其中既有精确的代码表达式，也有 `FidesCompliance` 这类短标识符。当精确表达式已被改写消失、只剩短标识符还能命中时，这条引用在技术上「可改号」，但改完指向的已不是原来的证据。

改完之后核验器会判定为 pass，而核验器**既无法发现选错了哪一处，也无法发现证据已被替换成更弱的片段**。因此本轮不做自动改号。

## 66.4 根因

- findings 01–58 写于「每行一个引用加同行必须有代码片段」这条约定确立之前，大量引用写在散文句子里，同行没有可判定的代码片段。
- 源码在审计期间被大量修改：与审计前快照相比，`backend` 有 40 个 Python 文件内容变化、12 个新增；`apps/contracts`、`data-sync`、`data-publisher` 同样被改。行号因此漂移，部分代码被改写或移除。

## 66.5 对交付物的影响

- findings 59–65 与 SUMMARY 第 42–55 节的证据完整、可机器核验。
- findings 01–58 与 SUMMARY 第 1–41 节的证据**部分失效**：1213 条可改号修复，819 条需重新取证，521 条需补全路径或本就不可核验，1407 条需补写代码片段。
- 未修复条目的「未修」结论本身仍然成立（没有声称修掉），但其依据需要重新取证才能复核。

## 66.6 待决策

1. **是否执行归档修复** —— 涉及约 3960 条引用的改写与重新取证，工作量显著，且需要逐条判断「缺陷是否已被后续修复解决」。本轮未执行。
2. **是否接受现状并只在交付说明中标注** —— 即把 findings 01–58 标为「证据部分失效，需重新取证」。

## 66.7 2026-12-10 修复记录：218 条候选行唯一的引用已改号

### 66.7.1 修复范围与判据

只修复「候选行恰好 1 行」的引用。判据是该归档行的全部 needle 在目标文件中的命中行并集恰好只有 1 行，因此不存在选错位置的可能。

共修复 **218 条**，涉及 **45 个归档文件**（其中 `SUMMARY.md` 19 条）。改号只替换行号数字，不增删归档行，因此归档自身的行号不变。

### 66.7.2 修复效果

| 分类 | 基线 | 第一轮（改号 218 条） | 第二轮（补路径 154 条加改号 24 条） | 最终 |
| --- | --- | --- | --- | --- |
| pass | 1436 | 1654 | 加 130 | 1784 |
| relocatable | 1213 | 995 | 加 79 | 1074 |
| needleGone | 819 | 819 | 加 4 | 823 |
| 越界 | 96 | 96 | 加 5 | 101 |
| noNeedle | 1407 | 1407 | 加 8 | 1415 |
| 无法解析 | 521 | 521 | 减 226 | 295 |

第二轮的增量全部来自**此前无法解析、因而根本没被分类**的引用：补全路径后它们才第一次进入分类，所以 needleGone 与越界的上升不是回归，而是新暴露。

### 66.7.3 首轮尝试引入的 3 条回归，已回退

首轮应用了 221 条，其中 3 条未转成 pass，已全部回退：

- `05-contracts-test-suite.md` 第 518 行的裸引用（区间 26 至 27）—— 该引用本身就是该行的 needle，改号后 needle 文本随之改变，自然不再匹配。
- `10-backend-ops-config-tests.md` 第 298 行与 `SUMMARY.md` 第 554 行 —— 改号时保留了原区间宽度，新区间超出目标文件长度（283 对 242、274 对 273）。

回退后复核确认：只有 pass 与 relocatable 两项变化，**无任何回归**。

### 66.7.4 未修复的部分

- relocatable 剩余 1074 条：候选行多行，自动选位只是启发式，且核验器无法发现选错。
- needleGone 823 条：证据已被后续修复改写或移除，需逐条判定「缺陷已修」还是「代码被改写」。
- noNeedle 1415 条：需补写可判定的代码片段。
- 无法解析 295 条：basename 歧义 236、文件不存在 49、第三方路径 10。

## 66.8 第二轮：把可消歧的 basename 引用补成完整相对路径

### 66.8.1 判据

对 462 条 basename 歧义引用逐条判定：把该归档行的全部 needle 拿去每个同名候选文件里搜，只有恰好 1 个候选命中的才算可消歧。

| 判定 | 条数 |
| --- | --- |
| 恰好 1 个候选命中（可消歧） | 228 |
| 多个候选命中（无法判定） | 108 |
| 无候选命中 | 54 |
| 该行没有可用 needle | 72 |

已补全其中 **154 条**（26 个归档文件），其余 74 条可消歧引用在该行同时存在多个引用、路径插入会改变同行的 needle 归属，本轮未动。

### 66.8.2 补路径后新暴露的引用

补全路径后，这些引用第一次变得可解析，随即进入分类：其中 106 条直接成为 pass，103 条成为 relocatable（已再走一轮唯一候选改号，净增 24 条 pass），其余落入 needleGone 与越界。

### 66.8.3 文件不存在的 49 条

绝大多数指向第三方库（ethers、winston、hardhat、node-cron 的 node_modules 路径），本就不该由本仓核验。真正属于本仓的有两类：

- `k8s/sealed-secret-template.yaml` —— 仓库里的实际文件名是 `sealed-secret-template.yaml.template`，归档引用的是渲染后的名字。
- `overlay/production/configmap-patch.yaml`、`aggregated-risk-data.json`、`sanctions-blacklist.json`、`address-labels-master.json`、`risk-database.json` —— 仓库内不存在，属运行期产物或尚未提交的文件。

### 66.8.4 确定性振荡的 3 条

有 3 条引用在「唯一候选改号」与「改完复核」之间反复：改号脚本每次都判定它们可修，复核脚本每次都判定改完不通过，因此最终保持原状。根因分别是引用本身即该行 needle（改号会改掉 needle 文本），以及保留原区间宽度后超出目标文件长度。这 3 条已排除在自动修复之外。
