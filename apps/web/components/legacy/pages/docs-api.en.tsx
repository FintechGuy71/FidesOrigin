import { DocsEndpoints } from "./docs-endpoints";
import Link from "next/link";

export default function ContentDocsApiEN() {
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
        <li><Link href="/docs/api" className="active" prefetch={false}>API Reference</Link></li>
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
      <h1>API Reference <span className="docs-version">REST API v1</span></h1>
      <p className="docs-lead">Screen addresses, compare off-chain records with indexed Sepolia profiles, and manage risk rules.</p>

      <h2>Base URL</h2>
      <div className="docs-base-url">
        <code>https://fidesorigin.com/api/v1</code>
      </div>

      <h2>Authentication</h2>
      <p>Request a read key from the team for authenticated screening. Rule changes require a separate write key. Configure one of the following headers on your server. Keep all API keys out of browser code. <Link href="/contact" prefetch={false}>Request access</Link></p>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>Header (Bearer)</span>
          <button className="docs-code-copy" aria-label="Copy code">Copy</button>
        </div>
        <pre tabIndex={0}><code>Authorization: Bearer YOUR_API_KEY</code></pre>
      </div>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>Header (X-API-Key)</span>
          <button className="docs-code-copy" aria-label="Copy code">Copy</button>
        </div>
        <pre tabIndex={0}><code>X-API-Key: YOUR_API_KEY</code></pre>
      </div>

      <DocsEndpoints lang="en" />

      <h2>Guard Integration (On-Chain)</h2>
      <p><strong>PreTransactionGuard</strong> exposes read-only address and transaction-intent assessments through contract calls, not REST endpoints. Use the <Link href="/docs/sdk#guard" prefetch={false}>On-Chain SDK</Link> for supported queries. Read-only results do not execute a transfer or protect an unintegrated path. When called inside a transaction, execution costs and authorization depend on the calling context.</p>

      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>Solidity — Guard Interface Excerpt</span>
          <button className="docs-code-copy" aria-label="Copy code">Copy</button>
        </div>
        <pre tabIndex={0}><code>interface IPreTransactionGuard &#123;
{"\n    "}enum Action &#123; ALLOW, WARN, BLOCK &#125;
{"\n"}
{"\n    "}struct RiskAssessment &#123;
{"\n        "}Action action;
{"\n        "}uint256 riskScore;
{"\n        "}uint256 confidence;
{"\n        "}string reason;
{"\n        "}uint256 assessmentTime;
{"\n    "}&#125;
{"\n"}
{"\n    "}struct TransactionIntent &#123;
{"\n        "}address from;
{"\n        "}address to;
{"\n        "}uint256 value;
{"\n        "}address token;
{"\n        "}bytes data;
{"\n        "}uint256 chainId;
{"\n    "}&#125;
{"\n"}
{"\n    "}function assessAddress(address addr) external view returns (RiskAssessment memory);
{"\n    "}function assessTransaction(TransactionIntent calldata intent) external view returns (RiskAssessment memory);
{"\n    "}function assessBatch(address[] calldata addrs) external view returns (RiskAssessment[] memory);
{"\n    "}function currentMerkleRoot() external view returns (bytes32);
{"\n"}&#125;</code></pre>
      </div>
      <p className="docs-note">Interface excerpt from <code>apps/contracts/contracts/interfaces/IPreTransactionGuard.sol</code>. Guard assessments and downstream enforcement are separate integration decisions.</p>

      <h2>Error Codes</h2>
      <div className="docs-table-wrap" tabIndex={0}>
        <table className="docs-table">
          <thead>
            <tr>
              <th>Code</th>
              <th>Status</th>
              <th>Description</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td><code>400</code></td>
              <td>Bad Request</td>
              <td>Invalid request parameters</td>
            </tr>
            <tr>
              <td><code>401</code></td>
              <td>Unauthorized</td>
              <td>Missing or invalid API key</td>
            </tr>
            <tr>
              <td><code>403</code></td>
              <td>Forbidden</td>
              <td>CSRF origin not allowed for state-changing requests</td>
            </tr>
            <tr>
              <td><code>404</code></td>
              <td>Not Found</td>
              <td>Address or resource not found</td>
            </tr>
            <tr>
              <td><code>429</code></td>
              <td>Rate Limited</td>
              <td>Global or per-endpoint rate limit reached</td>
            </tr>
            <tr>
              <td><code>500</code></td>
              <td>Server Error</td>
              <td>Internal server error</td>
            </tr>
            <tr>
              <td><code>502</code></td>
              <td>Bad Gateway</td>
              <td>Backend proxy unavailable</td>
            </tr>
          </tbody>
        </table>
      </div>

      <h2>Rate Limits</h2>
      <p>The gateway defaults to 60 requests per IP per minute across endpoints. Each public endpoint also has a separate limit of 20 requests per IP per minute.</p>
      <ul>
        <li><code>/public/stats</code></li>
        <li><code>/public/onchain-profiles</code></li>
        <li><code>/public/risk-check</code></li>
      </ul>
    </div>
  </div>
    </>
  );
}
