/* Auto-generated from public/blog/why-on-chain-compliance.html — do not edit by hand. */
import Link from "next/link";
import BlogNav from "../BlogNav";

const PAGE_CSS = `
.blog-hero {
      position: relative;
      padding: 160px 0 40px;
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
    .article {
      font-size: 1rem;
      line-height: 1.75;
      color: var(--text-secondary);
    }
    .article p { margin-bottom: 1.5rem; }
    .article h2 {
      color: var(--text);
      font-size: 1.5rem;
      font-weight: 600;
      margin-top: 2.5rem;
      margin-bottom: 1rem;
      letter-spacing: -0.02em;
    }
    .article h3 {
      color: var(--text);
      font-size: 1.125rem;
      font-weight: 600;
      margin-top: 2rem;
      margin-bottom: 0.75rem;
      letter-spacing: -0.01em;
    }
    .article ul { margin-bottom: 1.5rem; padding-left: 1.5rem; }
    .article ul li { margin-bottom: 0.5rem; }
    .article a { color: var(--accent); text-decoration: none; }
    .article a:hover { text-decoration: underline; }
    .article blockquote {
      border-left: 2px solid var(--accent);
      padding-left: 1.25rem;
      margin: 1.5rem 0;
      color: var(--text);
      font-weight: 500;
    }
    .article strong { color: var(--text); font-weight: 600; }
    .article em { color: var(--accent); font-style: italic; }
    .article .callout {
      background: var(--bg-card);
      border: 1px solid var(--border);
      border-radius: var(--radius-sm);
      padding: 1.25rem 1.5rem;
      margin: 1.5rem 0;
    }
    .article .callout p:last-child { margin-bottom: 0; }
    .blog-code-block {
      background: var(--bg-card);
      border: 1px solid var(--border);
      border-radius: var(--radius-sm);
      overflow: hidden;
      margin: 1.5rem 0;
    }
    .blog-code-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 0.5rem 1rem;
      background: var(--bg-elevated);
      border-bottom: 1px solid var(--border);
      font-size: 0.8rem;
      color: var(--text-muted);
      font-family: var(--font-mono);
    }
    .blog-code-body {
      padding: 1rem;
      overflow-x: auto;
    }
    .blog-code-body pre {
      font-family: var(--font-mono);
      font-size: 0.8rem;
      line-height: 1.7;
      color: var(--text-secondary);
      margin: 0;
    }
    .tk-keyword { color: var(--code-kw); }
    .tk-type { color: var(--code-type); }
    .tk-func { color: var(--code-func); }
    .tk-comment { color: var(--code-comment); }
    .tk-string { color: var(--code-str); }
    .blog-cta {
      text-align: center;
      padding: 80px 40px;
    }
    .blog-cta .btn-primary {
      background: var(--accent);
      color: var(--bg);
      box-shadow: none;
    }
    .blog-cta .btn-primary:hover {
      background: var(--gold);
      transform: translateY(-1px);
    }
    @media (max-width: 600px) {
      .blog-hero { padding: 120px 0 30px; }
      .blog-code-body pre { white-space: pre-wrap; word-break: break-all; }
    }
    .article ul, .article ol { color: var(--text-secondary); line-height: 1.8; margin: 0 0 24px; padding-left: 24px; }
    .article li { margin-bottom: 10px; }
    .article .source-link { display: inline-flex; align-items: center; min-height: 44px; max-width: 100%; color: var(--accent); text-decoration: underline; text-underline-offset: 3px; overflow-wrap: anywhere; }
`;

export default function ContentBlogWhyOnChainComplianceEN() {
  return (
    <>
      <style precedence="legacy-page" dangerouslySetInnerHTML={{ __html: "@layer legacy{" + PAGE_CSS + "}" }} />


    <section className="blog-hero fio-page-hero">
      <div className="glow glow-1"></div>
      <div className="container blog-hero-content">
        <div className="reveal">
          <p className="micro">Blog — June 2026 · Architecture · 6 min read</p>
          <h1 className="display">On-Chain <br /><span>Control Boundaries</span></h1>
          <p className="lead" style={{ "maxWidth": "600px", "marginTop": "20px" }}>On-chain execution and off-chain services solve different parts of a compliance system. Define the guarantee each layer provides, its evidence, and its failure behavior.</p>
        </div>
      </div>
    </section>

    <div className="hr-fade"></div>


    <article className="article container" style={{ "maxWidth": "720px", "paddingTop": "60px", "paddingBottom": "60px" }}>
      <p>Compliance architecture is often presented as a contest between an external API and a smart contract. That framing hides the actual design work. Identity, ownership, analytics, investigations, reporting, and transaction execution have different trust and evidence requirements. A robust system assigns each responsibility to an explicit layer and records how the layers interact.</p>

      <h2>Start with the decision boundary</h2>

      <p>An external service can enrich a decision with customer records, ownership data, blockchain analytics, or analyst review. A contract can enforce a configured policy on calls that actually invoke its hooks. Neither capability automatically supplies the other:</p>

      <ul>
        <li><strong>Off-chain services:</strong> manage identity and ownership evidence, dynamic analytics, case handling, reporting, and licensed or authorized responses.</li>
        <li><strong>On-chain controls:</strong> evaluate available chain state and apply deterministic rules to covered execution paths with atomic success or revert semantics.</li>
        <li><strong>Evidence systems:</strong> connect source versions, policy versions, transaction receipts, and protected operational records without publishing unnecessary personal data.</li>
      </ul>

      <h2>Measure reliability instead of using slogans</h2>

      <p>No architecture is fast, available, or trustworthy by definition. Build a measurement and failure model for the complete path:</p>

      <ol>
        <li><strong>Latency:</strong> measure service calls, queues, RPC access, gas, block confirmation, and data synchronization. Do not substitute an assumed API delay or confirmation time for observations.</li>
        <li><strong>Availability:</strong> define timeouts, idempotency, rate-limit handling, circuit breakers, retry ownership, manual review, and whether a dependency failure allows, rejects, queues, or blocks an operation.</li>
        <li><strong>Trust and governance:</strong> document source provenance, update roles, access control, upgrades, switch states, audit access, and the chain state needed to reproduce a decision.</li>
      </ol>

      <h2>What an on-chain control can guarantee</h2>

      <p>For the same chain state and inputs, deterministic contract logic produces the same execution result. When an integrated token or router invokes a policy hook, a rejected check can revert that call, and receipts or implemented events provide public execution evidence.</p>

      <p>That guarantee is bounded. It says nothing by itself about real-world identity, beneficial ownership, legal authorization, source completeness, data freshness, unintegrated entry points, disabled switches, or off-chain reporting.</p>

      <div className="callout">
        <p><strong>Boundary:</strong> a contract can prove which logic executed on a covered path. It cannot prove every real-world fact or protect an unintegrated path.</p>
      </div>

      <h2>A layered reference architecture</h2>

      <ul>
        <li><strong>Source layer:</strong> authoritative lists, customer and ownership records, analytics, attestations, and their provenance.</li>
        <li><strong>Decision layer:</strong> reviewed rules, case decisions, policy versions, update roles, and registry synchronization.</li>
        <li><strong>Execution layer:</strong> token, wallet, or router entry points that actually invoke the configured policy.</li>
        <li><strong>Evidence layer:</strong> receipts, implemented events, source timestamps, reviewer actions, and protected operational records.</li>
      </ul>

      <h2>Source-aligned FidesOrigin implementation</h2>

      <p>The CompliantStableCoin source calls <code>_checkCompliance</code> for non-zero-address transfers inside <code>_update</code>. Mint and burn have separate hooks. Local policy and engine hooks have independent switches, and the post-transfer hook is non-blocking. The excerpt below preserves those semantics rather than presenting a fictitious inheritance interface:</p>

      <div className="blog-code-block">
        <div className="blog-code-header">
          <span>CompliantStableCoin.sol</span>
          <span>Solidity ^0.8.20</span>
        </div>
        <div className="blog-code-body">
<pre tabIndex={0}><span className="tk-comment">// Source-aligned execution excerpt</span>
{"\n"}<span className="tk-keyword">function</span> <span className="tk-func">_update</span>(
{"\n    "}<span className="tk-keyword">address</span> from,
{"\n    "}<span className="tk-keyword">address</span> to,
{"\n    "}<span className="tk-keyword">uint256</span> amount
{"\n"}) <span className="tk-keyword">internal virtual override</span> &#123;
{"\n    "}<span className="tk-keyword">if</span> (from != <span className="tk-keyword">address</span>(0) &amp;&amp; to != <span className="tk-keyword">address</span>(0)) &#123;
{"\n        "}<span className="tk-func">_checkCompliance</span>(from, to, amount);
{"\n    "}&#125;
{"\n    "}<span className="tk-keyword">super</span>.<span className="tk-func">_update</span>(from, to, amount);
{"\n    "}<span className="tk-comment">// Daily accounting and a non-blocking post-hook follow.</span>
{"\n"}&#125;</pre>
        </div>
      </div>

      <p>The execution path can avoid an HTTP request during contract execution by reading available chain state. It still depends on the configured registry, upstream update process, RPC and network conditions, and the enabled policy state. Those dependencies must be tested and monitored.</p>

      <h2>Review checklist</h2>

      <p>Inventory every entry point and disabled state. Verify roles, upgrades, data provenance, freshness, and failure behavior. Test pre- and post-hook outcomes independently. Retain protected off-chain evidence for identity, ownership, investigations, and reporting, and obtain legal and security review appropriate to the deployment.</p>

      <h2>Implementation references</h2>
      <ul>
        <li><a href="https://github.com/FintechGuy71/FidesOrigin/blob/main/apps/contracts/contracts/examples/CompliantStableCoin.sol" target="_blank" rel="noreferrer" className="source-link">CompliantStableCoin.sol — token integration source</a></li>
        <li><a href="https://github.com/FintechGuy71/FidesOrigin/blob/main/apps/contracts/contracts/FidesCompliance.sol" target="_blank" rel="noreferrer" className="source-link">FidesCompliance.sol — programmable compliance source</a></li>
      </ul>
</article>

    <div className="hr-fade"></div>


    <section className="blog-cta">
      <div className="container" style={{ "maxWidth": "600px" }}>
        <h2 className="h2" style={{ "marginBottom": "16px" }}>Review the execution boundary</h2>
        <p className="lead" style={{ "marginBottom": "32px" }}>Inspect the real contract interfaces and map covered calls, roles, switches, and operational evidence before deployment.</p>
        <div style={{ "display": "flex", "gap": "12px", "justifyContent": "center", "flexWrap": "wrap" }}>
          <Link href="/docs" className="btn btn-primary" prefetch={false}>Read integration docs</Link>
          <a href="mailto:contact@fidesorigin.com" className="btn btn-secondary">Contact engineering</a>
        </div>
      </div>
    </section>

      <BlogNav locale="en" back="Back to Blog" prevLabel="Previous" nextLabel="Next" prev={ { href: "/blog/mica-stablecoin-compliance", title: "" } }  />
    </>
  );
}
