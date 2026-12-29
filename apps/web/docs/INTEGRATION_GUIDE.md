# FidesOrigin - 集成指南

## 快速开始

### 1. 稳定币发行方集成

```solidity
import "@fidesorigin/contracts/interfaces/IAssetCompliance.sol";

contract MyStableCoin is ERC20 {
    IAssetCompliance public complianceEngine;
    
    constructor(address _complianceEngine) {
        complianceEngine = IAssetCompliance(_complianceEngine);
    }
    
    function _update(address from, address to, uint256 amount) internal override {
        if (from != address(0) && to != address(0)) {
            complianceEngine.preTransferHook(from, to, amount);
        }
        super._update(from, to, amount);
    }
}
```

### 2. 钱包运营方集成

```solidity
import "@fidesorigin/contracts/interfaces/IWalletCompliance.sol";

contract MyWallet {
    IWalletCompliance public complianceEngine;
    
    modifier compliant(IWalletCompliance.Operation calldata op) {
        complianceEngine.preExecutionHook(msg.sender, op);
        _;
    }
    
    function execute(IWalletCompliance.Operation calldata op) external compliant(op) {
        // ... 执行逻辑
    }
}
```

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
});
```

### Step 4: 预设风险地址
```javascript
await riskOracle.batchUpdateRiskProfiles(
  [sanctionedAddress1, sanctionedAddress2],
  [100, 100],        // risk score
  [3, 3],            // HIGH tier
  [true, true]       // sanctioned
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

获取测试币:
```
1. Sepolia ETH: https://sepoliafaucet.com
2. 通过 FidesOrigin 水龙头获取 TestUSD
```

## 常见问题

**Q: 合规检查增加多少 Gas?**
A: 单次 `validateTransfer` 约 15k-25k Gas。建议对高频小额场景启用 "快速路径" (仅查制裁名单, ~5k Gas)。

**Q: 如何更新制裁名单?**
A: 通过 RiskOracle 的 `batchUpdateRiskProfiles` 或 `emergencySanction` (紧急模式)。

**Q: 支持哪些链?**
A: Ethereum, Polygon, Arbitrum, Optimism, Base, BNB Chain。所有 EVM 兼容链均可部署。

**Q: 能否完全绕过合规?**
A: 不能。合规检查嵌入在 `_update` 和 `execute` 的核心路径中。只有合约 owner 能临时 `toggleCompliance(false)`。
