import ArticleCover from "@/components/legacy/ArticleCover";
import BlogNav from "../BlogNav";

export default function ContentBlogTravelRuleOnChainEN() {
  return (
    <>
      <article className="blog-article">
        <ArticleCover slug="travel-rule-on-chain">
          <p className="micro">Blog · Regulation</p>
          <h1>Travel Rule Architecture</h1>
          <div className="blog-meta">
            <span>August 2026</span>
            <span className="tag">Regulation</span>
            <span>5 min read</span>
          </div>
        </ArticleCover>
        <div className="container">
          <div className="blog-content reveal">
            <p>FATF Recommendation 16 and its virtual-asset guidance require covered VASPs and other obliged entities to obtain, hold, and transmit specified originator and beneficiary information. A jurisdiction may adopt a de minimis threshold of up to USD/EUR 1,000 for certain virtual-asset transfers; that is not a universal exemption. Implementation, supervision, and recordkeeping duties remain jurisdiction-specific.</p>

            <p>For in-scope EU transfers, Regulation (EU) 2023/1113—the Transfer of Funds Regulation or TFR—applies information requirements when a crypto-asset service provider is involved, including domestic low-value crypto-asset transfers. It has distinct provisions for self-hosted addresses. MiCA and the TFR are separate instruments and should not be treated as interchangeable labels.</p>

            <h2>Start with legal scope, not a transfer hook</h2>

            <p>The Travel Rule is primarily an information and counterparty process between obliged entities. A token contract cannot determine the applicable legal scope by itself. An integration review should distinguish at least three workstreams:</p>

            <ul>
              <li><strong>Required information:</strong> identify the originator and beneficiary fields, verification duties, and exceptions defined by the applicable framework.</li>
              <li><strong>Secure exchange:</strong> transmit information through an appropriate channel before or alongside the transfer as required. EU rules do not require personal information to be embedded directly in the public ledger payload.</li>
              <li><strong>Governance and records:</strong> define counterparty due diligence, missing-information handling, access controls, retention, and data-protection responsibilities.</li>
            </ul>

            <h2>Where API-only workflows need explicit controls</h2>

            <p>A workflow that depends only on bilateral API messages must still account for blockchain settlement and self-hosted wallets. The engineering questions are concrete:</p>

            <ol>
              <li><strong>Sequencing:</strong> decide when authorization, information exchange, and settlement occur. Measure actual service and network latency instead of assuming a universal confirmation time.</li>
              <li><strong>Wallet and counterparty boundaries:</strong> identify when a VASP or CASP is involved, which self-hosted-wallet rules apply, and how ownership or control evidence is handled.</li>
              <li><strong>Evidence integrity:</strong> protect off-chain records with access controls and integrity measures. Chain events can supplement required records; they do not automatically replace them.</li>
            </ol>

            <h2>A layered control pattern</h2>

            <p>On-chain controls are useful when they implement a reviewed policy without exposing unnecessary personal data:</p>

            <ul>
              <li><strong>Eligibility attestations:</strong> reference a reviewed claim with explicit issuer, expiration, revocation, and wallet-attribution semantics.</li>
              <li><strong>Covered-call policy checks:</strong> evaluate configured rules in the token or router paths actually covered by the integration. Test direct calls, alternate entry points, disabled switches, and unavailable dependencies.</li>
              <li><strong>Evidence references:</strong> connect events and transaction receipts to a policy version and protected off-chain records without publishing identity documents or Travel Rule payloads.</li>
            </ul>

            <blockquote>On-chain controls can enforce a covered transfer policy; they do not by themselves satisfy Travel Rule information exchange or other legal obligations.</blockquote>

            <h2>Evaluating a FidesOrigin integration</h2>

            <p>Start with the implemented interfaces. The CompliantStableCoin source defines covered transfer logic in <code>_update</code>, separate mint and burn hooks, local-policy settings, and an engine-enabled switch. Review the configured registry, data sources, policy roles, and the non-blocking behavior of the post-transfer hook.</p>

            <p>Events and receipts can provide evidence inputs for an integration. VASP messaging, counterparty due diligence, personal-data handling, and jurisdiction-specific reporting remain separate workstreams. Document those boundaries before describing any deployment as compliant.</p>

            <h2>Primary sources</h2>
            <ul>
              <li><a href="https://www.fatf-gafi.org/content/dam/fatf/documents/recommendations/Updated-Guidance-VA-VASP.pdf" target="_blank" rel="noreferrer" className="source-link">FATF: Updated Guidance for a Risk-Based Approach to Virtual Assets and VASPs</a></li>
              <li><a href="https://www.fatf-gafi.org/en/publications/Fatfrecommendations/update-Recommendation-16-payment-transparency-june-2025.html" target="_blank" rel="noreferrer" className="source-link">FATF: June 2025 revisions to Recommendation 16 (compliance deadline 2030)</a></li>
              <li><a href="https://eur-lex.europa.eu/eli/reg/2023/1113/oj/eng" target="_blank" rel="noreferrer" className="source-link">European Union: Regulation (EU) 2023/1113</a></li>
            </ul>

          </div>

        </div>
      </article>
      <BlogNav locale="en" back="Back to Blog" prevLabel="Previous" nextLabel="Next"  next={ { href: "/blog/ofac-sanctions-screening-blockchain", title: "" } } />
    </>
  );
}
