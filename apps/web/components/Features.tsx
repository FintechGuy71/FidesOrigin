import { StudioPlate, type Subject } from "@/components/art/Studio";
import { receiptUrl, receipts, rootUpdate, shortHash } from "@/components/art/auditEvidence";
import type { Dict } from "@/i18n/dictionaries/en";
import type { Locale } from "@/i18n/locales";

type Feature = {
  number: string;
  subject: Subject;
  title: string;
  subtitle: string;
  description: string;
  tags: string[];
  evidence?: boolean;
};

export default function Features({ d, lang }: { d: Dict["home"]["features"]; lang: Locale }) {
  const features: Feature[] = [
    { number: "01", subject: "signals", title: d.f1Title, subtitle: d.f1Sub, description: d.f1Desc, tags: ["OFAC", "UKSL", "OpenSanctions", "Scam Sniffer"] },
    { number: "02", subject: "gates", title: d.f2Title, subtitle: d.f2Sub, description: d.f2Desc, tags: ["KYC/AML", "Tx Limits", "Timelock"] },
    { number: "03", subject: "proof", title: d.f3Title, subtitle: d.f3Sub, description: d.f3Desc, tags: ["Receipts", "Merkle Proofs", "Final State"], evidence: true },
  ];

  return (
    <section id="features" className="home-section features-section">
      <div className="home-shell">
        <header className="home-head">
          <p className="fx-eyebrow">{d.caption}</p>
          <h2 className="fx-h2">{d.title}</h2>
          <p className="fx-lead">{d.body}</p>
        </header>

        <div className="capability-list">
          {features.map((feature) => (
            <article className="capability-row" key={feature.number}>
              <div className="capability-copy">
                <span className="fx-index">{feature.number}</span>
                <h3>{feature.title}</h3>
                <p className="capability-subtitle">{feature.subtitle}</p>
                <p className="capability-description">{feature.description}</p>
                <ul>
                  {feature.tags.map((tag) => (
                    <li key={tag}>{tag}</li>
                  ))}
                </ul>
                {feature.evidence && (
                  <dl className="capability-source" id="risk-receipts">
                    <dt>{d.f3Source} <time dateTime="2026-12-12">2026-12-12</time></dt>
                    <dd>
                      {receipts.map(({ tx, block }) => (
                        <a key={tx} href={receiptUrl(tx)}>
                          <span>#{block}</span> {shortHash(tx)} <span aria-hidden="true">↗</span>
                        </a>
                      ))}
                    </dd>
                    <dt>{d.f3RootSource} {shortHash(rootUpdate.root)} · <time dateTime="2026-12-10">2026-12-10</time></dt>
                    <dd>
                      <a href={receiptUrl(rootUpdate.tx)}>
                        <span>#{rootUpdate.block}</span> {shortHash(rootUpdate.tx)} <span aria-hidden="true">↗</span>
                      </a>
                    </dd>
                  </dl>
                )}
              </div>
              <figure className="capability-visual">
                <div className="capability-art-frame">
                  <StudioPlate subject={feature.subject} lang={lang} />
                </div>
              </figure>
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}
