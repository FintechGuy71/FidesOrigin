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

export function riskTagLabel(lang: Locale, tag: string): string {
  return isRiskSignal(tag) ? signalLabels[lang][tag] : tag;
}

/** The home page and the first demo tab have no separate risk factor row. */
export function riskSummaryTags(risk: PublicRisk): string[] {
  const signals = risk.risk_factors.map(factorSignal).filter(isRiskSignal);
  return [...new Set([...signals, ...risk.tags])];
}

/** These signals describe where the flag came from. A list match needs its own evidence. */
export function riskFactorLabel(lang: Locale, factor: PublicRisk['risk_factors'][number]): string {
  const signal = factorSignal(factor);
  if (signal) return signalLabels[lang][signal];
  return factor.description || factor.name || factor.type || '';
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
