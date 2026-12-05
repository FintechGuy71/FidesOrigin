/* Auto-generated from public/blog/ofac-sanctions-screening-blockchain.html — do not edit by hand. */
import BlogNav from "../BlogNav";

const PAGE_CSS = `
.blog-article { padding: 140px 0 60px; }
    .blog-article .container { max-width: 800px; }
    .blog-article h1 { font-size: clamp(1.8rem, 4vw, 2.5rem); font-weight: 700; line-height: 1.2; margin-bottom: 16px; }
    .blog-meta { display: flex; align-items: center; gap: 16px; margin-bottom: 32px; color: var(--text-muted); font-size: 0.875rem; }
    .blog-meta .tag { background: var(--accent-dim); color: var(--accent); padding: 2px 10px; border-radius: 4px; font-size: 0.75rem; font-weight: 600; }
    .blog-content h2 { font-size: 1.4rem; font-weight: 600; margin: 48px 0 20px; padding-bottom: 12px; border-bottom: 1px solid var(--border); }
    .blog-content h3 { font-size: 1.1rem; font-weight: 600; margin: 32px 0 12px; color: var(--accent); }
    .blog-content p { color: var(--text-secondary); line-height: 1.8; margin-bottom: 20px; }
    .blog-content ul, .blog-content ol { color: var(--text-secondary); line-height: 1.8; margin-bottom: 20px; padding-left: 24px; }
    .blog-content li { margin-bottom: 8px; }
    .blog-content code { font-family: var(--font-mono); font-size: 0.85em; background: var(--bg-elevated); padding: 2px 6px; border-radius: 4px; color: var(--accent); }
    .blog-content blockquote { border-left: 1px solid var(--accent); padding-left: 20px; margin: 24px 0; color: var(--text-secondary); font-style: normal; }
    .blog-content .source-link { display: inline-flex; align-items: center; min-height: 44px; max-width: 100%; color: var(--accent); text-decoration: underline; text-underline-offset: 3px; overflow-wrap: anywhere; }
`;

export default function ContentBlogOfacSanctionsScreeningBlockchainEN() {
  return (
    <>
      <style precedence="legacy-page" dangerouslySetInnerHTML={{ __html: "@layer legacy{" + PAGE_CSS + "}" }} />

    <article className="blog-article">
      <div className="container">
        <div className="reveal">
          <p className="micro">Blog · Sanctions</p>
          <h1>OFAC Screening Controls</h1>
          <div className="blog-meta">
            <span>July 2026</span>
            <span className="tag">Compliance</span>
            <span>6 min read</span>
          </div>
        </div>

        <div className="blog-content reveal">
          <p>OFAC sanctions obligations apply to U.S. persons and persons otherwise subject to U.S. jurisdiction. Other parties may face program-specific restrictions or sanctions exposure and need their own legal analysis. Digital-currency transactions do not remove those obligations. A blockchain integration should therefore begin with jurisdiction, sanctions-program, entity, and transaction analysis—not a claim that every protocol worldwide has the same duties.</p>

          <h2>A sanctions list is not the entire risk universe</h2>

          <p>OFAC's virtual-currency guidance describes use of the SDN List, other OFAC sanctions lists, customer due diligence, transaction screening, and risk-based re-screening. Several boundaries matter:</p>

          <ul>
            <li><strong>Lists are dynamic:</strong> identifiers, names, and published digital-currency addresses can change. Record the source version or retrieval time and define update and historical lookback procedures.</li>
            <li><strong>Blocked persons extend beyond named entries:</strong> under OFAC's 50 Percent Rule, an entity owned directly or indirectly 50 percent or more, individually or in the aggregate, by one or more blocked persons is also blocked even when the entity is not separately listed.</li>
            <li><strong>A wallet match is not a complete identity decision:</strong> investigate potential matches, ownership, customer information, and transaction context. No match against a published address set does not establish that a person or transaction is authorized.</li>
          </ul>

          <h2>Design a layered screening workflow</h2>

          <ol>
            <li><strong>Scope and ownership:</strong> identify the applicable sanctions programs, prohibited or authorized conduct, responsible parties, and escalation paths with qualified counsel.</li>
            <li><strong>Source and match governance:</strong> document list sources, retrieval and update ownership, fuzzy or identifier matching, false-positive investigation, and risk-based re-screening.</li>
            <li><strong>Decision and response:</strong> define when a transaction is allowed, rejected, blocked, escalated, or reported. Blocking property, rejecting a transaction, and placing funds in a technical quarantine are not interchangeable legal outcomes.</li>
            <li><strong>Evidence and review:</strong> retain the data snapshot, decision reason, reviewer actions, relevant customer and ownership evidence, and any license, exemption, or reporting record required by the facts.</li>
          </ol>

          <h2>Where on-chain controls help—and where they stop</h2>

          <p>A token or router can enforce configured address-policy decisions on covered contract calls. That control is useful only with explicit integration boundaries:</p>

          <ul>
            <li><strong>Coverage:</strong> test actual entry points, direct calls, alternate routers, batch paths, switch states, and unavailable dependencies. Do not claim that every possible transaction path is covered.</li>
            <li><strong>Decision provenance:</strong> associate an event or receipt with the registry version, policy version, source timestamp, and protected off-chain case record.</li>
            <li><strong>Operational controls:</strong> keep ownership investigation, customer due diligence, blockchain analytics, case review, reporting, and licensing processes in the appropriate operational systems.</li>
          </ul>

          <h2>Source-aligned FidesOrigin boundary</h2>

          <p>FidesOrigin registry and policy interfaces can represent configured address-risk and sanctions flags. The CompliantStableCoin source invokes controls on covered transfer, mint, and burn paths according to local-policy and engine switches. These components do not autonomously establish OFAC list provenance, determine 50 Percent Rule ownership, or establish an always-current Chainlink Functions integration.</p>

          <blockquote>FidesOrigin can enforce configured address-policy decisions and retain evidence inputs. It does not establish OFAC jurisdiction, identify every blocked person, or guarantee sanctions compliance.</blockquote>

          <h2>A practical review sequence</h2>

          <p>Start with a counsel-reviewed applicability matrix. Inventory data sources and update owners, test true and false matches, verify covered execution paths and disabled states, and document escalation, reporting, and record-retention procedures. Reassess the integration when lists, ownership facts, products, or sanctions programs change.</p>

          <h2>Official sources</h2>
          <ul>
            <li><a href="https://ofac.treasury.gov/media/913571/download" target="_blank" rel="noreferrer" className="source-link">OFAC: Sanctions Compliance Guidance for the Virtual Currency Industry</a></li>
            <li><a href="https://ofac.treasury.gov/faqs/topic/1626" target="_blank" rel="noreferrer" className="source-link">OFAC: Questions on Virtual Currency, including FAQ 560</a></li>
            <li><a href="https://ofac.treasury.gov/faqs/all-faqs" target="_blank" rel="noreferrer" className="source-link">OFAC: Frequently Asked Questions and 50 Percent Rule guidance</a></li>
          </ul>

        </div>

      </div>
    </article>
  
      <BlogNav locale="en" back="Back to Blog" prevLabel="Previous" nextLabel="Next" prev={ { href: "/blog/travel-rule-on-chain", title: "" } } next={ { href: "/blog/hong-kong-stablecoin-license", title: "" } } />
    </>
  );
}
