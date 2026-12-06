export type RiskBadgeKind = 'unknown' | 'low' | 'medium' | 'high';

/** Unknown evidence must never be rendered as a green/low-risk result. */
export function getRiskBadgeKind(
  level: unknown,
  score: number = 0,
  sanctioned: boolean = false
): RiskBadgeKind {
  const normalized = String(level || 'UNKNOWN').toUpperCase();
  if (sanctioned || normalized === 'HIGH' || normalized === 'CRITICAL' || score >= 80) {
    return 'high';
  }
  if (normalized === 'MEDIUM' || score >= 50) return 'medium';
  if (normalized === 'LOW') return 'low';
  return 'unknown';
}
