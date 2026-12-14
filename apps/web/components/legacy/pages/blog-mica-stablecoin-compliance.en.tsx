import ArticleCover from "@/components/legacy/ArticleCover";
import BlogNav from "../BlogNav";

export default function ContentBlogMicaStablecoinComplianceEN() {
  return (
    <>
      <article className="blog-article">
        <ArticleCover slug="mica-stablecoin-compliance">
          <p className="micro">Blog · Regulation</p>
          <h1>MiCA Stablecoin Controls</h1>
          <div className="blog-meta">
            <span>July 2026</span>
            <span className="tag">Regulation</span>
            <span>6 min read</span>
          </div>
        </ArticleCover>
        <div className="container">
          <div className="blog-content reveal">
          <p>Regulation (EU) 2023/1114—the Markets in Crypto-Assets Regulation, or MiCA—establishes distinct regimes for asset-referenced tokens (ARTs) and e-money tokens (EMTs). Classification comes before architecture. An ART is not an EMT and seeks stable value by referencing another value or right, or a combination of them; an EMT references a single official currency. The analysis should also check exclusions and other applicable financial-services law.</p>

          <h2>ART and EMT duties are not identical</h2>

          <p>It is misleading to publish one checklist that applies the same authorization, reserve, and redemption rule to every stablecoin:</p>

          <ul>
            <li><strong>ARTs:</strong> in-scope issuers require the appropriate authorization and must address governance, disclosures, own funds, and a reserve of assets maintained at all times. Article 39 provides a permanent redemption right; redemption is by funds equivalent to the market value of the referenced assets or by delivery of those assets, under the issuer's detailed policy. It is not a universal promise of par redemption.</li>
            <li><strong>EMTs:</strong> issuers must be authorized credit institutions or electronic money institutions. Applicable rules include issuance at par on receipt of funds and redemption at any time and at par value, together with white-paper, safeguarding, investment, and other obligations.</li>
            <li><strong>Ongoing supervision:</strong> governance, reporting, recovery and redemption planning, and significance assessments can add further requirements. ESMA, the EBA, and national competent authorities have different roles.</li>
          </ul>

          <h2>Do not turn MiCA into a prescribed technology stack</h2>

          <p>The legal obligations need an evidence-backed implementation, but the provisions summarized here do not create a generic mandate for one vendor, oracle, or transfer-screening pattern:</p>

          <ol>
            <li><strong>No universal on-chain screening rule:</strong> do not claim that MiCA requires every token transfer to undergo deterministic on-chain screening. AML/CFT, restrictive-measure controls, and information-transfer obligations need their own legal and operational analysis.</li>
            <li><strong>No prescribed proof-of-reserve product:</strong> do not describe Chainlink Proof of Reserve or daily on-chain attestations as a blanket MiCA requirement. Reserve composition, valuation, custody, reporting, and assurance require evidence appropriate to the token classification and applicable rules.</li>
            <li><strong>No generic issuer CASP licence:</strong> do not reduce ART or EMT issuance to a single CASP-licence statement. The issuer's status, activity, token classification, and competent authority determine the authorization path.</li>
          </ol>

          <h2>An evidence architecture, not a compliance label</h2>

          <p>A useful implementation maps each reviewed obligation to an accountable owner, a control, and evidence available for independent review:</p>

          <ul>
            <li><strong>Classification and authorization records:</strong> retain the legal analysis, entity permissions, white-paper versions, and supervisory correspondence outside the token contract.</li>
            <li><strong>Reserve and redemption evidence:</strong> reconcile token supply with custody, bank, valuation, accounting, and assurance records. Keep redemption policies, requests, settlement records, exceptions, and recovery or redemption plans.</li>
            <li><strong>Token-control evidence:</strong> identify the actual covered entry points, roles, policy versions, switch states, risk-data provenance, and test results. Events and receipts supplement protected operational records; they do not replace them.</li>
          </ul>

          <h2>Source-aligned FidesOrigin scope</h2>

          <p>The CompliantStableCoin source implements covered transfer checks in <code>_update</code>, separate mint and burn hooks, role-controlled administration, local limits and destination-KYC settings, and independent engine and local-policy switches. The post-transfer hook is non-blocking. These behaviors can support a reviewed integration, but they do not constitute reserve accounting, redemption operations, or a MiCA authorization package.</p>

          <pre tabIndex={0}><code>// Source-aligned constructor excerpt
{"\n"}constructor(
{"\n    "}string memory name,
{"\n    "}string memory symbol,
{"\n    "}address _complianceEngine
{"\n"}) ERC20(name, symbol) &#123;
{"\n    "}if (_complianceEngine == address(0)) revert InvalidAddress();
{"\n    "}complianceEngine = IAssetCompliance(_complianceEngine);
{"\n    "}// Role grants and default policy continue in source.
{"\n"}&#125;</code></pre>

          <blockquote>FidesOrigin can help enforce reviewed token policies and produce evidence inputs. It does not classify the asset, obtain authorization, prove reserve assets, or certify MiCA compliance.</blockquote>

          <h2>A practical review sequence</h2>

          <p>Start with a counsel-reviewed ART/EMT classification and obligations matrix. Confirm issuer and service-provider roles, map reserve and redemption processes, then configure and test only the technical controls that are actually implemented. Reconcile on-chain and off-chain evidence independently and monitor current EBA and ESMA materials and registers.</p>

          <h2>Official sources</h2>
          <ul>
            <li><a href="https://eur-lex.europa.eu/eli/reg/2023/1114/oj/eng" target="_blank" rel="noreferrer" className="source-link">EUR-Lex: Regulation (EU) 2023/1114 (MiCA)</a></li>
            <li><a href="https://eur-lex.europa.eu/EN/legal-content/summary/european-crypto-assets-regulation-mica.html" target="_blank" rel="noreferrer" className="source-link">EUR-Lex: European crypto-assets regulation summary</a></li>
            <li><a href="https://www.eba.europa.eu/regulation-and-policy/asset-referenced-and-e-money-tokens-mica" target="_blank" rel="noreferrer" className="source-link">EBA: Asset-referenced and e-money tokens under MiCA</a></li>
            <li><a href="https://www.esma.europa.eu/esmas-activities/digital-finance-and-innovation/markets-crypto-assets-regulation-mica" target="_blank" rel="noreferrer" className="source-link">ESMA: MiCA implementing measures and registers</a></li>
          </ul>

        </div>

      </div>
    </article>

      <BlogNav locale="en" back="Back to Blog" prevLabel="Previous" nextLabel="Next" prev={ { href: "/blog/hong-kong-stablecoin-license", title: "" } } next={ { href: "/blog/why-on-chain-compliance", title: "Why On-Chain:The End of API-Based Compliance" } } />
    </>
  );
}
