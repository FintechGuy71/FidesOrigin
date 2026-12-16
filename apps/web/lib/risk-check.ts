import { SEPOLIA_CHAIN_ID } from './deployment';
import type { Locale } from '@/i18n/locales';

export const PUBLIC_RISK_CHECK_URL =
  process.env.NEXT_PUBLIC_RISK_CHECK_URL || '/api/v1/public/risk-check';

export type PublicRisk = {
  address: string;
  risk_level: 'UNKNOWN' | 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  risk_score: number;
  known_address?: boolean;
  tags: string[];
  risk_factors: { name?: string; type?: string; description?: string }[];
  transactions_count?: number;
  last_updated_at?: string | null;
};

export function isScreeningAddress(value: string) {
  return /^0x[0-9a-fA-F]{40}$/.test(value.trim());
}

/** A valid UNKNOWN result is distinct from an unavailable or malformed response. */
export async function fetchPublicRisk(address: string, lang: Locale, timeoutMs = 60_000): Promise<PublicRisk | null> {
  if (!isScreeningAddress(address)) return null;
  const query = new URLSearchParams({ address: address.trim(), chainId: String(SEPOLIA_CHAIN_ID), lang });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${PUBLIC_RISK_CHECK_URL}?${query}`, {
      headers: { Accept: 'application/json' }, signal: controller.signal,
    });
    if (!response.ok) return null;
    const data = await response.json();
    const level = data?.risk_level?.toUpperCase();
    const score = data?.risk_score;
    if (!Number.isFinite(score) || score < 0 || score > 100 ||
        !['UNKNOWN', 'LOW', 'MEDIUM', 'HIGH', 'CRITICAL'].includes(level)) return null;
    if (data.address != null && data.address.toLowerCase() !== address.trim().toLowerCase()) return null;
    if (data.chain != null && data.chain !== 'sepolia') return null;
    // Reject contradictory evidence rather than displaying a low score badge for an unsafe result.
    if (level === 'LOW' && (score >= 50 || data.known_address === false)) return null;
    if (level === 'MEDIUM' && score >= 80) return null;
    const tags = data.tags ?? [];
    const factors = data.risk_factors ?? [];
    if (!Array.isArray(tags) || !tags.every(tag => typeof tag === 'string') ||
        !Array.isArray(factors) || !factors.every(f => typeof (f?.name || f?.type) === 'string' &&
          (f.description == null || typeof f.description === 'string'))) return null;

    return {
      address: address.trim(),
      risk_level: level,
      risk_score: score,
      known_address: data.known_address,
      tags,
      risk_factors: factors,
      transactions_count: Number.isSafeInteger(data.transactions_count) && data.transactions_count >= 0
        ? data.transactions_count : undefined,
      last_updated_at: typeof data.last_updated_at === 'string' ? data.last_updated_at : null,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
