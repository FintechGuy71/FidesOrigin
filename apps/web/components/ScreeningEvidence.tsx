import type { Locale } from '@/i18n/locales';
import type { Screening } from '@/lib/risk-check';
import type { IssuerAssessment } from '@/lib/issuer-assessment';

const copy = {
  en: {
    match: 'Match in the stated scope',
    no_match: 'No match in the stated scope',
    unknown: 'List status unverified',
    valid: 'Current',
    stale: 'Expired',
    expired: 'Evidence expired. Screen the address again.',
    ambiguous:
      'The records or release changed during this check. Try again. If the conflict persists, request a manual review.',
    delayed: 'Still checking. This may take up to a minute.',
    cancel: 'Cancel',
    timeout: 'The check timed out. No result was verified. Please try again.',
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
    registry: 'Registry risk flag detected on Sepolia. Check list membership separately.',
    database:
      'Database risk tag used because the on-chain check was unavailable. The source remains unverified.',
    ofacCoverage: 'OFAC SDN coverage is incomplete. Manual review is required.',
    community: 'The historical address list could not be verified.',
    history:
      'This address appears in the Scam Sniffer archive. The entry alone cannot establish current risk.',
    unconfirmed: 'Index freshness unverified. Review required.',
  },
  cn: {
    match: '指定范围内命中',
    no_match: '指定范围内未命中',
    unknown: '名单状态未核实',
    valid: '有效',
    stale: '已过期',
    expired: '证据已过期，请重新查询。',
    ambiguous: '核验记录存在冲突或版本已变更，请重新查询。如仍有冲突，需人工复核。',
    delayed: '仍在核验中，可能需要一分钟。',
    cancel: '取消查询',
    timeout: '查询超时，尚未完成核验，请重试。',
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
    registry: 'Sepolia 注册表风险标记已触发，是否列入名单需另行核实。',
    database: '链上查询不可用，已采用数据库风险标签，来源待核实。',
    ofacCoverage: 'OFAC SDN 名单覆盖不完整，需要人工复核。',
    community: '历史地址名单暂时无法核验。',
    history: '该地址出现在 Scam Sniffer 历史记录中，仅凭这条记录无法判断当前风险。',
    unconfirmed: '索引时效未核实，需要复核。',
  },
  tw: {
    match: '指定範圍內命中',
    no_match: '指定範圍內未命中',
    unknown: '名單狀態未核實',
    valid: '有效',
    stale: '已過期',
    expired: '證據已過期，請重新查詢。',
    ambiguous: '查核紀錄有衝突或版本已變更，請重新查詢。如仍有衝突，須由人工查核。',
    delayed: '仍在核驗中，可能需要一分鐘。',
    cancel: '取消查詢',
    timeout: '查詢逾時，尚未完成核驗，請重試。',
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
    registry: 'Sepolia 登錄檔風險標記已觸發，是否列入名單需另行核實。',
    database: '無法查詢鏈上狀態，已採用資料庫風險標籤，來源待核實。',
    ofacCoverage: 'OFAC SDN 名單涵蓋不完整，需要人工複核。',
    community: '歷史地址名單暫時無法核驗。',
    history: '此地址出現在 Scam Sniffer 歷史紀錄中，單憑這筆紀錄無法判定目前風險。',
    unconfirmed: '索引時效未核實，需要複核。',
  },
  jp: {
    match: '対象範囲内に一致あり',
    no_match: '対象範囲内に一致なし',
    unknown: 'リスト未確認',
    valid: '有効',
    stale: '期限切れ',
    expired: '確認結果の有効期限が切れました。もう一度照会してください。',
    ambiguous:
      '記録の不一致または審査中の更新を検出しました。再照会しても解消しない場合は担当者に確認してください。',
    delayed: '確認を続けています。最大で1分ほどかかる場合があります。',
    cancel: '照会を中止',
    timeout: '時間内に確認できませんでした。もう一度照会してください。',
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
    registry:
      'Sepolia レジストリのリスクフラグを検出しました。リストへの掲載は別途確認してください。',
    database:
      'オンチェーンで確認できないため、データベースのリスクタグを使用しました。情報源は未確認です。',
    ofacCoverage: 'OFAC SDN リストの取得が不完全です。手動で確認してください。',
    community: '過去のアドレスリストを検証できませんでした。',
    history:
      'Scam Sniffer の過去の記録に掲載されたアドレスです。この記録だけでは現在のリスクを判断できません。',
    unconfirmed: 'インデックスの鮮度は未確認です。再確認が必要です。',
  },
};

export function ScreeningNotice({
  lang,
  status,
  onCancel,
}: {
  lang: Locale;
  status: 'expired' | 'delayed' | 'timeout' | 'ambiguous';
  onCancel: () => void;
}) {
  return (
    <span>
      {copy[lang][status]}
      {status === 'delayed' && (
        <button
          type="button"
          onClick={onCancel}
          className="min-h-11 px-3 underline underline-offset-4"
        >
          {copy[lang].cancel}
        </button>
      )}
    </span>
  );
}

export default function ScreeningEvidence({
  lang,
  screening: s,
  issuer,
  compact,
  unconfirmed,
}: {
  lang: Locale;
  screening?: Screening;
  issuer?: IssuerAssessment;
  compact?: boolean;
  unconfirmed?: boolean;
}) {
  const d = copy[lang];
  if (!s) return unconfirmed ? <span>{d.unconfirmed}</span> : null;
  const archived =
    s.reason_codes.includes('scam_sniffer_historical') || s.community_listed === true;
  const review =
    issuer && issuer.status !== 'no_match' && s.action !== 'block' && s.list_status === 'no_match';
  const summary =
    review || (archived && s.list_status === 'no_match')
      ? d[review ? 'review' : s.action]
      : [d[s.list_status], d[s.quality], d[s.action]].join(' · ');
  const notes = [
    issuer?.note,
    s.reason_codes.includes('registry_risk_signal') && d.registry,
    s.reason_codes.includes('database_tag_fallback') && d.database,
    s.reason_codes.includes('ofac_coverage_unavailable') && d.ofacCoverage,
    archived && d.history,
    s.reason_codes.includes('community_unavailable') && d.community,
  ].filter((note): note is string => typeof note === 'string');
  if (compact) return <span>{[summary, ...notes, d.note].join(' · ')}</span>;
  return (
    <div style={{ overflowWrap: 'anywhere', marginBlockStart: 12 }}>
      <div>{summary}</div>
      <small>{d.note}</small>
      {notes.map((note) => (
        <p key={note}>{note}</p>
      ))}
      <details>
        <summary style={{ cursor: 'pointer' }}>{d.details}</summary>
        <dl>
          {issuer && (
            <div>
              <dt>Sepolia</dt>
              <dd>
                {d[s.list_status]} · {d[s.quality]}
              </dd>
            </div>
          )}
          {issuer?.traces.map(({ asset, tx }) => (
            <div key={asset}>
              <dt>Ethereum · {asset}</dt>
              <dd>
                <a
                  className="underline"
                  href={'https://etherscan.io/tx/' + tx}
                  target="_blank"
                  rel="noreferrer"
                >
                  {tx} ↗
                </a>
              </dd>
            </div>
          ))}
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
