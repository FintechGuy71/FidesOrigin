import Link from "next/link";
import BrandMark from "@/components/BrandMark";
import { getDictionary } from "@/i18n/dictionaries";
import { langPrefix, localize, type Locale } from "@/i18n/locales";
import { isPathAvailable } from "@/i18n/route-availability";

type LinkDef = { label: string; href: string; path?: string; external?: boolean };
type Props = { lang: Locale };

/* ================================================================
   页脚：品牌区 + 4 栏（产品 / 开发者 / 公司 / 法务）。
   与页头下拉导航共用同一套信息架构分组，保证全站 IA 一致。
   底部条只保留版权与许可，法务链接上移到「法务」栏，避免重复。
   ================================================================ */
export default function SiteFooter({ lang }: Props) {
  const dict = getDictionary(lang);
  const d = dict.home.chrome;
  const home = langPrefix(lang) || "/";
  const columns: { title: string; links: LinkDef[] }[] = [
    { title: d.colProduct, links: [
      { label: d.capabilities, href: `${home}#capabilities` },
      { label: d.addressCheck, href: localize("/address-check", lang) },
      { label: d.verification, href: localize("/verification", lang) },
      { label: d.demo, href: localize("/demo", lang) },
      { label: d.pricing, href: localize("/pricing", lang) },
    ] },
    { title: d.colDevelopers, links: [
      { label: d.docs, href: localize("/docs", lang) },
      { label: d.apiReference, href: localize("/docs/api", lang) },
      { label: d.sdk, href: localize("/docs/sdk", lang) },
      { label: d.changelog, href: localize("/changelog", lang) },
      { label: d.github, href: "https://github.com/FintechGuy71/FidesOrigin", external: true },
    ] },
    { title: d.colCompany, links: [
      { label: d.about, href: localize("/about", lang) },
      { label: d.security, href: localize("/security", lang) },
      { label: d.caseStudies, href: localize("/case-studies", lang), path: "/case-studies" },
      { label: d.blog, href: localize("/blog", lang) },
      { label: d.brand, href: localize("/brand", lang) },
    ] },
    { title: d.colLegal, links: [
      { label: d.contact, href: "mailto:contact@fidesorigin.com", external: true },
      { label: d.privacy, href: localize("/privacy", lang) },
      { label: d.terms, href: localize("/terms", lang) },
    ] },
  ];

  /* 仅英文存在的路由（case-studies）在非英文站不渲染，避免 404 坏链。 */
  const visibleColumns = columns.map((column) => ({
    ...column,
    links: column.links.filter((link) => !link.path || isPathAvailable(link.path, lang)),
  }));

  const renderLink = (link: LinkDef) => link.external ? (
    <a href={link.href} {...(link.href.startsWith("http") ? { target: "_blank", rel: "noopener noreferrer" } : {})}>{link.label}</a>
  ) : <Link href={link.href} prefetch={false}>{link.label}</Link>;

  return (
    <footer className="site-footer footer">
      <div className="site-footer-inner">
        <div className="site-footer-grid">
          <div className="site-footer-brand">
            <Link href={home} prefetch={false} className="site-brand"><BrandMark /><span>FidesOrigin<small>PROGRAMMABLE COMPLIANCE</small></span></Link>
            <p>{d.tagline}</p>
          </div>
          {visibleColumns.map((column) => <nav key={column.title} aria-label={column.title} className="site-footer-column"><h2>{column.title}</h2>{column.links.map((link) => <div key={link.label}>{renderLink(link)}</div>)}</nav>)}
        </div>
        <div className="site-footer-bottom">
          <p>{d.rights}</p>
          <p>{d.license}</p>
        </div>
      </div>
    </footer>
  );
}
