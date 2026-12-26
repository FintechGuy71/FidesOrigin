'use client';

import { StudioImage } from '@/components/art/StudioImage';
import { useState } from 'react';
import { useHydrationReady } from '@/lib/useHydrationReady';
import type { Dict } from '@/i18n/dictionaries/en';
import type { Locale } from '@/i18n/locales';
import ScreeningEvidence, { ScreeningNotice } from '@/components/ScreeningEvidence';
import { useScreeningQuery } from '@/lib/useScreeningQuery';
import {
  formatRiskTags,
  getRiskBadgeKind,
  riskFactorLabel,
  riskSummaryTags,
} from '@/lib/risk-presentation';

// Both tabs share one Sepolia decision and optional Ethereum issuer assessment.

const DEMO_CSS = `
.demo-hero { padding: 140px 0 60px; text-align: center; }
.demo-hero .display { font-size: clamp(2rem, 4.5vw, 3.2rem); }
.demo-card {
  background: var(--bg-card);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  padding: 32px;
}
.demo-card label { display: block; font-size: 1.1rem; font-weight: 500; margin-bottom: 8px; }
.demo-card p { color: var(--text-secondary); font-size: .875rem; margin-bottom: 16px; }
.demo-input {
  display: block;
  width: 100%;
  padding: 12px 16px;
  background: var(--bg-elevated);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  color: var(--text);
  font-family: var(--font-mono);
  font-size: 0.875rem;
  line-height: 1.5;
  overflow-wrap: anywhere;
  resize: vertical;
  margin-bottom: 12px;
}
@media (max-width: 35rem) {
  .demo-input { min-height: calc(3em + 26px); padding-inline: 12px; }
}
.demo-input:focus { outline: none; border-color: var(--accent); }
.demo-input:focus-visible { outline: none; box-shadow: 0 0 0 2px var(--bg), 0 0 0 4px var(--accent); }
.demo-btn {
  width: 100%;
  padding: 12px;
  background: var(--p-sun);
  color: var(--p-black);
  border: 1px solid var(--p-black);
  border-radius: var(--radius-md);
  font-weight: 600;
  cursor: pointer;
  transition: background-color 0.2s, color 0.2s;
}
.demo-btn:hover { background: var(--p-black); color: var(--p-sun); }
.demo-btn:focus-visible { outline: none; box-shadow: 0 0 0 2px var(--bg), 0 0 0 4px var(--accent); }
.demo-result {
  margin-top: 16px;
  overflow-wrap: anywhere;
  padding: 16px;
  background: var(--bg-elevated);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  font-family: var(--font-mono);
  font-size: 0.8rem;
}
.demo-result.safe { border-color: var(--success); }
.demo-result.warning { border-color: var(--warning); }
.demo-result.danger { border-color: var(--danger); }
.demo-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 24px;
}
/* padding 8px 16px + 行高 ≈ 40px，低于 44×44 触控目标下限 */
.demo-tab {
  padding: 12px 16px;
  min-height: 44px;
  background: transparent;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  color: var(--text-secondary);
  cursor: pointer;
  transition: all 0.2s;
}
.demo-tab:focus-visible { outline: none; box-shadow: 0 0 0 2px var(--bg), 0 0 0 4px var(--accent); }
.demo-tab.active { background: var(--accent-dim); color: var(--accent); border-color: var(--accent); }
@media (min-width: 50rem) {
  .demo-card {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    column-gap: 1rem;
    align-items: start;
  }
  .demo-card :is(label, p, .demo-result) { grid-column: 1 / -1; }
  .demo-card .demo-input { margin-bottom: 0; min-width: 0; }
  .demo-btn { width: auto; padding-inline: 1.5rem; align-self: stretch; }
}
`;

const SAMPLE_ADDRESS = '0x0330070fd38ec3bb94f58fa55d40368271e9e54a';

type D = Dict['demo'];

const resultTone = { high: 'danger', medium: 'warning', low: 'safe', unknown: '' };

export default function DemoExperience({ dict, lang }: { dict: D; lang: Locale }) {
  const ready = useHydrationReady();
  const [activeTab, setActiveTab] = useState('screen');
  const [address, setAddress] = useState(SAMPLE_ADDRESS);
  const { query, submit, reset, pending, notice } = useScreeningQuery(lang);
  const screen = activeTab === 'screen';
  const data = query.kind === 'done' ? query.result : null;
  const tone = data ? resultTone[getRiskBadgeKind(data.risk_level)] : '';
  const colon = lang === 'en' ? ': ' : '：';

  const tabs = [
    { id: 'screen', label: dict.tabScreen },
    { id: 'risk', label: dict.tabRisk },
  ];

  const onTabKeyDown = (e: React.KeyboardEvent) => {
    const idx = tabs.findIndex((t) => t.id === activeTab);
    let next = -1;
    if (e.key === 'ArrowRight') next = (idx + 1) % tabs.length;
    else if (e.key === 'ArrowLeft') next = (idx - 1 + tabs.length) % tabs.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = tabs.length - 1;
    if (next >= 0) {
      e.preventDefault();
      setActiveTab(tabs[next].id);
      document.getElementById(`demo-tab-${tabs[next].id}`)?.focus();
    }
  };

  const panel = (
    <div className="demo-card">
      <label htmlFor="demo-address">{dict.addressLabel}</label>
      <p>{screen ? dict.screenDesc : dict.riskDesc}</p>
      <textarea
        id="demo-address"
        rows={1}
        className="demo-input"
        placeholder="0x..."
        spellCheck={false}
        autoCapitalize="none"
        aria-label={screen ? dict.screenAddressLabel : dict.riskAddressLabel}
        aria-invalid={query.kind === 'invalid'}
        aria-describedby={query.kind === 'idle' ? undefined : 'demo-result'}
        value={address}
        readOnly={pending}
        onChange={(event) => {
          setAddress(event.target.value.replace(/[\r\n]/g, ''));
          reset();
        }}
      />
      <button type="button" className="demo-btn" onClick={() => submit(address)} disabled={pending}>
        {screen ? dict.screenBtn : dict.riskBtn}
      </button>
      {query.kind !== 'idle' && (
        <div
          id="demo-result"
          role="status"
          aria-live="polite"
          className={`demo-result show ${tone}`}
        >
          {pending && !notice && (screen ? dict.checking : dict.analyzing)}
          {query.kind === 'error' && dict.unavailable}
          {query.kind === 'invalid' && dict.invalid}
          {notice && <ScreeningNotice lang={lang} status={notice} onCancel={reset} />}
          {data && (
            <>
              <strong>
                {data.risk_level} · {dict.riskScoreLabel}
                {colon}
                {data.risk_score}/100
              </strong>
              {data.risk_level === 'UNKNOWN' && <div>{dict.unknownHint}</div>}
              <ScreeningEvidence lang={lang} screening={data.screening} issuer={data.issuer} />
              <div>
                {dict.addressLabel}
                {colon}
                {data.address}
              </div>
              {screen ? (
                <div>
                  {dict.flagsLabel}
                  {colon}
                  {formatRiskTags(lang, riskSummaryTags(data))}
                </div>
              ) : (
                <>
                  <div>
                    {dict.factorsLabel}
                    {colon}
                    {data.risk_factors.map((f) => riskFactorLabel(lang, f)).join(', ') || '—'}
                  </div>
                  <div>
                    {dict.txLabel}
                    {colon}
                    {data.transactions_count ?? '—'}
                  </div>
                </>
              )}
              <div>
                {dict.lastUpdatedLabel}
                {colon}
                {data.last_updated_at?.slice(0, 10) || '—'}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );

  return (
    <>
      <style
        precedence="legacy-page"
        dangerouslySetInnerHTML={{ __html: '@layer legacy{' + DEMO_CSS + '}' }}
      />
      {/* Hero */}
      <section className="demo-hero fio-page-hero">
        <div className="container">
          <div className="page-study">
            <StudioImage subject="testnet" compact priority />
          </div>
          <div className="reveal">
            <p className="micro">{dict.micro}</p>
            <h1 className="display">
              {dict.titlePre} <span>{dict.titleEm}</span>
            </h1>
            <p className="lead" style={{ maxWidth: '600px', margin: '20px auto 0' }}>
              {dict.lead}
            </p>
          </div>
        </div>
      </section>

      {/* Demo controls stay disabled until React owns their state and handlers. */}
      <fieldset disabled={!ready} aria-busy={!ready} style={{ display: 'contents' }}>
        <section className="section form-section">
          <div className="demo-container container">
            <div
              className="demo-tabs reveal"
              role="tablist"
              aria-label={dict.howTitle}
              onKeyDown={onTabKeyDown}
            >
              {tabs.map((t) => (
                <button
                  key={t.id}
                  id={`demo-tab-${t.id}`}
                  className={`demo-tab${activeTab === t.id ? 'active' : ''}`}
                  role="tab"
                  type="button"
                  aria-selected={activeTab === t.id}
                  aria-controls={`demo-panel-${t.id}`}
                  tabIndex={activeTab === t.id ? 0 : -1}
                  onClick={() => setActiveTab(t.id)}
                >
                  {t.label}
                </button>
              ))}
            </div>

            <div className="reveal">
              {tabs.map((t) => (
                <div
                  key={t.id}
                  id={`demo-panel-${t.id}`}
                  role="tabpanel"
                  aria-labelledby={`demo-tab-${t.id}`}
                  hidden={activeTab !== t.id}
                >
                  {activeTab === t.id && panel}
                </div>
              ))}
            </div>
          </div>
        </section>
      </fieldset>

      {/* How It Works */}
      <section className="section bg-secondary">
        <div className="container">
          <div className="reveal section-intro">
            <p className="micro">{dict.howMicro}</p>
            <h2 className="h2 section-title">{dict.howTitle}</h2>
          </div>
          <div className="steps">
            <div className="step reveal">
              <div className="step-number">1</div>
              <h3>{dict.step1Title}</h3>
              <p>{dict.step1Desc}</p>
            </div>
            <div className="step-arrow">→</div>
            <div className="step reveal">
              <div className="step-number">2</div>
              <h3>{dict.step2Title}</h3>
              <p>{dict.step2Desc}</p>
            </div>
            <div className="step-arrow">→</div>
            <div className="step reveal">
              <div className="step-number">3</div>
              <h3>{dict.step3Title}</h3>
              <p>{dict.step3Desc}</p>
            </div>
          </div>
        </div>
      </section>
    </>
  );
}
