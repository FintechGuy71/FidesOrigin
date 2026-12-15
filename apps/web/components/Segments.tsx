import Link from "next/link";
import { localize, type Locale } from "@/i18n/locales";
import { StudioImage } from "@/components/art/Studio";
import type { Dict } from "@/i18n/dictionaries/en";

export default function Segments({ d, lang }: { lang: Locale; d: Dict["home"]["segments"] }) {
  const segments = [
    { path: "/use-cases/stablecoin-compliance", title: d.s1Title, description: d.s1Desc, points: d.s1Points, emblem: <StudioImage subject="use-case-stablecoin" compact /> },
    { path: "/use-cases/rwa-tokenization", title: d.s2Title, description: d.s2Desc, points: d.s2Points, emblem: <StudioImage subject="use-case-rwa" compact /> },
    { path: "/use-cases/smart-wallet", title: d.s3Title, description: d.s3Desc, points: d.s3Points, emblem: <StudioImage subject="use-case-smart-wallet" compact /> },
  ];

  return (
    <section id="segments" className="home-section segments-section">
      <div className="home-shell">
        <header className="home-head">
          <p className="fx-eyebrow">{d.caption}</p>
          <h2 className="fx-h2">{d.title}</h2>
          <p className="fx-lead">{d.body}</p>
        </header>

        <div className="segment-index">
          {segments.map((segment) => (
            <article key={segment.path}>
              <div className="segment-emblem">{segment.emblem}</div>
              <h3><Link href={localize(segment.path, lang)} prefetch={false}>{segment.title}<svg width="21" height="21" viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M4 16 16 4M4 4h12v12" stroke="currentColor" strokeWidth="1.5" /></svg></Link></h3>
              <p>{segment.description}</p>
              <ul>
                {segment.points.map((point) => (
                  <li key={point}>{point}</li>
                ))}
              </ul>
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}
