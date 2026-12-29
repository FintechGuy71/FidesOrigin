# FidesOrigin - 集成指南

## 快速开始

### 1. 稳定币发行方集成

请在合约项目中使用完整的 [CompliantStableCoin](../../contracts/contracts/examples/CompliantStableCoin.sol) 示例，构造参数按名称、符号和合规引擎地址传入。该实现覆盖转账前后检查、策略限制和隔离结果。SDK 调用只负责读取和预检。

### 2. 钱包运营方集成

参见 [CompliantSmartWallet](../../contracts/contracts/examples/CompliantSmartWallet.sol) 和 [CompliantSmartWalletBase](../../contracts/contracts/examples/CompliantSmartWalletBase.sol)。构造时按顺序提供所有者、合规引擎、FidesCompliance、操作员和隔离金库地址。签名执行与 SDK 查询属于不同操作。

### 3. TypeScript SDK 集成

使用 GitHub Packages 中的链上只读 SDK。用有读取权限的账号登录，在项目 `.npmrc` 中设置 `@fintechguy71:registry=https://npm.pkg.github.com`。

```sh
pnpm add @fintechguy71/on-chain-sdk@0.3.3 ethers@6 --save-exact
```

以下示例使用 Node.js 22 和 TypeScript ESM。将 `SEPOLIA_RPC_URL` 设为 Sepolia 节点地址。示例使用测试地址和 fUSD 的一个最小单位，不签名或发送交易。

```typescript
import { Decision, FidesOriginSDK, SEPOLIA_ADDRESSES } from '@fintechguy71/on-chain-sdk';
import { JsonRpcProvider } from 'ethers';

const rpc = process.env.SEPOLIA_RPC_URL;
if (!rpc) throw new Error('请设置 SEPOLIA_RPC_URL');
const provider = new JsonRpcProvider(rpc);
try {
  const sdk = new FidesOriginSDK(SEPOLIA_ADDRESSES, provider);
  const from = '0x1111111111111111111111111111111111111111';
  const to = '0x2222222222222222222222222222222222222222';
  const profile = await sdk.getRiskProfile(from);
  const status = await sdk.getSanctionStatus(from);
  console.log(profile.riskScore, profile.tier, status.status, status.reasonCode);

  const result = await sdk.precheckTransfer(from, to, 1n, SEPOLIA_ADDRESSES.compliantStableCoin);
  console.log(Decision[result.decision], result.reason);
  if (!result.wouldSucceed || result.unknownProfile || status.status !== 'clear') {
    console.warn('请保留阻断或转交复核');
  }
} finally {
  provider.destroy();
}
```

第三方可调用 `precheckTransfer`。它默认阻断未知档案，不执行 PolicyEngine 钩子。直接调用 `validateTransfer` 则要求引擎看到的调用方是付款人或具备 `OPERATOR_ROLE`。名单证据不足时 `getSanctionStatus` 返回 `unknown`。预检结果不能授权转账。

如需 HTTP 筛查、按输入索引核对批量结果或接入 React，请参阅 [REST SDK 接入示例](./API_REFERENCE.md#sdk-认证)。

## 部署后配置

### Step 1: 配置 RiskRegistry 角色
```javascript
await riskRegistry.grantRole(
  await riskRegistry.ORACLE_ROLE(), 
  riskOracleAddress
);
```

### Step 2: 配置 PolicyEngine 角色
```javascript
await policyEngine.grantRole(
  await policyEngine.COMPLIANCE_ENGINE_ROLE(), 
  complianceEngineAddress
);
```

### Step 3: 设置发行方策略
```javascript
await policyEngine.setIssuerPolicy(stableCoinAddress, {
  maxTxAmount: ethers.parseUnits('1000000', 6),
  dailyLimit: ethers.parseUnits('5000000', 6),
  allowMediumRisk: false,
  allowHighRisk: false,
  blockMixer: true,
  requireDestinationKYC: false,
  cooldownPeriod: 0,
  blockedTokens: [],
});
```

### Step 4: 预设风险地址
```javascript
// 自有测试部署。合约实例连接获授 ORACLE_ROLE 的签名者。
await riskRegistry.batchUpdateRiskProfiles(
  [sanctionedAddress1, sanctionedAddress2],
  [100, 100],
  [4, 4],            // CRITICAL
  [true, true],
  [[], []]           // 每个地址对应一组 bytes32 标签
);
```

## 事件监听

当前 Sepolia 部署发出 `TransferRecorded`，未发出 `TransferValidated`。`success` 只描述底层转账结果，不能推断合规决策。`onSanctionAdded` 从 `RiskProfileUpdated` 中筛选制裁标志为真的记录，可能重复通知。下例在独立脚本中运行，按 Ctrl+C 结束。

```typescript
import * as chain from '@fintechguy71/on-chain-sdk';
import { ethers } from 'ethers';

const url = process.env.SEPOLIA_RPC_URL;
if (!url) throw new Error('请设置 SEPOLIA_RPC_URL');
const node = new ethers.JsonRpcProvider(url);
const monitor = new chain.FidesOriginSDK(chain.SEPOLIA_ADDRESSES, node);
try {
  if ((await node.getNetwork()).chainId !== BigInt(monitor.chainId)) {
    throw new Error('RPC 网络与部署不匹配');
  }
  const stopTransfers = monitor.onTransferRecorded((asset, from, to, amount, success) => {
    console.log({ asset, from, to, amount, success });
  });
  const stopUpdates = monitor.onSanctionAdded((account, reason) => {
    console.warn(account, reason);
  });
  await new Promise<void>((resolve) => process.once('SIGINT', resolve));
  stopTransfers();
  stopUpdates();
} finally {
  node.destroy();
}
```

## 测试网试用

测试网链 ID 为 `11155111`，已部署合约可从 SDK 的 `SEPOLIA_ADDRESSES` 获取。只读示例无需测试币。

## 常见问题

**Q: 合规检查增加多少 Gas?**

合约内执行检查会产生费用。用目标网络和实际调用参数估算，SDK 的只读预检不会提交交易。

**Q: 如何更新制裁名单?**
A: 自有部署可通过具备 `ORACLE_ROLE` 的授权账户调用 [RiskRegistry](../../contracts/contracts/RiskRegistry.sol) 的 `batchUpdateRiskProfiles`。公开名单由现有发布流程维护。

**Q: 支持哪些链?**

示例使用 Sepolia 的已部署合约。主网发行方限制仅覆盖特定资产和地址证据，其他部署请独立核对链 ID、地址、代码和权限。
