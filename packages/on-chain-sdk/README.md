# @fintechguy71/on-chain-sdk

FidesOrigin On-Chain SDK —— 直接智能合约交互、Guard 交易前校验（零 Gas）、风险画像只读查询。

> 当前面向 Sepolia 测试网。合约地址见仓库 `DEPLOYED.md`；生产集成请通过构造参数传入你自己的地址集。

## 安装

使用有读取权限的 GitHub Packages 账号，配置 `@fintechguy71:registry=https://npm.pkg.github.com`。安装固定版本。

```bash
pnpm add @fintechguy71/on-chain-sdk@0.3.2 ethers@6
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
    // 可选的混合风险 Merkle 根注册表
    merkleRiskRegistry: SEPOLIA_ADDRESSES.merkleRiskRegistry,
  },
  provider
);
```

## 安全姿态（重要）

| 主题     | 行为                                                                                                                                              |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| chainId  | **所有读路径**都会先校验 provider 的 chainId；与期望链不符直接抛 `ChainMismatchError`。主网 provider 指向测试网地址不会静默返回「未制裁」。       |
| 制裁判定 | **fail-closed**：无法确认时状态是 `unknown`，`isSanctioned()` 会抛 `SanctionStatusUnknownError`，**绝不**静默返回 `false`。                       |
| 转账模拟 | 合约的 `simulateTransfer` 是 fail-open 的（HOLD 也返回 `wouldSucceed=true`）。SDK 按 decision 自行推导，HOLD / 引擎不可达一律报告为**不可执行**。 |
| 地址校验 | 构造时校验零地址与 EIP-55 checksum，非法地址在构造期就报错。                                                                                      |
| 未知地址 | 默认按 fail-closed 处理（`options.strictUnknown` 可调）。                                                                                         |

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
  '0xSender...',
  '0xRecipient...',
  1000000000000000000n,
  '0xTokenAddress...'
);

if (validation.decision === Decision.BLOCK) {
  console.warn('Transfer blocked:', validation.reason);
} else if (validation.decision === Decision.FLAG) {
  console.warn('Transfer flagged for review:', validation.reason);
}

const canSend = await sdk.wouldTransferSucceed(
  '0xSender...',
  '0xRecipient...',
  1000000000000000000n,
  '0xTokenAddress...'
);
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

const engineProfile = await sdk.getAddressRisk('0x...'); // 引擎视角（RiskProfile struct）
const policy = await sdk.getIssuerPolicy('0xToken...'); // 8 字段 IssuerPolicy struct
const tier = await sdk.getRiskTier('0x...');
const tags = await sdk.getTags('0x...');
```

> `getRiskProfile` 的字段顺序严格按合约 `RiskRegistry.getRiskProfile`：
> `(riskScore, tier, tags, lastUpdated, sanctioned)`。

## 以太坊主网 USDC 和 USDT 发行方限制

0.3.2 的在线验收要求公开风险观测同时返回 `X-FidesOrigin-Read-Only: true` 和 `Cache-Control: no-store`。

SDK 提供发行方限制查询和转账预检。传入以太坊主网代币地址和对应账户的公开证据。调用方可从 `GET /v1/public/intelligence?chain=eip155%3A1&address=...` 获取，直接查询会把地址发送给 FidesOrigin。SDK 对这两个入口只向 Sepolia 节点发送合约和区块读取请求，在本地验证成员证明。
从 0.3.0 升级时，建议在每次预检前重新获取证据。同根续签可沿用仍有效的旧证明，期限不会延长。换根期间，仅当同一限制可在两版中独立验证时才继续复核。变动、缺失或过期的证据返回 `UNKNOWN`，不能据此授权交易。


```ts
import { ISSUER_TOKENS } from '@fintechguy71/on-chain-sdk';

const scope = { chainId: 1, token: ISSUER_TOKENS.USDC } as const;
const from = { address: sender, evidence: senderEvidence, riskScore: existingMainnetScore };
const to = { address: recipient, evidence: recipientEvidence };
const account = await sdk.getIssuerRestriction({ ...scope, ...from });
const transfer = await sdk.precheckIssuerTransfer({ ...scope, from, to });
```

SDK 校验 [Sepolia 注册表](https://sepolia.etherscan.io/address/0x5ad0a4ebfb918a06e9ae2eeb6761aa6872c467a7) 的代码、终局和最新快照，以及证据时效、最后一次限制或解除记录、合约状态和资产证明。同一笔预检的双方使用同一份链上快照。

- 有效命中返回 `ISSUER_RESTRICTED` 和 `REVIEW`，该资产分数下限为 75，保留更高的主网评分。转账预检取双方已知分数的最大值。调用方已有的阻断及隔离决定仍优先。
- 无法证明命中时返回 `UNKNOWN`，保留输入分值，缺少分值时为 `null`。缺证、解除、换根和过期均不能证明安全。网络或输入不匹配时拒绝请求。
- `transactionAuthorized` 恒为 `false`，该复核不改变制裁判定、Sepolia 画像和原有引擎预检。证明根承诺资产、地址和限制事件。证据更新时间及状态明细由公开数据包提供。

安装后执行 `pnpm exec fides-verify-issuer --application`，可使用当前发布的公开事件样本，分别核验两个公共节点上的 SDK 结果和合约 `verify` 返回值。脚本也接受一个已发布的公开清单文件路径，供自动回读指定版本。该脚本只读，无需签名或私钥。

## 名单判定与 0.2 迁移

```ts
const check = await sdk.getSanctionStatus(address, { proof, expectedRoot });
console.log(check.status, check.scope, check.reasonCode, check.blockHash);
```

| 证据                                                   | 结果                                 |
| ------------------------------------------------------ | ------------------------------------ |
| RiskRegistry 中存在档案且 sanctioned 标志为真          | `sanctioned`，范围为 `risk-registry` |
| 100/4 叶子通过合约和本地成员证明                       | `sanctioned`，范围为 `merkle-root`   |
| 复算完整集合与该链、注册表和当前根一致，且地址缺席     | `clear`，仅限本次根覆盖的集合        |
| 只有高分、缺少证明、证明错误、根冲突、档案和根均无证据 | `unknown`，交给人工复核              |

保留布尔接口 `isSanctioned(address, options)`，遇到 `unknown` 抛出 `SanctionStatusUnknownError`。历史叶子编码为 100/4，混合根未携带名单归属。不能仅凭该叶子声称命中特定监管机构的名单。`verifyMerkleMembership(address, root, proof)` 在本地核验该类叶子，返回 false 时仍然无法确认缺席。

有完整快照时传入 `{ completeSet: { chainId, registry, root, entries } }`。`registry` 为 Merkle 注册表地址，`entries` 包含全部风险层级的 `{ address, riskScore, tier }`。按小写地址排序，对 ABI 编码的 `(address,uint256,uint8)` 进行两次 Keccak 哈希，节点成对排序后哈希，奇数末项复制配对。缺少任意叶子会导致根校验失败。

查询固定在同一区块并复查区块哈希。区块高度、哈希和时间分别为 `blockNumber`、`blockHash`、`blockTimestamp`。`evidenceAt` 只表示可取得的档案更新时间，无法确认时为 null。`evaluatedAt` 和 `readAt` 是本地判定和读取时间。时间单位均为 Unix 秒。调用方仍需独立核对来源、快照有效期和链上最终性。

## PilotAsset 离线校验

支持本地链 31337 和 Sepolia 11155111。金额使用最小单位的十进制整数字符串或 bigint。包自带 `PILOT_ASSET_ABI`，无需导入合约构建目录。

- `buildPilotIntent(domain, intent)`、`buildPilotPermit(domain, permit)` 和 `buildPilotRelease(domain, release)` 生成 EIP-712 域、类型、消息和摘要。`domain` 提供 `chainId` 与 `verifyingContract`，域名为 FidesOrigin Pilot，版本为 1。Permit 绑定含域的 intentHash 与付款人、收款人资格版本。
- 钱包或代理可先运行 `checkPilotCall(call, limits, now)`。仅接受包含 `chainId`、`from`、`to`、零 `value` 和 `data` 的单次直接调用。传入完整请求，保留一切额外字段供拒绝批处理与再委托。校验器解码并重新编码 0x643cc0f7 调用，按独立配置核对合约、付款人、执行人、具名收款人、签发人及任期、金额上限、版本和有效期。时间由可信来源提供。签名字段仅参与 ABI 字节比较。`matches` 只描述本地限制，始终返回 `transactionAuthorized: false`。本包不签名或提交交易，最终由 PilotAsset 在交易内校验签名、nonce、资格、余额和限额。
- `verifyPilotEvidence(evidence, { snapshot, indexedThrough })` 核对授权签名、两个发布见证、交易输入、同一回执中的 Transfer 与 IntentConsumed、余额与额度变化。可选的 `snapshot` 应独立取得。调用结果区分执行效果和索引进度，`unverified` 列出尚未证实的内容。离线一致性不能证明回执已上链、数据来源可信或区块已最终确认。
- `assessTransferEffect(evidence)` 可检查单笔稳定币转账。回执成功仍需核对返回值、事件及余额变化。HOLD 未移动资金时需复核，只有对应 Transfer、FundsQuarantined 和金库余额变化一致才报告 `escrowed`。

```ts
import { checkPilotCall } from '@fintechguy71/on-chain-sdk';

const check = checkPilotCall(
  walletRequest,
  {
    chainId: 11155111,
    verifyingContract: asset,
    payer,
    executor,
    recipient,
    maxAmount: '100',
    issuer,
    issuerEpoch,
    dataVersion,
    policyVersion,
    validAfter,
    validUntil,
  },
  trustedTime
);
if (!check.matches) console.warn(check.reasonCode);
```

已安装后可用 `fides-verify-pilot evidence.json` 复核本地预演 JSON。第二个可选参数为独立快照文件。返回码 0 表示内部一致，1 表示校验失败，2 表示输入或读取错误。

在仓库设置 `FIDES_PILOT_VECTOR` 为合约预演脚本 `apps/contracts/scripts/rehearse-pilot.js` 已生成的 JSON 绝对路径，运行 `pnpm --filter @fintechguy71/on-chain-sdk run test --maxWorkers=2` 和 `pnpm --filter @fintechguy71/on-chain-sdk run check:package`。后者隔离安装压缩包，编译严格类型示例，校验两种模块入口并执行离线 CLI。无需联网查询合约。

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
const unsub2 = sdk.onRiskProfileUpdated((account, riskScore, tier, isSanctioned) => {
  /* ... */
});

// 新增制裁地址 —— 由 RiskProfileUpdated 派生（已部署注册表没有 SanctionAdded 事件）
const unsub3 = sdk.onSanctionAdded((account, reason) => {
  console.log('Sanctioned:', account, reason);
});

unsub();
unsub2();
unsub3();
// 或全部移除
sdk.removeAllListeners();
```

## 注意

- 地址会经 ethers `getAddress` 校验（EIP-55 checksum）。传入地址请用合法大小写或全小写。
- 所有查询均为 `view` 调用，不消耗 Gas、不产生链上状态变更。
