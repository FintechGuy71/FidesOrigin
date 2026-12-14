import Link from "next/link";
import Image from "@/components/ArtImage";

export default function ContentBlogEN() {
  return (
    <>
      <section className="blog-hero fio-page-hero">
      <div className="glow glow-1"></div>
      <div className="container blog-hero-content">
        <div className="reveal">
          <p className="micro">Blog</p>
          <h1 className="display">Insights on programmable <br /><span>on-chain compliance</span></h1>
          <p className="lead" style={{ "maxWidth": "600px", "marginTop": "20px" }}>Deep dives into risk engines, DeFi regulation, and the architecture of deterministic compliance.</p>
        </div>
      </div>
    </section>

    <div className="hr-fade"></div>

    <section className="section" style={{ "paddingTop": "60px" }}>
      <div className="container">
        <div className="reveal">
          <Link href="/blog/travel-rule-on-chain" className="blog-card" prefetch={false}>
            <Image className="blog-thumb" src="/art/travel-rule-on-chain.webp" alt="" loading="lazy" />
            <div>
              <div style={{ "marginBottom": "8px" }}>
                <span className="tag">Regulation</span>
                <span className="date">August 2026</span>
              </div>
              <h2>Travel Rule Architecture</h2>
              <p>Map jurisdiction-specific Travel Rule duties to secure VASP information exchange, on-chain transfer controls, and reviewable evidence.</p>
            </div>
            <svg fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.5" d="M9 5l7 7-7 7" /></svg>
          </Link>
        </div>

        <div className="reveal" style={{ "marginTop": "16px" }}>
          <Link href="/blog/ofac-sanctions-screening-blockchain" className="blog-card" prefetch={false}>
            <Image className="blog-thumb" src="/art/ofac-sanctions-screening-blockchain.webp" alt="" loading="lazy" />
            <div>
              <div style={{ "marginBottom": "8px" }}>
                <span className="tag">Sanctions</span>
                <span className="date">July 2026</span>
              </div>
              <h2>OFAC Screening Controls</h2>
              <p>Combine OFAC list screening, ownership due diligence, source governance, and bounded on-chain execution controls.</p>
            </div>
            <svg fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.5" d="M9 5l7 7-7 7" /></svg>
          </Link>
        </div>

        <div className="reveal" style={{ "marginTop": "16px" }}>
          <Link href="/blog/hong-kong-stablecoin-license" className="blog-card" prefetch={false}>
            <Image className="blog-thumb" src="/art/hong-kong-stablecoin-license.webp" alt="" loading="lazy" />
            <div>
              <div style={{ "marginBottom": "8px" }}>
                <span className="tag">Regulation</span>
                <span className="date">July 2026</span>
              </div>
              <h2>Hong Kong Stablecoin Licensing</h2>
              <p>Map Hong Kong's Stablecoins Ordinance, reserve and redemption duties, and operational evidence to bounded on-chain controls.</p>
            </div>
            <svg fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.5" d="M9 5l7 7-7 7" /></svg>
          </Link>
        </div>

        <div className="reveal" style={{ "marginTop": "16px" }}>
          <Link href="/blog/mica-stablecoin-compliance" className="blog-card" prefetch={false}>
            <Image className="blog-thumb" src="/art/mica-stablecoin-compliance.webp" alt="" loading="lazy" />
            <div>
              <div style={{ "marginBottom": "8px" }}>
                <span className="tag">Regulation</span>
                <span className="date">July 2026</span>
              </div>
              <h2>MiCA Stablecoin Controls</h2>
              <p>Distinguish ART and EMT duties, reserve and redemption evidence, and the actual scope of on-chain token controls.</p>
            </div>
            <svg fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.5" d="M9 5l7 7-7 7" /></svg>
          </Link>
        </div>

        <div className="reveal" style={{ "marginTop": "16px" }}>
          <Link href="/blog/why-on-chain-compliance" className="blog-card" prefetch={false}>
            <Image className="blog-thumb" src="/art/why-on-chain-compliance.webp" alt="" loading="lazy" />
            <div>
              <div style={{ "marginBottom": "8px" }}>
                <span className="tag">Category Definition</span>
                <span className="date">June 2026</span>
              </div>
              <h2>On-Chain Control Boundaries</h2>
              <p>A source-aligned architecture for execution guarantees, off-chain evidence, measured reliability, and explicit failure boundaries.</p>
            </div>
            <svg fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.5" d="M9 5l7 7-7 7" /></svg>
          </Link>
        </div>
      </div>
    </section>
    </>
  );
}
