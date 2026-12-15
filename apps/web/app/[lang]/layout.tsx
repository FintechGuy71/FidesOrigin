import type { Metadata } from "next";
import { Instrument_Serif } from "next/font/google";
import { notFound } from "next/navigation";
import WebVitalsRum from "@/components/WebVitalsRum";
import { htmlLang, isPrefixedLocale, prefixedLocales } from "@/i18n/locales";
import { inter } from "../_lib/sans";
import { jsonLd, localeMetadata } from "../_lib/site";
import "@/css/style.css";

// CJK headings use the sans stack. Fetch Latin display faces only if used.
const display = Instrument_Serif({
  subsets: ["latin"],
  weight: "400",
  style: ["normal", "italic"],
  variable: "--font-display-nf",
  display: "swap",
  preload: false,
});

export async function generateMetadata({ params }: { params: Promise<{ lang: string }> }): Promise<Metadata> {
  const { lang } = await params;
  return isPrefixedLocale(lang) ? localeMetadata(lang) : {};
}

export function generateStaticParams() {
  return prefixedLocales.map((lang) => ({ lang }));
}

export default async function LocaleRootLayout({ children, params }: { children: React.ReactNode; params: Promise<{ lang: string }> }) {
  const { lang } = await params;
  if (!isPrefixedLocale(lang)) notFound();
  return (
    <html lang={htmlLang[lang]} className={`${inter.variable} ${display.variable}`} suppressHydrationWarning>
      <head>
        <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }} />
        <script dangerouslySetInnerHTML={{ __html: 'document.documentElement.classList.add("js");' }} />
      </head>
      <body className="font-sans antialiased">{children}<WebVitalsRum /></body>
    </html>
  );
}
