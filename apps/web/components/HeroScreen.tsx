"use client";

import { useState, type FormEvent } from "react";
import { useHydrationReady } from "@/lib/useHydrationReady";
import Link from "next/link";
import type { Dict } from "@/i18n/dictionaries/en";
import { localize, type Locale } from "@/i18n/locales";
import ScreeningEvidence from "@/components/ScreeningEvidence";
import { fetchPublicRisk, isScreeningAddress, type Screening } from "@/lib/risk-check";
import { riskSummaryTags, riskTagLabel } from "@/lib/risk-presentation";

type State =
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "done"; score: number; level: string; tag: string | null; screening?: Screening }
  | { kind: "invalid" }
  | { kind: "error" };

export default function HeroScreen({ d, lang }: { d: Dict["home"]["hero"]["screen"]; lang: Locale }) {
  const ready = useHydrationReady();
  const [value, setValue] = useState("");
  const [state, setState] = useState<State>({ kind: "idle" });

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!ready || state.kind === "checking") return;
    if (!isScreeningAddress(value)) {
      setState({ kind: "invalid" });
      return;
    }
    setState({ kind: "checking" });
    const data = await fetchPublicRisk(value, lang);
    setState(data
      ? { kind: "done", score: data.risk_score, level: data.risk_level, tag: riskSummaryTags(data)[0] ?? null, screening: data.screening }
      : { kind: "error" });
  };

  const levelColor = (level: string) =>
    level === "CRITICAL" || level === "HIGH" ? "var(--fio-danger)" : level === "MEDIUM" ? "var(--fio-warn)" : level === "LOW" ? "var(--fio-success)" : "inherit";

  return (
    <div className="origin-screen">
      <label htmlFor="hero-address" className="origin-screen-heading">
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><path d="M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5M2 12h20" /></svg>
        <span>{d.label}</span>
      </label>
      <form onSubmit={submit} noValidate className="origin-screen-form" aria-busy={!ready}>
        <input
          id="hero-address"
          type="text"
          disabled={!ready || state.kind === "checking"}
          value={value}
          onChange={(event) => { setValue(event.target.value); if (state.kind !== "idle") setState({ kind: "idle" }); }}
          placeholder={d.placeholder}
          spellCheck={false}
          autoComplete="off"
          inputMode="text"
          aria-invalid={state.kind === "invalid"}
          aria-describedby="hero-screen-result"
          className="fio-input"
        />
        <button type="submit" disabled={!ready || state.kind === "checking"} className="fio-btn fio-btn-primary">
          {state.kind === "checking" ? d.checking : d.button}
        </button>
      </form>
      <div id="hero-screen-result" className="origin-screen-result" role="status" aria-live="polite">
        {state.kind === "idle" && <span>{d.sources}</span>}
        {state.kind === "checking" && <span>{d.checking}</span>}
        {state.kind === "invalid" && <span className="origin-result-warning">{d.invalid}</span>}
        {state.kind === "error" && <span className="origin-result-error">{d.error}</span>}
        {state.kind === "done" && (
          <>
            <strong style={{ color: levelColor(state.level) }}>{state.level}</strong>
            <span className="fio-num">{d.scoreLabel} {state.score}/100</span>
            {state.level === "UNKNOWN" && <span>{d.unknownHint}</span>}
            <ScreeningEvidence lang={lang} compact screening={state.screening} />
            {state.tag && <span>{riskTagLabel(lang, state.tag)}</span>}
            <Link href={localize("/demo", lang)} prefetch={false}>{d.fullDemo} ↗</Link>
          </>
        )}
      </div>
    </div>
  );
}
