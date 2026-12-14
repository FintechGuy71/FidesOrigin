"use client";

import Link from "next/link";
import CountUp from "@/components/CountUp";
import HeroScreen from "@/components/HeroScreen";
import OriginField from "@/components/OriginField";
import type { Dict } from "@/i18n/dictionaries/en";
import type { Locale } from "@/i18n/locales";
import { useLiveMetrics } from "@/lib/live-metrics";

export default function HeroHome({ d, lang }: { d: Dict["home"]["hero"]; lang: Locale }) {
  const liveMetrics = useLiveMetrics();

  return (
    <>
      <section className="origin-hero fx-ink" aria-labelledby="origin-hero-title">
        <div className="origin-hero-grid">
          <div className="origin-copy">
            <p className="fx-eyebrow origin-kicker fx-rise">
              <span className="fx-live" aria-hidden="true" />
              {d.badge}
            </p>
            <h1 id="origin-hero-title" className="origin-title fx-rise fx-rise-1">
              <span>{d.titlePre}</span>
              {lang === "en" && " "}
              <em>{d.titleEm}</em>
            </h1>
            <p className="fx-lead origin-lead fx-rise fx-rise-2">{d.sub}</p>
            <div className="origin-actions fx-rise fx-rise-3">
              <Link href="/contact" prefetch={false} className="fio-btn fio-btn-primary">
                {d.ctaPrimary}
                <svg viewBox="0 0 20 20" fill="none" aria-hidden="true">
                  <path d="M4 10h11M11 5l5 5-5 5" stroke="currentColor" strokeWidth="1.5" />
                </svg>
              </Link>
              <Link href="/admin/dashboard" prefetch={false} className="fio-btn fio-btn-ghost">
                {d.ctaGhost}
                <svg viewBox="0 0 20 20" fill="none" aria-hidden="true">
                  <path d="M5 15 15 5M5 5h10v10" stroke="currentColor" strokeWidth="1.5" />
                </svg>
              </Link>
            </div>
          </div>

          <div className="origin-visual">
            <OriginField lang={lang} />
          </div>
        </div>

        <div className="origin-telemetry home-shell">
          <dl className="origin-metrics">
            {d.metrics.map((metric, index) => {
              const value =
                index === 0
                  ? liveMetrics.riskAddresses
                  : index === 1
                    ? liveMetrics.onchainProfiles
                    : metric.value;
              return (
                <div className="origin-metric" key={metric.label}>
                  <dt>{metric.label}</dt>
                  <dd>
                    <strong className="fio-num">
                      <CountUp value={value} />
                    </strong>
                  </dd>
                </div>
              );
            })}
          </dl>

          <div
            className="origin-metrics-status"
            role="status"
            aria-live="polite"
            data-metrics-status={liveMetrics.status}
          >
            <span>
              {liveMetrics.status === "live"
                ? d.metricsLive
                : liveMetrics.status === "cached"
                  ? d.metricsCached
                  : d.metricsSnapshot}
            </span>
            <time dateTime={liveMetrics.updatedAt}>
              {liveMetrics.updatedAt.slice(0, 16).replace("T", " ")} UTC
            </time>
          </div>
        </div>
      </section>
      <div className="screening-strip">
        <div className="home-shell">
          <HeroScreen d={d.screen} lang={lang} />
        </div>
      </div>
    </>
  );
}
