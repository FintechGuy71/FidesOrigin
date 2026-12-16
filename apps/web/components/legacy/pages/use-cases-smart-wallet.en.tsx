import Link from "next/link";
import Image from "@/components/ArtImage";

export default function ContentUseCasesSmartWalletEN() {
  return (
    <>
      <section className="uc-hero fio-page-hero fio-art-hero">
      <div className="container">
        <Image className="editorial-hero-art" subject="use-case-smart-wallet" lang="en" priority />
        <div className="reveal">
          <p className="micro">Use Case</p>
          <h1 className="display">Smart Wallet <span>Execution Controls</span></h1>
          <p className="lead" style={{ "maxWidth": "700px", "marginTop": "20px" }}>Apply policy checks to the example wallet's direct and signature-relayed execution paths. Coverage is determined by the implemented entry points, enabled hooks, and local policy—not by an assumed ERC-4337 integration.</p>
        </div>
      </div>
    </section>

    <section className="section" style={{ "paddingTop": "0" }}>
      <div className="container">
        <div className="uc-grid">
          <div className="reveal">
            <h2 className="h2">The Challenge</h2>
            <p className="body-sm" style={{ "marginTop": "16px" }}>A smart wallet can expose direct owner calls, signature-relayed execution, and batch operations. Each implemented entry point needs an explicit policy path and defined failure behavior.</p>
            <p className="body-sm" style={{ "marginTop": "16px" }}>The repository's example wallet is not an ERC-4337 account validation implementation. EntryPoint adapters, session keys, and delegated permissions require separate source, security review, and tests. This wallet example has no address in the current Sepolia deployment registry.</p>

            <h2 className="h2" style={{ "marginTop": "48px" }}>The Solution</h2>
            <ul className="uc-checklist" style={{ "marginTop": "16px" }}>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> Direct and signature-relayed execution through structured Operation inputs</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> Owner-controlled target allowlists, value limits, and daily token limits</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> Pre-execution hook failures block applicable operations; post-hook failures do not revert them</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> A two-day timelock for the example wallet's compliance-engine changes</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> Explicit compliance switches and deployment-specific coverage testing</li>
            </ul>
          </div>
          <div className="reveal">
            <div className="uc-code fio-ticks">
              <div className="uc-code-header">
                <span>CompliantSmartWalletBase.sol</span>
                <span>Solidity ^0.8.20</span>
              </div>
              <pre tabIndex={0}><span className="comment">// Source-aligned execution excerpt; not ERC-4337 validation</span>
{"\n"}<span className="kw">function</span> <span className="func">execute</span>(
{"\n    "}<span className="type">IWalletCompliance.Operation</span> <span className="kw">calldata</span> op
{"\n"}) <span className="kw">external</span> <span className="func">onlyOwner</span> <span className="func">compliantOp</span>(op) <span className="func">notEmergency</span> <span className="func">nonReentrant</span>
{"\n    "}<span className="kw">returns</span> (<span className="kw">bytes memory</span>) &#123;
{"\n        "}<span className="kw">return</span> <span className="func">_executeOperation</span>(op);
{"\n    "}&#125;</pre>
            </div>
          </div>
        </div>
      </div>
    </section>

    <section className="section bg-secondary">
      <div className="container">
        <div className="reveal section-intro">
          <p className="micro">Implemented example</p>
          <h2 className="h2 section-title">Execution paths and integration boundaries</h2>
        </div>
        <div className="uc-features">
          <div className="uc-feature reveal">
            <h3>Direct and signed execution</h3>
            <p>The example source provides owner execution and EIP-191 signature-relayed execution. Replay protection includes chain ID, wallet address, nonce, salt, and deadline.</p>
          </div>
          <div className="uc-feature reveal">
            <h3>Structured operation controls</h3>
            <p>Operation inputs include target, value, token, token amount, and calldata. The configured engine determines which fields and call semantics are evaluated.</p>
          </div>
          <div className="uc-feature reveal">
            <h3>Owner policy boundaries</h3>
            <p>The example supports target allowlists and transaction or daily limits. A compliance-enabled switch and operational roles must be governed explicitly.</p>
          </div>
          <div className="uc-feature reveal">
            <h3>ERC-4337 and delegation boundary</h3>
            <p>No EntryPoint validation or session-key implementation is claimed here. Those capabilities require a separate implementation and independent testing.</p>
          </div>
        </div>
      </div>
    </section>

    <section className="section">
      <div className="container">
        <div className="cta-section reveal">
          <h2 className="h1">Evaluate a smart-wallet integration</h2>
          <p>Review the example source and test the execution paths, roles, switches, and evidence required for your deployment.</p>
          <div className="cta-buttons">
            <a href="https://github.com/FintechGuy71/FidesOrigin/blob/main/apps/contracts/contracts/examples/CompliantSmartWalletBase.sol" target="_blank" rel="noreferrer" className="btn btn-primary">Review contract source</a>
            <Link href="/contact" className="btn btn-secondary" prefetch={false}>Contact engineering</Link>
          </div>
        </div>
      </div>
    </section>
    </>
  );
}
