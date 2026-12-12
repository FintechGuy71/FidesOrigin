/* Auto-generated from public/docs/sdk.html — do not edit by hand. */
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
        <li><Link href="/admin/dashboard" prefetch={false}>Dashboard</Link></li>
      </ul>
    </aside>

    

    
    <div className="docs-content">
      <h1>SDK <span className="docs-version">REST SDK v0.3.5</span></h1>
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
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>npm</span>
          <button className="docs-code-copy" aria-label="Copy code">Copy</button>
        </div>
        <pre tabIndex={0}><code>npm install @fintechguy71/fidesorigin-sdk</code></pre>
      </div>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>yarn</span>
          <button className="docs-code-copy" aria-label="Copy code">Copy</button>
        </div>
        <pre tabIndex={0}><code>yarn add @fintechguy71/fidesorigin-sdk</code></pre>
      </div>
      <p className="docs-note"><strong>Package source:</strong> the SDK is published to <strong>GitHub Packages</strong>. To install, add <code>@fintechguy71:registry=https://npm.pkg.github.com</code> to your <code>.npmrc</code> and authenticate with a GitHub token (the command above then works). A public npmjs.org mirror is planned next.</p>

      <h2>Quick Start</h2>

      <h3>Initialize Client</h3>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>TypeScript</span>
          <button className="docs-code-copy" aria-label="Copy code">Copy</button>
        </div>
        <pre tabIndex={0}><code>import &#123; FidesOriginClient &#125; from '@fintechguy71/fidesorigin-sdk';
{"\n"}
{"\n"}const fides = new FidesOriginClient(&#123;
{"\n  "}baseUrl: 'https://fidesorigin.com',
{"\n  "}apiKey: 'YOUR_API_KEY',
{"\n  "}timeout: 30000
{"\n"}&#125;);</code></pre>
      </div>
      <p className="docs-note"><strong>Note:</strong> In browser environments, only public API keys (prefix <code>pk_</code>) are allowed. Secret keys are strictly blocked for security.</p>

      <h3>Check Address Risk</h3>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>TypeScript</span>
          <button className="docs-code-copy" aria-label="Copy code">Copy</button>
        </div>
        <pre tabIndex={0}><code>const result = await fides.checkRisk(&#123;
{"\n  "}address: '0x742d35Cc6634C0532925a3b844Bc9e7595f8dEee',
{"\n  "}chainId: 1  // or 'ethereum', 'sepolia', 11155111
{"\n"}&#125;);
{"\n"}
{"\n"}console.log(result.risk_level);   // 'low' | 'medium' | 'high' | 'critical'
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
{"\n    "}'0x742d35Cc6634C0532925a3b844Bc9e7595f8dEee',
{"\n    "}'0xdAC17F958D2ee523a2206206994597C13D831ec7'
{"\n  "}],
{"\n  "}chainId: 1
{"\n"}&#125;);
{"\n"}
{"\n"}console.log(batch.summary); // &#123; total, highRisk, mediumRisk, lowRisk &#125;</code></pre>
      </div>

      <h3>WebSocket Streaming</h3>
      <p className="docs-note"><strong>Self-hosted only:</strong> The public REST gateway does not expose WebSocket streaming. Configure a separately verified backend URL; the default public <code>baseUrl</code> will not create a streaming connection.</p>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>TypeScript</span>
          <button className="docs-code-copy" aria-label="Copy code">Copy</button>
        </div>
        <pre tabIndex={0}><code>const ws = fides.createWebSocket(&#123;
{"\n  "}url: 'wss://your-verified-backend/api/v1/monitor/stream',
{"\n  "}autoReconnect: true,
{"\n  "}reconnectInterval: 3000
{"\n"}&#125;);
{"\n"}
{"\n"}await ws.connect();
{"\n"}ws.subscribe(['risk.update', 'alert.new', 'rule.match']);
{"\n"}
{"\n"}ws.on('risk.update', (msg) =&gt; &#123;
{"\n  "}console.log('Risk updated:', msg.data.address, msg.data.risk);
{"\n"}&#125;);
{"\n"}
{"\n"}ws.on('alert.new', (msg) =&gt; &#123;
{"\n  "}console.log('New alert:', msg.data);
{"\n"}&#125;);</code></pre>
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
              <td><code>getDashboardStats()</code></td>
              <td>Promise&lt;DashboardStats&gt;</td>
              <td>Global compliance statistics</td>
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

      <h2 id="on-chain-sdk">On-Chain SDK <span className="docs-version">v0.1.0</span></h2>
      <p>For direct contract interaction, use the On-Chain SDK with the GitHub Packages registry described above. Read-only <code>eth_call</code> queries do not themselves require a transaction fee. A view invoked inside a state-changing transaction still consumes gas within that transaction.</p>

      <h3>Installation</h3>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>npm</span>
          <button className="docs-code-copy" aria-label="Copy code">Copy</button>
        </div>
        <pre tabIndex={0}><code>npm install @fintechguy71/on-chain-sdk</code></pre>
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
{"\n  "}policyEngine: '0xCA12BB2daD2a6D429277823366D8C88a490EDDeA'
{"\n"}&#125;;
{"\n"}
{"\n"}const sdk = new FidesOriginSDK(addresses, provider);</code></pre>
      </div>

      <h3 id="guard">Transfer Validation and Guard Boundary</h3>
      <p><code>validateTransfer</code> queries the contract configured as <code>complianceEngine</code>. It does not deploy or enable <strong>PreTransactionGuard</strong> automatically. Guard participates only when the selected target routes through <strong>GuardedComplianceEngine</strong> or another compatible integration.</p>
      <p className="docs-note">A read-only decision does not execute a transfer or prove that a later transaction will succeed. The target may authorize the caller even for a view function. Verify caller context, fallback behavior, and the enforcement path; measure gas in the actual integration.</p>

      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>TypeScript — Read-only Assessment</span>
          <button className="docs-code-copy" aria-label="Copy code">Copy</button>
        </div>
        <pre tabIndex={0}><code>import &#123; Decision &#125; from '@fintechguy71/on-chain-sdk';
{"\n"}
{"\n"}// Replace example accounts and confirm the target's caller authorization.
{"\n"}const sender = '0x0000000000000000000000000000000000000001';
{"\n"}const recipient = '0x0000000000000000000000000000000000000002';
{"\n"}const asset = '0x34c76eE51f3A063365279f510dA9503dF809D374';
{"\n"}const amount = 1_000_000n; // Base units; use the asset's decimals.
{"\n"}
{"\n"}const validation = await sdk.validateTransfer(sender, recipient, amount, asset);
{"\n"}
{"\n"}if (validation.decision === Decision.BLOCK) &#123;
{"\n  "}console.warn('BLOCK decision:', validation.reason);
{"\n"}&#125; else if (validation.decision === Decision.FLAG) &#123;
{"\n  "}console.warn('FLAG decision:', validation.reason);
{"\n"}&#125;
{"\n"}
{"\n"}// True only for ALLOW or FLAG; this is not a transaction simulation.
{"\n"}const allowedOrFlagged = await sdk.wouldTransferSucceed(sender, recipient, amount, asset);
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
{"\n"}const sanctioned = await sdk.isSanctioned(sender);
{"\n"}const tier = await sdk.getRiskTier(sender);
{"\n"}const tags = await sdk.getTags(sender);</code></pre>
      </div>

      <h3>Event Listeners</h3>
      <p className="docs-note">Read-only queries do not emit events. Confirm that the target deployment emits the compatible event signatures through an integrated state-changing path before relying on these listeners.</p>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>TypeScript</span>
          <button className="docs-code-copy" aria-label="Copy code">Copy</button>
        </div>
        <pre tabIndex={0}><code>// Listen for transfer validation events
{"\n"}const unsubscribe = sdk.onTransferValidated((asset, from, to, amount, decision, reason) =&gt; &#123;
{"\n  "}console.log(`Transfer $&#123;decision === Decision.ALLOW ? 'allowed' : 'blocked'&#125;: $&#123;reason&#125;`);
{"\n"}&#125;);
{"\n"}
{"\n"}// Listen for sanction additions
{"\n"}const unsubSanction = sdk.onSanctionAdded((account, reason) =&gt; &#123;
{"\n  "}console.log('Sanction added:', account, reason);
{"\n"}&#125;);
{"\n"}
{"\n"}// Cleanup
{"\n"}unsubscribe();
{"\n"}unsubSanction();
{"\n"}sdk.removeAllListeners();</code></pre>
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
        <pre tabIndex={0}><code>interface RiskCheckResult &#123;
{"\n  "}address: string;
{"\n  "}chain: string;
{"\n  "}risk_score: number;
{"\n  "}risk_level: 'low' | 'medium' | 'high' | 'critical';
{"\n  "}risk_factors: RiskFactor[];
{"\n  "}scores?: RiskScore[];
{"\n  "}addressType?: 'wallet' | 'contract' | 'exchange' | 'mixer' | 'unknown';
{"\n  "}timestamp?: string;
{"\n  "}relatedEntities?: Entity[];
{"\n  "}transactionStats?: TransactionStats;
{"\n"}&#125;
{"\n"}
{"\n"}interface RiskFactor &#123;
{"\n  "}name: string;
{"\n  "}category: string;
{"\n  "}severity: string;
{"\n  "}description?: string;
{"\n"}&#125;
{"\n"}
{"\n"}interface RiskScore &#123;
{"\n  "}score: number;
{"\n  "}level: string;
{"\n  "}confidence: number;
{"\n"}&#125;
{"\n"}
{"\n"}interface Rule &#123;
{"\n  "}id: string;
{"\n  "}name: string;
{"\n  "}description?: string;
{"\n  "}status: 'active' | 'inactive' | 'draft';
{"\n  "}priority: number;
{"\n  "}conditions: RuleCondition[];
{"\n  "}actions: RuleAction[];
{"\n  "}createdAt: string;
{"\n  "}updatedAt: string;
{"\n"}&#125;
{"\n"}
{"\n"}interface RuleCondition &#123;
{"\n  "}field: string;
{"\n  "}operator: 'equals' | 'not_equals' | 'greater_than' | 'less_than' | 'contains' | 'in';
{"\n  "}value: unknown;
{"\n"}&#125;
{"\n"}
{"\n"}interface RuleAction &#123;
{"\n  "}type: 'flag' | 'block' | 'review' | 'allow';
{"\n  "}params?: Record&lt;string, unknown&gt;;
{"\n"}&#125;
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
