import { Decision, RiskTier } from './types.js';

/**
 * Format Decision enum to human-readable string
 */
export function formatDecision(decision: Decision): string {
  const map: Record<Decision, string> = {
    [Decision.ALLOW]: 'ALLOW',
    [Decision.BLOCK]: 'BLOCK',
    [Decision.FLAG]: 'FLAG',
    [Decision.HOLD]: 'HOLD',
  };
  return map[decision] ?? 'UNKNOWN';
}

/**
 * Format RiskTier enum to human-readable string
 */
export function formatRiskTier(tier: RiskTier): string {
  const map: Record<RiskTier, string> = {
    [RiskTier.UNKNOWN]: 'Unknown',
    [RiskTier.LOW]: 'Low Risk',
    [RiskTier.MEDIUM]: 'Medium Risk',
    [RiskTier.HIGH]: 'High Risk',
    // [Audit 2026-12-07 #18 P2] CRITICAL 之前缺失 → 最高危档位被渲染成 'Unknown'
    [RiskTier.CRITICAL]: 'Critical Risk',
  };
  return map[tier] ?? 'Unknown';
}

/**
 * Check if decision is BLOCK
 */
export function isBlocked(decision: Decision): boolean {
  return decision === Decision.BLOCK;
}

/**
 * Parse raw RiskProfile from contract into typed object
 */
export function parseRiskProfile(raw: any): { score: number; tier: RiskTier; sanctioned: boolean } {
  return {
    score: Number(raw.riskScore ?? raw[0] ?? 0),
    tier: Number(raw.tier ?? raw[1] ?? 0) as RiskTier,
    // [Audit 2026-12-07 #18 P2] 位置回退索引此前写成 raw[3]，而合约返回顺序里
    // index 3 是 lastUpdated（时间戳）、isSanctioned 在 index 4
    // （RiskRegistry.sol:690-705）→ 传数组形状时 sanctioned 恒为真值。
    sanctioned: Boolean(raw.isSanctioned ?? raw[4] ?? false),
  };
}

/**
 * Get CSS color for risk tier (useful for frontend displays)
 */
export function getRiskColor(tier: RiskTier): string {
  const colors: Record<RiskTier, string> = {
    [RiskTier.UNKNOWN]: '#9CA3AF',  // gray-400
    [RiskTier.LOW]: '#10B981',      // emerald-500
    [RiskTier.MEDIUM]: '#F59E0B',   // amber-500
    [RiskTier.HIGH]: '#EF4444',     // red-500
    // [Audit 2026-12-07 #18 P2] CRITICAL 之前缺失 → 最高危档位显示为中性灰色
    [RiskTier.CRITICAL]: '#7C2D12', // red-900
  };
  return colors[tier] ?? colors[RiskTier.UNKNOWN];
}

/**
 * Get emoji/icon for risk tier
 */
export function getRiskIcon(tier: RiskTier): string {
  const icons: Record<RiskTier, string> = {
    [RiskTier.UNKNOWN]: '❓',
    [RiskTier.LOW]: '✅',
    [RiskTier.MEDIUM]: '⚠️',
    [RiskTier.HIGH]: '🚫',
    // [Audit 2026-12-07 #18 P2] CRITICAL 之前缺失 → 最高危档位显示为 ❓
    [RiskTier.CRITICAL]: '⛔',
  };
  return icons[tier] ?? icons[RiskTier.UNKNOWN];
}

/**
 * Validate Ethereum address format
 */
export function isValidAddress(address: string): boolean {
  return /^0x[a-fA-F0-9]{40}$/.test(address);
}

/**
 * Shorten address for display (0x1234...5678)
 */
export function shortenAddress(address: string, chars = 4): string {
  if (!address || address.length < 2 + chars * 2) return address;
  return `${address.slice(0, 2 + chars)}...${address.slice(-chars)}`;
}

/**
 * Convert wei to human-readable string with decimals
 */
export function formatAmount(wei: bigint, decimals = 18, precision = 4): string {
  const divisor = 10n ** BigInt(decimals);
  // [Audit 2026-12-07 #18 P3] 原实现直接 slice：小数位被【截断】而不是四舍五入
  // （0.9999999 → '0.9999'），且当 wei 为负时 remainder 为负、padStart 不生效，
  // 会产出 '-1.-5' 这种非法字符串。现在：显式取符号、四舍五入、并处理进位。
  const negative = wei < 0n;
  const abs = negative ? -wei : wei;
  let integer = abs / divisor;
  const remainder = abs % divisor;
  const scale = 10n ** BigInt(precision);
  let scaled = (remainder * scale + divisor / 2n) / divisor;
  if (scaled >= scale) {
    // 四舍五入进位到整数部分
    scaled -= scale;
    integer += 1n;
  }
  const fractional = scaled.toString().padStart(precision, '0');
  const sign = negative && (integer !== 0n || scaled !== 0n) ? '-' : '';
  return `${sign}${integer}.${fractional}`;
}
