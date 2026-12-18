import type { Locale } from '@/i18n/locales';
import { factorSignal, isRiskSignal, type PublicRisk } from './risk-check';

const signalLabels = {
  en: { registry_risk_signal: 'Registry risk flag', database_risk_signal: 'Database risk tag' },
  cn: { registry_risk_signal: '注册表风险标记', database_risk_signal: '数据库风险标签' },
  tw: { registry_risk_signal: '登錄檔風險標記', database_risk_signal: '資料庫風險標籤' },
  jp: {
    registry_risk_signal: 'レジストリのリスクフラグ',
    database_risk_signal: 'データベースのリスクタグ',
  },
};

// The stored tags come from the backend's fallback markers and data-sync's
// TAG_VOCABULARY. Only screening.sources describes current list evidence.
const historicalListTags = new Set([
  'SANCTIONED',
  'SANCTIONED_LIST',
  'SANCTIONS',
  'SDN',
  'OFAC',
  'OFAC SDN',
  'OFAC/SDN',
  'OFAC_SDN',
  'OFAC_SDN_ADVANCED',
  'OFAC_SDN_ADVANCED_STATIC',
  'OFAC_SDN_FALLBACK',
  'HMT',
  'OFSI',
  'UKSL',
  'HMT_OFSI',
  'HMT_OFSI_STATIC',
  'OPENSANCTIONS',
  'OPEN_SANCTIONS',
  'OPEN_SANCTIONS_STATIC',
  'STATIC_SNAPSHOT',
  'STATIC_CACHE',
  'LOCAL_CACHE',
  'CHAINALYSIS',
  'INTERNAL',
]);

const historicalLabel: Record<Locale, string> = {
  en: 'Historical risk tag (cannot confirm list membership)',
  cn: '历史风险标签（不能证明已列入名单）',
  tw: '歷史風險標籤（無法證明已列入名單）',
  jp: '過去のリスクタグ（リスト掲載の証拠にはなりません）',
};

const archiveLabel: Record<Locale, string> = {
  en: 'Scam Sniffer archive',
  cn: 'Scam Sniffer 历史记录',
  tw: 'Scam Sniffer 歷史紀錄',
  jp: 'Scam Sniffer の過去の記録',
};

const archiveMarker = (tag: string) => /^SCAM_SNIFFER(?:_STATIC)?$/i.test(tag.trim());

function displayTags(tags: readonly string[]) {
  // The legacy import wrote the category and attribution on the same row.
  return tags.some(archiveMarker) ? tags.filter(tag => tag.trim().toLowerCase() !== 'scam') : tags;
}

export function riskTagLabel(lang: Locale, tag: string): string {
  if (archiveMarker(tag)) return archiveLabel[lang];
  if (historicalListTags.has(tag.trim().toUpperCase())) return historicalLabel[lang];
  return isRiskSignal(tag) ? signalLabels[lang][tag] : tag;
}

export function formatRiskTags(lang: Locale, tags: readonly string[]): string {
  const labels = displayTags(tags).map((tag) => riskTagLabel(lang, tag));
  return [...new Set(labels)].join(', ') || '—';
}

/** The home page and the first demo tab have no separate risk factor row. */
export function riskSummaryTags(risk: PublicRisk): string[] {
  const signals = risk.risk_factors.map(factorSignal).filter(isRiskSignal);
  const tags = displayTags(risk.tags);
  return [...signals, ...tags.filter(tag =>
    !archiveMarker(tag) || !risk.screening?.reason_codes.includes('scam_sniffer_historical')
  )];
}

/** These signals describe where the flag came from. A list match needs its own evidence. */
export function riskFactorLabel(lang: Locale, factor: PublicRisk['risk_factors'][number]): string {
  const signal = factorSignal(factor);
  if (signal) return signalLabels[lang][signal];
  // Older responses may put a bare source label in either the tag or factor field.
  return riskTagLabel(lang, factor.description || factor.name || factor.type || '');
}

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
