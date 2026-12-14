"use client";

import { useState, type FormEvent } from "react";
import { useHydrationReady } from "@/lib/useHydrationReady";
import Link from "next/link";
import type { Dict } from "@/i18n/dictionaries/en";
import { localize, type Locale } from "@/i18n/locales";
import { PUBLIC_RISK_CHECK_URL } from "@/lib/risk-check";

type ApiResponse = { risk_score?: number; risk_level?: string; tags?: string[] };
type State =
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "done"; score: number; level: string; tag: string | null }
  | { kind: "invalid" }
  | { kind: "error" };

function isAddress(value: string) {
  return /^0x[0-9a-fA-F]{40}$/.test(value.trim());
}

export default function HeroScreen({ d, lang }: { d: Dict["home"]["hero"]["screen"]; lang: Locale }) {
  const ready = useHydrationReady();
  const [value, setValue] = useState("");
  const [state, setState] = useState<State>({ kind: "idle" });

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!ready || state.kind === "checking") return;
    if (!isAddress(value)) {
      setState({ kind: "invalid" });
      return;
    }
    setState({ kind: "checking" });
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 60_000);
    try {
      const response = await fetch(
        `${PUBLIC_RISK_CHECK_URL}?address=${encodeURIComponent(value.trim())}&chainId=11155111`,
        { headers: { Accept: "application/json" }, signal: controller.signal },
      );
      if (!response.ok) throw new Error(String(response.status));
      const data = (await response.json()) as ApiResponse;
      if (typeof data.risk_score !== "number" || data.risk_score < 0 || data.risk_score > 100 || !data.risk_level) {
        throw new Error("Incomplete screening response");
      }
      setState({ kind: "done", score: data.risk_score, level: data.risk_level.toUpperCase(), tag: data.tags?.[0] ?? null });
    } catch {
      setState({ kind: "error" });
    } finally {
      clearTimeout(timeout);
    }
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
            {state.tag && <span>{state.tag}</span>}
            <Link href={localize("/demo", lang)} prefetch={false}>{d.fullDemo} ↗</Link>
          </>
        )}
      </div>
    </div>
  );
}
