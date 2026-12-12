# findings/69 — P0-E 补救：Sepolia 部署 PreTransactionGuard 并接线到 FidesCompliance

（2026-12-12，主会话串行；承接 findings/25 的 P0-E 与 findings/27 的线上缺陷）

## 69.1 补救前的链上状态（只读核实）

- `FidesCompliance.guardEnabled()` 为 false、`guard()` 为 0x0 —— 产品招牌能力「零 Gas 预交易阻断」在 Sepolia 上不存在。
- `FidesCompliance.sol` 的三处 Guard 调用点全部以 `guardEnabled && address(guard) != address(0)` 为前提，未配置时**静默 fail-open**（不报错、不告警、不 revert，交易照常放行）。
- 部署者同时持有 `ADMIN_ROLE` 与 `DEFAULT_ADMIN_ROLE`，`enableGuard` 可直接调用，**无需升级实现**。

## 69.2 补救动作（三笔链上交易）

1. 部署 `PreTransactionGuard`，构造参数为 RiskRegistry 代理地址 —— 构造签名见 `apps/contracts/contracts/layer1/PreTransactionGuard.sol:20` 的 `constructor(address _riskRegistry)`。
2. 调用 `FidesCompliance.enableGuard(guard)` —— 该 setter 见 `apps/contracts/contracts/FidesCompliance.sol:962` 的 `function enableGuard(address _guard)`。
3. 给部署者授予 guard 的 `ADMIN_ROLE`，使 `setBlockThreshold` 与 `setWarnThreshold` 治理可用（阈值默认 80 与 50）。

仓库侧权威部署脚本早已包含同一套接线，见 `apps/contracts/scripts/deploy-full.js:226` 的 `const preTransactionGuard = await deployDirect(`。

## 69.3 链上验证结果

- 守卫地址 `0xf91Aa2Cf580deCee5e17c456a447b62BD5fe7977`；`FidesCompliance.guardEnabled()` 为 true、`guard()` 返回该地址。
- `PreTransactionGuard.riskRegistry()` 与 RiskRegistry 代理一致；`VERSION` 为 1.0.0；`blockThreshold` 为 80、`warnThreshold` 为 50。
- 部署者持有 guard 的 `ADMIN_ROLE`。
- 行为验证（ABI 无关地按 32 字节字读原始返回）：已制裁地址 `action=2`（BLOCK）、`riskScore=100`、理由 High risk；干净地址 `action=0`（ALLOW）、`riskScore=0`、理由 No data。
- 部署者 nonce 由 3477 增至 3480（三笔交易），余额由 11.627328 降至 11.612544 ETH。

## 69.4 回填

- `packages/config/deployments.json:18` 的 `PreTransactionGuard` 由 null 改为真实地址。
- `apps/guard-sdk/src/index.ts:176` 的 `sepolia` 由 null 改为真实地址。
- `notDeployed` 段的同名条目按其注释保持不动（该段说明「待部署后从 current 段读取」），避免行号位移破坏归档引用。

## 69.5 过程中的三处脚本缺陷（已修）

1. 私钥解析用了严格正则，而用户粘贴的私钥非规范形式（bring-up 脚本曾报告需要归一化）—— 改为与 bring-up 相同的容错解析。
2. 部署的 gas 上限写死 4,000,000，而链上估算需 9,660,204 —— 改为动态估算加 25% 余量。
3. `maxFeePerGas` 由极低的 `eth_gasPrice` 乘倍数得到，小于 priority fee 导致 ethers 拒签 —— 改为保证 maxFee 不低于 3 gwei 下限。
