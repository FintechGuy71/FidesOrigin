import deployments from "../../../packages/config/deployments.json";

const sepolia = deployments.networks.sepolia;

export const SEPOLIA_CHAIN_ID = sepolia.chainId;
export const RISK_REGISTRY_ADDRESS = sepolia.current.RiskRegistry;
export const MERKLE_RISK_REGISTRY_ADDRESS = sepolia.current.MerkleRiskRegistry;
export const POLICY_ENGINE_ADDRESS = sepolia.current.PolicyEngine;
export const COMPLIANCE_ENGINE_ADDRESS = sepolia.current.ComplianceEngine;
export const QUARANTINE_VAULT_ADDRESS = sepolia.current.QuarantineVault;
/** ComplianceEngine 是 Diamond（EIP-2535）：facet 数随部署变化，不写死。 */
export const DIAMOND_FACET_COUNT = Object.keys(sepolia.diamond.facets).length;
export const SUBGRAPH_URL =
  process.env.NEXT_PUBLIC_SUBGRAPH_URL ||
  "https://api.studio.thegraph.com/query/1749664/fidesorigin-sepolia/version/latest";
export const RELEASE_URL = "https://github.com/FintechGuy71/FidesOrigin/releases/latest";
export const RELEASE_EVIDENCE_URL =
  "https://github.com/FintechGuy71/FidesOrigin/releases/latest/download/fidesorigin-verification-evidence.zip";

/** 图版里的地址缩写：首 6 位 + 末 4 位，与 Etherscan 的显示习惯一致。 */
export function abbreviateAddress(address: string): string {
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

export function etherscanAddress(address: string): string {
  return `https://sepolia.etherscan.io/address/${address}`;
}
