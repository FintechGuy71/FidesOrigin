# 审查单元 37：非合约单元 P2/P3 全量分诊 + findings/19 收口

本文件记录两件事：

1. `findings/19-packages-shared-config.md` 的 6 条 P2/P3 逐条核实与收口；
2. `findings/06–25`（非合约单元）P2/P3 的**全量分诊**，给出真实剩余工作量。

## 1. 为什么现在做这件事

SUMMARY §2 记录：P0 / P1 已全量核实，合约 P2/P3（findings/01–05）已核实并修复，
但**非合约单元（findings/06–25）的 P2/P3 从未核实**。此前的口径是「约 308 条」，
本轮用脚本实测为 **319 条**（P2=205 / P3=114）。

## 2. findings/19 逐条结论（6 条 P2/P3）

方法：按**当前磁盘代码**逐条取证（`文件:行号 + 代码原文`），不采信归档状态。

| # | 条目 | 归档状态 | 实际状态 | 依据（当前代码） |
|---|---|---|---|---|
| P2-1 | `createSigner` 丢弃 provider | 未核实 | **ALREADY_FIXED** | `KmsSigner.ts:452-455` 现为 `config?.providerInstance ?? (config?.rpcUrl ? new ethers.JsonRpcProvider(config.rpcUrl) : undefined)`；AWS 模式在 `:478-484` 无 provider 时**立即 throw** |
| P2-2 | `ADDRESS_LENGTHS` / `ADDRESS_PREFIXES` 缺 `sepolia` | 未核实 | **ALREADY_FIXED** | `constants/index.ts:292` 与 `:306` 均已补 `sepolia`；SDK 镜像 `packages/sdk/src/_shared.ts:35` / `:49` 同步补齐 |
| P2-3 | 两套链注册表分叉 + 非 EVM 负数哨兵 | 未核实 | **FIXED（本轮收口）** | 哨兵已改 `null`（`packages/shared/src/constants/index.ts:27`）；`hardhat: 31337` 已补（`:27`）；`chainId <= 0n` 守卫已加（`KmsSigner.ts:113`）；**缺失的漂移闸门本轮补上**，见 §3 |
| P2-4 | 测试套件钉死 68 字节形状、从不跑 `signTransaction` | 未核实 | **ALREADY_FIXED** | `KmsSigner.test.ts:511` 真跑 `signTransaction` → `:525` `ethers.Transaction.from(raw)` → `:531` `recoverAddress`；`:537` legacy type-0 EIP-155 绑定；`:570-575` `signMessage` 恒 65 字节 + `verifyMessage` 还原 |
| P3-1 | `RISK_LEVEL_ORDER` 缺 `unknown` | 未核实 | **ALREADY_FIXED** | `constants/index.ts:159-165` 现为 `RiskLevel[]` 且含 `'unknown'` |
| P3-2 | `isValidEthereumAddress` 放过坏的 EIP-55 | 未核实 | **ALREADY_FIXED** | `packages/shared/src/constants/index.ts:325-334` 形状校验后交给 `getAddress()` 复核 |

**findings/19 的 6 条 P2/P3 现为：5 ALREADY_FIXED + 1 FIXED（本轮）= 0 STILL_PRESENT。**

### 2.1 一处刻意的判断（可被推翻）

`CHAIN_IDS` 含 `hardhat`，但 `Chain` 联合类型与 5 张展示/地址表（`CHAIN_NAMES` /
`CHAIN_CURRENCIES` / `CHAIN_EXPLORERS` / `ADDRESS_LENGTHS` / `ADDRESS_PREFIXES`）**都不含 `hardhat`**。

本轮**没有**给公开 `Chain` 联合类型加 `'hardhat'`，理由是证据：

- `packages/sdk/src/react.ts:110` 有 `const CHAIN_TO_CHAIN_ID: Record<Chain, number>` ——
  这是对 `Chain` 的**全量映射**，加成员会直接编译失败；
- `packages/ui`（**本次审查范围外，不得修改**）也依赖 `Chain`，加成员可能让它的穷尽分支编译失败；
- 语义上两者本就可以不同：`SUPPORTED_CHAINS` 是**部署工具链**支持的链（含本地 hardhat），
  `Chain` 是**风控 API / SDK** 支持的链（本地链没有风控后端）。

因此本轮改为实现报告自己给出的另一条修法（选项 b）：加自动化漂移闸门，见 §3。
若认为 `hardhat` 应当进入 `Chain`，那是一次**公开 API 类型加宽**，需要连带改
`packages/sdk/src/react.ts:110` 并验证 `packages/ui` / `apps/web` 的构建 —— 需明确授权。

## 3. 本轮新增：链注册表漂移闸门

新建 `packages/shared/src/constants/chains-drift.test.ts`（6 个测试），断言：

1. `SUPPORTED_CHAINS` 非空（防闸门空转）；
2. `CHAIN_IDS` 覆盖 `SUPPORTED_CHAINS` 的每个链且 chain id 一致；
3. `CHAIN_IDS` 不含非正数哨兵（`-1` / `-2` 回归闸门）；
4. 5 张展示/地址表的**键集合必须彼此完全一致** —— 这正是 sepolia 当初的失效形态
   （`CHAIN_NAMES` 有 sepolia，`ADDRESS_LENGTHS` 没有）；
5. `CHAIN_IDS` 必须覆盖所有展示/地址表的键；
6. EVM 链的地址约束必须是 42 长度 + `0x` 前缀。

零依赖跨包：`packages/config/src/chains.ts` 没有任何 import，可按相对路径直接引入；
`packages/shared/tsconfig.json` 只 `include: ["src/**/*"]` 且 `exclude: ["**/*.test.ts"]`，
因此该 import **不进入 tsc 构建产物**。

**实跑**：`packages/shared` 全量 vitest → `Test Files 2 passed (2) / Tests 41 passed (41)`，
`VITEST_EXIT=0`（此前只有 1 个测试文件）。

**负例对照**（证明闸门真的会咬人）：临时从 `ADDRESS_LENGTHS` 摘掉 `sepolia` 键后重跑 →
`src/constants/chains-drift.test.ts (6 tests | 2 failed)`，`VITEST_EXIT=1`，
失败项为「展示/地址表的键集合必须彼此完全一致」与「EVM 链的地址约束必须是 42 长度 + 0x 前缀」。
随后**逐字节还原**（还原前后文件长度均为 12975，`fileIdenticalAfterRestore=true`），
复跑恢复 `41 passed`。

## 4. findings/06–25 的 P2/P3 全量分诊

方法：`triage-p2p3.cjs` 解析每份报告的 `### [P2]` / `### [P2-n]` / `### [P3]` / `### [P3-n]`
小节，收集节内所有反引号文件路径，检查文件是否存在、以及是否带
`[FIX 2026-12-08]` / `[AUDIT FIX 2026-12-08]` / `2026-12-09` 修复标记。

| 单元 | P2 | P3 | 合计 | 无文件引用 | 带修复标记 |
|---|---|---|---|---|---|
| 06 backend-core-security | 10 | 4 | 14 | 0 | 14 |
| 07 backend-controllers-models | 12 | 7 | 19 | 0 | 17 |
| 08 data-publisher-collectors | 13 | 5 | 18 | 0 | 6 |
| 09 data-publisher-config-secrets-ops | 8 | 8 | 16 | 0 | 4 |
| 10 backend-ops-config-tests | 10 | 4 | 14 | 1 | 2 |
| 11 backend-services-repositories | 9 | 6 | 15 | 0 | 14 |
| 12 data-publisher-core | 5 | 4 | 9 | 0 | 3 |
| 13 data-sync-utils-backup-chainlink | 16 | 7 | 23 | 0 | 5 |
| 14 data-sync-scripts-tests-ops | 12 | 6 | 18 | 1 | 10 |
| 15 apps-api-gateway | 7 | 6 | 13 | 0 | 7 |
| 16 data-sync-adapters-syncers | 12 | 5 | 17 | 0 | 15 |
| 17 packages-sdk-client | 10 | 6 | 16 | 0 | 7 |
| 18 sdk-onchain-examples | 7 | 7 | 14 | 0 | 4 |
| 19 packages-shared-config | 4 | 2 | 6 | 0 | 6 |
| 20 data-sync-services | 21 | 14 | 35 | 0 | 15 |
| 21 root-scripts-ops | 7 | 2 | 9 | 4 | 0 |
| 22 ci-workflows-root-config | 9 | 6 | 15 | 2 | 2 |
| 23 data-sync-main-sync-chain | 14 | 2 | 16 | 0 | 10 |
| 24 archive-k8s-monitoring-windows | 8 | 6 | 14 | 0 | 0 |
| 25 guard-sdk-mempool-subgraph-forta | 11 | 7 | 18 | 0 | 0 |
| **合计** | **205** | **114** | **319** | **8** | **141** |

### 4.1 这张表能说明什么、不能说明什么

**能说明**：真实条目数是 319（此前口径「约 308」），以及修复密度在单元之间极不均匀 ——
06 / 07 / 11 / 16 / 19 几乎全带标记，21 / 24 / 25 **一条标记都没有**。

**不能说明**：标记 ≠ 已修。findings/19 就是反例：6 条全部带标记，但 P2-3 实为 PARTIAL，
本轮才收口。因此 141 条「带标记」仍需逐条核实，178 条「无标记」大概率仍未修。

**8 条「无文件引用」**：引用的是目录、compose 文件或配置块而非单个源文件（如
09 的「base image 未 digest-pin」、10 的「依赖卫生」、14 的「API key 明文入库」），
需要人工判读，分诊脚本无法覆盖。

## 5. 状态汇总

- findings/19：**6/6 闭环**（5 ALREADY_FIXED + 1 FIXED），0 STILL_PRESENT。
- 新增 1 个漂移闸门测试文件（6 个测试），负例对照证明有效，源文件已逐字节还原。
- findings/06–25 P2/P3：**319 条**，本轮闭环 6 条，**剩余 313 条未逐条核实**。
- 与用户「全部，含 P3」指令的偏离：本轮只完成了 319 条中的 6 条，此处明确披露。
