'use client';

import { createContext, useContext, type ReactNode } from 'react';
import { localize, type Locale } from '@/i18n/locales';
import { useLiveMetrics, type RuntimeMetricState } from '@/lib/live-metrics';

const Feed = createContext<RuntimeMetricState | null>(null);

export function FeedMetrics({ children }: { children: ReactNode }) {
  const metrics = useLiveMetrics();
  return (
    <Feed.Provider value={metrics.releaseStatus === 'current' ? metrics : null}>
      {children}
    </Feed.Provider>
  );
}

export function FeedCount({ index, fallback }: { index: number; fallback: number }) {
  const data = useContext(Feed);
  if (!data) return fallback;
  return [
    data.sources.ofac,
    data.sources.uksl,
    data.sources.opensanctions,
    data.archive.addressCount,
  ][index].replaceAll(',', '');
}

export function FeedHeading({ lang, fallback }: { lang: Locale; fallback: string }) {
  const data = useContext(Feed);
  const labels = { cn: '来源地址数', tw: '來源地址數', en: 'Source counts', jp: 'ソース別件数' };
  const archive = { cn: '历史', tw: '歷史', en: 'Archive', jp: '過去' };
  return data ? (
    <a href={localize('/verification', lang) + '#intelligence-method'}>
      {labels[lang]} · {data.evidenceAt.slice(0, 10)} UTC <span aria-hidden="true">↗</span>
    </a>
  ) : (
    <a href="/studio/feed-snapshot.json">
      {archive[lang]} · {fallback} <span aria-hidden="true">↗</span>
    </a>
  );
}
