/* Auto-generated from public/about.html — do not edit by hand. */
import Image from "@/components/ArtImage";
const PAGE_CSS = `
.about-hero { padding: 140px 0 60px; text-align: center; }
    .about-hero .display { font-size: clamp(2rem, 4.5vw, 3.2rem); }
    .about-mission { text-align: center; max-width: 700px; margin: 0 auto; padding: 60px 0; }
    .about-mission h2 { font-size: 1.5rem; font-weight: 600; margin-bottom: 20px; }
    .about-mission p { color: var(--text-secondary); line-height: 1.8; font-size: 1.05rem; }
    .stats-grid {
      display: grid;
      grid-template-columns: repeat(4, 1fr);
      gap: 24px;
      margin-top: 48px;
    }
    .stat-item {
      padding: 32px 24px;
      background: var(--bg-card);
      border: 1px solid var(--border);
      border-radius: var(--radius-sm);
      text-align: center;
    }
    .stat-item .num {
      font-size: 2.5rem;
      font-weight: 800;
      background: linear-gradient(135deg, var(--gold-bright) 0%, var(--fio-gold-2) 55%, var(--gold) 100%);
      -webkit-background-clip: text;
      -webkit-text-fill-color: transparent;
    }
    .stat-item .label { font-size: 0.875rem; color: var(--text-secondary); margin-top: 4px; }
    .values-grid {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 20px;
      margin-top: 48px;
    }
    .value-card {
      padding: 28px;
      background: var(--bg-card);
      border: 1px solid var(--border);
      border-radius: var(--radius-sm);
    }
    .value-card h3 { font-size: 1rem; font-weight: 600; margin-bottom: 8px; }
    .value-card p { font-size: 0.875rem; color: var(--text-secondary); line-height: 1.6; }
    @media (max-width: 900px) {
      .stats-grid { grid-template-columns: repeat(2, 1fr); }
      .values-grid { grid-template-columns: 1fr; }
    }
    @media (max-width: 480px) {
      .stats-grid { grid-template-columns: 1fr; }
    }
`;

export default function ContentAboutEN() {
  return (
    <>
      <style precedence="legacy-page" dangerouslySetInnerHTML={{ __html: "@layer legacy{" + PAGE_CSS + "}" }} />

    <section className="about-hero fio-page-hero fio-art-hero">
      <div className="container">
        <Image className="editorial-hero-art" src="/art/about-trust.webp" alt="" width={1024} height={900} priority />
        <div className="reveal">
          <p className="micro">About</p>
          <h1 className="display">Building trust <span>on-chain</span></h1>
          <p className="lead" style={{ "maxWidth": "600px", "margin": "20px auto 0" }}>We believe compliance should be programmable, deterministic, and transparent — not a black box controlled by third-party APIs.</p>
        </div>
      </div>
    </section>

    <section className="section" style={{ "paddingTop": "0" }}>
      <div className="container">
        <div className="about-mission reveal">
          <h2>Our Mission</h2>
          <p>To make on-chain compliance as fundamental to Web3 as SSL is to the internet. Every transaction should be screened, every policy should be deterministic, and every rule should be auditable — without sacrificing decentralization.</p>
        </div>

        <div className="stats-grid reveal">
          <div className="stat-item">
            <div className="num">3</div>
            <div className="label">Security Audit Rounds</div>
          </div>
          <div className="stat-item">
            <div className="num">300+</div>
            <div className="label">Findings Resolved</div>
          </div>
          <div className="stat-item">
            <div className="num">4</div>
            <div className="label">Product Languages</div>
          </div>
          <div className="stat-item">
            <div className="num">0</div>
            <div className="label">Critical Dependency Findings</div>
          </div>
        </div>
      </div>
    </section>

    <section className="section bg-secondary">
      <div className="container">
        <div className="reveal section-intro">
          <p className="micro">Values</p>
          <h2 className="h2 section-title">What we believe</h2>
        </div>
        <div className="values-grid">
          <div className="value-card reveal">
            <h3>Determinism Over Trust</h3>
            <p>Compliance rules should execute the same way every time, for every transaction. No hidden logic, no manual exceptions.</p>
          </div>
          <div className="value-card reveal">
            <h3>Transparency Over Opacity</h3>
            <p>All policies, risk profiles, and screening decisions are on-chain and publicly auditable. Regulators can verify; users can trust.</p>
          </div>
          <div className="value-card reveal">
            <h3>Decentralization Over Control</h3>
            <p>We do not take custody of user keys. Policies execute through explicit protocol roles and verifiable on-chain rules.</p>
          </div>
        </div>
      </div>
    </section>

    <section className="section">
      <div className="container">
        <div className="cta-section reveal">
          <h2 className="h1">Join us in building the future of on-chain compliance</h2>
          <p>We're always looking for builders who share our vision.</p>
          <div className="cta-buttons">
            <a href="mailto:contact@fidesorigin.com" className="btn btn-primary">Get in Touch</a>
            <a href="https://github.com/FintechGuy71/FidesOrigin" className="btn btn-secondary" rel="noopener noreferrer">GitHub</a>
          </div>
        </div>
      </div>
    </section>

    </>
  );
}
