"use client";

import Link from "next/link";
import CountUp from "@/components/CountUp";
import HeroScreen from "@/components/HeroScreen";
import OriginField from "@/components/OriginField";
import type { Dict } from "@/i18n/dictionaries/en";
import type { Locale } from "@/i18n/locales";
import { useLiveMetrics } from "@/lib/live-metrics";

/* ================================================================
   HERO — 首屏
   ================================================================
   v1 的问题：左文右图两栏 + 一个带描边的「地球框」+ 四个描边卡片指标，
   整屏是同一个圆角卡片语言重复三遍，没有主次，也没有纵深。

   v2 的结构：
   · 整个区块是一张图纸 —— HeroBackdrop 铺满版心（网格 + 地平线），
     墨色表面自带光与颗粒；
   · 左栏是「标题 → 论证 → 行动 → 实时查询台」的单一下行阅读流；
   · 右栏是一个无边框的正方形仪器场，刻度环与粒子地球严格同心；
   · 指标不再是四个卡片，而是一条被发丝线分栏的读数带。
   ================================================================ */

export default function HeroHome({ d, lang }: { d: Dict["home"]["hero"]; lang: Locale }) {
  const liveMetrics = useLiveMetrics();

  return (
    <section className="origin-hero fx-ink" aria-labelledby="origin-hero-title">
      <img className="hero-backdrop" src="/illustrations/art-hero-backdrop.jpg" alt="" decoding="async" />

      <div className="origin-hero-grid">
        <div className="origin-copy">
          <p className="fx-eyebrow origin-kicker fx-rise">
            <span className="fx-live" aria-hidden="true" />
            {d.badge}
          </p>
          <h1 id="origin-hero-title" className="fx-display origin-title fx-rise fx-rise-1">
            {d.titlePre} <em>{d.titleEm}</em>
          </h1>
          <p className="fx-lead origin-lead fx-rise fx-rise-2">{d.sub}</p>
          <div className="origin-actions fx-rise fx-rise-3">
            <Link href="/contact" prefetch={false} className="fio-btn fio-btn-primary">
              {d.ctaPrimary}
              <svg viewBox="0 0 20 20" fill="none" aria-hidden="true">
                <path d="M4 10h11M11 5l5 5-5 5" stroke="currentColor" strokeWidth="1.5" />
              </svg>
            </Link>
            <Link href="/admin/dashboard" prefetch={false} className="origin-text-link">
              {d.ctaGhost}
              <span aria-hidden="true">↗</span>
            </Link>
          </div>
          <HeroScreen d={d.screen} lang={lang} />
        </div>

        <div className="origin-visual">
          {/* 图框左上角的读数不能复用眉标文案 —— 同一屏出现两次「SEPOLIA — VERIFIED DEPLOYMENT」
              会被读成重复渲染。这里改用描述仪器场本身的英文技术读数，与 detail 同一声线。 */}
          <OriginField label="LIVE SCREENING FIELD" detail="RISK REGISTRY · FINAL-STATE READBACK" />
        </div>
      </div>

      <dl className="origin-metrics">
        {d.metrics.map((metric, index) => {
          const value = index === 0 ? liveMetrics.riskAddresses : index === 1 ? liveMetrics.onchainProfiles : metric.value;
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

      <div className="origin-metrics-status" role="status" aria-live="polite" data-metrics-status={liveMetrics.status}>
        <span>
          {liveMetrics.status === "live" ? d.metricsLive : liveMetrics.status === "cached" ? d.metricsCached : d.metricsSnapshot}
        </span>
        <time dateTime={liveMetrics.updatedAt}>{liveMetrics.updatedAt.slice(0, 16).replace("T", " ")} UTC</time>
      </div>
    </section>
  );
}
