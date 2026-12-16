import Link from "next/link";
import Image from "@/components/ArtImage";

export default function ContentAboutEN() {
  return (
    <>
      <section className="about-hero fio-page-hero fio-art-hero">
      <div className="container">
        <Image className="editorial-hero-art" subject="about-trust" lang="en" priority />
        <div className="reveal">
          <p className="micro">About</p>
          <h1 className="display">Building trust <span>on-chain</span></h1>
          <p className="lead" style={{ "maxWidth": "600px", "margin": "20px auto 0" }}>FidesOrigin helps teams screen addresses against off-chain intelligence and test on-chain rules on Sepolia.</p>
        </div>
      </div>
    </section>

    <section className="section" style={{ "paddingTop": "0" }}>
      <div className="container">
        <div className="about-mission reveal">
          <h2>Our Mission</h2>
          <p>Developers should be able to trace a result back to the data and rule behind it. We publish contract references, test records and the scope of our <Link href="/security" prefetch={false}>internal engineering reviews</Link>.</p>
        </div>

        <div className="stats-grid reveal">
          <div className="stat-item">
            <div className="num">3</div>
            <div className="label">July 2026 reviews</div>
          </div>
          <div className="stat-item">
            <div className="num">1</div>
            <div className="label">Public testnet</div>
          </div>
          <div className="stat-item">
            <div className="num">4</div>
            <div className="label">Site languages</div>
          </div>
          <div className="stat-item">
            <div className="num">4</div>
            <div className="label">Contracts shown above</div>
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
            <h3>Reproducible checks</h3>
            <p>A rule should give the same result for the same inputs, contract state and policy version.</p>
          </div>
          <div className="value-card reveal">
            <h3>Traceable evidence</h3>
            <p>The screening API reads off-chain records. Anyone can check the profiles published on Sepolia against the registry.</p>
          </div>
          <div className="value-card reveal">
            <h3>Control of keys</h3>
            <p>Users keep their private keys. Defined contract roles govern who can update policies.</p>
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
