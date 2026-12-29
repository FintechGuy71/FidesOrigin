"use client";

import Link from "next/link";
import PublicationStatus from "@/components/PublicationStatus";
import CountUp from "@/components/CountUp";
import HeroScreen from "@/components/HeroScreen";
import OriginField from "@/components/OriginField";
import type { Dict } from "@/i18n/dictionaries/en";
import { localize, type Locale } from "@/i18n/locales";
import { useLiveMetrics } from "@/lib/live-metrics";

export default function HeroHome({ d, lang }: { d: Dict["home"]["hero"]; lang: Locale }) {
  const liveMetrics = useLiveMetrics();
  const union = liveMetrics.riskUnion;
  const unionLabel = {
    cn: "风险地址 · 去重",
    tw: "風險地址 · 去重",
    jp: "リスクアドレス（重複除外）",
    en: "Unique risk addresses",
  }[lang];

  const pendingUnion = {
    cn: "去重数据待核验",
    tw: "去重資料待核驗",
    jp: "重複除外後の件数は未確認です",
    en: "Unique count pending verification",
  }[lang];

  return (
    <>
      <section className="origin-hero" aria-labelledby="origin-hero-title">
        <div className="origin-hero-grid">
          <div className="origin-copy">
            <p className="origin-kicker">
              <span aria-hidden="true" />
              {d.badge}
            </p>
            <h1 id="origin-hero-title" className="origin-title">
              <span>{d.titlePre}</span>
              {lang === "en" && " "}
              <em>{d.titleEm}</em>
            </h1>
            <p className="origin-lead">{d.sub}</p>
            <div className="origin-actions">
              <Link href={localize("/contact", lang)} prefetch={false} className="fio-btn fio-btn-primary">
                {d.ctaPrimary}
                <svg viewBox="0 0 20 20" fill="none" aria-hidden="true">
                  <path d="M4 10h11M11 5l5 5-5 5" stroke="currentColor" strokeWidth="1.5" />
                </svg>
              </Link>
              <Link href={localize("/verification", lang)} prefetch={false} className="origin-secondary">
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
                  ? union?.total.toLocaleString("en-US") ?? "—"
                  : index === 1
                    ? liveMetrics.onchainProfiles
                    : metric.value;
              return (
                <div className="origin-metric" key={metric.label}>
                  <dt>{index === 0 ? <Link href={localize("/verification", lang) + "#intelligence-method"} prefetch={false}>{unionLabel}</Link> : metric.label}</dt>
                  <dd>
                    <strong className="fio-num" title={index === 0 && !union ? pendingUnion : undefined}>
                      {index < 2 ? value : <CountUp value={value} />}
                    </strong>
                  </dd>
                </div>
              );
            })}
          </dl>

          <PublicationStatus metrics={liveMetrics} d={d} className="origin-metrics-status" />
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
