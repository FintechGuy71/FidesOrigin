/**
 * FidesOrigin On-Chain SDK —— 合约 ABI（human-readable，ethers v6 Interface）
 *
 * 每个 fragment 都逐字对照 apps/contracts/contracts/ 下的真实 Solidity 源码核对，
 * 注释里的 `文件 → 函数` 即为核对依据（审计时的仓库状态）。
 *
 * 只包含 view/pure 函数与事件；不含任何写方法。
 */

/* ────────────────────────────────────────────────────────────────────────────
 * RiskRegistry（apps/contracts/contracts/RiskRegistry.sol）
 * ────────────────────────────────────────────────────────────────────────────
 * 关键：getRiskProfile 的返回顺序是
 *   (riskScore, tier, tags, lastUpdated, sanctioned)
 * —— lastUpdated 在前、sanctioned 在后。
 *   依据：RiskRegistry.sol → getRiskProfile(address addr)
 */
export const RISK_REGISTRY_ABI = [
  'function getRiskProfile(address addr) view returns (uint8 riskScore, uint8 tier, bytes32[] tags, uint256 lastUpdated, bool sanctioned)',
  // RiskRegistry.sol → getProfile(address addr)：含 exists 标志（区分「无档案」与「档案干净」）
  'function getProfile(address addr) view returns (uint256 riskScore, address profileAddr, uint32 lastUpdated, uint8 riskTier, uint8 sourceConfidence, bool sanctioned, bool exists, bytes32[] tags)',
  // RiskRegistry.sol → getProfileLight(address addr)
  'function getProfileLight(address addr) view returns (uint8 riskScore, uint8 riskTier, bool sanctioned, bool exists)',
  // RiskRegistry.sol → isSanctioned(address addr)：riskProfiles[addr].exists && .sanctioned
  'function isSanctioned(address addr) view returns (bool)',
  // RiskRegistry.sol → isHighRisk(address addr)
  'function isHighRisk(address addr) view returns (bool)',
  // RiskRegistry.sol → getRiskTier(address addr)（被制裁地址恒返回 CRITICAL=4）
  'function getRiskTier(address addr) view returns (uint8)',
  // RiskRegistry.sol → getRiskScore(address addr)
  'function getRiskScore(address addr) view returns (uint8)',
  // RiskRegistry.sol → getTags(address addr)
  'function getTags(address addr) view returns (bytes32[])',
  // RiskRegistry.sol → getSanctionedAddresses() / sanctionedAddressCount()
  'function getSanctionedAddresses() view returns (address[])',
  'function sanctionedAddressCount() view returns (uint256)',
  // RiskRegistry.sol → event RiskProfileUpdated（已部署注册表唯一的档案更新事件）
  'event RiskProfileUpdated(address indexed addr, uint256 riskScore, uint8 tier, bool isSanctioned)',
  // RiskRegistry.sol → event RiskProfileRemoved
  'event RiskProfileRemoved(address indexed addr, uint256 riskScore, uint8 tier, bool wasSanctioned, uint256 timestamp)',
  // RiskRegistry.sol → event AddressTagged / AddressUntagged
  'event AddressTagged(address indexed addr, bytes32 indexed tag)',
  'event AddressUntagged(address indexed addr, bytes32 indexed tag)',
] as const;

/* ────────────────────────────────────────────────────────────────────────────
 * DiamondComplianceEngine（apps/contracts/contracts/facets/*）
 * ────────────────────────────────────────────────────────────────────────────
 * 注意：已部署的 Diamond 上 `SanctionAdded` 事件不存在（只有 RiskRegistryV2 这份
 * 未部署的废弃实现才有），因此本 ABI 不声明它。
 */
export const COMPLIANCE_ENGINE_ABI = [
  // AssetComplianceFacet.sol → validateTransfer(address,address,uint256,address)
  // ⚠ 调用方受限：msg.sender != from 且无 OPERATOR_ROLE 时 revert UnauthorizedCaller(address)。
  'function validateTransfer(address from, address to, uint256 amount, address assetContract) view returns (uint8 decision, string reason)',
  // AssetComplianceFacet.sol → getAddressRisk(address) returns IAssetCompliance.RiskProfile
  // IAssetCompliance.sol → struct RiskProfile { uint8 riskScore; RiskTier tier; bytes32[] tags; uint256 lastUpdated; bool isSanctioned; }
  'function getAddressRisk(address account) view returns (tuple(uint8 riskScore, uint8 tier, bytes32[] tags, uint256 lastUpdated, bool isSanctioned))',
  // AssetComplianceFacet.sol → getIssuerPolicy(address) returns IAssetCompliance.IssuerPolicy
  // IAssetCompliance.sol → struct IssuerPolicy { uint256 maxTxAmount; uint256 dailyLimit; bool allowMediumRisk; bool allowHighRisk; bool blockMixer; bool requireDestinationKYC; uint256 cooldownPeriod; address[] blockedTokens; }
  'function getIssuerPolicy(address issuer) view returns (tuple(uint256 maxTxAmount, uint256 dailyLimit, bool allowMediumRisk, bool allowHighRisk, bool blockMixer, bool requireDestinationKYC, uint256 cooldownPeriod, address[] blockedTokens))',
  // AdminFacet.sol → issuerPolicies(address)（Diamond 存储里的同一份策略）
  'function issuerPolicies(address issuer) view returns (tuple(uint256 maxTxAmount, uint256 dailyLimit, bool allowMediumRisk, bool allowHighRisk, bool blockMixer, bool requireDestinationKYC, uint256 cooldownPeriod, address[] blockedTokens))',
  // AssetComplianceFacet.sol → isSanctioned(address) / getRiskTier(address)
  'function isSanctioned(address account) view returns (bool)',
  'function getRiskTier(address account) view returns (uint8)',
  // AssetComplianceFacet.sol → getDailySpent(address account, address asset)
  //（合约内部按 block.timestamp / 1 days 取当日键，asset 参数被忽略）
  'function getDailySpent(address account, address asset) view returns (uint256)',
  // AdminFacet.sol → dailySpent(address account, uint256 dayKey)
  'function dailySpent(address account, uint256 dayKey) view returns (uint256)',
  // AdminFacet.sol → lastTransferTime(address account)
  'function lastTransferTime(address account) view returns (uint256)',
  // AdminFacet.sol → riskRegistry() / policyEngine()
  'function riskRegistry() view returns (address)',
  'function policyEngine() view returns (address)',
  /* ── 隔离（hold）真实 API ────────────────────────────────────────────────
   * 依据：AdminFacet.sol → getQuarantineRecord / quarantinedTxs / getQuarantineListLength /
   *        getQuarantineListPaginated；结构体字段顺序见
   *        LibComplianceStorage.sol → struct QuarantineRecord。
   *        仓库中不存在 getHeldFunds / getAllHoldRecords / getHoldRecord / releaseHold。
   */
  'function getQuarantineRecord(bytes32 id) view returns (tuple(address from, address to, uint256 amount, address token, uint256 timestamp, bool released, address operator, string reason))',
  'function quarantinedTxs(bytes32 id) view returns (tuple(address from, address to, uint256 amount, address token, uint256 timestamp, bool released, address operator, string reason))',
  'function getQuarantineListLength() view returns (uint256)',
  'function getQuarantineListPaginated(uint256 offset, uint256 limit) view returns (bytes32[])',
  // IAssetCompliance.sol:89 → event TransferValidated
  // ⚠ [AUDIT 2026-12-07] 该事件只在接口里声明，apps/contracts 全仓没有任何 emit ——
  //   已部署的 Diamond 上永不触发。保留声明仅为兼容未来可能补 emit 的 facet；
  //   需要真实事件请用下面的 TransferRecorded。
  'event TransferValidated(address indexed asset, address indexed from, address indexed to, uint256 amount, uint8 decision, string reason)',
  // AssetComplianceFacet.sol:135 → event TransferRecorded（postTransferHook 真实发出）
  'event TransferRecorded(address indexed asset, address indexed from, address indexed to, uint256 amount, bool success)',
  // IComplianceErrors.sol → error UnauthorizedCaller(address caller)
  // 引擎 validateTransfer 对非发送方调用方抛出的自定义错误（SDK 需要识别并给出可操作提示）。
  'error UnauthorizedCaller(address caller)',
] as const;

/* ────────────────────────────────────────────────────────────────────────────
 * MerkleRiskRegistry（apps/contracts/contracts/MerkleRiskRegistry.sol）
 * ────────────────────────────────────────────────────────────────────────────
 * 已部署的 OFAC 名单在这份合约上（DEPLOYED.md「Merkle 风险名单状态」）：
 * data-sync 只推送 Merkle root，链上没有逐地址分数，因此「是否在 OFAC 名单内」
 * 必须靠 Merkle proof 在链上核验 —— 单靠 root 无法证否。
 *
 * ⚠ Diamond 的 MerkleRiskRegistryFacet 有自己的一份 diamond storage root，
 *   与这份独立合约的 root 不是同一个；已部署的 OFAC root 只在独立合约上。
 */
export const MERKLE_REGISTRY_ABI = [
  // MerkleRiskRegistry.sol → bytes32 public merkleRoot / function getMerkleRoot()
  'function merkleRoot() view returns (bytes32)',
  'function getMerkleRoot() view returns (bytes32)',
  // MerkleRiskRegistry.sol → verifyAddress(address addr, uint256 riskScore, uint8 riskTier, bytes32[] proof)
  'function verifyAddress(address addr, uint256 riskScore, uint8 riskTier, bytes32[] proof) view returns (bool)',
  // MerkleRiskRegistry.sol → batchVerify(address[], uint256[], uint8[], bytes32[][])
  'function batchVerify(address[] addresses, uint256[] riskScores, uint8[] riskTiers, bytes32[][] proofs) view returns (bool[])',
  // MerkleRiskRegistry.sol → getAddressRiskScore(address) / mapping addressRiskScores
  'function getAddressRiskScore(address addr) view returns (uint256)',
  'function addressRiskScores(address addr) view returns (uint256)',
  // MerkleRiskRegistry.sol → hasTag(address addr, bytes32 tag)
  'function hasTag(address addr, bytes32 tag) view returns (bool)',
  // MerkleRiskRegistry.sol → getMerkleRootHistory()
  'function getMerkleRootHistory() view returns (bytes32[])',
] as const;

/* ────────────────────────────────────────────────────────────────────────────
 * CompliantStableCoin（apps/contracts/contracts/examples/CompliantStableCoin.sol）
 * ────────────────────────────────────────────────────────────────────────────
 * ⚠ simulateTransfer 在合约里是 fail-open 的：HOLD 也会返回 wouldSucceed=true，
 *   引擎不可达时返回 (true, ALLOW, "engine check skipped (unauthorized or unavailable)")。
 *   SDK 必须自行按 decision 推导，见 src/index.ts → deriveSimulationOutcome()。
 */
export const STABLE_COIN_ABI = [
  'function simulateTransfer(address from, address to, uint256 amount) view returns (bool wouldSucceed, uint8 decision, string reason)',
  // CompliantStableCoin.sol → IAssetCompliance public complianceEngine / bool public complianceEnabled
  'function complianceEngine() view returns (address)',
  'function complianceEnabled() view returns (bool)',
] as const;

/* ────────────────────────────────────────────────────────────────────────────
 * 已部署合约地址（Sepolia，见仓库 DEPLOYED.md 与 packages/config/src/chains.ts）
 * 仅作「文档默认 / 参考」导出；生产集成应通过构造参数传入自己的地址集。
 * ──────────────────────────────────────────────────────────────────────────── */
export const SEPOLIA_ADDRESSES = {
  complianceEngine: '0xdF36A8b16F064308eeDE21A740FAc4e87b724F0E', // DiamondComplianceEngine
  riskRegistry: '0x953f985f38f94d6159c0600d1f15D543895cE896',     // RiskRegistry
  policyEngine: '0xCA12BB2daD2a6D429277823366D8C88a490EDDeA',     // PolicyEngine
  merkleRiskRegistry: '0x31A034efbe22eDc1a78ceb37F52BA869D869c33B', // MerkleRiskRegistry（OFAC 名单实际所在）
  compliantStableCoin: '0x2245A8FCf6aca017327eA8950Ba510e9596595E9', // CompliantStableCoin (fUSD)
  fidesCompliance: '0x2625eA99A0E7D419b8051C4f2B3cC0b5d78d79D5',  // FidesCompliance (UUPS)
} as const;

/** Sepolia chainId（packages/config/src/chains.ts → SUPPORTED_CHAINS.sepolia.id） */
export const SEPOLIA_CHAIN_ID = 11155111;

/**
 * 已知部署地址 → chainId（来源：DEPLOYED.md「链上部署 — Sepolia」）。
 * 用于在未显式传 options.chainId 时推断期望链；推断不出就必须显式声明。
 */
const KNOWN_DEPLOYMENT_ADDRESSES: readonly string[] = [
  SEPOLIA_ADDRESSES.complianceEngine, // DiamondComplianceEngine
  SEPOLIA_ADDRESSES.riskRegistry, // RiskRegistry
  SEPOLIA_ADDRESSES.policyEngine, // PolicyEngine
  SEPOLIA_ADDRESSES.merkleRiskRegistry, // MerkleRiskRegistry
  SEPOLIA_ADDRESSES.compliantStableCoin, // CompliantStableCoin
  SEPOLIA_ADDRESSES.fidesCompliance, // FidesCompliance
];

export const KNOWN_DEPLOYMENT_CHAIN_IDS: Readonly<Record<string, number>> = Object.freeze(
  Object.fromEntries(
    KNOWN_DEPLOYMENT_ADDRESSES.map((address) => [address.toLowerCase(), SEPOLIA_CHAIN_ID])
  )
);
