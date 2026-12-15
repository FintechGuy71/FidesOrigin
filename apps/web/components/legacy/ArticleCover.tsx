import type { ReactNode } from "react";
import { StudioPlate, type Subject } from "@/components/art/Studio";
import { htmlLang, type Locale } from "@/i18n/locales";

const articles = {
  "why-on-chain-compliance": { month: "2026-06", minutes: 6 },
  "hong-kong-stablecoin-license": { month: "2026-07", minutes: 6 },
  "mica-stablecoin-compliance": { month: "2026-07", minutes: 6 },
  "ofac-sanctions-screening-blockchain": { month: "2026-07", minutes: 6 },
  "travel-rule-on-chain": { month: "2026-08", minutes: 5 },
} satisfies Partial<Record<Subject, { month: string; minutes: number }>>;

const readingTime = { en: " min read", cn: " 分钟阅读", tw: " 分鐘閱讀", jp: "分で読めます" };

/** Story, byline and render share the first viewport in every locale. */
export default function ArticleCover({ slug, lang, children, lead }: {
  slug: keyof typeof articles;
  lang: Locale;
  children: ReactNode;
  lead?: string;
}) {
  const { month, minutes } = articles[slug];
  const date = new Intl.DateTimeFormat(htmlLang[lang], {
    year: "numeric", month: "long", timeZone: "UTC",
  }).format(new Date(month + "-01"));
  return (
    <header className="article-cover">
      <div className="container">
        <div className="article-heading">
          {children}
          <div className="blog-meta">
            <time dateTime={month}>{date}</time>
            <span>{minutes}{readingTime[lang]}</span>
          </div>
          {lead && <p className="lead">{lead}</p>}
        </div>
        <div className="article-cover-frame">
          <StudioPlate subject={slug} lang={lang} priority />
        </div>
      </div>
    </header>
  );
}
