import { SEPOLIA_CHAIN_ID } from './deployment';
import type { Locale } from '@/i18n/locales';
import type { IssuerAssessment } from './issuer-assessment';

export const PUBLIC_RISK_CHECK_URL =
  process.env.NEXT_PUBLIC_RISK_CHECK_URL || '/api/v1/public/risk-check';
export const SCREENING_TIMEOUT_MS = 60_000;

export type Screening = {
  chain: 'sepolia';
  asset: null;
  operation: 'screen';
  list_status: 'match' | 'no_match' | 'unknown';
  quality: 'valid' | 'stale' | 'conflict' | 'unavailable';
  action: 'block' | 'review' | 'allow';
  transaction_authorized: false;
  data_version: string | null;
  policy_version: string | null;
  evidence_at: string | null;
  read_at: string | null;
  sources: string[];
  covered_sources?: string[];
  community_scope?: 'historical_only';
  community_listed?: boolean | null;
  expires_at?: string | null;
  degraded?: boolean;
  address?: string;
  reason_codes: string[];
};

export function isRiskSignal(
  code: unknown
): code is 'registry_risk_signal' | 'database_risk_signal' {
  return code === 'registry_risk_signal' || code === 'database_risk_signal';
}

function validScreening(s: Screening): boolean {
  return (
    s?.chain === 'sepolia' &&
    s.asset === null &&
    s.operation === 'screen' &&
    s.transaction_authorized === false &&
    ['match', 'no_match', 'unknown'].includes(s.list_status) &&
    ['valid', 'stale', 'conflict', 'unavailable'].includes(s.quality) &&
    ['block', 'review', 'allow'].includes(s.action) &&
    (s.action !== 'allow' ||
      (s.list_status === 'no_match' &&
        s.quality === 'valid' &&
        !!s.evidence_at &&
        !!s.data_version &&
        !!s.policy_version &&
        !s.degraded &&
        !!s.expires_at &&
        Date.parse(s.evidence_at) <= Date.now() &&
        Date.now() < Date.parse(s.expires_at) &&
        s.sources?.length === 0 &&
        s.reason_codes?.length === 0 &&
        s.community_listed === false &&
        (s.covered_sources?.length ?? 0) > 0)) &&
    [s.sources, s.reason_codes, s.covered_sources ?? []].every(
      (list) => Array.isArray(list) && list.every((v) => typeof v === 'string')
    ) &&
    [s.evidence_at, s.read_at].every(
      (t) => t === null || (typeof t === 'string' && Number.isFinite(Date.parse(t)))
    ) &&
    [s.data_version, s.policy_version].every((v) => v === null || typeof v === 'string')
  );
}

export type PublicRisk = {
  issuer?: IssuerAssessment;
  chain?: 'sepolia';
  screening?: Screening;
  address: string;
  risk_level: 'UNKNOWN' | 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  risk_score: number;
  known_address?: boolean;
  tags: string[];
  risk_factors: { name?: string; type?: string; description?: string }[];
  transactions_count?: number;
  last_updated_at?: string | null;
};

export function factorSignal(factor: PublicRisk['risk_factors'][number]) {
  return [factor.name, factor.type].find(isRiskSignal);
}

export function isScreeningAddress(value: string) {
  return /^0x[0-9a-fA-F]{40}$/.test(value.trim());
}

/** An index fallback cannot resolve conflicting records or a change of policy. */
export class ScreeningConflict extends Error {}

// This fallback must remain available even when a previous deployment's proof chunk is gone.
function unavailableIssuer(base: PublicRisk, lang: Locale): IssuerAssessment {
  const note = {
    cn: 'Ethereum 主网发行方限制暂时无法核实',
    tw: 'Ethereum 主網發行方限制暫時無法核實',
    en: 'Ethereum mainnet issuer restrictions unavailable',
    jp: 'Ethereum メインネットの発行者制限は確認できません',
  }[lang];
  return {
    status: 'unavailable',
    rating: {
      risk_score: base.risk_score,
      risk_level: base.risk_level === 'LOW' ? 'UNKNOWN' : base.risk_level,
    },
    expiresAt: null,
    note: 'Sepolia ' + base.risk_score + '/100 · ' + note,
    traces: [],
  };
}

/** A valid UNKNOWN result is distinct from an unavailable or malformed response. */
export async function fetchPublicRisk(
  address: string,
  lang: Locale,
  signal = AbortSignal.timeout(SCREENING_TIMEOUT_MS)
): Promise<PublicRisk | null> {
  if (!isScreeningAddress(address)) return null;
  const query = new URLSearchParams({
    address: address.trim(),
    chainId: String(SEPOLIA_CHAIN_ID),
    lang,
    include_issuer: 'true',
  });
  try {
    const response = await fetch(`${PUBLIC_RISK_CHECK_URL}?${query}`, {
      headers: { Accept: 'application/json' },
      cache: 'no-store',
      signal,
    });
    if (response.status === 409) throw new ScreeningConflict();
    if (!response.ok) return null;
    const data = await response.json();
    const level = data?.risk_level?.toUpperCase();
    const score = data?.risk_score;
    if (
      !Number.isFinite(score) ||
      score < 0 ||
      score > 100 ||
      !['UNKNOWN', 'LOW', 'MEDIUM', 'HIGH', 'CRITICAL'].includes(level)
    )
      return null;
    if (data.address != null && data.address.toLowerCase() !== address.trim().toLowerCase())
      return null;
    if (data.chain != null && data.chain !== 'sepolia') return null;
    const screening = data.screening;
    if (
      screening?.address !== undefined &&
      screening.address.toLowerCase() !== address.trim().toLowerCase()
    )
      return null;
    if (
      screening !== undefined &&
      (!validScreening(screening) || !data.address || data.chain !== 'sepolia')
    )
      return null;
    // Reject contradictory evidence rather than displaying a low score badge for an unsafe result.
    if (level === 'LOW' && (score >= 50 || data.known_address === false)) return null;
    if (level === 'MEDIUM' && score >= 80) return null;
    const tags = data.tags ?? [];
    const factors = data.risk_factors ?? [];
    if (
      !Array.isArray(tags) ||
      !tags.every((tag) => typeof tag === 'string') ||
      !Array.isArray(factors) ||
      !factors.every(
        (f) =>
          typeof (f?.name || f?.type) === 'string' &&
          (f.description == null || typeof f.description === 'string')
      )
    )
      return null;

    if (screening?.action === 'allow' && (tags.some(isRiskSignal) || factors.some(factorSignal)))
      return null;

    const result: PublicRisk = {
      address: address.trim(),
      chain: data.chain,
      // Keep positive risk signals visible during degraded operation. A stale,
      // missing or inconclusive list snapshot can never support a green badge.
      risk_level: level === 'LOW' && screening?.action !== 'allow' ? 'UNKNOWN' : level,
      screening,
      risk_score: score,
      known_address: data.known_address,
      tags,
      risk_factors: factors,
      transactions_count:
        Number.isSafeInteger(data.transactions_count) && data.transactions_count >= 0
          ? data.transactions_count
          : undefined,
      last_updated_at: typeof data.last_updated_at === 'string' ? data.last_updated_at : null,
    };
    if (screening) {
      if (data.issuer_screening?.evidence) {
        try {
          const { assessIssuer } = await import('./issuer-assessment');
          result.issuer = await assessIssuer(result, data.issuer_screening, lang);
        } catch {
          // Preserve the independent Sepolia assessment, especially a block.
        }
      }
      result.issuer ??= unavailableIssuer(result, lang);
    }
    return result;
  } catch (error) {
    if (error instanceof ScreeningConflict) throw error;
    return null;
  }
}
