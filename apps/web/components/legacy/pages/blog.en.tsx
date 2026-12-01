/* Auto-generated from public/blog/index.html — do not edit by hand. */
import Link from "next/link";
import Image from "@/components/ArtImage";

const PAGE_CSS = `
/* Blog page-specific styles */
    .blog-hero {
      position: relative;
      padding: 160px 0 60px;
      overflow: hidden;
    }
    .blog-hero .glow {
      position: absolute;
      border-radius: 50%;
      filter: blur(100px);
      opacity: 0.08;
      pointer-events: none;
    }
    .blog-hero .glow-1 {
      width: 400px; height: 400px;
      background: var(--accent);
      top: -100px; right: -100px;
    }
    .blog-hero-content {
      position: relative;
      z-index: var(--z-content);
    }
    .blog-hero .display {
      font-size: clamp(2rem, 4.5vw, 3.2rem);
      font-weight: 700;
      line-height: 1.1;
      letter-spacing: -0.03em;
    }
    .blog-hero .display span {
      background: linear-gradient(135deg, var(--gold-bright) 0%, var(--fio-gold-2) 55%, var(--gold) 100%);
      -webkit-background-clip: text;
      -webkit-text-fill-color: transparent;
      background-clip: text;
    }
    .hr-fade {
      height: 1px;
      background: linear-gradient(90deg, transparent, var(--fio-border-light), transparent);
      margin: 0 auto;
      max-width: 800px;
    }
    .blog-card {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
      padding: 24px;
      background: var(--bg-card);
      border: 1px solid var(--border);
      border-radius: var(--radius-sm);
      transition: all 0.3s ease;
    }
    .blog-card:hover {
      border-color: var(--border-light);
      background: var(--bg-card-hover);
      transform: translateY(-2px);
    }
    .blog-card h2 {
      font-size: 1.125rem;
      font-weight: 600;
      margin-bottom: 8px;
      color: var(--text);
    }
    .blog-card p {
      font-size: 0.875rem;
      color: var(--text-secondary);
      line-height: 1.6;
    }
    .blog-card .tag {
      display: inline-block;
      font-size: 0.625rem;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: var(--accent-light);
      padding: 2px 8px;
      border-radius: 4px;
      background: var(--accent-dim);
      margin-right: 8px;
    }
    .blog-card .date {
      font-size: 0.75rem;
      color: var(--text-muted);
    }
    .blog-card svg {
      width: 20px; height: 20px;
      color: var(--text-muted);
      flex-shrink: 0;
    }
    /* .blog-cta / .blog-cta .btn-primary / :hover 已删除：全站无对应
       className="blog-cta" 的 JSX，三条规则是零消费者死代码。 */
    @media (max-width: 600px) {
      .blog-card { flex-direction: column; align-items: flex-start; }
      .blog-hero { padding: 120px 0 40px; }
    }

    .blog-thumb {
      width: 190px;
      aspect-ratio: 1200 / 630;
      object-fit: cover;
      border: 1px solid var(--border);
      border-radius: var(--radius-sm);
      flex-shrink: 0;
      align-self: center;
    }
    @media (max-width: 600px) {
      .blog-thumb { width: 100%; }
    }
    .blog-card:focus, .blog-card:focus-visible {
      outline: 2px solid var(--accent);
      outline-offset: 2px;
      border-radius: 12px;
    }
`;

export default function ContentBlogEN() {
  return (
    <>
      <style precedence="legacy-page" dangerouslySetInnerHTML={{ __html: "@layer legacy{" + PAGE_CSS + "}" }} />


    <section className="blog-hero fio-page-hero">
      <div className="glow glow-1"></div>
      <div className="container blog-hero-content">
        <div className="reveal">
          <p className="micro">Blog</p>
          <h1 className="display">Insights on programmable<br /><span>on-chain compliance</span></h1>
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
              <h2>The Travel Rule On-Chain: What FATF Requires from Stablecoin Transfers</h2>
              <p>FATF Travel Rule requirements for stablecoin transfers in 2026, and why on-chain enforcement beats API-centric screening.</p>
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
              <h2>OFAC Sanctions Screening on Blockchain: Best Practices</h2>
              <p>Best practices for OFAC sanctions screening on blockchain — implementing SDN list checks at the smart contract level for stablecoins and DeFi.</p>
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
              <h2>Hong Kong Stablecoin License: Compliance Requirements</h2>
              <p>Guide to Hong Kong's stablecoin issuer licensing regime. HKMA requirements, reserve management, and on-chain compliance for VASPs.</p>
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
              <h2>MiCA Compliance for Stablecoins: A Technical Guide</h2>
              <p>Technical guide to EU MiCA compliance for stablecoin issuers. On-chain reserve attestations, transaction screening, and regulatory reporting.</p>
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
              <h2>Why On-Chain: The End of API-Based Compliance</h2>
              <p>Why screening transactions through off-chain APIs is structurally broken — and what "on-chain risk enforcement" means for digital asset infrastructure.</p>
            </div>
            <svg fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.5" d="M9 5l7 7-7 7" /></svg>
          </Link>
        </div>
      </div>
    </section>

    </>
  );
}
