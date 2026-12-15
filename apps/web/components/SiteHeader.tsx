"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import Link from "next/link";
import Script from "next/script";
import BrandMark from "@/components/BrandMark";
import { getDictionary } from "@/i18n/dictionaries";
import { useHydrationReady } from "@/lib/useHydrationReady";
import { langNames, langPrefix, langShort, locales, localize, type Locale } from "@/i18n/locales";
import { isPathAvailable } from "@/i18n/route-availability";

type Props = {
  lang: Locale;
  pagePath?: string;
  availableLocales?: readonly Locale[];
  wallet?: boolean;
};

type NavLink = { href: string; label: string; path?: string; external?: boolean };
type NavGroup = { id: string; label: string; links: NavLink[] };
type NavItem = { kind: "link"; link: NavLink } | { kind: "group"; group: NavGroup };

function homeHref(lang: Locale) { return langPrefix(lang) || "/"; }

function ArrowIcon() {
  return <svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M5 15 15 5M7 5h8v8" stroke="currentColor" strokeWidth="1.4" /></svg>;
}

function CaretIcon() {
  return <svg viewBox="0 0 12 8" fill="none" aria-hidden="true"><path d="m1 2 5 5 5-5" stroke="currentColor" /></svg>;
}

function MenuIcon() {
  return <svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M3 7h18M3 17h18" stroke="currentColor" strokeWidth="1.5" /></svg>;
}

/* ================================================================
   信息架构：把原先 6 条平铺链接重组为「产品 / 开发者 / 公司」三组
   下拉 + 「文档 / 定价 / 博客」三条直达链接。

   可访问性契约（由 test/visual/keyboard-a11y.spec.ts 与
   responsive-matrix.spec.ts 固定，不可破坏）：
   · 全站只有语言按钮使用 aria-haspopup="menu"（该 spec 用非 .first()
     的严格定位器，出现第二个即 strict-mode 失败）；导航下拉走
     WAI-ARIA Disclosure 模式，只用 aria-expanded + aria-controls。
   · .site-nav 内必须各存在且仅存在一条可访问名恰为 "Docs" / "Pricing"
     的可见链接（core-flows.spec.ts 严格匹配）。
   · 脚本到达前由原生 details 提供导航。接管后按需渲染面板。
   ================================================================ */
export default function SiteHeader({ lang, pagePath, availableLocales, wallet }: Props) {
  const dict = getDictionary(lang);
  const chrome = dict.home.chrome;
  const [mobileOpen, setMobileOpen] = useState(false);
  const [langOpen, setLangOpen] = useState(false);
  const [openGroup, setOpenGroup] = useState<string | null>(null);
  const [scrolled, setScrolled] = useState(false);
  const ready = useHydrationReady();
  const headerRef = useRef<HTMLElement>(null);
  const pendingFocus = useRef<number | null>(null);
  const langRef = useRef<HTMLDivElement>(null);
  const langButtonRef = useRef<HTMLButtonElement>(null);
  const mobileRef = useRef<HTMLDivElement>(null);
  const mobileButtonRef = useRef<HTMLButtonElement>(null);
  const groupRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const groupButtonRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const available = availableLocales ?? locales;
  const langHref = (locale: Locale) => pagePath && available.includes(locale) ? localize(pagePath, locale) : homeHref(locale);
  const home = homeHref(lang);

  /* 仅英文存在的路由（case-studies / contact）在非英文站不渲染，避免 404 坏链。 */
  const visibleLinks = <T extends { path?: string }>(links: T[]) => links.filter((link) => !link.path || isPathAvailable(link.path, lang));

  const items: NavItem[] = [
    { kind: "group", group: { id: "product", label: chrome.navProduct, links: visibleLinks([
      { href: `${home}#capabilities`, label: chrome.capabilities },
      { href: localize("/address-check", lang), label: chrome.addressCheck, path: "/address-check" },
      { href: localize("/verification", lang), label: chrome.verification, path: "/verification" },
      { href: localize("/demo", lang), label: chrome.demo, path: "/demo" },
    ]) } },
    { kind: "group", group: { id: "developers", label: chrome.navDevelopers, links: visibleLinks([
      { href: localize("/docs/api", lang), label: chrome.apiReference, path: "/docs/api" },
      { href: localize("/docs/sdk", lang), label: chrome.sdk, path: "/docs/sdk" },
      { href: localize("/changelog", lang), label: chrome.changelog, path: "/changelog" },
      { href: "https://github.com/FintechGuy71/FidesOrigin", label: chrome.github, external: true },
    ]) } },
    { kind: "link", link: { href: localize("/docs", lang), label: chrome.docs, path: "/docs" } },
    { kind: "link", link: { href: localize("/pricing", lang), label: chrome.pricing, path: "/pricing" } },
    { kind: "link", link: { href: localize("/blog", lang), label: chrome.blog, path: "/blog" } },
    { kind: "group", group: { id: "company", label: chrome.navCompany, links: visibleLinks([
      { href: localize("/about", lang), label: chrome.about, path: "/about" },
      { href: localize("/security", lang), label: chrome.security, path: "/security" },
      { href: localize("/case-studies", lang), label: chrome.caseStudies, path: "/case-studies" },
      { href: localize("/brand", lang), label: chrome.brand, path: "/brand" },
      { href: localize("/contact", lang), label: chrome.contact, path: "/contact" },
    ]) } },
  ];

  /* 顶层链接的前缀匹配不能抢走分组已经精确认领的路径：/docs/api 与 /docs/sdk 同时
     挂在 Developers 分组下，Docs 链接若仍按前缀命中，页面上会同时出现两条激活下划线，
     且 Docs 会带上指向别处的 aria-current="page"。 */
  const groupOwned = new Set<string | undefined>(
    items.flatMap((item) => (item.kind === "group" ? item.group.links.map((link) => link.path) : [])),
  );
  const isActive = (path?: string) =>
    Boolean(path && pagePath && (pagePath === path || (pagePath.startsWith(`${path}/`) && !groupOwned.has(pagePath))));
  const isGroupActive = (group: NavGroup) => group.links.some((link) => isActive(link.path));

  // Carry an early tap across hydration, even if the bundles took seconds to arrive.
  useEffect(() => {
    const desktop = window.matchMedia("(min-width: 64rem)").matches;
    const native = headerRef.current?.querySelector<HTMLDetailsElement>(
      desktop ? "details[open]:not([data-menu=mobile])" : "details[open][data-menu=mobile]",
    );
    if (!native) return;
    const menu = native.dataset.menu;
    if (menu === "mobile") return setMobileOpen(true);
    if (native.contains(document.activeElement)) {
      pendingFocus.current = Array.from(native.querySelectorAll("a")).findIndex(link => link === document.activeElement);
    }
    if (menu === "language") setLangOpen(true);
    else if (menu) setOpenGroup(menu);
  }, []);

  useEffect(() => {
    if (!ready || pendingFocus.current === null) return;
    const root = langOpen ? langRef.current : groupRefs.current[openGroup ?? ""];
    const link = root?.querySelectorAll("a")[pendingFocus.current];
    pendingFocus.current = null;
    (link ?? root?.querySelector("button"))?.focus({ preventScroll: true });
  }, [ready, langOpen, openGroup]);

  useEffect(() => {
    let ticking = false;
    const update = () => {
      if (ticking) return;
      ticking = true;
      requestAnimationFrame(() => { setScrolled(window.scrollY > 24); ticking = false; });
    };
    update();
    window.addEventListener("scroll", update, { passive: true });
    return () => window.removeEventListener("scroll", update);
  }, []);

  useEffect(() => {
    if (!langOpen && !openGroup) return;
    const onOutside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (langOpen && langRef.current && !langRef.current.contains(target)) setLangOpen(false);
      if (openGroup) {
        const container = groupRefs.current[openGroup];
        if (container && !container.contains(target)) setOpenGroup(null);
      }
    };
    document.addEventListener("pointerdown", onOutside);
    return () => document.removeEventListener("pointerdown", onOutside);
  }, [langOpen, openGroup]);

  // During hydration an already-open native menu becomes a dialog. Install the
  // keyboard handler and move focus before the browser can expose that dialog.
  useLayoutEffect(() => {
    if (!langOpen && !mobileOpen && !openGroup) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        if (langOpen) { setLangOpen(false); langButtonRef.current?.focus(); }
        if (openGroup) { const id = openGroup; setOpenGroup(null); groupButtonRefs.current[id]?.focus(); }
        if (mobileOpen) { setMobileOpen(false); mobileButtonRef.current?.focus(); }
        return;
      }
      if (langOpen) {
        const items2 = Array.from(langRef.current?.querySelectorAll<HTMLAnchorElement>('a[role="menuitem"]') ?? []);
        const index = items2.indexOf(document.activeElement as HTMLAnchorElement);
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          const delta = event.key === "ArrowDown" ? 1 : -1;
          items2[(index + delta + items2.length) % items2.length]?.focus();
        } else if (event.key === "Home") { event.preventDefault(); items2[0]?.focus(); }
        else if (event.key === "End") { event.preventDefault(); items2[items2.length - 1]?.focus(); }
      }
      if (mobileOpen && event.key === "Tab") {
        const focusable = Array.from(mobileRef.current?.querySelectorAll<HTMLElement>('a[href], button:not([disabled])') ?? []);
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [langOpen, mobileOpen, openGroup]);

  useLayoutEffect(() => {
    if (!mobileOpen) return;
    const desktop = window.matchMedia("(min-width: 64rem)");
    const onResize = () => { if (desktop.matches) setMobileOpen(false); };
    desktop.addEventListener("change", onResize);
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    mobileRef.current?.querySelector<HTMLButtonElement>(".site-mobile-close")?.focus();
    return () => {
      desktop.removeEventListener("change", onResize);
      document.body.style.overflow = previous;
    };
  }, [mobileOpen]);

  const closeAll = () => { setMobileOpen(false); setLangOpen(false); setOpenGroup(null); };

  const renderLink = (link: NavLink, className: string) => {
    const active = isActive(link.path);
    if (link.external) {
      return <a key={link.label} href={link.href} target="_blank" rel="noopener noreferrer" className={className} onClick={closeAll}>{link.label}<ArrowIcon /></a>;
    }
    return <Link key={link.label} href={link.href} prefetch={false} aria-current={active ? "page" : undefined} className={`${className}${active ? " active" : ""}`} onClick={closeAll}>{link.label}</Link>;
  };

  const languageLabel = <>
    <svg className="language-globe" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.55" aria-hidden="true"><circle cx="12" cy="12" r="9.3" /><ellipse cx="12" cy="12" rx="4.3" ry="9.3" /><path d="M3 12h18" /></svg>
    {langShort[lang]}<CaretIcon />
  </>;
  const languageLinks = () => locales.map((locale) => (
    <a key={locale} href={langHref(locale)} role={ready ? "menuitem" : undefined} aria-current={locale === lang ? "true" : undefined} className={locale === lang ? "active" : undefined} onClick={() => setLangOpen(false)}>{langNames[locale]}</a>
  ));
  const mobileLinks = () => <>
    <nav aria-label={dict.nav.mobileNav}>
      {items.map((item) => item.kind === "link"
        ? renderLink(item.link, "site-mobile-link")
        : <div className="site-mobile-group" key={item.group.id}>
            <p className="site-mobile-group-title">{item.group.label}</p>
            {item.group.links.map((link) => renderLink(link, "site-mobile-link site-mobile-sublink"))}
          </div>)}
    </nav>
    <Link href="/admin/dashboard" prefetch={false} className="site-mobile-dashboard" onClick={() => setMobileOpen(false)}>{chrome.dashboard}<ArrowIcon /></Link>
    <div className="site-mobile-languages">{locales.map((locale) => <a key={locale} href={langHref(locale)} aria-current={locale === lang ? "true" : undefined}>{langShort[locale]}</a>)}</div>
  </>;

  return (
    <header ref={headerRef} className={`site-header nav${scrolled ? " scrolled" : ""}`}>
      <div className="site-header-inner">
        <Link href={home} prefetch={false} className="site-brand">
          <BrandMark />
          <span>FidesOrigin<small>ON-CHAIN COMPLIANCE</small></span>
        </Link>
        <nav className="site-nav" aria-label={dict.nav.mainNav}>
          {items.map((item) => {
            if (item.kind === "link") return renderLink(item.link, "site-nav-link");
            const { group } = item;
            const open = openGroup === group.id;
            const trigger = `site-nav-link site-nav-trigger${isGroupActive(group) ? " active" : ""}`;
            if (!ready) return (
              <details key={group.id} name="site-navigation" className="site-nav-group" data-menu={group.id} suppressHydrationWarning>
                <summary className={trigger}>{group.label}<CaretIcon /></summary>
                <div className="site-nav-menu">{group.links.map((link) => renderLink(link, "site-nav-menu-link"))}</div>
              </details>
            );
            return (
              <div
                className="site-nav-group"
                key={group.id}
                ref={(el) => { groupRefs.current[group.id] = el; }}
                /* 键盘焦点移出整组时自动收起，避免下拉悬停在页面上方。 */
                onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOpenGroup((current) => (current === group.id ? null : current)); }}
              >
                <button
                  type="button"
                  ref={(el) => { groupButtonRefs.current[group.id] = el; }}
                  className={trigger}
                  aria-expanded={open}
                  aria-controls={`nav-menu-${group.id}`}
                  onClick={() => { setLangOpen(false); setOpenGroup(open ? null : group.id); }}
                >
                  {group.label}<CaretIcon />
                </button>
                {open && (
                  <div id={`nav-menu-${group.id}`} className="site-nav-menu">
                    {group.links.map((link) => renderLink(link, "site-nav-menu-link"))}
                  </div>
                )}
              </div>
            );
          })}
        </nav>
        <div className="site-actions">
          {!ready ? (
            <details name="site-navigation" className="site-language" data-menu="language" suppressHydrationWarning>
              <summary aria-label={`${dict.nav.language}: ${langShort[lang]}`}>{languageLabel}</summary>
              <div className="site-language-menu">{languageLinks()}</div>
            </details>
          ) : <div className="site-language" ref={langRef} onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setLangOpen(false); }}>
            <button
              ref={langButtonRef}
              type="button"
              aria-label={`${dict.nav.language}: ${langShort[lang]}`}
              aria-expanded={langOpen}
              aria-haspopup="menu"
              aria-controls="lang-menu"
              onClick={() => {
                const next = !langOpen;
                setOpenGroup(null);
                setLangOpen(next);
                if (next) requestAnimationFrame(() => langRef.current?.querySelector<HTMLAnchorElement>('a[role="menuitem"]')?.focus());
              }}
            >
              {languageLabel}
            </button>
            {langOpen && <div id="lang-menu" className="site-language-menu" role="menu" aria-label={dict.nav.language}>
              {languageLinks()}
            </div>}
          </div>}
          {wallet && <div className="wallet-connect-wrap">
            <button className="wallet-btn" id="wallet-btn" aria-label={dict.nav.connect}>{dict.nav.connect}</button>
            <div className="wallet-connected" id="wallet-connected"><div className="wallet-info"><span className="wallet-address" id="wallet-address" /><span className="wallet-network-badge" id="wallet-network">Sepolia</span></div><button className="wallet-disconnect" id="wallet-disconnect" aria-label={dict.nav.disconnect}>{dict.nav.disconnect}</button></div>
          </div>}
          <Link href="/admin/dashboard" prefetch={false} className="site-dashboard">{chrome.dashboard}<ArrowIcon /></Link>
        </div>
        {!ready ? (
          <details name="site-navigation" data-menu="mobile" suppressHydrationWarning>
            <summary className="site-mobile-toggle" aria-label={dict.nav.toggleMenu}><MenuIcon /></summary>
            <div className="site-mobile">{mobileLinks()}</div>
            {/* A same-page jump keeps the document alive, so close the native sheet before scrolling. */}
            <script dangerouslySetInnerHTML={{ __html: `document.currentScript.parentElement.addEventListener("click",function(e){if(e.target.closest('a[href*="#"]'))this.open=false})` }} />
          </details>
        ) : <button ref={mobileButtonRef} type="button" className="site-mobile-toggle" aria-label={dict.nav.toggleMenu} aria-expanded={mobileOpen} aria-controls="mobile-menu" onClick={() => { setOpenGroup(null); setLangOpen(false); setMobileOpen((open) => !open); }}>
          <MenuIcon />
        </button>}
      </div>

      {mobileOpen && <div id="mobile-menu" ref={mobileRef} className="site-mobile" role="dialog" aria-modal="true" aria-label={dict.nav.mobileNav}>
        <div className="site-mobile-head"><span>{dict.nav.mainNav}</span><button type="button" className="site-mobile-close" aria-label={dict.nav.closeMenu} onClick={() => { setMobileOpen(false); mobileButtonRef.current?.focus(); }}><svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="m5 5 14 14M19 5 5 19" stroke="currentColor" strokeWidth="1.5" /></svg></button></div>
        {mobileLinks()}
        {wallet && <div className="site-mobile-wallet"><div className="mobile-wallet-area" id="mobile-wallet-connected"><span id="mobile-wallet-address" /><button id="mobile-wallet-disconnect" aria-label={dict.nav.disconnect}>{dict.nav.disconnect}</button></div><button className="wallet-btn" id="mobile-wallet-btn" aria-label={dict.nav.connect}>{dict.nav.connect}</button></div>}
      </div>}
      {wallet && <Script src="/wallet-connect.js" strategy="afterInteractive" />}
    </header>
  );
}
