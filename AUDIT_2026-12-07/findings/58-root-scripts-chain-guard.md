# 审查单元 21 补修：上链前 chain-id + `getCode` 闸门

> 对应 `findings/21-root-scripts-ops.md` 的 **P2 条目 6**（No chain-id or contract-code verification before the keeper and the fix scripts act on-chain）。
> 归档时间：2026-12-10。SUMMARY 对应章节：**§44**。

## 一、缺陷

| 脚本 | 缺陷 |
|---|---|
| `scripts/quarantine-keeper.js` | 只记录链 id，从不断言；不检查配置地址上是否有合约代码 |
| `scripts/update-merkle-root-v11.js` | 从环境变量取 RPC / 私钥 / 合约地址，直接写线上 Merkle root，无链校验、无代码校验 |
| `scripts/update-wallet-vault.js` | 硬编码金库地址 + `WALLET_ADDRESS` 默认零地址，无网络断言 |
| `scripts/fix-wallet-vault-role.js` | 同上 |
| `scripts/fix-wallet-release-role.js` | 同上 |
| `scripts/fix-vault-permissions.js` | 同上 |

**影响**：`RPC_URL` 配错（主网而非 Sepolia）或地址过期，会把测试网操作变成主网操作。
`updateMerkleRoot` 是 `onlyRole(ADMIN_ROLE)` 且拒绝重复 root，所以错链运行要么 revert（无害），
要么在错误的链上覆盖真实 root。

## 二、修法

### 2.1 共享闸门 `scripts/lib/ops.js`

新增两个 fail-loud 闸门（默认链 Sepolia，可用 `EXPECTED_CHAIN_ID` 覆盖）：

- `assertExpectedChain(provider, options)` —— 期望值优先级 `options.expected` > `EXPECTED_CHAIN_ID` > `11155111n`；
  非数字 / 非正数直接抛错；`getNetwork().chainId` 不匹配即抛错。
- `assertContractCode(provider, address, label)` —— `getCode()` 为 `0x` / 空 / 非字符串即抛错。

刻意不做「按已知地址推断链」的兜底：兄弟实现里的映射只覆盖单链，推断不出就必须显式声明。

### 2.2 接入

- `quarantine-keeper.js`：`init()` 加链断言 + `FIDES_COMPLIANCE` 代码校验；`executeQuarantine()` 广播前校验 wallet 与 token 代码。
- `update-merkle-root-v11.js`：创建 signer 之前加链断言 + `MerkleRiskRegistry` 代码校验。
- 4 个 hardhat 角色/金库脚本：加链断言；`WALLET_ADDRESS` 改为必填且拒绝零地址；两个合约地址加 `getCode` 校验。

**未改动任何地址值** —— 硬编码金库地址 `0xF5593e26b2560b9fc71de729EA2D86F979dfd76b` 保持原样。

## 三、验证

| 项 | 结果 |
|---|---|
| `node --check` × 8 个改动文件 | 全 EXIT=0 |
| `node --test scripts/lib/ops.test.cjs` | 8 / 8 通过，0 失败 |

`scripts/lib/ops.test.cjs` 用假 provider 覆盖 8 项：默认链为 Sepolia、异链在写操作前被拒、
显式 `options.expected` 生效、`EXPECTED_CHAIN_ID` 生效、非数字期望值 fail-loud、
非正数期望值被拒、已部署字节码通过、空账户被拒。

**未执行任何链上写操作**；闸门逻辑只在假 provider 上验证。

## 四、行为变更

1. 6 个脚本在非预期链上直接拒绝执行；默认期望 Sepolia，其它链需显式设 `EXPECTED_CHAIN_ID`。
2. 4 个角色/金库脚本的 `WALLET_ADDRESS` 由默认零地址改为必填。
3. 金库地址值未改。

## 五、边界与仍待拍板

- **9 个仍会写链但未加链闸门的 `scripts/` 顶层脚本**：`cleanup-quarantine.js` / `configure-quarantine.js` /
  `deploy-full.js` / `deploy-sepolia.js` / `e2e-sepolia.js` / `fix-ledger.js` / `fix-wallet-config.js` /
  `release-all-records.js` / `test-quarantine.js`。部署类脚本目标链天然多链，是否套用同一默认值需拍板。
- **6 个只读脚本仍保留零地址默认值**：`diagnose-wallet.js` / `diagnose-transfer.js` / `diagnose-quarantine.js` /
  `diagnose-contracts.js` / `test-transfer-sizes.js` / `check-balances.js` —— 不写链，不属本条目。
- `scripts/archive/` 与 `scripts/data-sources/` 按 findings/21 的 `Not covered` 声明不在范围内。
- **仍待拍板 1**：硬编码金库地址是否正确（需链上核实或由用户提供权威地址）。
- **仍待拍板 2**：上述 9 个写链脚本是否套用同一链闸门。

**VERDICT: FIXED（6 脚本 + 共享闸门 + 8 项离线测试）；边界与 2 项拍板见上。**
