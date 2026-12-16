import Link from "next/link";
import Image from "@/components/ArtImage";

export default function ContentUseCasesStablecoinComplianceEN() {
  return (
    <>
      <section className="uc-hero fio-page-hero fio-art-hero">
      <div className="container">
        <Image className="editorial-hero-art" subject="use-case-stablecoin" lang="en" priority />
        <div className="reveal">
          <p className="micro">Use Case</p>
          <h1 className="display">Stablecoin <span>Execution Controls</span></h1>
          <p className="lead" style={{ "maxWidth": "700px", "marginTop": "20px" }}>Configure token-level limits, KYC status, and risk-engine hooks for covered mint, burn, and transfer paths. Map reviewed obligations to the enabled controls, source data, and retained evidence.</p>
        </div>
      </div>
    </section>

    <section className="section" style={{ "paddingTop": "0" }}>
      <div className="container">
        <div className="uc-grid">
          <div className="reveal">
            <h2 className="h2">The Challenge</h2>
            <p className="body-sm" style={{ "marginTop": "16px" }}>Stablecoin controls span token contracts, identity providers, risk-data sources, and operating procedures. Teams must determine which obligations apply and which component supplies evidence for each one.</p>
            <p className="body-sm" style={{ "marginTop": "16px" }}>On-chain hooks can enforce configured policies on covered calls. Sanctions-list coverage, reserve management, Travel Rule data exchange, and issuer authorization still require separate integration and legal review.</p>

            <h2 className="h2" style={{ "marginTop": "48px" }}>The Solution</h2>
            <ul className="uc-checklist" style={{ "marginTop": "16px" }}>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> Covered transfer, mint, and burn paths invoke configured controls</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> Independent engine and local-policy switches with explicit disabled states</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> Transaction, daily-limit, and destination-KYC checks on applicable paths</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> Risk-registry integration with documented sources and update ownership</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> Events and transaction receipts that support independent review</li>
            </ul>
          </div>
          <div className="reveal">
            <div className="uc-code fio-ticks">
              <div className="uc-code-header">
                <span>CompliantStableCoin.sol</span>
                <span>Solidity ^0.8.20</span>
              </div>
              <pre tabIndex={0}><span className="comment">// Source-aligned constructor excerpt</span>
{"\n"}<span className="kw">contract</span> <span className="type">MyStableCoin</span> <span className="kw">is</span> <span className="type">CompliantStableCoin</span> &#123;
{"\n"}
{"\n    "}<span className="kw">constructor</span>(<span className="kw">address</span> engine)
{"\n        "}<span className="type">CompliantStableCoin</span>(
{"\n            "}<span className="str">"MyStable"</span>,
{"\n            "}<span className="str">"MST"</span>,
{"\n            "}engine
{"\n        "}) &#123;&#125;
{"\n"}
{"\n    "}<span className="comment">// Base: 6 decimals; role-controlled mint and burn</span>
{"\n    "}<span className="comment">// Engine and local-policy switches are independent</span>
{"\n"}&#125;</pre>
            </div>
          </div>
        </div>
      </div>
    </section>

    <section className="section bg-secondary">
      <div className="container">
        <div className="reveal section-intro">
          <p className="micro">Integration scope</p>
          <h2 className="h2 section-title">Token controls and operational boundaries</h2>
        </div>
        <div className="uc-features">
          <div className="uc-feature reveal">
            <h3>MiCA policy mapping</h3>
            <p>Document reserve-evidence requirements separately from token policy and screening hooks. Obtain jurisdiction-specific legal and operational review.</p>
          </div>
          <div className="uc-feature reveal">
            <h3>Hong Kong requirements mapping</h3>
            <p>Map reviewed issuer obligations to technical controls and operational evidence. Licensing and issuer processes remain outside the token contract.</p>
          </div>
          <div className="uc-feature reveal">
            <h3>Sanctions-data integration</h3>
            <p>Configure registry-backed address screening for covered calls. Document data sources, update ownership, and the treatment of unavailable or stale data.</p>
          </div>
          <div className="uc-feature reveal">
            <h3>Travel Rule integration boundary</h3>
            <p>Originator and beneficiary data exchange and VASP diligence require separate processes. Token hooks alone do not implement the Travel Rule.</p>
          </div>
        </div>
      </div>
    </section>

    <section className="section">
      <div className="container">
        <div className="cta-section reveal">
          <h2 className="h1">Evaluate a stablecoin integration</h2>
          <p>Review the token source, enabled policy switches, data sources, and off-chain evidence required for your issuance model.</p>
          <div className="cta-buttons">
            <a href="https://github.com/FintechGuy71/FidesOrigin/blob/main/apps/contracts/contracts/examples/CompliantStableCoin.sol" target="_blank" rel="noreferrer" className="btn btn-primary">Review contract source</a>
            <Link href="/contact" className="btn btn-secondary" prefetch={false}>Contact engineering</Link>
          </div>
        </div>
      </div>
    </section>
    </>
  );
}
