import type { Locale } from '@/i18n/locales';
import type { Screening } from '@/lib/risk-check';

const copy = {
  en: {
    match: 'Match in the stated scope',
    no_match: 'No match in the stated scope',
    unknown: 'List status unverified',
    valid: 'Current',
    stale: 'Expired',
    conflict: 'Conflicting sources',
    unavailable: 'Unavailable',
    block: 'Block',
    review: 'Review required',
    allow: 'Screening passed',
    note: 'This lookup grants no transaction permission.',
    source: 'Sources',
    evidence: 'Evidence time',
    policy: 'Policy',
    data: 'Data version',
    reason: 'Reason codes',
    details: 'Screening evidence',
    community: 'Community evidence is incomplete. Review the available signals.',
    unconfirmed: 'Index freshness unverified. Review required.',
  },
  cn: {
    match: '指定范围内命中',
    no_match: '指定范围内未命中',
    unknown: '名单状态未核实',
    valid: '有效',
    stale: '已过期',
    conflict: '来源冲突',
    unavailable: '不可用',
    block: '阻止',
    review: '需要复核',
    allow: '筛查通过',
    note: '本次查询不授予交易权限。',
    source: '来源',
    evidence: '证据时间',
    policy: '策略版本',
    data: '数据版本',
    reason: '原因码',
    details: '筛查依据',
    community: '社区风险来源不可用或证据不完整，已保留可核实信号，请人工复核。',
    unconfirmed: '索引时效未核实，需要复核。',
  },
  tw: {
    match: '指定範圍內命中',
    no_match: '指定範圍內未命中',
    unknown: '名單狀態未核實',
    valid: '有效',
    stale: '已過期',
    conflict: '來源衝突',
    unavailable: '無法取得',
    block: '阻止',
    review: '需要複核',
    allow: '篩查通過',
    note: '本次查詢不授予交易權限。',
    source: '來源',
    evidence: '證據時間',
    policy: '策略版本',
    data: '資料版本',
    reason: '原因碼',
    details: '篩查依據',
    community: '社群風險證據不完整，請人工複核現有資訊。',
    unconfirmed: '索引時效未核實，需要複核。',
  },
  jp: {
    match: '対象範囲内に一致あり',
    no_match: '対象範囲内に一致なし',
    unknown: 'リスト未確認',
    valid: '有効',
    stale: '期限切れ',
    conflict: '情報源の不一致',
    unavailable: '取得不可',
    block: '拒否',
    review: '要確認',
    allow: '審査通過',
    note: 'この照会では取引を承認できません。',
    source: '情報源',
    evidence: '証拠の時刻',
    policy: 'ポリシー版',
    data: 'データ版',
    reason: '理由コード',
    details: '審査の根拠',
    community: 'コミュニティの情報が不完全です。取得済みの情報を再確認してください。',
    unconfirmed: 'インデックスの鮮度は未確認です。再確認が必要です。',
  },
};

export default function ScreeningEvidence({
  lang,
  screening: s,
  compact,
  unconfirmed,
}: {
  lang: Locale;
  screening?: Screening;
  compact?: boolean;
  unconfirmed?: boolean;
}) {
  const d = copy[lang];
  if (!s) return unconfirmed ? <span>{d.unconfirmed}</span> : null;
  const summary = [d[s.list_status], d[s.quality], d[s.action]].join(' · ');
  if (compact)
    return (
      <span>
        {summary} · {d.note}
      </span>
    );
  return (
    <div style={{ overflowWrap: 'anywhere', marginBlockStart: 12 }}>
      <div>{summary}</div>
      <small>{d.note}</small>
      {s.reason_codes.includes('community_unavailable') && <p>{d.community}</p>}
      <details>
        <summary style={{ cursor: 'pointer' }}>{d.details}</summary>
        <dl>
          {[
            [
              d.source,
              (s.list_status === 'no_match' ? (s.covered_sources ?? []) : s.sources).join(', '),
            ],
            [d.evidence, s.evidence_at],
            [d.data, s.data_version],
            [d.policy, s.policy_version],
            [d.reason, s.reason_codes.join(', ')],
          ].map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value || '—'}</dd>
            </div>
          ))}
        </dl>
      </details>
    </div>
  );
}
