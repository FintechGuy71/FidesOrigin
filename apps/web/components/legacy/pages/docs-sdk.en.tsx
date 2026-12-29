import deployments from "../../../../../packages/config/deployments.json";
import Link from "next/link";
import { WEBSITE_REACT_EXAMPLE } from "./docs-sdk-react-example";

export default function ContentDocsSdkEN() {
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
        <li><Link href="/docs" prefetch={false}>Overview</Link></li>
        <li><Link href="/docs/api" prefetch={false}>API Reference</Link></li>
        <li><Link href="/docs/sdk" className="active" prefetch={false}>SDK</Link></li>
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
<h1>SDK <span className="docs-version">REST SDK v0.6.1 · API guide</span></h1>
<p className="docs-note">Check the installed version and registry before integration. A verified issuer restriction in <code>issuerScreening</code> sets a risk score floor of 75 for review. A legacy boolean cannot authorize transfers. For Ethereum USDC, USDT or an unspecified asset, missing issuer evidence requires review. Read each index and its evaluation status before using batch totals.</p>
      <p className="docs-lead">JavaScript SDKs for REST API integration, read-only on-chain queries, and explicitly configured contract controls.</p>

      <h2>Packages</h2>
      {/* ⚠ 原为 style={{ gridTemplateColumns: "1fr 1fr" }}：未分层内联样式恒胜任何
          @layer 内声明，把 legacy.css 的 @media (max-width:600px)
          {.docs-cards{grid-template-columns:1fr}} 直接击穿 —— 移动端仍是两列，
          卡片被压到约 160px 宽。.docs-cards 的基线本就是 repeat(2,1fr)，
          这里无需重复声明。 */}
      <div className="docs-cards">
        <a href="#rest-sdk" className="docs-card">
          <div className="docs-card-icon">
            <svg width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M13 10V3L4 14h7v7l9-11h-7z" /></svg>
          </div>
          <h3>REST SDK</h3>
          <p>API client, risk checks, rule management, WebSocket streaming.</p>
        </a>
        <a href="#on-chain-sdk" className="docs-card">
          <div className="docs-card-icon">
            <svg width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M20 7l-8-4-8 4m16 0l-8 4m8-4v10l-8 4m0-10L4 7m8 4v10M4 7v10l8 4" /></svg>
          </div>
          <h3>On-Chain SDK</h3>
          <p>Direct contract queries, explicit Guard integration, and compatible event listeners.</p>
        </a>
      </div>

      <h2 id="rest-sdk">REST SDK Installation</h2>
      <p className="docs-note"><a href="https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-npm-registry" target="_blank" rel="noreferrer">GitHub Packages</a> · Set GH_PACKAGES_TOKEN to a classic personal access token with read:packages and access to both packages. Add the lines below to your user .npmrc, then install with npm. Keep the token out of source control.</p>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>~/.npmrc</span>
          <button className="docs-code-copy" aria-label="Copy code">Copy</button>
        </div>
        <pre tabIndex={0}><code>@fintechguy71:registry=https://npm.pkg.github.com
{"\n"}//npm.pkg.github.com/:_authToken=$&#123;GH_PACKAGES_TOKEN&#125;</code></pre>
      </div>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>npm</span>
          <button className="docs-code-copy" aria-label="Copy code">Copy</button>
        </div>
        <pre tabIndex={0}><code>npm install @fintechguy71/fidesorigin-sdk@0.6.1 --save-exact</code></pre>
      </div>

      <h2>Quick Start</h2>

      <h3>Initialize on your server</h3>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>TypeScript</span>
          <button className="docs-code-copy" aria-label="Copy code">Copy</button>
        </div>
        <pre tabIndex={0}><code>import &#123; FidesOriginClient &#125; from '@fintechguy71/fidesorigin-sdk';
{"\n"}
{"\n"}const apiKey = process.env.FIDESORIGIN_API_KEY;
{"\n"}if (!apiKey) throw new Error("Missing FIDESORIGIN_API_KEY");
{"\n"}const fides = new FidesOriginClient(&#123;
{"\n  "}baseUrl: 'https://fidesorigin.com',
{"\n  "}apiKey,
{"\n  "}timeoutMs: 30000
{"\n"}&#125;);</code></pre>
      </div>
      <p className="docs-note">Use a FidesOrigin read key for screening. It is separate from the GitHub token used for installation. The SDK rejects API keys in browsers. <Link href="/docs/api" prefetch={false}>REST API</Link></p>

      <h3>Check Address Risk</h3>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>TypeScript</span>
          <button className="docs-code-copy" aria-label="Copy code">Copy</button>
        </div>
        <pre tabIndex={0}><code>const result = await fides.checkRisk(&#123;
{"\n  "}address: '0x0000000000000000000000000000000000000001',
{"\n  "}chainId: 11155111,
{"\n  "}asset: 'native',
{"\n  "}operation: 'transfer'
{"\n"}&#125;);
{"\n"}
{"\n"}console.log(result.screening?.action, result.screening?.reason_codes);
{"\n"}console.log(result.risk_level); // UNKNOWN, LOW, MEDIUM, HIGH, CRITICAL
{"\n"}console.log(result.risk_score);   // 0-100
{"\n"}console.log(result.risk_factors); // Array of risk flags</code></pre>
      </div>

      <h3>Batch Risk Check</h3>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>TypeScript</span>
          <button className="docs-code-copy" aria-label="Copy code">Copy</button>
        </div>
        <pre tabIndex={0}><code>const batch = await fides.batchCheckRisk(&#123;
{"\n  "}addresses: [
{"\n    "}'0x0000000000000000000000000000000000000001',
{"\n    "}'0x0000000000000000000000000000000000000002'
{"\n  "}],
{"\n  "}chainId: 11155111
{"\n"}&#125;);
{"\n"}
{"\n"}for (const row of batch.results) &#123;
{"\n  "}console.log(row.index, row.evaluation_status, row.record_scope, row.error_code);
{"\n"}&#125;
{"\n"}console.log(batch.summary, batch.failed);
{"\n"}
{"\n"}const eth = await fides.checkRisk(&#123;
{"\n  "}address: '0x0000000000000000000000000000000000000001',
{"\n  "}chainId: 1, operation: 'screen'
{"\n"}&#125;);
{"\n"}console.log(eth.issuer_screening?.status, eth.screening?.action);</code></pre>
      </div>

      <h3>WebSocket Streaming</h3>
      <p className="docs-note"><strong>Self-hosted only:</strong> The public REST gateway does not expose WebSocket streaming. Configure a separately verified backend URL; the default public <code>baseUrl</code> will not create a streaming connection.</p>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>TypeScript</span>
          <button className="docs-code-copy" aria-label="Copy code">Copy</button>
        </div>
        <pre tabIndex={0}><code>const streamKey = process.env.SELF_HOSTED_API_KEY;
{"\n"}if (!streamKey) throw new Error("Missing SELF_HOSTED_API_KEY");
{"\n"}const backend = new FidesOriginClient(&#123;
{"\n  "}baseUrl: 'https://your-backend.example',
{"\n  "}apiKey: streamKey
{"\n"}&#125;);
{"\n"}const ws = backend.createWebSocket(&#123;
{"\n  "}addresses: ['0x0000000000000000000000000000000000000001'],
{"\n  "}subscriptions: ['risk_alert', 'compliance_alert']
{"\n"}&#125;);
{"\n"}ws.on('risk_alert', event =&gt; console.log(event));
{"\n"}ws.on('compliance_alert', event =&gt; console.log(event));
{"\n"}await ws.connect();</code></pre>
      </div>

      <h2>Core API</h2>
      <div className="docs-table-wrap" tabIndex={0}>
        <table className="docs-table">
          <thead>
            <tr>
              <th>Method</th>
              <th>Returns</th>
              <th>Description</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td><code>checkRisk(input)</code></td>
              <td>Promise&lt;RiskCheckResult&gt;</td>
              <td>Single address risk assessment</td>
            </tr>
            <tr>
              <td><code>batchCheckRisk(input)</code></td>
              <td>Promise&lt;BatchRiskCheckResult&gt;</td>
              <td>Batch address screening</td>
            </tr>
            <tr>
              <td><code>getAddressRisk(address)</code></td>
              <td>Promise&lt;AddressRisk&gt;</td>
              <td>Latest risk snapshot for an address</td>
            </tr>

            <tr>
              <td><code>listRules(options?)</code></td>
              <td>Promise&lt;RuleListResponse&gt;</td>
              <td>List compliance rules with pagination</td>
            </tr>
            <tr>
              <td><code>createRule(req)</code></td>
              <td>Promise&lt;Rule&gt;</td>
              <td>Create a new compliance rule</td>
            </tr>
            <tr>
              <td><code>updateRule(id, req)</code></td>
              <td>Promise&lt;Rule&gt;</td>
              <td>Update an existing rule</td>
            </tr>
            <tr>
              <td><code>deleteRule(id)</code></td>
              <td>Promise&lt;void&gt;</td>
              <td>Delete a compliance rule</td>
            </tr>
            <tr>
              <td><code>createWebSocket(config?)</code></td>
              <td>FidesOriginWebSocket</td>
              <td>Create a real-time WebSocket connection</td>
            </tr>
          </tbody>
        </table>
      </div>

<h2 id="on-chain-sdk">On-Chain SDK <span className="docs-version">v0.3.3 · API guide</span></h2>
      <p><code>precheckIssuerTransfer</code> checks issuer evidence against the Sepolia registry. Its read-only result never authorizes a transfer.</p>
      <p>For direct contract interaction, use the On-Chain SDK with the GitHub Packages registry described above. Read-only <code>eth_call</code> queries do not themselves require a transaction fee. A view invoked inside a state-changing transaction still consumes gas within that transaction.</p>

      <h3>Installation</h3>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>npm</span>
          <button className="docs-code-copy" aria-label="Copy code">Copy</button>
        </div>
        <pre tabIndex={0}><code>npm install @fintechguy71/on-chain-sdk@0.3.3 ethers@6 --save-exact</code></pre>
      </div>

      <h3>Initialize On-Chain SDK</h3>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>TypeScript</span>
          <button className="docs-code-copy" aria-label="Copy code">Copy</button>
        </div>
        <pre tabIndex={0}><code>import &#123; FidesOriginSDK &#125; from '@fintechguy71/on-chain-sdk';
{"\n"}
{"\n"}import &#123; JsonRpcProvider &#125; from 'ethers';
{"\n"}
{"\n"}const provider = new JsonRpcProvider('https://ethereum-sepolia-rpc.publicnode.com');
{"\n"}
{"\n"}const addresses = &#123;
{"\n  "}complianceEngine: '0xdF36A8b16F064308eeDE21A740FAc4e87b724F0E',
{"\n  "}riskRegistry: '0x953f985f38f94d6159c0600d1f15D543895cE896',
{"\n  "}merkleRiskRegistry: '{deployments.networks.sepolia.current.MerkleRiskRegistry}',
{"\n  "}policyEngine: '0xCA12BB2daD2a6D429277823366D8C88a490EDDeA'
{"\n"}&#125;;
{"\n"}
{"\n"}const sdk = new FidesOriginSDK(addresses, provider);</code></pre>
      </div>

      <h3 id="guard">Transfer Validation and Guard Boundary</h3>
      <p><code>validateTransfer</code> queries the contract configured as <code>complianceEngine</code>. It does not deploy or enable <strong>PreTransactionGuard</strong> automatically. Guard participates only when the selected target routes through <strong>GuardedComplianceEngine</strong> or another compatible integration.</p>
      <p className="docs-note">With a provider alone, use <code>precheckTransfer</code>. The SDK reads profiles and limits, skips PolicyEngine hooks, and defaults to BLOCK when either profile is missing. This check does not execute a transfer. On Sepolia, <code>validateTransfer</code> and <code>wouldTransferSucceed</code> require the sender or a caller with <code>OPERATOR_ROLE</code>.</p>

      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>TypeScript — Read-only Assessment</span>
          <button className="docs-code-copy" aria-label="Copy code">Copy</button>
        </div>
        <pre tabIndex={0}><code>import &#123; Decision &#125; from '@fintechguy71/on-chain-sdk';
{"\n"}
{"\n"}// Replace both example accounts with the addresses to check.
{"\n"}const sender = '0x0000000000000000000000000000000000000001';
{"\n"}const recipient = '0x0000000000000000000000000000000000000002';
{"\n"}const asset = '{deployments.networks.sepolia.current.CompliantStableCoin}';
{"\n"}const amount = 1_000_000n; // 1 fUSD (Sepolia, 6 decimals)
{"\n"}
{"\n"}const precheck = await sdk.precheckTransfer(sender, recipient, amount, asset);
{"\n"}console.log(Decision[precheck.decision], precheck.reason);
{"\n"}console.log(precheck.unknownProfile, precheck.policyHooksEvaluated);
{"\n"}
{"\n"}// True only for ALLOW or FLAG; this is not a transaction simulation.
{"\n"}const allowedOrFlagged = precheck.decision === Decision.ALLOW || precheck.decision === Decision.FLAG;
{"\n"}console.log('ALLOW or FLAG assessment:', allowedOrFlagged);</code></pre>
      </div>

      <h3>Risk Profile Queries (Read-only)</h3>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>TypeScript</span>
          <button className="docs-code-copy" aria-label="Copy code">Copy</button>
        </div>
        <pre tabIndex={0}><code>const profile = await sdk.getRiskProfile(sender);
{"\n"}console.log(profile.riskScore, profile.tier, profile.isSanctioned);
{"\n"}
{"\n"}const check = await sdk.getSanctionStatus(sender);
{"\n"}console.log(check.status, check.quality, check.scope, check.blockHash);
{"\n"}if (check.status === 'unknown') throw new Error(check.reasonCode);
{"\n"}const tier = await sdk.getRiskTier(sender);
{"\n"}const tags = await sdk.getTags(sender);</code></pre>
      </div>
      <p className="docs-note">An invalid or missing proof leaves membership unknown. A score of 100 alone does not establish a sanctions listing. Check the named scope and block. This result never authorizes a transfer.</p>

      <h3>Event Listeners</h3>
      <p className="docs-note">The Sepolia engine emits <code>TransferRecorded</code> from its post-transfer hook. <code>success</code> reports only the underlying transfer outcome. It carries no compliance decision. The SDK derives sanctions notifications from profile updates. Call <code>stopListening()</code> when finished.</p>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>TypeScript</span>
          <button className="docs-code-copy" aria-label="Copy code">Copy</button>
        </div>
        <pre tabIndex={0}><code>const unsubscribe = sdk.onTransferRecorded((asset, from, to, amount, success) =&gt; &#123;
{"\n  "}console.log(&#123; asset, from, to, amount, success &#125;);
{"\n"}&#125;);
{"\n"}
{"\n"}const unsubSanction = sdk.onSanctionAdded((account, reason) =&gt; &#123;
{"\n  "}console.log(&#123; account, reason &#125;);
{"\n"}&#125;);
{"\n"}
{"\n"}function stopListening() &#123;
{"\n  "}unsubscribe();
{"\n  "}unsubSanction();
{"\n"}&#125;</code></pre>
      </div>

      <h2>Solidity Integration</h2>
      <p>Use the source-aligned inheritance example below; no public contracts-package installation is assumed.</p>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>Solidity ^0.8.20</span>
          <button className="docs-code-copy" aria-label="Copy code">Copy</button>
        </div>
        <pre tabIndex={0}><code>// SPDX-License-Identifier: MIT
{"\n"}pragma solidity ^0.8.20;
{"\n"}
{"\n"}import "./CompliantStableCoin.sol";
{"\n"}
{"\n"}contract MyStableCoin is CompliantStableCoin &#123;
{"\n    "}constructor(address engine)
{"\n        "}CompliantStableCoin("MyStableCoin", "MSC", engine)
{"\n    "}&#123;&#125;
{"\n"}&#125;</code></pre>
      </div>
      <p className="docs-note"><strong>Source setup:</strong> Copy <code>apps/contracts/contracts/examples/CompliantStableCoin.sol</code> and its dependencies into your Hardhat project. The workspace contracts package is private, not a public npm dependency. Pass a nonzero <code>engine</code> address implementing <code>IAssetCompliance</code>; configure issuer policy separately through the authorized contract interface.</p>

      <h2>Types</h2>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>TypeScript</span>
          <button className="docs-code-copy" aria-label="Copy code">Copy</button>
        </div>
        <pre tabIndex={0}><code>import type &#123; FidesOriginClient, Rule &#125; from '@fintechguy71/fidesorigin-sdk';
{"\n"}type RiskCheckResult = Awaited&lt;ReturnType&lt;FidesOriginClient['checkRisk']&gt;&gt;;
{"\n"}type RiskFactor = RiskCheckResult['risk_factors'][number];
{"\n"}
{"\n"}// On-Chain SDK types
{"\n"}enum Decision &#123; ALLOW = 0, BLOCK = 1, FLAG = 2, HOLD = 3 &#125;
{"\n"}enum RiskTier &#123; UNKNOWN = 0, LOW = 1, MEDIUM = 2, HIGH = 3, CRITICAL = 4 &#125;
{"\n"}
{"\n"}interface TransferValidation &#123;
{"\n  "}decision: Decision;
{"\n  "}reason: string;
{"\n"}&#125;</code></pre>
      </div>

      <h2>React Hook</h2>
      <p className="docs-note">Replace the example origin with your own backend. Authenticate the visitor, validate the address, and forward only GET /api/v1/address/&#123;address&#125;/risk with the requested chain. Add the read key on the server.</p>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>React</span>
          <button className="docs-code-copy" aria-label="Copy code">Copy</button>
        </div>
        <pre tabIndex={0}><code>{WEBSITE_REACT_EXAMPLE}</code></pre>
      </div>
    </div>
  </div>
    </>
  );
}
