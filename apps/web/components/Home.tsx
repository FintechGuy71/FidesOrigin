import Features from "@/components/Features";
import Hero from "@/components/HeroHome";
import HomeContact from "@/components/HomeContact";
import Segments from "@/components/Segments";
import Testimonials from "@/components/Testimonials";
import Trust from "@/components/Trust";
import Workflows from "@/components/Workflows";
import { getDictionary } from "@/i18n/dictionaries";
import type { Locale } from "@/i18n/locales";

export default function Home({ lang }: { lang: Locale }) {
  const dict = getDictionary(lang);
  return (
    <>
      <Hero d={dict.home.hero} lang={lang} />
      <Workflows d={dict.home.workflows} />
      <Features d={dict.home.features} lang={lang} />
      <Segments d={dict.home.segments} lang={lang} />
      <Trust d={dict.home.trust} lang={lang} />
      <Testimonials d={dict.home.journey} />
      <HomeContact d={dict.home.contact} lang={lang} />
    </>
  );
}
