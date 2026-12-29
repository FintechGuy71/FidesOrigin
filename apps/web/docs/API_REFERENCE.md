# FidesOrigin - API 参考

## 网络与合约

链上 SDK 通过 [Sepolia 配置](../../../packages/config/deployments.json) 读取合约。以太坊主网发行方限制证据使用独立的查询接口，请勿将 Sepolia 的合约地址用于主网。

## 合约地址 (Sepolia 测试网)

| 合约 | 地址 | 版本 |
|------|------|------|
| RiskRegistry | `0x953f985f38f94d6159c0600d1f15D543895cE896` | v1.0 |
| PolicyEngine | `0xCA12BB2daD2a6D429277823366D8C88a490EDDeA` | v1.0 |
| ComplianceEngine | `0xdF36A8b16F064308eeDE21A740FAc4e87b724F0E` | v1.0 |

---

## 认证方式

### 合约层访问控制

所有写操作均通过 OpenZeppelin `AccessControl` 进行权限管理。角色定义如下：

| 角色 | bytes32 值 | 权限范围 |
|------|-----------|----------|
| `DEFAULT_ADMIN_ROLE` | `0x00` | 角色管理、紧急暂停、合约升级提案 |
| `ADMIN_ROLE` | `keccak256("ADMIN_ROLE")` | 冻结/解冻资金、紧急制裁、策略配置 |
| `OPERATOR_ROLE` | `keccak256("OPERATOR_ROLE")` | 标签管理、合约注册、Oracle 调用、批量更新 |
| `ORACLE_ROLE` | `keccak256("ORACLE_ROLE")` | 风险档案更新、批量风险更新 |

### SDK 认证

按需从 GitHub Packages 安装。使用有读取权限的账号登录，在项目的 `.npmrc` 中设置 `@fintechguy71:registry=https://npm.pkg.github.com`。以下示例使用 Node.js 22 和 TypeScript ESM。REST SDK 需要项目已有 React 18 或 19。

```sh
pnpm add @fintechguy71/fidesorigin-sdk@0.6.1 --save-exact
pnpm add @fintechguy71/on-chain-sdk@0.3.3 ethers@6 --save-exact
```

**REST 筛查**使用 `FidesOriginClient`。在服务端设置 `FIDESORIGIN_API_URL` 为服务源地址，客户端会追加 `/api/v1/...`。直连后端时，批量筛查和规则请求需要服务端 HMAC 签名。通过公开网关读取规则时可使用读取密钥。写入规则应由受信任的服务端直连后端，携带管理员 Bearer JWT 并签名。仅有网关管理密钥无法建立后端管理员会话。浏览器通过同源后端代理访问，密钥仅保留在服务端。

```typescript
import { FidesOriginClient, verifyScreeningDigest } from '@fintechguy71/fidesorigin-sdk';

const client = new FidesOriginClient({
  baseUrl: process.env.FIDESORIGIN_API_URL,
  apiKey: process.env.FIDESORIGIN_API_KEY,
  hmacSecret: process.env.FIDESORIGIN_HMAC_SECRET,
});
const address = '0x1111111111111111111111111111111111111111';
const row = await client.checkAddress(address, { chain: 'ethereum' });
console.log(row.recordScope, row.issuerScreening?.status, row.screening?.action);
if (row.errorCode || !row.screening || !verifyScreeningDigest(row.screening)) {
  console.warn('需要复核', row.errorCode);
}
```

以太坊主网未指定资产时检查 USDC 和 USDT 的发行方限制。摘要复算仅检查数据一致性，仍须核对来源、证据时效和策略。保留已有的阻断决定。`transaction_authorized` 始终为 `false`。

**链上只读查询**使用 `FidesOriginSDK` 和 ethers 6 的 provider。在服务端设置 `SEPOLIA_RPC_URL`，指向 Sepolia 节点。自定义部署可通过第三个参数显式指定 `{ chainId }`。

```typescript
import { FidesOriginSDK, SEPOLIA_ADDRESSES } from '@fintechguy71/on-chain-sdk';
import { JsonRpcProvider } from 'ethers';

const rpc = process.env.SEPOLIA_RPC_URL;
if (!rpc) throw new Error('请设置 SEPOLIA_RPC_URL');
const provider = new JsonRpcProvider(rpc);
try {
  const sdk = new FidesOriginSDK(SEPOLIA_ADDRESSES, provider);
  const status = await sdk.getSanctionStatus('0x1111111111111111111111111111111111111111');
  console.log(status.status, status.scope, status.reasonCode);
} finally {
  provider.destroy();
}
```

链上 SDK 只读，不接收签名器。合约写入需另行通过获授权的签名器发起。生产环境中签名器私钥应使用硬件钱包或 KMS 管理，禁止将私钥硬编码在代码中。

---

## 速率限制

### 链上调用限制

| 操作 | 限制 | 说明 |
|------|------|------|
| RiskOracle 日请求上限 | 1,000 次/天 | 通过 Chainlink Functions 的每日请求配额控制 |
| RiskOracle 调用冷却期 | 5 分钟 | 同一地址两次风险更新请求的最小间隔 |
| RiskOracle 批量上限 | 100 地址/批 | `batchUpdateRiskProfiles` 单次最大地址数 |
| RiskRegistry 批量更新 | 100 地址/批 | 防止 gas limit 溢出 |
| PolicyEngine 策略变更 | 受 Timelock 48h 延迟约束 | 非紧急策略变更需等待时间锁 |

### SDK 调用建议

| 场景 | 建议速率 | 说明 |
|------|----------|------|
| `precheckTransfer` | 遵循 RPC 配额 | 第三方只读预检，不执行 PolicyEngine 钩子 |
| `validateTransfer` | 遵循 RPC 配额 | 引擎要求调用方是付款人或持有 `OPERATOR_ROLE` |
| `getRiskProfile` | 遵循 RPC 配额 | 只读查询 |
| `checkAddress` | 遵循 API 配额 | 遇到限流时降低请求频率 |
| WebSocket 连接 | 1 连接/客户端 | 每个客户端保持单一长连接 |

### 错误码说明

#### Solidity 自定义错误 (Custom Errors)

| 错误码 | 合约 | 触发条件 | 处理建议 |
|--------|------|----------|----------|
| `TransferBlocked(string reason)` | ComplianceEngine | 转账被 BLOCK 决策拦截 | 检查 `reason` 字段，提示用户转账被拒绝 |
| `TransferFlagged(string reason)` | ComplianceEngine | 转账被 FLAG 决策标记 | 记录日志，通知运营团队审核 |
| `InsufficientFundsForHold()` | ComplianceEngine | HOLD 时账户余额不足 | 检查账户余额是否大于转账金额 |
| `UnauthorizedCaller()` | RiskRegistry | 调用者缺少 ORACLE_ROLE | 确认调用地址已被授予 ORACLE_ROLE |
| `InvalidBatchLength()` | RiskRegistry | 批量更新数组长度不匹配 | 确保 `accounts`/`scores`/`tiers`/`isSanctioned` 数组长度一致 |
| `AddressAlreadySanctioned()` | RiskRegistry | 重复制裁已制裁地址 | 先调用 `isSanctioned` 检查状态 |
| `AddressNotSanctioned()` | RiskRegistry | 解除制裁时地址不在制裁名单 | 先确认地址制裁状态 |
| `PolicyNotFound(address issuer)` | PolicyEngine | 查询未配置策略的发行方 | 确认发行方已调用 `setIssuerPolicy` |
| `CooldownActive(address account)` | PolicyEngine | 冷却期内重复操作 | 等待 `cooldownPeriod` 秒后再试 |
| `DailyLimitExceeded(address account, uint256 limit)` | PolicyEngine | 日累计金额超过限额 | 提示用户已达日限额，次日重试 |
| `MixerAddressBlocked(address mixer)` | PolicyEngine | 转账涉及已知混币器 | 拒绝交易，提示用户地址被标记为混币器 |
| `OracleRequestCooldown()` | RiskOracle | 调用间隔小于 5 分钟 | 等待冷却期结束 |
| `DailyRequestLimitReached()` | RiskOracle | 当日请求超过 1,000 次 | 次日重试或联系团队提升配额 |
| `EmergencyModeActive()` | ComplianceEngine | 紧急模式下禁止常规操作 | 等待管理员关闭紧急模式 |
| `UpgradeTimelockNotElapsed()` | TimelockController | 升级提案等待期不足 48h | 等待时间锁到期后执行 |
| `InvalidAddress()` | 多个合约 | 传入零地址 (address(0)) | 检查地址参数有效性 |

#### SDK 错误码

REST 客户端抛出的 `FidesOriginError` 提供 `code`、`status` 和可选的 `requestId`。批量请求成功时，每行依然可能包含错误。

| SDK | 错误码或异常类 | 处理建议 |
|-----|---------------|----------|
| REST | `NETWORK_ERROR`、`TIMEOUT`、`RATE_LIMITED` | 核对网络、超时与请求配额 |
| REST | `INVALID_ADDRESS`、`INVALID_CHAIN_ID`、`BAD_REQUEST` | 检查地址、链和筛查范围 |
| REST | `UNAUTHORIZED`、`FORBIDDEN` | 核对服务端认证、签名和权限 |
| 链上 | `ChainMismatchError` | 核对部署地址、预期链与 RPC 网络 |
| 链上 | `UnauthorizedCallerError` | 无权限直连引擎时可用 `precheckTransfer` 做有限预检 |
| 链上 | `SanctionStatusUnknownError` | 证据不足，改用 `getSanctionStatus` 查看原因并复核 |

#### 决策码 (Decision Enum)

| 数值 | 枚举 | 含义 | 链上行为 |
|------|------|------|----------|
| 0 | `ALLOW` | 允许 | 交易正常执行 |
| 1 | `BLOCK` | 拦截 | 交易 revert，资金不转移 |
| 2 | `FLAG` | 标记 | 交易允许执行，但记录标记事件 |
| 3 | `HOLD` | 暂缓 | 等待复核，资金是否已隔离需另核对事件和余额 |

#### 风险等级 (RiskTier Enum)

| 数值 | 枚举 | 含义 |
|------|------|------|
| 0 | `UNKNOWN` | 未知（未评估） |
| 1 | `LOW` | 低风险 |
| 2 | `MEDIUM` | 中风险 |
| 3 | `HIGH` | 高风险 |
| 4 | `CRITICAL` | 极高风险 |

---

## ComplianceEngine API

调用 [AssetComplianceFacet](../../contracts/contracts/facets/AssetComplianceFacet.sol) 的 `validateTransfer(from, to, amount, assetContract)` 时，调用者须为付款人或具备 `OPERATOR_ROLE`。金额以资产最小单位表示，返回 `Decision` 与原因。第三方通过 SDK 使用 `precheckTransfer`，参见[链上客户端](#链上客户端-fidesoriginsdk)。

接入资产的前置、后置钩子及隔离处理见 [CompliantStableCoin](../../contracts/contracts/examples/CompliantStableCoin.sol)。请依据目标部署的 ABI 和授权范围调用。

## RiskRegistry API

### Write Functions

#### `updateRiskProfile(address account, uint8 riskScore, RiskTier tier, bytes32[] tags, bool sanctionedStatus)`
更新单个地址风险档案。仅 ORACLE_ROLE 可调用。

#### `batchUpdateRiskProfiles(address[] addrs, uint8[] riskScores, RiskTier[] tiers, bool[] sanctioned, bytes32[][] tags)`

每个数组长度必须一致，最多 100 个地址。需要 `ORACLE_ROLE`。参见 [RiskRegistry](../../contracts/contracts/RiskRegistry.sol) 和[五参数示例](./INTEGRATION_GUIDE.md#step-4-预设风险地址)。

### View Functions

- `getRiskProfile(address)` 依次返回分数、风险等级、标签、最后更新时间和制裁标志。
- 单项查询包括 `getRiskTier(address)`、`getRiskScore(address)`、`isSanctioned(address)`、`getTags(address)`。
- 单独读取注册表的布尔标志不能替代 SDK 的分范围名单判定。

## PolicyEngine API

### Write Functions

#### `setIssuerPolicy(address issuer, IssuerPolicy policy)`
设置资产发行方策略。仅 ADMIN_ROLE。

**IssuerPolicy 结构**:
```solidity
struct IssuerPolicy {
    uint256 maxTxAmount;        // 单笔最大金额
    uint256 dailyLimit;         // 日限额
    bool allowMediumRisk;       // 是否允许中风险
    bool allowHighRisk;         // 是否允许高风险
    bool blockMixer;            // 是否阻止混币器
    bool requireDestinationKYC; // 是否要求收款方KYC
    uint256 cooldownPeriod;     // 冷却期(秒)
    address[] blockedTokens;    // 禁用代币
}
```

#### `setWalletPolicy(address wallet, WalletPolicy policy)`
设置钱包策略。仅 ADMIN_ROLE。

#### `addMixer(address mixer)` / `removeMixer(address mixer)`
添加/移除已知混币器地址。

### View Functions

[PolicyEngine](../../contracts/contracts/PolicyEngine.sol) 的部分检查要求调用方具备 `COMPLIANCE_ENGINE_ROLE`。SDK 的第三方预检不执行这些受限策略钩子。

## RiskOracle API

[RiskOracle](../../contracts/contracts/RiskOracle.sol) 负责风险更新请求。不要将其当作批量写入注册表的入口。向自有部署写入档案时使用 [RiskRegistry API](#riskregistry-api)，SDK 读取结果不会发起写入。

## SDK API

### REST 客户端 `FidesOriginClient`

| 方法 | 返回值 | 说明 |
|------|--------|------|
| `checkAddress(address, options)` | `Promise<AddressRisk>` | 用 `chain` 指定链，读取 `risk`、`screening`、`issuerScreening` 和 `errorCode` |
| `checkBatchAddresses({ addresses, chain })` | `Promise<BatchRiskCheckResponse>` | 按 `index` 逐行检查 `recordScope`、`evaluationStatus` 和错误，重复地址按输入次数保留 |
| `checkRisk({ address, chainId })` | `Promise<RiskCheckResult>` | 保留 `record_scope`、`issuer_screening` 等原始字段名 |
| `batchCheckRisk({ addresses, chainId })` | `Promise<BatchRiskCheckResult>` | 使用 `evaluation_status`、`error_code` 和校验后重算的 `summary` |

转账筛查指定链、`operation: 'transfer'` 和 `asset`（合约地址或 `'native'`）。批量中 `invalid`、`unavailable` 行的零分为占位值。详见 [REST SDK API](../../../packages/sdk/API.md)。

### 链上客户端 `FidesOriginSDK`

| 方法 | 返回值 | 说明 |
|------|--------|------|
| `getRiskProfile(address)` | `Promise<RiskProfile>` | 读取 `riskScore`、`tier`、`tags`、`lastUpdated` 和 `isSanctioned` |
| `getRiskTier(address)`、`getTags(address)` | `Promise<RiskTier>`、`Promise<string[]>` | 查询风险等级或标签 |
| `getSanctionStatus(address, options?)` | `Promise<SanctionCheck>` | 区分 `sanctioned`、`clear` 和 `unknown`，检查证据覆盖范围 |
| `isSanctioned(address, options?)` | `Promise<boolean>` | 状态为 `unknown` 时抛出异常 |
| `precheckTransfer(from, to, amount, token)` | `Promise<TransferPrecheck>` | 第三方预检，默认阻断未知档案 |
| `validateTransfer(from, to, amount, token)` | `Promise<TransferValidation>` | 受权限限制，返回 `decision` 和 `reason` |
| `wouldTransferSucceed(from, to, amount, token)` | `Promise<boolean>` | 使用 `validateTransfer`，仅 ALLOW 和 FLAG 返回真 |
| `getIssuerPolicy(issuer)` | `Promise<IssuerPolicy>` | 读取发行方策略 |
| `simulateStableCoinTransfer(from, to, amount, coinAddress?)` | `Promise<TransferSimulation>` | 使用最小单位 `bigint`，检查 `outcome` 和 `wouldSucceed` |
| `getIssuerRestriction(query)`、`precheckIssuerTransfer(query)` | `Promise<IssuerRestriction>`、`Promise<IssuerTransferPrecheck>` | 以太坊主网 USDC/USDT 发行方限制复核，`transactionAuthorized` 恒为 `false` |

更多示例见[链上 SDK 指南](../../../packages/on-chain-sdk/README.md)。

---

## 事件参考

### ComplianceEngine
- `TransferRecorded(asset, from, to, amount, success)` 可通过 SDK 的 `onTransferRecorded` 监听。`success` 描述底层转账结果。当前 Sepolia 部署未发出 `TransferValidated`。
- `QuarantineReleased(quarantineId, operator, timestamp)`

### RiskRegistry
- `RiskProfileUpdated(account, riskScore, tier, isSanctioned)`
- SDK 的 `onSanctionAdded` 从 `RiskProfileUpdated` 中筛选制裁标志为真的记录。当前 Sepolia 注册表未发出独立的 `SanctionAdded` 事件。
- `RiskProfileRemoved(account, riskScore, tier, wasSanctioned, timestamp)`

其他事件以目标部署的 [RiskRegistry](../../contracts/contracts/RiskRegistry.sol)、[PolicyEngine](../../contracts/contracts/PolicyEngine.sol) 和 [RiskOracle](../../contracts/contracts/RiskOracle.sol) ABI 为准。
