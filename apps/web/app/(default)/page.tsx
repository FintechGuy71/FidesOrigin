import type { Metadata } from "next";

import { SITE_NAME, homeMeta, ogImageFor } from "@/app/_lib/site";
import Features from "@/components/Features";
import Hero from "@/components/HeroHome";
import HomeContact from "@/components/HomeContact";
import Segments from "@/components/Segments";
import Testimonials from "@/components/Testimonials";
import Trust from "@/components/Trust";
import Workflows from "@/components/Workflows";
import { getDictionary } from "@/i18n/dictionaries";
import { canonicalUrl, hreflangAlternates, ogLocale } from "@/i18n/locales";

/* [AUDIT FIX 2026-12-10] 页面级 openGraph 会整体替换 layout 的 openGraph（Next 不做
   深合并）。此前这里只写 url，于是英文首页成为全站唯一没有 og:image / og:type 的页面：
   og:title / og:description 由 Next 用 metadata.title / description 兜底，images 与
   type 没有兜底，被整组丢弃——分享首页到 Facebook / LinkedIn / Slack 时没有卡图。
   现按其它页面同一形状写全，并补 og:site_name / og:locale。 */
export function generateMetadata(): Metadata {
  return {
    alternates: {
      canonical: canonicalUrl("/", "en"),
      languages: hreflangAlternates("/"),
    },
    openGraph: {
      title: homeMeta.en.title,
      description: homeMeta.en.description,
      type: "website",
      url: canonicalUrl("/", "en"),
      siteName: SITE_NAME,
      locale: ogLocale.en,
      images: [ogImageFor("en")],
    },
  };
}

export default function Home() {
  const dict = getDictionary("en");
  return (
    <>
      <Hero d={dict.home.hero} lang="en" />
      <Workflows d={dict.home.workflows} />
      <Features d={dict.home.features} />
      <Segments d={dict.home.segments} />
      <Trust d={dict.home.trust} lang="en" />
      <Testimonials d={dict.home.journey} />
      <HomeContact d={dict.home.contact} lang="en" />
    </>
  );
}
