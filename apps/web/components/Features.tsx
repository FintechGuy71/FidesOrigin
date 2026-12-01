import DeferredArtwork from "@/components/DeferredArtwork";
import type { Dict } from "@/i18n/dictionaries/en";

type Feature = {
  number: string;
  title: string;
  subtitle: string;
  description: string;
  tags: string[];
  image: string;
  caption: string;
};

export default function Features({ d }: { d: Dict["home"]["features"] }) {
  const features: Feature[] = [
    { number: "01", title: d.f1Title, subtitle: d.f1Sub, description: d.f1Desc, tags: ["OFAC", "UKSL", "OpenSanctions", "Scam Sniffer"], image: "/art/risk-intelligence.webp", caption: d.radarCaption },
    { number: "02", title: d.f2Title, subtitle: d.f2Sub, description: d.f2Desc, tags: ["KYC/AML", "Tx Limits", "Timelock"], image: "/art/policy-engine.webp", caption: d.policyCaption },
    { number: "03", title: d.f3Title, subtitle: d.f3Sub, description: d.f3Desc, tags: ["Receipts", "Merkle Proofs", "Final State"], image: "/art/audit-ledger.webp", caption: d.shieldCaption },
  ];

  return (
    <section id="features" className="home-section features-section">
      <div className="home-shell">
        <div className="home-section-head features-head">
          <p className="home-caption">{d.caption}</p>
          <h2>{d.title}</h2>
          <p className="home-section-body">{d.body}</p>
        </div>
        <div className="capability-list">
          {features.map((feature, index) => (
            <article className="capability-row" key={feature.number}>
              <div className="capability-copy">
                <span className="capability-number">{feature.number}</span>
                <h3>{feature.title}</h3>
                <p className="capability-subtitle">{feature.subtitle}</p>
                <p className="capability-description">{feature.description}</p>
                <ul>{feature.tags.map((tag) => <li key={tag}>{tag}</li>)}</ul>
              </div>
              <div className={`capability-visual capability-tone-${index + 1}`}>
                <DeferredArtwork
                  src={feature.image}
                  sizes="(min-width: 1360px) 630px, (min-width: 960px) 54vw, 100vw"
                  className="capability-art"
                />
                <span className="capability-art-caption">{feature.caption}</span>
              </div>
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}
