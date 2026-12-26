'use client';

import { useState } from 'react';
import { useHydrationReady } from '@/lib/useHydrationReady';
import Link from 'next/link';
import type { Dict } from '@/i18n/dictionaries/en';
import { localize, type Locale } from '@/i18n/locales';
import ScreeningEvidence, { ScreeningNotice } from '@/components/ScreeningEvidence';
import { useScreeningQuery } from '@/lib/useScreeningQuery';
import { riskSummaryTags, riskTagLabel } from '@/lib/risk-presentation';

export default function HeroScreen({
  d,
  lang,
}: {
  d: Dict['home']['hero']['screen'];
  lang: Locale;
}) {
  const ready = useHydrationReady();
  const [value, setValue] = useState('');
  const { query, submit, reset, pending, notice } = useScreeningQuery(lang);
  const data = query.kind === 'done' ? query.result : null;
  const tag = data && riskSummaryTags(data)[0];

  const levelColor = (level: string) =>
    level === 'CRITICAL' || level === 'HIGH'
      ? 'var(--fio-danger)'
      : level === 'MEDIUM'
        ? 'var(--fio-warn)'
        : level === 'LOW'
          ? 'var(--fio-success)'
          : 'inherit';

  return (
    <div className="origin-screen">
      <label htmlFor="hero-address" className="origin-screen-heading">
        <svg
          width="24"
          height="24"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          aria-hidden="true"
        >
          <path d="M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5M2 12h20" />
        </svg>
        <span>{d.label}</span>
      </label>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (ready) void submit(value);
        }}
        noValidate
        className="origin-screen-form"
        aria-busy={!ready || pending}
      >
        <input
          id="hero-address"
          type="text"
          disabled={!ready || pending}
          value={value}
          onChange={(event) => {
            setValue(event.target.value);
            reset();
          }}
          placeholder={d.placeholder}
          spellCheck={false}
          autoComplete="off"
          inputMode="text"
          aria-invalid={query.kind === 'invalid'}
          aria-describedby="hero-screen-result"
          className="fio-input"
        />
        <button type="submit" disabled={!ready || pending} className="fio-btn fio-btn-primary">
          {pending ? d.checking : d.button}
        </button>
      </form>
      <div
        id="hero-screen-result"
        className="origin-screen-result"
        role="status"
        aria-live="polite"
      >
        {query.kind === 'idle' && <span>{d.sources}</span>}
        {pending && !notice && <span>{d.checking}</span>}
        {query.kind === 'invalid' && <span className="origin-result-warning">{d.invalid}</span>}
        {query.kind === 'error' && <span className="origin-result-error">{d.error}</span>}
        {notice && <ScreeningNotice lang={lang} status={notice} onCancel={reset} />}
        {data && (
          <>
            <strong style={{ color: levelColor(data.risk_level) }}>{data.risk_level}</strong>
            <span className="fio-num">
              {d.scoreLabel} {data.risk_score}/100
            </span>
            {data.risk_level === 'UNKNOWN' && <span>{d.unknownHint}</span>}
            <ScreeningEvidence
              lang={lang}
              compact
              screening={data.screening}
              issuer={data.issuer}
            />
            {tag && tag !== data.issuer?.tag && <span>{riskTagLabel(lang, tag)}</span>}
            <Link href={localize('/demo', lang)} prefetch={false}>
              {d.fullDemo} ↗
            </Link>
          </>
        )}
      </div>
    </div>
  );
}
