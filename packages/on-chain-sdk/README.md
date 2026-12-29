# @fintechguy71/on-chain-sdk

FidesOrigin On-Chain SDK 提供 Guard 转账预检、风险画像查询、事件订阅和离线证据校验。SDK 不签名或广播交易。

> 示例使用 Sepolia 测试网。合约地址见仓库 `DEPLOYED.md`。其他部署请通过构造参数传入自己的地址集。

## 安装

使用有读取权限的 GitHub Packages 账号，配置 `@fintechguy71:registry=https://npm.pkg.github.com`。安装固定版本。

```bash
pnpm add @fintechguy71/on-chain-sdk@0.3.3 ethers@6 --save-exact
```

## 快速开始

以下 TypeScript 示例可依次放入同一个 `.mts` 文件（`module: NodeNext`、`target: ES2022`）。示例共用一个 ethers v6 Provider 和 SDK 实例。请使用可信的 Sepolia RPC，节点能看到查询参数。

```ts
import {
  Decision,
  FidesOriginSDK,
  SEPOLIA_ADDRESSES,
  SEPOLIA_CHAIN_ID,
} from '@fintechguy71/on-chain-sdk';
import { JsonRpcProvider } from 'ethers';

const provider = new JsonRpcProvider('https://ethereum-sepolia-rpc.publicnode.com');
const sdk = new FidesOriginSDK(SEPOLIA_ADDRESSES, provider, { chainId: SEPOLIA_CHAIN_ID });
const token = SEPOLIA_ADDRESSES.compliantStableCoin;
const amount = 1_000_000n; // 1 fUSD，演示合约使用 6 位小数
```

普通 RPC 调用方可先使用下文的 `precheckTransfer`。传入完整的发送方和接收方地址，金额用代币最小单位的 `bigint` 表示。

## 网络和判定规则

| 主题     | 行为                                                                                                            |
| -------- | --------------------------------------------------------------------------------------------------------------- |
| chainId  | SDK 在链上查询前校验 Provider 的链 ID。不匹配时抛出 `ChainMismatchError`。订阅事件前需自行核对网络。            |
| 制裁判定 | 无法确认时状态为 `unknown`，`isSanctioned()` 会抛出 `SanctionStatusUnknownError`。                              |
| 转账模拟 | SDK 根据 `decision` 和 `reason` 推导结果。遇到 HOLD 或识别出旧版合约跳过引擎检查时，`wouldSucceed` 为 `false`。 |
| 地址校验 | 构造时检查 `complianceEngine`、`riskRegistry` 和传入的 `merkleRiskRegistry`，拒绝零地址和错误的 EIP-55 校验和。 |
| 未知地址 | `precheckTransfer` 默认阻断缺少档案的地址，可用 `options.strictUnknown` 调整。                                  |

### 自定义部署的 chainId

自定义部署至少提供 `complianceEngine` 和 `riskRegistry`。省略 `options.chainId` 时，SDK 尝试从已知部署地址推断网络。推断失败会在构造时抛出 `CHAIN_ID_UNKNOWN`。下面的示例适用于 Sepolia 上的自定义部署。

```ts
import type { ContractAddresses } from '@fintechguy71/on-chain-sdk';

export function connectSepolia(customAddresses: ContractAddresses) {
  return new FidesOriginSDK(customAddresses, provider, { chainId: SEPOLIA_CHAIN_ID });
}
```

## Guard 交易前校验

### 免鉴权预检（第三方可用）

```ts
export async function precheck(from: string, to: string) {
  const result = await sdk.precheckTransfer(from, to, amount, token);
  if (!result.wouldSucceed) {
    console.warn(Decision[result.decision], result.reason); // BLOCK 或 HOLD
  }
  return result;
}
```

SDK 根据链上读数检查双方档案、制裁和高分、收款方黑名单、单笔和每日限额及冷却期。它不评估 PolicyEngine 规则钩子（`policyHooksEvaluated` 为 `false`），也无法读取引擎的未知档案开关。预检结果可能与引擎判定不同，`wouldSucceed` 为 `true` 也不能保证实际转账成功。

### 直连引擎（调用方受限）

合约要求 `msg.sender == from` 或调用方持有 `OPERATOR_ROLE`。SDK 将第一个参数 `from` 作为合约入参传入，普通 `JsonRpcProvider` 不会据此设置 `eth_call` 的调用方。SDK 将合约的 `UnauthorizedCaller(address)` 错误转为 `UnauthorizedCallerError`。

```ts
export async function validateWithEngine(from: string, to: string) {
  const result = await sdk.validateTransfer(from, to, amount, token);
  if (result.decision !== Decision.ALLOW) {
    console.warn(Decision[result.decision], result.reason);
  }
  return result;
}
```

只需布尔值时可调用 `await sdk.wouldTransferSucceed(from, to, amount, token)`。该方法同样受调用方限制，ALLOW 和 FLAG 返回 `true`，BLOCK 和 HOLD 返回 `false`。

## 风险画像查询

```ts
export async function readRisk(address: string) {
  const profile = await sdk.getRiskProfile(address);
  console.log(profile.riskScore, profile.tier, profile.isSanctioned, profile.lastUpdated);
  const engineProfile = await sdk.getAddressRisk(address);
  const policy = await sdk.getIssuerPolicy(token); // 8 字段 IssuerPolicy
  const tier = await sdk.getRiskTier(address);
  const tags = await sdk.getTags(address);
  return { profile, engineProfile, policy, tier, tags };
}
```

合约 `RiskRegistry.getRiskProfile` 依次返回 `(riskScore, tier, tags, lastUpdated, sanctioned)`。SDK 将最后一项映射为 `profile.isSanctioned`。该字段仅反映注册表标记，完整的名单判断见下文。

## 以太坊主网 USDC 和 USDT 发行方限制

从 0.3.2 起，在线验收要求公开风险观测接口 `/v1/public/risk-observation` 同时返回 `X-FidesOrigin-Read-Only: true` 和包含 `no-store` 的 `Cache-Control`。

查询参数 `chainId: 1` 和 `token` 指定以太坊主网资产。SDK 的 Provider 仍连接 Sepolia，以读取发行方限制注册表和相关区块。SDK 在本地验证成员证明。

每方传入一个 `IssuerAccount`，包含 `address` 和 `evidence`。可将 `GET https://api.fidesorigin.com/v1/public/intelligence?chain=eip155%3A1&address=<账户地址>` 的完整 JSON 响应用作 `evidence`。此请求会将账户地址发送给 FidesOrigin。已有主网评分时另传 `riskScore`（0–100）。查询 USDT 时将示例中的 `ISSUER_TOKENS.USDC` 换为 `ISSUER_TOKENS.USDT`。

```ts
import { ISSUER_TOKENS, type IssuerAccount } from '@fintechguy71/on-chain-sdk';

export async function reviewUSDC(from: IssuerAccount, to: IssuerAccount) {
  const scope = { chainId: 1, token: ISSUER_TOKENS.USDC } as const;
  const account = await sdk.getIssuerRestriction({ ...from, ...scope });
  const transfer = await sdk.precheckIssuerTransfer({ ...scope, from, to });
  return { account, transfer };
}
```

SDK 校验 [Sepolia 注册表](https://sepolia.etherscan.io/address/0x5ad0a4ebfb918a06e9ae2eeb6761aa6872c467a7) 的代码、终局和最新快照，以及证据时效、最后一次限制或解除记录、合约状态和资产证明。同一笔预检的双方使用同一份链上快照。

从 0.3.0 升级时，建议在每次预检前重新获取证据。同根续签可沿用仍有效的旧证明，期限不会延长。换根期间，仅当同一限制可在两版中独立验证时才继续复核。

- 有效命中返回 `ISSUER_RESTRICTED` 和 `REVIEW`，该资产分数下限为 75，保留更高的主网评分。转账预检取双方已知分数的最大值。调用方已有的阻断及隔离决定仍优先。
- 无法证明命中时，账户的 `status` 为 `unknown`，`action` 为 `UNKNOWN`，保留输入分值，缺少分值时为 `null`。缺证、解除、换根和过期均不能证明安全。网络或输入不匹配时拒绝请求。
- `transactionAuthorized` 恒为 `false`，该复核不改变制裁判定、Sepolia 画像和原有引擎预检。证明根承诺资产、地址和限制事件。证据更新时间及状态明细由公开数据包提供。

安装后执行 `pnpm exec fides-verify-issuer --application`，脚本会联网获取公开事件样本，将样本发往两个公共节点，分别核验 SDK 结果和合约 `verify` 返回值，并检查公开风险观测和统计数据。也可用已发布的公开清单文件路径替代 `--application`，仅对指定版本执行样本和链上校验。两种模式都无需签名或私钥。

## 名单判定与 0.2 迁移

```ts
export async function checkSanctions(address: string, proof: string[], expectedRoot: string) {
  const check = await sdk.getSanctionStatus(address, { proof, expectedRoot });
  console.log(check.status, check.scope, check.reasonCode, check.blockHash);
  return check;
}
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
import {
  checkPilotCall,
  type PilotCall,
  type PilotCallLimits,
  type PilotInteger,
} from '@fintechguy71/on-chain-sdk';

export function reviewPilot(
  walletRequest: PilotCall,
  limits: PilotCallLimits,
  trustedTime: PilotInteger
) {
  const check = checkPilotCall(walletRequest, limits, trustedTime);
  if (!check.matches) console.warn(check.reasonCode);
  return check;
}
```

`limits` 来自钱包独立配置，包含 `chainId`、`verifyingContract`、`payer`、`executor`、`recipient`、`maxAmount`（如 `'100'`）、`issuer`、`issuerEpoch`、`dataVersion`、`policyVersion`、`validAfter` 和 `validUntil`。不要从待检查的请求生成这些限制。

安装后可用 `pnpm exec fides-verify-pilot evidence.json` 复核本地预演 JSON。第二个可选参数为独立快照文件。返回码 0 表示内部一致，1 表示校验失败，2 表示输入或读取错误。

在仓库设置 `FIDES_PILOT_VECTOR` 为合约预演脚本 `apps/contracts/scripts/rehearse-pilot.js` 已生成的 JSON 绝对路径，运行 `pnpm --filter @fintechguy71/on-chain-sdk run test --maxWorkers=2` 和 `pnpm --filter @fintechguy71/on-chain-sdk run check:package`。后者隔离安装压缩包，编译严格类型示例，校验两种模块入口并执行离线 CLI。无需联网查询合约。

## 隔离（hold）

用记录 ID 读取 Diamond 引擎的隔离记录。下面获取第一页及首条记录，空列表返回 `record: null`。

```ts
export async function readQuarantine() {
  const total = await sdk.getQuarantineListLength();
  const ids = await sdk.getQuarantineListPaginated(0, 50);
  const [firstId] = ids;
  const record = firstId ? await sdk.getQuarantineRecord(firstId) : null;
  return { total, ids, record };
}
```

SDK 不提供释放方法。引擎的 `releaseQuarantine(bytes32)` 需要 `OPERATOR_ROLE`，只更新记录并发出事件。金库放款需另行调用 `QuarantineVault.releaseFunds(bytes32)`，调用方须有 `RELEASE_ROLE`。

## 转账模拟

从 0.3.2 升级到 0.3.3 后，同一个 SDK 实例可依次模拟多个币种。每次调用都使用本次指定的 `coinAddress`，省略时回到构造参数中的 `compliantStableCoin`。快速开始的地址集已配置 fUSD。自定义部署缺少默认地址时，必须显式传入合规稳定币合约地址。

```ts
export async function simulate(from: string, to: string, units: bigint, coinAddress?: string) {
  const sim = await sdk.simulateStableCoinTransfer(from, to, units, coinAddress);
  console.log(sim.wouldSucceed, sim.outcome, sim.reason);
  console.log(sim.contractWouldSucceed); // 合约原始布尔值，供审计对照
  return sim;
}
```

`outcome` 可为 `allowed`、`blocked`、`held` 或 `engine-unavailable`。只有 `allowed` 对应 `wouldSucceed: true`。旧版合约可能在 HOLD 或跳过引擎检查时返回 `true`，请使用 SDK 推导的结果。无法识别的决策或本应放行却返回 `false` 的矛盾响应会抛出 `INVALID_SIMULATION_RESULT`，调用方应停止并复核。模拟无法证明资金已转移。

## 事件监听

当前 Diamond 的 `postTransferHook` 发出 `TransferRecorded`，没有发出接口声明的 `TransferValidated`。请用 `onTransferRecorded` 监听。回调中的 `success` 来自钩子调用方，不能据此推断合规决策或资金到账。

```ts
export async function watchEvents() {
  const network = await provider.getNetwork();
  if (network.chainId !== BigInt(sdk.chainId)) throw new Error('Unexpected network');

  const stopTransfers = sdk.onTransferRecorded((asset, from, to, value, success) => {
    console.log({ asset, from, to, value, success });
  });
  const stopProfiles = sdk.onRiskProfileUpdated((account, riskScore, tier, isSanctioned) => {
    console.log({ account, riskScore, tier, isSanctioned });
  });
  const stopSanctions = sdk.onSanctionAdded((account, reason) => {
    console.log(account, reason);
  });

  return () => {
    stopTransfers();
    stopProfiles();
    stopSanctions();
  };
}
```

调用 `const stop = await watchEvents()` 开始监听，结束时调用 `stop()`，也可用 `sdk.removeAllListeners()` 清除本实例的全部监听。当前 RiskRegistry 没有独立的 `SanctionAdded` 事件。`onSanctionAdded` 在每次 `RiskProfileUpdated` 标记 `isSanctioned: true` 时触发，同一地址可能重复通知。

## 注意

- 请使用符合 EIP-55 校验和或全小写的完整地址。
- 通过 RPC 查询、模拟或订阅事件无需支付链上 Gas。节点服务商可能限制请求频率或收取服务费用。用完示例的 Provider 后可调用 `provider.destroy()` 释放资源。
