import { StudioImage } from "@/components/art/Studio";
import Link from "next/link";

export default function ContentDocsEN() {
  return (
    <>
<div className="docs-layout">
    
    <button className="docs-sidebar-toggle" id="sidebarToggle" aria-expanded="false">
      <svg width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2"><path d="M4 6h16M4 12h16M4 18h16" /></svg>
      Documentation Menu
      <svg width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2"><path d="M6 9l6 6 6-6" /></svg>
    </button>
    <aside className="docs-sidebar" id="docsSidebar">
      <div className="docs-sidebar-title">Documentation</div>
      <ul className="docs-nav-tree">
        <li><Link href="/docs" className="active" prefetch={false}>Overview</Link></li>
        <li><Link href="/docs/api" prefetch={false}>API Reference</Link></li>
        <li><Link href="/docs/sdk" prefetch={false}>SDK</Link></li>
        <li><Link href="/demo" prefetch={false}>Demo</Link></li>
      </ul>
      <div className="docs-sidebar-title">Resources</div>
      <ul className="docs-nav-tree">
        <li><Link href="/blog" prefetch={false}>Blog</Link></li>
        <li><a href="https://github.com/FintechGuy71/FidesOrigin" target="_blank" rel="noopener">GitHub</a></li>
        <li><Link href="/verification" prefetch={false}>Verification</Link></li>
      </ul>
    </aside>

    

    
    <div className="docs-content">
      <div className="docs-study"><StudioImage subject="manual" compact priority /></div>
      <h1>Documentation <span className="docs-version">Sepolia deployments v3.1.0</span></h1>
      <p className="docs-lead">Integrate explicit on-chain risk checks, inspect current Sepolia deployments, and understand each control’s execution boundary.</p>

      <div className="docs-cards">
        <Link href="/docs/api" className="docs-card" prefetch={false}>
          <div className="docs-card-icon">
            <svg width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M13 10V3L4 14h7v7l9-11h-7z" /></svg>
          </div>
          <h2>API Reference</h2>
          <p>REST endpoints for individual and batch risk checks, public metrics, and rule management.</p>
        </Link>
        <Link href="/docs/sdk" className="docs-card" prefetch={false}>
          <div className="docs-card-icon">
            <svg width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M20 7l-8-4-8 4m16 0l-8 4m8-4v10l-8 4m0-10L4 7m8 4v10M4 7v10l8 4" /></svg>
          </div>
          <h2>SDK</h2>
          <p>JavaScript SDK for wallet integration, address screening, Guard integration, and event subscriptions.</p>
        </Link>
        <Link href="/demo" className="docs-card" prefetch={false}>
          <div className="docs-card-icon">
            <svg width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M14.752 11.168l-3.197-2.132A1 1 0 0010 9.87v4.263a1 1 0 001.555.832l3.197-2.132a1 1 0 000-1.664z" /><path strokeLinecap="round" strokeLinejoin="round" d="M21 12a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
          </div>
          <h2>Demo</h2>
          <p>Screen an address through the public API and review its risk score and evidence.</p>
        </Link>
        <a href="https://github.com/FintechGuy71/FidesOrigin" className="docs-card" target="_blank" rel="noopener">
          <div className="docs-card-icon">
            <svg width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M10 20l4-16m4 4l4 4-4 4M6 16l-4-4 4-4" /></svg>
          </div>
          <h2>GitHub</h2>
          <p>Source code, issues, and contributions.</p>
        </a>
      </div>

      <h2>Quick Start</h2>

      <h3>1. Check an Address</h3>
      <p className="docs-note">Use a full address and a server-side read key. To try a lookup without a key, use the <Link href="/docs/api#public" prefetch={false}>public API</Link>.</p>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>cURL</span>
          <button className="docs-code-copy" aria-label="Copy code">Copy</button>
        </div>
        <pre tabIndex={0}><code>curl https://fidesorigin.com/api/v1/address/0x.../risk \
{"\n  "}-H "X-API-Key: YOUR_API_KEY"</code></pre>
      </div>

      <h3>2. Install SDK</h3>
      <p className="docs-note">The SDK is distributed through GitHub Packages. Configure the registry and access token in the <Link href="/docs/sdk#rest-sdk" prefetch={false}>SDK installation guide</Link> before running this command.</p>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>Shell</span>
          <button className="docs-code-copy" aria-label="Copy code">Copy</button>
        </div>
        <pre tabIndex={0}><code>npm install @fintechguy71/fidesorigin-sdk@0.6.1 --save-exact</code></pre>
      </div>

      <h3>3. Integrate in Solidity</h3>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>Solidity ^0.8.20</span>
          <button className="docs-code-copy" aria-label="Copy code">Copy</button>
        </div>
        <pre tabIndex={0}><code>import "./CompliantStableCoin.sol";
{"\n"}
{"\n"}contract MyToken is CompliantStableCoin &#123;
{"\n    "}constructor(address engine) CompliantStableCoin("MyToken", "MTK", engine) &#123;&#125;
{"\n"}&#125;</code></pre>
      </div>
      <p className="docs-note"><strong>Source setup:</strong> Copy <code>apps/contracts/contracts/examples/CompliantStableCoin.sol</code> and its dependencies into your Hardhat project. The workspace contracts package is private, not a public npm dependency. Pass a nonzero <code>engine</code> address that implements <code>IAssetCompliance</code>.</p>

      <h2>Core Concepts</h2>
      <div className="docs-concept-grid">
        <div className="docs-concept">
          <h3>On-Chain Risk Enforcement</h3>
          <p>Risk checks execute inside integrated contract calls, not only in an external interface. Deterministic and independently verifiable.</p>
        </div>
        <div className="docs-concept">
          <h3>Pre-Transaction Guard</h3>
          <p>Guard evaluates addresses and transaction intents through read-only calls. Block and warn thresholds are configurable; integrators decide how a returned assessment is enforced. Gas and authorization depend on the invocation context.</p>
        </div>
        <div className="docs-concept">
          <h3>Risk Tiers</h3>
          <p>Five levels: UNKNOWN, LOW, MEDIUM, HIGH, CRITICAL. Integrations map tiers and scores to configured actions; Guard applies block and warn thresholds.</p>
        </div>
        <div className="docs-concept">
          <h3>Policy Engine</h3>
          <p>Configurable rules per asset: max transaction amount, daily limits, sanctioned address blocking, KYC requirements, cooldown periods.</p>
        </div>
        <div className="docs-concept">
          <h3>Quarantine Vault</h3>
          <p>Integrated transfers can be placed in escrow for review according to the configured control path.</p>
        </div>
        <div className="docs-concept">
          <h3>Compliance Rules</h3>
          <p>An authorized operator can configure registered risk strategies through the REST API. On-chain transfer policies are configured separately.</p>
        </div>
      </div>

      <h2>Sepolia Testnet Contracts</h2>
      <p>Interact with the protocol on Sepolia testnet (chainId: 11155111).</p>
      <p className="docs-note"><strong>Registry v3.1.0:</strong> Sepolia is a testnet. Confirm the current registry and contract interface before integrating; historical addresses are not interchangeable.</p>
      <div className="docs-table-wrap" tabIndex={0}>
        <table className="docs-table docs-contract-table">
          <thead>
            <tr>
              <th>Contract</th>
              <th>Address</th>
              <th>Type</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td data-label="Contract">RiskRegistry (Proxy)</td>
              <td data-label="Address"><code className="copyable" data-copy="0x953f985f38f94d6159c0600d1f15D543895cE896" title="Click to copy">0x953f985f38f94d6159c0600d1f15D543895cE896</code></td>
              <td data-label="Type">UUPS Proxy</td>
            </tr>
            <tr>
              <td data-label="Contract">PolicyEngine (Proxy)</td>
              <td data-label="Address"><code className="copyable" data-copy="0xCA12BB2daD2a6D429277823366D8C88a490EDDeA" title="Click to copy">0xCA12BB2daD2a6D429277823366D8C88a490EDDeA</code></td>
              <td data-label="Type">UUPS Proxy</td>
            </tr>
            <tr>
              <td data-label="Contract">ComplianceEngine (Diamond)</td>
              <td data-label="Address"><code className="copyable" data-copy="0xdF36A8b16F064308eeDE21A740FAc4e87b724F0E" title="Click to copy">0xdF36A8b16F064308eeDE21A740FAc4e87b724F0E</code></td>
              <td data-label="Type">Diamond (EIP-2535)</td>
            </tr>
            <tr>
              <td data-label="Contract">QuarantineVault</td>
              <td data-label="Address"><code className="copyable" data-copy="0xa5Db586Fd93F49582405803eaB99C147267EfCbE" title="Click to copy">0xa5Db586Fd93F49582405803eaB99C147267EfCbE</code></td>
              <td data-label="Type">Direct Deploy</td>
            </tr>
            <tr>
              <td data-label="Contract">FidesCompliance (Proxy)</td>
              <td data-label="Address"><code className="copyable" data-copy="0x2625eA99A0E7D419b8051C4f2B3cC0b5d78d79D5" title="Click to copy">0x2625eA99A0E7D419b8051C4f2B3cC0b5d78d79D5</code></td>
              <td data-label="Type">UUPS Proxy</td>
            </tr>
            <tr>
              <td data-label="Contract">CompliantStableCoin (fUSD)</td>
              <td data-label="Address"><code className="copyable" data-copy="0x2245A8FCf6aca017327eA8950Ba510e9596595E9" title="Click to copy">0x2245A8FCf6aca017327eA8950Ba510e9596595E9</code></td>
              <td data-label="Type">Direct Deploy</td>
            </tr>
          </tbody>
        </table>
      </div>

      <h2>Architecture Overview</h2>
      <div style={{ "background": "var(--bg-card)", "border": "1px solid var(--border)", "borderRadius": "0", "padding": "8px" }}>
        <div className="docs-arch-item">
          <div className="docs-arch-icon"><svg width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M13.828 10.172a4 4 0 00-5.656 0l-4 4a4 4 0 105.656 5.656l1.102-1.101m-.758-4.899a4 4 0 005.656 0l4-4a4 4 0 00-5.656-5.656l-1.1 1.1" /></svg></div>
          <div>
            <h3>RiskRegistry</h3>
            <p>The Sepolia subgraph counts indexed RiskRegistry profiles in <code>onchain_profiles_total</code>. For off-chain data, <code>risk_addresses_total</code> counts distinct addresses in the latest Sepolia screening release, including those awaiting review. The count excludes historical lists and unmatched lookups. <Link href="/verification" prefetch={false}>Verification</Link></p>
          </div>
        </div>
        <div className="docs-arch-item">
          <div className="docs-arch-icon"><svg width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" /><path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" /></svg></div>
          <div>
            <h3>ComplianceEngine</h3>
            <p>Diamond (EIP-2535) at <code>0xdF36...4F0E</code>, with policy evaluation, transfer hooks, hold management, and quarantine orchestration.</p>
          </div>
        </div>
        <div className="docs-arch-item">
          <div className="docs-arch-icon"><svg width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z" /></svg></div>
          <div>
            <h3>PreTransactionGuard</h3>
            <p>Provides read-only risk assessments with configurable thresholds. GuardedComplianceEngine can combine these results with a fallback engine. Measure gas, authorization, and failure behavior in the actual integration.</p>
          </div>
        </div>
        <div className="docs-arch-item">
          <div className="docs-arch-icon"><svg width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M12 8c-1.657 0-3 .895-3 2s1.343 2 3 2 3 .895 3 2-1.343 2-3 2m0-8c1.11 0 2.08.402 2.599 1M12 8V7m0 1v8m0 0v1m0-1c-1.11 0-2.08-.402-2.599-1M21 12a9 9 0 11-18 0 9 9 0 0118 0z" /></svg></div>
          <div>
            <h3>CompliantStableCoin</h3>
            <p>Example ERC20 with built-in compliance hooks. Inherit for your own token. Sepolia fUSD at <code>0x2245...95E9</code>.</p>
          </div>
        </div>
        <div className="docs-arch-item">
          <div className="docs-arch-icon"><svg width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z" /></svg></div>
          <div>
            <h3>Subgraph</h3>
            <p>Indexed on-chain events for real-time queries and analytics.</p>
          </div>
        </div>
      </div>
    </div>
  </div>
    </>
  );
}
