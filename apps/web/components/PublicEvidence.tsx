'use client';

import { lazy, Suspense, useEffect, useState, type RefObject } from 'react';
import type { Locale } from '@/i18n/locales';
import { EvidenceTime } from './PublicationStatus';
import { useScreeningExpiry } from '@/lib/useScreeningExpiry';

const IssuerCounts = lazy(() =>
  import('./IssuerLabels').then(({ IssuerCounts }) => ({ default: IssuerCounts }))
);

const copy = {
  cn: [
    '多链公开情报',
    '同一地址可以有多条证据。以下数量单列，不计入 Sepolia 筛查总数。',
    '来源记录',
    '以太坊发行方事件',
    '网络与地址组合',
    '查看链上情报台',
    '暂时无法核验',
    '快照已过期',
    '部分来源待复核',
  ],
  tw: [
    '多鏈公開情報',
    '同一地址可以有多筆證據。以下數量單列，不計入 Sepolia 篩查總數。',
    '來源紀錄',
    '以太坊發行方事件',
    '網路與地址組合',
    '查看鏈上情報台',
    '暫時無法核驗',
    '快照已過期',
    '部分來源待複核',
  ],
  en: [
    'Public multichain evidence',
    'An address can have several records. These counts are separate from the Sepolia screening total.',
    'Source records',
    'Ethereum issuer events',
    'Network and address pairs',
    'Explore evidence in Chinese',
    'Verification unavailable',
    'Snapshot expired',
    'Some sources need review',
  ],
  jp: [
    '複数チェーンの公開情報',
    '同じアドレスに複数の記録がある場合があります。以下の件数は Sepolia の審査対象件数に含めません。',
    '情報源の記録数',
    'Ethereum 発行者イベント',
    'ネットワークとアドレスの組み合わせ',
    '公開情報を見る（中国語）',
    '確認できません',
    '有効期限切れ',
    '一部の情報源は要確認',
  ],
};
async function load(signal: AbortSignal) {
  // Load verification code only when the evidence panel opens.
  const { intelligenceEndpoint, issuerSummary, snapshotLifetime } =
    await import('@/lib/issuer-labels');
  const response = await fetch(intelligenceEndpoint, {
    signal,
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
  });
  if (!response.ok) throw Error('Evidence unavailable');
  const {
    schema,
    generated,
    stale,
    sources,
    steps,
    totals,
    audit,
    transaction_authorized: authorized,
    issuer_labels: issuer,
    coverage,
  } = await response.json();
  const counts = [totals.facts, totals.issuer_events, totals.chain_addresses];
  const time = Date.parse(generated);
  if (
    schema !== 1 ||
    authorized !== false ||
    !Number.isFinite(time) ||
    time > Date.now() + 300000 ||
    counts.some((n) => !Number.isSafeInteger(n) || n < 1) ||
    totals.facts !== audit.verified_facts ||
    totals.issuer_events !== audit.events ||
    !Array.isArray(sources) ||
    !sources.length
  )
    throw Error('Invalid reference');
  return {
    generated: String(generated),
    time,
    expiresAt: new Date(time + snapshotLifetime).toISOString(),
    counts: counts.map((n) => n.toLocaleString('en-US')),
    stale: stale !== false,
    issuer: issuerSummary(issuer, generated, coverage?.end),
    degraded:
      sources.some((s) => s.ok !== true) || steps?.some((s: { ok: boolean }) => s.ok !== true),
  };
}

export default function PublicEvidence({
  lang,
  details,
}: {
  lang: Locale;
  details: RefObject<HTMLDetailsElement | null>;
}) {
  const [version, setVersion] = useState<Awaited<ReturnType<typeof load>>>();
  const [offline, setOffline] = useState(false);
  useEffect(() => {
    const el = details.current;
    if (!el) return;
    let current: AbortController | undefined;
    let lastCheck = 0;
    const refresh = async () => {
      if (!el.open || document.hidden || current || Date.now() - lastCheck < 60000) return;
      lastCheck = Date.now();
      const request = new AbortController();
      current = request;
      const timeout = setTimeout(() => request.abort(), 20000);
      try {
        const next = await load(request.signal);
        if (current === request) {
          setVersion((old) => (old && old.time > next.time ? old : next));
          setOffline(false);
        }
      } catch {
        if (current === request) setOffline(true);
      } finally {
        clearTimeout(timeout);
        current = undefined;
      }
    };
    void refresh();
    const timer = setInterval(refresh, 5 * 60000);
    el.addEventListener('toggle', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      current?.abort();
      current = undefined;
      clearInterval(timer);
      el.removeEventListener('toggle', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [details]);
  const d = copy[lang];
  const timedOut = useScreeningExpiry(version ?? null);
  const expired = version && (version.stale || timedOut);
  return (
    <>
      <div className="intelligence-breakdown" id="public-intelligence">
        <div>
          <h3>{d[0]}</h3>
          <p>{d[1]}</p>
          <p role="status">
            {offline ? d[6] : expired ? d[7] : version?.degraded ? d[8] : ''}{' '}
            <EvidenceTime value={version?.generated ?? null} />
          </p>
          {/* This standalone static document has no Next router payload. */}
          {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
          <a className="inline-block py-3 underline" href="/intelligence" hrefLang="zh-CN">
            {d[5]} ↗
          </a>
        </div>
        <dl>
          {d.slice(2, 5).map((name, i) => (
            <div key={name}>
              <dt>{name}</dt>
              <dd>{version?.counts[i] ?? '—'}</dd>
            </div>
          ))}
        </dl>
      </div>
      {version && (
        <Suspense fallback={null}>
          <IssuerCounts lang={lang} summary={offline || expired ? null : version.issuer} />
        </Suspense>
      )}
    </>
  );
}
