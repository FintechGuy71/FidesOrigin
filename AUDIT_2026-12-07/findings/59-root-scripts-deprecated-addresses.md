# 审查单元 21 补修（续）+ 单元 08 补修：硬编码地址实为注册表 `deprecated` 段 —— 链上取证与全仓废弃地址清理

> 对应 `findings/21-root-scripts-ops.md`（根 scripts 硬编码合约地址）、`findings/08-data-publisher-collectors.md`
> 的 **P1**（FATF publisher 地址）与 `findings/38-root-scripts-ops-batch.md` 的 P2（零地址默认值）。
> 归档时间：2026-12-10。SUMMARY 对应章节：**§45**。
> 本轮**未执行任何链上写操作**；只做 `eth_chainId` / `eth_getCode` / `eth_call` 只读查询。

## 一、链上只读取证（Sepolia，chainId 11155111）

RPC `https://ethereum-sepolia-rpc.publicnode.com`，经 `http://127.0.0.1:7897` 代理；`eth_chainId` 返回 11155111。

### 1.1 三个 QuarantineVault 候选地址

| 地址 | 仓库内身份 | 代码字节 | `getRecordCount()` | `allRecordIds(0)` | `getRecordIdsPaginated(0,1)` | `VERSION()` |
|---|---|---|---|---|---|---|
| `0xF5593e26b2560b9fc71de729EA2D86F979dfd76b` | 注册表 `deprecated.QuarantineVault_v2.1` | 4,680 | **4** | 返回真实记录 id | **revert `data=0x`** | revert |
| `0xa5Db586Fd93F49582405803eaB99C147267EfCbE` | 注册表 `current.QuarantineVault` | 17,769 | 0 | revert「Index out of bounds」 | 空数组 | `2.1.0` |
| `0x6803E163259B07F58111f56423aB0732858196Be` | 注册表 `deprecated.QuarantineVault_preR3` | 17,569 | 0 | revert「Index out of bounds」 | 空数组 | `2.1.0` |

对照组零地址代码字节 **0**，确认探针有效。`0xF5593e26…d76b` 上 `allRecordIds(0)` 返回
`0x119483032660e37542cf9a3f44dd55e914ad0b740d6c55ee9cb277a08374cb91`，是三者中**唯一有隔离记录**的合约。

### 1.2 字节码选择器级取证（根因）

以当前 `QuarantineVault` 编译产物的 **64 个函数 ABI** 为基准，在 `eth_getCode` 返回的字节码里逐个查找 4 字节选择器
（编译产物的 `artifacts` 目录被引用核验器按设计跳过，故此处不给行号）：

| 地址 | 选择器命中 | 选择器缺失 |
|---|---|---|
| `0xF5593e26…d76b` | **18** | **46** |
| `0xa5Db586F…fCbE` | 64 | 0 |
| `0x6803E163…96Be` | 64 | 0 |

`0xF5593e26…d76b` 缺失的关键选择器（均为当前接口）：

- `getRecordIdsPaginated(uint256,uint256)` `0xfa43a61c` —— 这就是 `eth_call` 以空 revert data 失败的直接原因（无匹配函数、无 fallback）
- `releaseFunds(bytes32)` `0xc92ee043`
- `quarantineFunds(address,address,uint256,string)` `0x44c63508`
- `getUserRecords(address)` `0x51096b02`
- `recordIdList(uint256)` `0xff2f75a9` 与 `userRecords(address,uint256)` `0xe85d28b9`
- `VERSION()` `0xffa1ad74` 与 `getStats()` `0xc59d4847`
- 全部 `grant*Role` / `revoke*Role` 便捷函数，以及全部 `emergencyPause` / `withdrawETH` / `batchReleaseFunds` / `claimFunds`

`0xF5593e26…d76b` **实际实现**的 18 个函数：

`AUDITOR_ROLE` `DEFAULT_ADMIN_ROLE` `QUARANTINE_ROLE` `RELEASE_ROLE` `allRecordIds` `batchDeposit` `deposit`
`freezePermanently` `getRecord` `getRecordCount` `getRoleAdmin` `grantRole` `hasRole` `records`
`release(bytes32,address)` `renounceRole` `revokeRole` `supportsInterface`

**结论：`0xF5593e26…d76b` 不是当前 `QuarantineVault` 接口的实现，而是接口小得多的旧代合约；
此前「`getRecordIdsPaginated` 存在却 revert」的疑点就此解除 —— 该函数在字节码里根本不存在。**

## 二、定性 —— 仓库内权威源已给出裁决，无需外部拍板

`packages/config/deployments.json:2` 的 `$comment` 自述为「FidesOrigin 合约地址唯一注册表（G-01 FIX R2）。
所有前端/后端/subgraph/脚本必须从此文件读取，**禁止硬编码**」。

- `packages/config/deployments.json:13` `"QuarantineVault": "0xa5Db586Fd93F49582405803eaB99C147267EfCbE",` —— `current` 段，现行权威
- `packages/config/deployments.json:52` `"deprecated": {`
- `packages/config/deployments.json:53` 该段 `$comment` 写明「历史各代地址，仅供溯源，**禁止新代码引用**」
- `packages/config/deployments.json:61` `"QuarantineVault_v2.1": "0xF5593e26b2560b9fc71de729EA2D86F979dfd76b",`
- `packages/config/deployments.json:72` `"QuarantineVault_preR3": "0x6803E163259B07F58111f56423aB0732858196Be",`

`DEPLOYED.md:70` 的 `QuarantineVault` 行与注册表一致（`0xa5Db586F…fCbE`），并注明「R3 重部署，取代已弃用的 `0x6803E163…96Be`」。
`CONTRACT_DEPLOYMENT_STATUS.md:63` 的 `0xF5593e26b2560b9fc71de729EA2D86F979dfd76b` 行把它记为「2026-05-14 早期版本」。

**因此「哪个地址权威」不再是待拍板项：注册表自身已裁定 `0xF5593e26…d76b` 属 `deprecated` 段且禁止新代码引用。**

## 三、缺陷清单

### P1-1 6 个根脚本硬编码 `deprecated` 段金库地址

| 脚本 | 修复前硬编码 |
|---|---|
| `scripts/update-wallet-vault.js` | `assertEvmAddress('0xF5593e26…d76b', 'QuarantineVault')` |
| `scripts/fix-wallet-vault-role.js` | 同上 |
| `scripts/fix-wallet-release-role.js` | 同上 |
| `scripts/fix-vault-permissions.js` | 同上 |
| `scripts/cleanup-quarantine.js` | `const DEFAULT_VAULT_ADDRESS = '0xF5593e26…d76b';` |
| `scripts/release-all-records.js` | 同上 |

同时违反 `packages/config/deployments.json:2` 的「禁止硬编码」与 `packages/config/deployments.json:53` 的「禁止新代码引用」。

### P1-2 两个释放脚本与其**自身默认地址**接口不兼容 —— 必然崩溃

`scripts/cleanup-quarantine.js` 与 `scripts/release-all-records.js` 的枚举路径是
`vault.getRecordCount()` 然后 `vault.getRecordIdsPaginated(offset, PAGE_SIZE)` 然后 `vault.getRecord(id)`，
释放路径是 `vault.releaseFunds(recordId)`。而默认地址缺 `getRecordIdsPaginated` 与 `releaseFunds` 两个选择器（§1.2），因此：

- `getRecordCount()` 返回 **4**（确有记录），脚本不会走「无记录」早退分支；
- 紧接着的 `getRecordIdsPaginated` 以空 revert data 失败，`listRecords` 抛出，脚本终止；
- 即便枚举成功，`releaseFunds` 也不存在，释放路径同样 revert。

**这两个脚本用自带默认值永远无法完成工作。** 源码侧对应实现见
`apps/contracts/contracts/QuarantineVault.sol:300` 的 `function getRecordIdsPaginated`、
`apps/contracts/contracts/QuarantineVault.sol:430` 的 `function releaseFunds`、
`apps/contracts/contracts/QuarantineVault.sol:273` 的 `function allRecordIds`、
`apps/contracts/contracts/QuarantineVault.sol:754` 的 `function getUserRecords`。

### P1-3 4 个角色脚本会在**废弃合约**上静默完成授权

`update-wallet-vault.js` / `fix-wallet-vault-role.js` / `fix-wallet-release-role.js` / `fix-vault-permissions.js`
只调用 `hasRole` 与 `grantRole`，而这两个选择器（`0x91d14854` / `0x2f2ff15d`）**在 v2.1 合约上存在**（§1.2 的 18 个命中）。
因此脚本会**成功**在已弃用合约上授予 `QUARANTINE_ROLE` / `RELEASE_ROLE` 并打印成功信息，
而生产金库 `0xa5Db586F…fCbE` 上的角色状态毫无变化 —— 典型的静默失败。

### P2-1 两个释放脚本缺链 / 合约代码闸门

§44.3 为 6 个脚本接入了 `assertExpectedChain` 与 `assertContractCode`，而这两个脚本当时被归入
「已被 hardhat 链 id 校验覆盖」（§44.7）。但它们**没有任何地址或代码闸门**，且默认地址指向旧代合约 ——
正是闸门本应拦下的情形。

### P2-2 `data-publisher` 的 FATF 回退地址是 `deprecated` 段地址

`data-publisher/src/fatf-publisher.ts` 原回退字面量 `0x7a41abE5B170085fDe9d4e0a3BaD47A70bAC52bc`
对应 `packages/config/deployments.json:57` 的 `"RiskRegistry_v2.1_proxy": "0x7a41abE5B170085fDe9d4e0a3BaD47A70bAC52bc",`，
而日志文案称其为「the built-in Sepolia RiskRegistry address」。

**严重度判定为 P2 而非 P1**：`data-publisher/src/config.ts:48` 的
`const REQUIRED_ENV_VARS = ['RISK_REGISTRY_ADDRESS', 'FATF_RISK_REGISTRY_ADDRESS'] as const;`
把该变量列为**必填**，模块加载即校验，故回退在正确配置的部署中不可达；属潜伏隐患加误导性日志。

### P2-3 4 个只读诊断脚本硬编码 `deprecated` 段地址且默认零地址

| 脚本 | 废弃地址 | 注册表键 |
|---|---|---|
| `scripts/diagnose-contracts.js` | `0x5028Dc7DA99bf461ed60a226c7CEf0bf7f77BF9A` | `packages/config/deployments.json:70` 的 `CompliantStableCoin_v3.0.4` |
| `scripts/diagnose-contracts.js` | `0xdA4D86D812b4AdF3e0023a6D4b1FF20139abD3b3` | `packages/config/deployments.json:54` 的 `RiskRegistry_v1_direct` |
| `scripts/diagnose-transfer.js` | `0x5028Dc7DA99bf461ed60a226c7CEf0bf7f77BF9A` | 同上 `CompliantStableCoin_v3.0.4` |
| `scripts/diagnose-wallet.js` | `0x5028Dc7DA99bf461ed60a226c7CEf0bf7f77BF9A` | 同上 `CompliantStableCoin_v3.0.4` |
| `scripts/test-transfer-sizes.js` | `0x5028Dc7DA99bf461ed60a226c7CEf0bf7f77BF9A` | 同上 `CompliantStableCoin_v3.0.4` |

这 4 个脚本与 `diagnose-quarantine.js` 的 `WALLET_ADDRESS` / `DEPLOYER_ADDRESS` 默认零地址，诊断输出因此没有意义；
`diagnose-contracts.js` 与 `diagnose-transfer.js` 还把该地址**误标为 TestUSD**。
`scripts/check-balances.js` 没有废弃地址问题，但两个地址同样默认零地址（§44.6 遗留的最后一项），本轮一并修掉。

### P3-1 `docs/MAINNET_LAUNCH_CHECKLIST.md` 未标注已被取代

该文档 `docs/MAINNET_LAUNCH_CHECKLIST.md:295` 的 `当前状态快照` 标题下，
`docs/MAINNET_LAUNCH_CHECKLIST.md:306` 的 `QuarantineVault` 行仍把 `0xF5593e26…d76b` 列为 Sepolia 地址，
而 §7.1 表格列出的全部地址均属 `deprecated` 段，文档自述「版本 v3.0.4 / 最后更新 2026-08-09」。
对照 `SUBGRAPH_STATUS.md:3` 的 `已被取代` 横幅，本文件缺失同类声明。

## 四、修法

### 4.1 `scripts/lib/ops.js` 新增 5 个导出（429 行 / 15,876 B）

- `scripts/lib/ops.js:15` 由只取 `REPO_ROOT` 改为同时取 `REPO_ROOT, requireDep`；`requireDep` **惰性**使用，
  使本模块在加载期仍然零外部依赖 —— CI 的 `node --test scripts/lib/ops.test.cjs` 不需要 ethers
- `scripts/lib/ops.js:260` 的 `const ADDRESS_REGISTRY_PATH` 指向 `packages/config/deployments.json`
- `scripts/lib/ops.js:268` 的 `function loadAddressRegistry` —— 支持 `options.file` 与 `ADDRESS_REGISTRY_FILE`
- `scripts/lib/ops.js:295` 的 `function resolveRegistryAddress` —— 优先级为 `options.env` 环境变量高于 `networks.<network>.current.<name>`；
  命中 `deprecated` 段任一地址即抛错，除非 `ALLOW_DEPRECATED_ADDRESS=1`；`current` 缺失且该名字在 `notDeployed` 段时 fail-loud；
  未知网络与未知合约名均 fail-loud；零地址沿用 `assertEvmAddress` 拒绝
- `scripts/lib/ops.js:361` 的 `function functionSelector` —— 惰性 `requireDep('ethers')` 加 `ethers.id(sig).slice(0, 10)`
- `scripts/lib/ops.js:384` 的 `async function assertContractSelectors` —— 在 `assertContractCode` 之上逐个核对 4 字节选择器
  是否出现在字节码里，缺失即 fail-loud 并点名函数；接受「签名字符串」或「`{signature, selector}` 对象」两种入参
  （后者让离线测试不依赖 ethers）。文档注明**只适用于直部署合约**：代理的字节码是代理自己的分发表，不含实现的选择器。

### 4.2 根 scripts 接入（11 个文件）

| 文件 | 改动 |
|---|---|
| `scripts/update-wallet-vault.js:15` | 硬编码改为 `resolveRegistryAddress`，并打印来源 |
| `scripts/fix-wallet-vault-role.js:15` | 同上 |
| `scripts/fix-wallet-release-role.js:15` | 同上 |
| `scripts/fix-vault-permissions.js:15` | 同上 |
| `scripts/cleanup-quarantine.js:83` | 删 `DEFAULT_VAULT_ADDRESS`，改为必填的 `const vaultRef = resolveRegistryAddress` |
| `scripts/cleanup-quarantine.js:76` | 新增 `await assertExpectedChain(ethers.provider);` |
| `scripts/cleanup-quarantine.js:87` | 新增选择器闸门（4 个必需函数）与钱包代码闸门 |
| `scripts/release-all-records.js:89` | 删 `DEFAULT_VAULT_ADDRESS`，改为必填的 `const vaultRef = resolveRegistryAddress` |
| `scripts/release-all-records.js:81` | 新增链闸门 |
| `scripts/release-all-records.js:92` | 新增选择器闸门与钱包代码闸门 |
| `scripts/diagnose-quarantine.js:15` | `TestUSD` 改注册表解析 |
| `scripts/diagnose-quarantine.js:16` | `QuarantineVault` 改注册表解析 |
| `scripts/diagnose-quarantine.js:10` | 新增 `await assertExpectedChain(provider);`；`WALLET_ADDRESS` 与 `DEPLOYER_ADDRESS` 改必填 |
| `scripts/diagnose-contracts.js:14` | `CompliantStableCoin` 改注册表解析 |
| `scripts/diagnose-contracts.js:62` | `RiskRegistry` 改注册表解析 |
| `scripts/diagnose-contracts.js:36` | 修正误标的 `Testing CompliantStableCoin at` |
| `scripts/diagnose-transfer.js:14` | `CompliantStableCoin` 改注册表解析 |
| `scripts/diagnose-transfer.js:36` | 修正误标的 `Diagnosing CompliantStableCoin at` |
| `scripts/diagnose-wallet.js:93` | `CompliantStableCoin` 改注册表解析 |
| `scripts/test-transfer-sizes.js:14` | `CompliantStableCoin` 改注册表解析 |
| `scripts/check-balances.js` | `DEPLOYER_ADDRESS` 与 `WALLET_ADDRESS` 改必填；新增链闸门与 `RPC_URL` 覆盖 |

两个释放脚本新增的必需函数清单在 `scripts/cleanup-quarantine.js:42` 与 `scripts/release-all-records.js:42` 的
`const REQUIRED_VAULT_FUNCTIONS = [`：`getRecordCount()` `getRecordIdsPaginated(uint256,uint256)` `getRecord(bytes32)` `releaseFunds(bytes32)`。

### 4.3 `data-publisher`

- `data-publisher/src/fatf-publisher.ts:46` 新增模块级常量 `const FALLBACK_RISK_REGISTRY_ADDRESS`，值为注册表 `current.RiskRegistry`；
  `data-publisher/src/fatf-publisher.ts:92` 的 `FALLBACK_RISK_REGISTRY_ADDRESS;` 用它替换原字面量。
  镜像无法在运行时读注册表（Dockerfile 只复制 src 与 scripts 两个目录），故保留字面量并配漂移守卫。
  注释里刻意**不再重复**被取代的十六进制值，以免守卫误报。
- 新增 `data-publisher/tests/audit2026-registry-address.test.js`（61 行 / 2,517 B）：
  `data-publisher/tests/audit2026-registry-address.test.js:37` 的 `the FATF RiskRegistry fallback is the current address`
  断言回退常量等于 `networks.sepolia.current.RiskRegistry`；
  `data-publisher/tests/audit2026-registry-address.test.js:44` 扫描 `src` 下全部 `.ts`，任何出现在 `deprecated` 段的地址都判失败。

### 4.4 文档

`docs/MAINNET_LAUNCH_CHECKLIST.md:3` 新增「已被取代」横幅（该行含 `当前状态快照 (Sepolia)` 字样），
指向 `DEPLOYED.md` 与注册表 current 段。

## 五、验证（本轮实测）

| 项 | 结果 |
|---|---|
| `node --check` 17 个改动 JavaScript 文件 | 全 **EXIT=0** |
| `node --test scripts/lib/ops.test.cjs` | **23 / 23 通过**，0 失败（原 8 项全部保留，新增 15 项） |
| `data-publisher` 的 `tsc --noEmit` | **EXIT=0** |
| `data-publisher` 的 `jest tests/audit2026-registry-address.test.js` | **2 / 2 通过** |
| `data-publisher` 全量 `jest` | **20 套件 / 193 用例全通过**，0 失败 |
| `scripts` 残留 `0xF5593e26…` 与 `DEFAULT_VAULT_ADDRESS` | **0 命中** |
| `data-publisher/src` 残留 `deprecated` 段地址 | **0 命中** |
| 全仓 `deprecated` 段源码级引用 | 36 降到 **30**，剩余 30 处全部为历史或世代专属（见 §八） |

新增的 13 项离线测试覆盖：注册表解析出 `current` 值、环境变量覆盖生效、`deprecated` 地址被拒、
`ALLOW_DEPRECATED_ADDRESS=1` 显式放行、`notDeployed` 条目 fail-loud、未知合约名 fail-loud、未知网络 fail-loud、
零地址被拒、全部必需选择器存在时通过、缺失选择器按函数名报错、空账户在选择器检查前被拒、畸形选择器 fail-loud、
签名字符串转选择器（并断言 `getRecordCount()` 的选择器为 `0xca267f28`，与链上实测一致）。

`data-publisher` 的守卫测试由 `.github/workflows/data-publisher-test.yml:73` 的 `npm test`（等于 `tsc && jest`）承载；
`scripts/lib/ops.test.cjs` 由 `.github/workflows/ci.yml:56` 的 `ops.test.cjs` 步骤承载。

**本轮未执行任何链上写操作。** 所有链上证据均来自只读 `eth_chainId` / `eth_getCode` / `eth_call`。

## 六、行为变更（需知悉）

1. **4 个角色脚本的默认目标合约由 `deprecated.QuarantineVault_v2.1` 变为 `current.QuarantineVault`**
   （`0xF5593e26…d76b` 改为 `0xa5Db586F…fCbE`）。可用 `VAULT_ADDRESS` 覆盖；但若覆盖值落在注册表 `deprecated` 段，
   默认拒绝，需 `ALLOW_DEPRECATED_ADDRESS=1` 显式放行。
   **2 个释放脚本不回退到注册表默认值，`VAULT_ADDRESS` 必填**（见 §九.1）。
2. **4 个角色脚本的写操作目标随之改变** —— 它们原先会在 v2.1 合约上「成功」授权（§P1-3），现在作用于生产金库。
3. **两个释放脚本新增链闸门**：默认期望 Sepolia；不带 `--network` 的本地 hardhat 运行（chainId 31337）会被拒绝。
4. **两个释放脚本新增选择器闸门**：指向旧代合约时改为 fail-loud 并点名缺失函数，而不是空 revert data。
5. **6 个只读诊断脚本（含 `check-balances.js`）的 `WALLET_ADDRESS` 与 `DEPLOYER_ADDRESS` 由默认零地址改为必填**；
   其中 4 个的代币地址由 `CompliantStableCoin_v3.0.4` 改为 `current.CompliantStableCoin`（`0x2245A8FCf6aca017327eA8950Ba510e9596595E9`）。
6. `data-publisher` 的 FATF 回退地址由 `deprecated.RiskRegistry_v2.1_proxy` 改为 `current.RiskRegistry`；
   生产路径（`FATF_RISK_REGISTRY_ADDRESS` 必填）行为不变。

## 七、仍待拍板 / 仍阻塞

1. **v2.1 金库 `0xF5593e26…d76b` 上的 4 条隔离记录如何处置。** 链上 `getRecordCount()` 返回 4、
   `allRecordIds(0)` 返回真实记录 id，但该合约**没有** `releaseFunds` 与 `getRecordIdsPaginated`，
   本仓任何脚本都无法枚举或释放它们。需要用户决定是否写链处理（需 `ADMIN_PRIVATE_KEY` 与 `RELEASE_ROLE`），本轮不做任何写操作。
2. **两个释放脚本在 Sepolia 上仍不可运行。** `packages/config/deployments.json:48` 的 `"CompliantSmartWallet": null,`
   表示该合约未部署，而两个脚本都要求 `WALLET_ADDRESS` 指向一个 `CompliantSmartWallet`（`assertContractCode` 会 fail-loud）。
   这是部署状态问题，不是代码缺陷。
3. **`apps/contracts/scripts` 下 6 个历史升级与部署脚本仍指向 `deprecated` 段地址**（13 处）。
   复核后确认其中 4 个已有 `[DEPRECATED]` 头注释（`fix-deploy-v3.0.4.js` 与 `upgrade-fides-guard.js`
   更在首行 `throw` 硬禁用），仅 `upgrade-r3-propose.js` 与 `upgrade-r3-propose-cut.js` 缺标注 —— 本轮已补。
   它们的 `OLD_FACETS` 是**被替换掉**的 preR3 facet 地址，属历史记录而非配置错误，故不改地址值。
4. **全仓仍有 54 处源码级硬编码 `current` 段地址**（subgraph 的 `subgraph.yaml` 与 `networks.json`、`packages/config/src/chains.ts`、
   `backend/app/config.py`、workflows、data-sync 脚本等）。值正确，属可维护性问题；本轮未做大规模重构。

## 八、未改动的 `deprecated` 段引用（30 处源码 / 110 处文档）

源码级 30 处，全部为历史或世代专属引用：

- `apps/contracts/contracts/RiskRegistryReader.sol:19` 的 `0x7a41abE5B170085fDe9d4e0a3BaD47A70bAC52bc`（已弃用合约内的注释）
- `apps/contracts/deployments/r3-upgrade-proposals.json:17` 的 `0x3C99EF323832FB723A6eff4A43B03A03b8CC3917`（R3 升级提案记录）
- `apps/contracts/deployments/r3-upgrade-proposals.json:18` 的 `0xD80Ccee6167818E307bbAF436060003EeB6e415d`
- `apps/contracts/deployments/r3-upgrade-proposals.json:19` 的 `0x3d9C891145226Bc49D43a82Ec3cc95Ff526EBeE3`
- `apps/contracts/scripts/deploy-fidescompliance-proxy.js:25` 的 `0x7a41abE5B170085fDe9d4e0a3BaD47A70bAC52bc`
- `apps/contracts/scripts/deploy-fidescompliance-proxy.js:26` 的 `0x87089F67A61F9643796AE154663A6a9F21196b38`
- `apps/contracts/scripts/fix-deploy-v3.0.4.js:15` 的 `0x50aAaf70b50fB26e588e0d296A4c042943FfB0AC`
- `apps/contracts/scripts/fix-deploy-v3.0.4.js:16` 的 `0x87089F67A61F9643796AE154663A6a9F21196b38`
- `apps/contracts/scripts/fix-deploy-v3.0.4.js:17` 的 `0x7a41abE5B170085fDe9d4e0a3BaD47A70bAC52bc`
- `apps/contracts/scripts/fix-deploy-v3.0.4.js:22` 的 `0x1176db6ECa38AA9C4d153Ae4d21C3972c6335707`
- `apps/contracts/scripts/fix-deploy-v3.0.4.js:23` 的 `0xF7c5c4DdcB0F868a6c271334131728CecA313DFb`
- `apps/contracts/scripts/upgrade-fides-guard.js:19` 的 `0x1176db6ECa38AA9C4d153Ae4d21C3972c6335707`
- `apps/contracts/scripts/upgrade-r3-propose-cut.js:19` 的 `0x3C99EF323832FB723A6eff4A43B03A03b8CC3917`
- `apps/contracts/scripts/upgrade-r3-propose-cut.js:20` 的 `0xD80Ccee6167818E307bbAF436060003EeB6e415d`
- `apps/contracts/scripts/upgrade-r3-propose-cut.js:21` 的 `0x3d9C891145226Bc49D43a82Ec3cc95Ff526EBeE3`
- `apps/contracts/scripts/upgrade-r3-propose.js:23` 的 `0x3C99EF323832FB723A6eff4A43B03A03b8CC3917`
- `apps/contracts/scripts/upgrade-r3-propose.js:24` 的 `0xD80Ccee6167818E307bbAF436060003EeB6e415d`
- `apps/contracts/scripts/upgrade-r3-propose.js:25` 的 `0x3d9C891145226Bc49D43a82Ec3cc95Ff526EBeE3`
- `apps/contracts/scripts/upgrade-v3-sepolia.js:35` 的 `0x50aAaf70b50fB26e588e0d296A4c042943FfB0AC`
- `apps/contracts/scripts/upgrade-v3-sepolia.js:36` 的 `0x87089F67A61F9643796AE154663A6a9F21196b38`
- `apps/contracts/scripts/upgrade-v3-sepolia.js:37` 的 `0x7a41abE5B170085fDe9d4e0a3BaD47A70bAC52bc`
- `apps/contracts/scripts/verify-v3.0.4.json:8` 的 `0x7a41abE5B170085fDe9d4e0a3BaD47A70bAC52bc`
- `apps/contracts/scripts/verify-v3.0.4.json:12` 的 `0x87089F67A61F9643796AE154663A6a9F21196b38`
- `apps/contracts/scripts/verify-v3.0.4.json:16` 的 `0x50aAaf70b50fB26e588e0d296A4c042943FfB0AC`
- `apps/subgraph/auto-sync.sh:10` 的 `0x945392d7Aabbf8dc4116711bD6c8dD6EF2098594`（注释，说明 deprecated 兜底）
- `apps/subgraph/deploy-sepolia.sh:10` 的 `0x497176b21CC2EDd90a8725a3023742358311a382`（注释）
- `scripts/archive/deploy-sepolia-complete.js:33` 的 `0x7a41abE5B170085fDe9d4e0a3BaD47A70bAC52bc`
- `scripts/archive/deploy-sepolia-complete.js:34` 的 `0x87089F67A61F9643796AE154663A6a9F21196b38`
- `scripts/archive/deploy-sepolia-complete.js:35` 的 `0x50aAaf70b50fB26e588e0d296A4c042943FfB0AC`
- `scripts/archive/deploy-sepolia-complete.js:36` 的 `0x497176b21CC2EDd90a8725a3023742358311a382`

文档级 110 处分布于 `CONTRACT_DEPLOYMENT_STATUS.md`、`DEPLOYED.md:70` 的 `QuarantineVault` 行与
`DEPLOYED.md:74` 的 `FidesOriginTimelock` 行（均为「已弃用」标注）、`docs/audit-history`、`docs/round1` 至 `docs/round3`、
`SUBGRAPH_STATUS.md`、`WHITEPAPER-v0.5.0.md` 等，均为历史记录或已带「已被取代」横幅的快照，本轮未改。

## 九、advisor 复核后的追加修复

### 9.1 资金脚本不再静默切换目标金库

advisor 指出：释放脚本改用注册表 `current` 默认值后，会在「旧金库有 4 条记录、现行金库 0 条记录」时对着空金库报「无需清理」。
因此 `resolveRegistryAddress` 新增 `options.required`，两个释放脚本以 `required: true` 调用 ——
未显式提供 `VAULT_ADDRESS` 即 fail-loud，不回退到注册表默认值。新增 2 项离线测试覆盖该选项。

### 9.2 诊断脚本的手写 ABI 与现行合约对齐（只读探针实测）

地址改指向现行合约后，手写 ABI 必须同步核对。2026-12-10 只读 `eth_call` 探针结果：

| 合约 | 函数 | 结果 |
|---|---|---|
| `current.CompliantStableCoin` | `name()` / `symbol()` / `paused()` / `balanceOf(address)` | 可用（`FidesOrigin USD` / `fUSD` / `false`） |
| `current.CompliantStableCoin` | `owner()` | **revert `data=0x`**（不存在） |
| `current.CompliantStableCoin` | `addressRiskLevel(address)` | **revert `data=0x`**（不存在） |
| `current.CompliantStableCoin` | `isBlacklisted(address)` | **revert `data=0x`**（不存在） |
| `current.CompliantStableCoin` | `tagAddress(address,uint8,string)` | **revert `data=0x`**（不存在） |
| `current.CompliantStableCoin` | `mint(address,uint256)` | 存在，零地址调用被 `OwnableUnauthorizedAccount` 拒绝 |
| `current.RiskRegistry` | `isSanctioned(address)` | 可用（`false`） |
| `current.RiskRegistry` | `getRiskProfile(address)` | 返回 **192 字节**，即 5 字段含空 `bytes32[] tags`；原 4 字段 ABI 解码必然失败 |
| `current.TestUSD` | `balanceOf` / `allowance` | 可用 |

据此修正：`scripts/diagnose-contracts.js` 的代币 ABI 去掉 `addressRiskLevel` / `isBlacklisted` / `tagAddress`，
改查 `name` / `symbol` / `paused` / `balanceOf`；其 `getRiskProfile` ABI 由 4 字段改为 5 字段；
`scripts/diagnose-transfer.js` 的 ABI 去掉 `owner()` 并删除对应检查。

**这正是「只改地址不改 ABI」的典型陷阱：`node --check` 不会发现此类问题，只有链上只读探针能发现。**

### 9.3 归档计数修正

本轮实际改动的 JavaScript 文件共 **17** 个（12 个根 `scripts` 文件、`scripts/lib/ops.js`、`scripts/lib/ops.test.cjs`、
`data-publisher/tests/audit2026-registry-address.test.js`、2 个 `apps/contracts/scripts` 历史脚本），
`data-publisher/src/fatf-publisher.ts` 由 `tsc --noEmit` 覆盖，另有 1 个 markdown 文档。
前文「12 个改动脚本」的计数偏小，已更正为 17。
