import LegacyHeader from "./Header";
import LegacyFooter from "./Footer";
import LegacyFx from "./LegacyFx";
import DocsFx from "./DocsFx";
import { getDictionary } from "@/i18n/dictionaries";
import type { Locale } from "@/i18n/locales";

// Remount the per-document observers on client-side route changes.

type Props = {
  lang: Locale;
  /** Current page path without locale prefix, e.g. "/pricing" */
  pagePath: string;
  availableLocales?: readonly Locale[];
  wallet?: boolean;
  /** Enable docs-page interactions (sidebar toggle, code copy) */
  docsFx?: boolean;
  children: React.ReactNode;
};

export default function LegacyShell({ lang, pagePath, availableLocales, wallet, docsFx, children }: Props) {
  const dict = getDictionary(lang);
  return (
    <>
      <a href="#main-content" className="skip-link">
        {dict.nav.skip}
      </a>
      {/* .reveal 的基础态是 opacity:0，完全依赖 LegacyFx 的 IntersectionObserver
          加 .visible 才可见。JS 被禁用 / 水合失败 / 打印时整页内容空白。
          noscript 兜底直接把初始态改回可见（不影响 JS 可用时的滚动动画）。 */}
      <noscript>
        <style>{`.reveal{opacity:1 !important;transform:none !important}`}</style>
      </noscript>
      <LegacyHeader
        lang={lang}
        dict={dict}
        pagePath={pagePath}
        availableLocales={availableLocales}
        wallet={wallet}
      />
      <main id="main-content" tabIndex={-1} data-page={pagePath}>
        {children}
        {pagePath.startsWith("/blog/") && <p className="container article-disclaimer" style={{ color: "var(--text-muted)", fontSize: "0.875rem", lineHeight: 1.6, paddingBottom: "32px" }}>{dict.footer.articleDisclaimer}</p>}
      </main>
      <LegacyFooter lang={lang} dict={dict} />
      <LegacyFx key={"page:" + pagePath} scrollTopLabel={dict.nav.scrollTop} />
      {docsFx && <DocsFx key={"docs:" + pagePath} copyLabel={dict.docs.copy} copiedLabel={dict.docs.copied} copyFailedLabel={dict.docs.copyFailed} sidebarLabel={dict.docs.sidebarToggle} />}
    </>
  );
}
