import type { Locale } from '@/i18n/locales';
import type { PublicRisk } from './risk-check';
import { verifyIssuerEvidence } from './issuer-labels';

type AssessmentInput = {
  status: 'match' | 'no_match' | 'unavailable';
  transaction_authorized: false;
  action: 'review' | null;
  risk_score: number | null;
  evidence: Record<string, unknown> | null;
};

export type IssuerAssessment = {
  status: AssessmentInput['status'];
  rating: Pick<PublicRisk, 'risk_score' | 'risk_level'> &
    Partial<Pick<PublicRisk, 'tags' | 'risk_factors'>>;
  tag?: string;
  expiresAt: string | null;
  note: string;
  traces: { asset: string; tx: string }[];
};

const copy = {
  cn: {
    hit: 'Ethereum 主网发行方限制',
    clear: 'Ethereum 主网 USDT / USDC 未命中发行方限制',
  },
  tw: {
    hit: 'Ethereum 主網發行方限制',
    clear: 'Ethereum 主網 USDT / USDC 未命中發行方限制',
  },
  en: {
    hit: 'Ethereum mainnet issuer restriction',
    clear: 'No USDT / USDC issuer restriction found on Ethereum mainnet',
  },
  jp: {
    hit: 'Ethereum メインネットの発行者制限',
    clear: 'Ethereum メインネットで USDT / USDC の発行者制限に該当なし',
  },
};

// The Sepolia decision and its score remain unchanged. A proof may raise the
// displayed score once for the address, regardless of the number of tokens.
export async function assessIssuer(
  base: PublicRisk,
  input: AssessmentInput,
  lang: Locale
): Promise<IssuerAssessment | undefined> {
  const d = copy[lang];
  const score = base.risk_score;
  const level = base.risk_level;
  const prefix = 'Sepolia ' + score + '/100 · ';
  if (
    !input?.evidence ||
    base.chain !== 'sepolia' ||
    !base.screening ||
    input.transaction_authorized !== false ||
    typeof input.evidence.sha256 !== 'string' ||
    !/^[a-f0-9]{64}$/.test(input.evidence.sha256)
  )
    return;
  const { summary, labels } = await verifyIssuerEvidence(
    base.address.toLowerCase(),
    input.evidence
  );
  const hit = labels.length > 0;
  if (
    input.status !== (hit ? 'match' : 'no_match') ||
    input.action !== (hit ? 'review' : null) ||
    input.risk_score !== (hit ? 75 : null)
  )
    return;
  const combined = hit ? Math.max(score, 75) : score;
  const higher = level === 'CRITICAL' || level === 'HIGH';
  const tag = hit ? d.hit + ' · ' + labels.map((row) => row.asset).join(' / ') : undefined;
  return {
    status: input.status,
    tag,
    rating: {
      risk_score: combined,
      risk_level:
        hit && !higher ? (combined >= 95 ? 'CRITICAL' : combined >= 80 ? 'HIGH' : 'MEDIUM') : level,
      ...(tag && {
        tags: [...base.tags, tag],
        risk_factors: [...base.risk_factors, { name: 'issuer_restricted', description: tag }],
      }),
    },
    expiresAt: summary.expiresAt,
    note: prefix + (tag ? tag + ' · 75/100' : d.clear),
    traces: labels.map(({ asset, tx }) => ({ asset, tx })),
  };
}
