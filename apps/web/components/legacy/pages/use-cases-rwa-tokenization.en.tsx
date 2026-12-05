/* Auto-generated from public/use-cases/rwa-tokenization.html — do not edit by hand. */
import Image from "@/components/ArtImage";
import Link from "next/link";

const PAGE_CSS = `
.uc-hero { padding: 140px 0 60px; }
    .uc-hero .display { font-size: clamp(2rem, 4.5vw, 3.2rem); }
    .uc-grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 64px;
      align-items: center;
      margin-top: 48px;
    }
    /* .uc-code / .uc-code-header / .uc-code pre / .uc-code .{comment,kw,type,func,str,num}
       已上移到 css/legacy.css（共享）：case-studies.en.tsx 用同一套类名却
       没有 PAGE_CSS，导致该页代码块零样式。此处不再重复定义。 */
    .uc-features {
      display: grid;
      grid-template-columns: repeat(2, 1fr);
      gap: 20px;
      margin-top: 48px;
    }
    .uc-feature {
      padding: 24px;
      background: var(--bg-card);
      border: 1px solid var(--border);
      border-radius: var(--radius-sm);
    }
    .uc-feature h3 { font-size: 1rem; font-weight: 600; margin-bottom: 8px; }
    .uc-feature p { font-size: 0.875rem; color: var(--text-secondary); line-height: 1.6; }
    .uc-checklist { list-style: none; padding: 0; }
    .uc-checklist li {
      display: flex;
      align-items: flex-start;
      gap: 12px;
      padding: 12px 0;
      border-bottom: 1px solid var(--fio-border-hairline);
      font-size: 0.9rem;
      color: var(--text-secondary);
    }
    .uc-checklist svg { width: 20px; height: 20px; color: var(--success); flex-shrink: 0; margin-top: 2px; }
    .reg-card {
      padding: 24px;
      background: var(--bg-card);
      border: 1px solid var(--border);
      border-radius: var(--radius-sm);
      margin-bottom: 16px;
    }
    .reg-card h3 { font-size: 1rem; font-weight: 600; margin-bottom: 8px; color: var(--accent); }
    .reg-card p { font-size: 0.875rem; color: var(--text-secondary); line-height: 1.6; }
    @media (max-width: 900px) {
      .uc-grid { grid-template-columns: 1fr; }
      .uc-features { grid-template-columns: 1fr; }
    }
`;

export default function ContentUseCasesRwaTokenizationEN() {
  return (
    <>
      <style precedence="legacy-page" dangerouslySetInnerHTML={{ __html: "@layer legacy{" + PAGE_CSS + "}" }} />


    <section className="uc-hero fio-page-hero fio-art-hero">
      <div className="container">
        <Image className="editorial-hero-art" src="/art/use-case-rwa.webp" alt="" width={1024} height={900} priority />
        <div className="reveal">
          <p className="micro">Use Case</p>
          <h1 className="display">RWA <span>Transfer Controls</span></h1>
          <p className="lead" style={{ "maxWidth": "700px", "marginTop": "20px" }}>Design tokenized asset integrations with explicit eligibility, jurisdiction, and transfer controls. Map legal obligations to the actual attestation provider, policy registry, and covered contract calls.</p>
        </div>
      </div>
    </section>


    <section className="section" style={{ "paddingTop": "0" }}>
      <div className="container">
        <div className="uc-grid">
          <div className="reveal">
            <h2 className="h2">The Challenge</h2>
            <p className="body-sm" style={{ "marginTop": "16px" }}>Tokenization teams must determine which legal and investor rules apply to each asset and transfer. The technical design needs an explicit owner for those rules, a source of eligibility evidence, and a defined update process.</p>
            <p className="body-sm" style={{ "marginTop": "16px" }}>An on-chain registry can make approved rules inspectable, but it does not establish investor accreditation, residency, or legal compliance by itself. Providers, revocation, data protection, and deployment governance remain part of the integration.</p>

            <h2 className="h2" style={{ "marginTop": "48px" }}>The Solution</h2>
            <ul className="uc-checklist" style={{ "marginTop": "16px" }}>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> Per-asset policy identifiers and versioned jurisdiction rules</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> Eligibility evidence checked during covered token calls</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> Explicit proof issuance, expiration, revocation, and failure behavior</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> Role-based policy administration with reviewed upgrade paths</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> Transaction receipts and policy references for independent review</li>
            </ul>
          </div>
          <div className="reveal">
            <div className="uc-code fio-ticks">
              <div className="uc-code-header">
                <span>RWAToken.sol</span>
                <span>Illustrative interface</span>
              </div>
              <pre tabIndex={0}><span className="comment">// Illustrative policy checks for covered token transfers</span>
{"\n"}<span className="kw">contract</span> <span className="type">RWAToken</span> <span className="kw">is</span> <span className="type">CompliantERC20</span> &#123;
{"\n"}
{"\n    "}<span className="kw">constructor</span>()
{"\n        "}<span className="type">CompliantERC20</span>(
{"\n            "}<span className="str">"Real Estate Token"</span>,
{"\n            "}<span className="str">"RET"</span>,
{"\n            "}<span className="num">18</span>,
{"\n            "}<span className="num">1_000_000</span> * <span className="num">1e18</span>
{"\n        "})
{"\n    "}&#123;&#125;
{"\n"}
{"\n    "}<span className="kw">function</span> <span className="func">_beforeTokenTransfer</span>(
{"\n        "}<span className="kw">address</span> from,
{"\n        "}<span className="kw">address</span> to,
{"\n        "}<span className="kw">uint256</span> amount
{"\n    "}) <span className="kw">internal override</span> &#123;
{"\n        "}<span className="comment">// Verify accredited investor status</span>
{"\n        "}<span className="kw">require</span>(
{"\n            "}fides.<span className="func">isAccredited</span>(to),
{"\n            "}<span className="str">"Recipient not accredited"</span>
{"\n        "});
{"\n"}
{"\n        "}<span className="comment">// Enforce jurisdiction restrictions</span>
{"\n        "}<span className="kw">require</span>(
{"\n            "}fides.<span className="func">isJurisdictionAllowed</span>(to),
{"\n            "}<span className="str">"Jurisdiction restricted"</span>
{"\n        "});
{"\n"}
{"\n        "}<span className="kw">super</span>.<span className="func">_beforeTokenTransfer</span>(from, to, amount);
{"\n    "}&#125;
{"\n"}&#125;</pre>
            </div>
          </div>
        </div>
      </div>
    </section>


    <section className="section bg-secondary">
      <div className="container">
        <div className="reveal section-intro">
          <p className="micro">Policy mapping</p>
          <h2 className="h2 section-title">Map obligations to technical controls</h2>
        </div>
        <div className="uc-features">
          <div className="uc-feature reveal">
            <h3>Investor eligibility rules</h3>
            <p>Use attestation interfaces to represent reviewed eligibility decisions. The legal criteria and provider process remain outside the contract.</p>
          </div>
          <div className="uc-feature reveal">
            <h3>Jurisdiction-specific policies</h3>
            <p>Assign reviewed transfer restrictions to each asset and jurisdiction. Test how updates affect pending and future transfers.</p>
          </div>
          <div className="uc-feature reveal">
            <h3>Disclosure and reporting interfaces</h3>
            <p>Define which events, receipts, and off-chain reports are required. Public proofs alone may not satisfy reporting obligations.</p>
          </div>
          <div className="uc-feature reveal">
            <h3>Legal review boundary</h3>
            <p>Reg D, Reg S, MiCA, MAS, Swiss DLT, and other frameworks require jurisdiction-specific analysis. Technical controls do not establish compliance by themselves.</p>
          </div>
        </div>

        <div style={{ "marginTop": "48px" }}>
          <div className="reg-card reveal">
            <h3>Eligibility proof lifecycle</h3>
            <p>Integrate an attestation provider with explicit issuance, verification, expiration, and revocation semantics. Verify proofs during covered calls and record the provider and registry version used by the integration.</p>
          </div>
          <div className="reg-card reveal">
            <h3>Jurisdiction and metadata boundaries</h3>
            <p>Keep residency and identity data off public payloads unless explicitly required. Assess metadata leakage and define how rule changes affect existing holders and pending transfers.</p>
          </div>
          <div className="reg-card reveal">
            <h3>KYC provider integration</h3>
            <p>A provider can write or reference eligibility evidence in a registry, but wallet attribution and proof validity must be checked. Direct contract calls, alternate entry points, and unavailable data require separate tests.</p>
          </div>
        </div>
      </div>
    </section>


    <section className="section">
      <div className="container">
        <div className="cta-section reveal">
          <h2 className="h1">Evaluate an RWA integration</h2>
          <p>Review the testnet contracts, attestation interfaces, and policy evidence required for your asset and jurisdiction.</p>
          <div className="cta-buttons">
            <Link href="/docs" className="btn btn-primary" prefetch={false}>Read Documentation</Link>
            <a href="mailto:contact@fidesorigin.com" className="btn btn-secondary">Contact Sales</a>
          </div>
        </div>
      </div>
    </section>

    </>
  );
}
