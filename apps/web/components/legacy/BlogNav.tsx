import Link from "next/link";

/* ================================================================
   BLOG NAV（R11-M7）— 文章页导航闭环：返回列表 + 上/下一篇。
   纯静态无状态组件；文案与 prev/next 由各文章页以本语言硬编码传入。
   样式在 css/legacy.css 的 .blog-nav-*（共享）。
   ================================================================ */

type BlogLocale = "en" | "cn" | "tw" | "jp";

/* [AUDIT FIX 2026-12-10] 翻页卡片标题的单一真源。
   过去 20 个文章页各自硬编码 prev/next 的 title，其中 9 张卡片有 8 张传了
   空串，导航卡片因此渲染成「← Previous」的空壳，读者看不出要跳去哪一篇；
   唯一填了标题的那张还漏了冒号后的空格。这里按 href + 语言集中解析，
   文章页不再需要重复维护标题，prop 仅作为未登记 href 的兜底。 */
const BLOG_TITLES: Record<string, Record<BlogLocale, string>> = {
  "/blog/ofac-sanctions-screening-blockchain": {
    en: "OFAC Screening Controls",
    cn: "OFAC 制裁筛查",
    tw: "OFAC 制裁篩查",
    jp: "OFACスクリーニング制御",
  },
  "/blog/hong-kong-stablecoin-license": {
    en: "Hong Kong Stablecoin Licensing",
    cn: "中国香港稳定币牌照",
    tw: "中國香港穩定幣牌照",
    jp: "香港のステーブルコイン規制",
  },
  "/blog/mica-stablecoin-compliance": {
    en: "MiCA Stablecoin Controls",
    cn: "MiCA 稳定币监管",
    tw: "MiCA 穩定幣監管",
    jp: "MiCA のステーブルコイン規制",
  },
  "/blog/travel-rule-on-chain": {
    en: "Travel Rule Architecture",
    cn: "旅行规则架构",
    tw: "旅行規則架構",
    jp: "トラベルルールの設計",
  },
  "/blog/why-on-chain-compliance": {
    en: "On-Chain Control Boundaries",
    cn: "链上控制边界",
    tw: "鏈上控制邊界",
    jp: "オンチェーン制御の境界",
  },
};

function titleFor(href: string, locale: BlogLocale): string {
  const entry = BLOG_TITLES[href];
  return entry ? entry[locale] : "";
}

export default function BlogNav({
  back,
  prevLabel,
  nextLabel,
  prev,
  next,
  locale = "en",
}: {
  back: string;
  prevLabel: string;
  nextLabel: string;
  prev?: { href: string; title: string };
  next?: { href: string; title: string };
  locale?: "en" | "cn" | "tw" | "jp";
}) {
  // 所有内部文章链接保持当前语言；已本地化或外部链接不重复添加前缀。
  const localizeHref = (href: string) => {
    if (locale === "en" || !href.startsWith("/") || /^\/(cn|tw|jp)(?:\/|$)/.test(href)) return href;
    return `/${locale}${href}`;
  };

  return (
    <div className="blog-nav">
      <Link href={localizeHref("/blog")} className="blog-nav-back" prefetch={false}>
        ← {back}
      </Link>
      <div className="blog-nav-row">
        {prev ? (
          <Link href={localizeHref(prev.href)} className="blog-nav-card" prefetch={false}>
            <span
              style={{
                fontFamily: "var(--font-mono)",
                fontSize: "0.6875rem",
                letterSpacing: "0.1em",
                opacity: 1,
                whiteSpace: "nowrap",
              }}
            >
              ← {prevLabel}
            </span>
            <span>{titleFor(prev.href, locale) || prev.title}</span>
          </Link>
        ) : (
          <span />
        )}
        {next ? (
          <Link href={localizeHref(next.href)} className="blog-nav-card" prefetch={false}>
            <span
              style={{
                fontFamily: "var(--font-mono)",
                fontSize: "0.6875rem",
                letterSpacing: "0.1em",
                opacity: 1,
                whiteSpace: "nowrap",
              }}
            >
              {nextLabel} →
            </span>
            <span>{titleFor(next.href, locale) || next.title}</span>
          </Link>
        ) : (
          <span />
        )}
      </div>
    </div>
  );
}
