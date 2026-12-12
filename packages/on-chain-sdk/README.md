# @fintechguy71/on-chain-sdk

FidesOrigin On-Chain SDK —— 直接智能合约交互、Guard 交易前校验（零 Gas）、风险画像只读查询。

> 当前面向 Sepolia 测试网。合约地址见仓库 `DEPLOYED.md`；生产集成请通过构造参数传入你自己的地址集。

## 安装

```bash
npm install @fintechguy71/on-chain-sdk ethers
```

## 快速开始

```ts
import { FidesOriginSDK, Decision, SEPOLIA_ADDRESSES } from '@fintechguy71/on-chain-sdk';
import { JsonRpcProvider } from 'ethers';

const provider = new JsonRpcProvider('https://ethereum-sepolia-rpc.publicnode.com');

const sdk = new FidesOriginSDK(
  {
    complianceEngine: SEPOLIA_ADDRESSES.complianceEngine,
    riskRegistry: SEPOLIA_ADDRESSES.riskRegistry,
    // OFAC 名单所在的注册表 —— 强烈建议配置，否则制裁状态只能是 unknown
    merkleRiskRegistry: SEPOLIA_ADDRESSES.merkleRiskRegistry,
  },
  provider
);
```

## 安全姿态（重要）

| 主题 | 行为 |
| --- | --- |
| chainId | **所有读路径**都会先校验 provider 的 chainId；与期望链不符直接抛 `ChainMismatchError`。主网 provider 指向测试网地址不会静默返回「未制裁」。 |
| 制裁判定 | **fail-closed**：无法确认时状态是 `unknown`，`isSanctioned()` 会抛 `SanctionStatusUnknownError`，**绝不**静默返回 `false`。 |
| 转账模拟 | 合约的 `simulateTransfer` 是 fail-open 的（HOLD 也返回 `wouldSucceed=true`）。SDK 按 decision 自行推导，HOLD / 引擎不可达一律报告为**不可执行**。 |
| 地址校验 | 构造时校验零地址与 EIP-55 checksum，非法地址在构造期就报错。 |
| 未知地址 | 默认按 fail-closed 处理（`options.strictUnknown` 可调）。 |

### chainId 必须显式可知

`options.chainId` 缺省时按已知部署地址（`KNOWN_DEPLOYMENT_CHAIN_IDS`）自动推断；
**推断不出就直接抛错**，要求调用方显式声明：

```ts
new FidesOriginSDK(customAddresses, provider, { chainId: 11155111 });
```

## Guard：交易前校验（零 Gas）

### 直连引擎路径（需要 OPERATOR_ROLE）

```ts
const validation = await sdk.validateTransfer(
  '0xSender...', '0xRecipient...', 1000000000000000000n, '0xTokenAddress...'
);

if (validation.decision === Decision.BLOCK) {
  console.warn('Transfer blocked:', validation.reason);
} else if (validation.decision === Decision.FLAG) {
  console.warn('Transfer flagged for review:', validation.reason);
}

const canSend = await sdk.wouldTransferSucceed('0xSender...', '0xRecipient...', 1000000000000000000n, '0xTokenAddress...');
```

> 引擎的 `validateTransfer` 受调用方限制（`msg.sender == from` 或持有 `OPERATOR_ROLE`，
> 否则 revert `UnauthorizedCaller(address)`）。SDK 会把它转成 `UnauthorizedCallerError`，
> 并提示改用下面的免鉴权路径。

### 免鉴权预检（第三方可用）

```ts
const precheck = await sdk.precheckTransfer(from, to, amount, token);
if (!precheck.wouldSucceed) {
  console.warn('blocked:', precheck.reason); // BLOCK / HOLD
}
```

`precheckTransfer` 复刻链上引擎的判定逻辑（风险档案 → 制裁/高分 → 收款方黑名单 →
单笔限额 → 日限额 → 冷却期 HOLD），不评估 PolicyEngine 规则钩子（SDK 无权限调用策略引擎）。

## 风险画像（gas-free 只读）

```ts
const profile = await sdk.getRiskProfile('0x...');
console.log(profile.riskScore, profile.tier, profile.isSanctioned, profile.lastUpdated);

const engineProfile = await sdk.getAddressRisk('0x...');   // 引擎视角（RiskProfile struct）
const policy = await sdk.getIssuerPolicy('0xToken...');    // 8 字段 IssuerPolicy struct
const tier = await sdk.getRiskTier('0x...');
const tags = await sdk.getTags('0x...');
```

> `getRiskProfile` 的字段顺序严格按合约 `RiskRegistry.getRiskProfile`：
> `(riskScore, tier, tags, lastUpdated, sanctioned)`。

## 制裁判定（fail-closed）

已部署的 OFAC 名单在 **MerkleRiskRegistry**（不是 RiskRegistry）上，且链上只保存了
Merkle root —— 成员资格必须靠 Merkle proof 在链上核验。因此：

```ts
// 三态判定
const check = await sdk.getSanctionStatus('0x...');
if (check.status === 'sanctioned') { /* 拦截 */ }
else if (check.status === 'unknown') { /* 无法确认 → 按受限处理 */ }
else { /* check.status === 'clear' → 已确认不在名单内 */ }

// 带 proof 的链上核验
const sanctioned = await sdk.isSanctioned('0x...', { proof: merkleProof });

// 或者在构造时提供链下 proof 获取器
const sdk = new FidesOriginSDK(addresses, provider, {
  merkleProofProvider: async (address, merkleRoot) => fetchProof(address, merkleRoot),
});
```

未配置 `merkleRiskRegistry`、Merkle root 为空、或拿不到 proof 时，状态一律是 `unknown`。

## 隔离（hold）

仓库里真实存在的隔离读取接口（不存在 `getHeldFunds` / `getHoldRecord` / `releaseHold`）：

```ts
const record = await sdk.getQuarantineRecord(quarantineId);
const total = await sdk.getQuarantineListLength();
const ids = await sdk.getQuarantineListPaginated(0, 50);
```

> 本包是只读包（不含任何写方法）。释放隔离资金是写操作：
> 引擎侧 `releaseQuarantine(bytes32)` 需 `OPERATOR_ROLE`，
> 金库侧 `QuarantineVault.releaseFunds(bytes32)` 需 `RELEASE_ROLE`。

## 转账模拟

```ts
const sim = await sdk.simulateStableCoinTransfer(from, to, amount);
console.log(sim.wouldSucceed, sim.outcome, sim.reason);
// outcome: 'allowed' | 'blocked' | 'held' | 'engine-unavailable'
// 只有 'allowed' 时 wouldSucceed 才为 true
console.log(sim.contractWouldSucceed); // 合约原始布尔值（仅供审计对照）
```

## 事件监听

```ts
// Guard 校验结果
const unsub = sdk.onTransferValidated((asset, from, to, amount, decision, reason) => {
  console.log(`Transfer ${decision === Decision.ALLOW ? 'allowed' : 'blocked'}: ${reason}`);
});

// 风险档案更新（已部署 RiskRegistry 唯一存在的档案事件）
const unsub2 = sdk.onRiskProfileUpdated((account, riskScore, tier, isSanctioned) => { /* ... */ });

// 新增制裁地址 —— 由 RiskProfileUpdated 派生（已部署注册表没有 SanctionAdded 事件）
const unsub3 = sdk.onSanctionAdded((account, reason) => {
  console.log('Sanctioned:', account, reason);
});

unsub(); unsub2(); unsub3();
// 或全部移除
sdk.removeAllListeners();
```

## 注意

- 地址会经 ethers `getAddress` 校验（EIP-55 checksum）。传入地址请用合法大小写或全小写。
- 所有查询均为 `view` 调用，不消耗 Gas、不产生链上状态变更。
