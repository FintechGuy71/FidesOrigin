/* Auto-generated from public/use-cases/smart-wallet.html — do not edit by hand. */
import Image from "@/components/ArtImage";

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
       已上移到 css/legacy.css（共享）：这套类名跨 4 个 use-cases 家族 +
       case-studies 共用，原先每个页面各写一份且数值不一致
       （#5c6370 对比度仅 3.23:1、#c678dd 紫色破坏金色体系、缺 .str/.num）。
       此处不再重复定义。 */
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
    @media (max-width: 900px) {
      .uc-grid { grid-template-columns: 1fr; }
      .uc-features { grid-template-columns: 1fr; }
    }
`;

export default function ContentUseCasesSmartWalletEN() {
  return (
    <>
      <style precedence="legacy-page" dangerouslySetInnerHTML={{ __html: "@layer legacy{" + PAGE_CSS + "}" }} />

    <section className="uc-hero fio-page-hero fio-art-hero">
      <div className="container">
        <Image className="editorial-hero-art" src="/art/use-case-smart-wallet.webp" alt="" width={1024} height={900} priority />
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
            <p className="body-sm" style={{ "marginTop": "16px" }}>The repository's example wallet is not an ERC-4337 account validation implementation. EntryPoint adapters, session keys, and delegated permissions require separate source, security review, and tests.</p>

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
            <a href="mailto:contact@fidesorigin.com" className="btn btn-secondary">Contact engineering</a>
          </div>
        </div>
      </div>
    </section>

    </>
  );
}
