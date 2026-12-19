import { DocsEndpoints } from "./docs-endpoints";
import Link from "next/link";

export default function ContentDocsApiTW() {
  return (
    <>
<div className="docs-layout">
    <button className="docs-sidebar-toggle" id="sidebarToggle" aria-expanded="false">
      <svg width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2"><path d="M4 6h16M4 12h16M4 18h16" /></svg>
      文件菜單
      <svg width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2"><path d="M6 9l6 6 6-6" /></svg>
    </button>
    <aside className="docs-sidebar" id="docsSidebar">
      <div className="docs-sidebar-title">文件</div>
      <ul className="docs-nav-tree">
        <li><Link href="/tw/docs" prefetch={false}>概覽</Link></li>
        <li><Link href="/tw/docs/api" className="active" prefetch={false}>API 參考</Link></li>
        <li><Link href="/tw/docs/sdk" prefetch={false}>SDK</Link></li>
      </ul>
      <div className="docs-sidebar-title">資源</div>
      <ul className="docs-nav-tree">
        <li><Link href="/tw/blog" prefetch={false}>部落格</Link></li>
        <li><a href="https://github.com/FintechGuy71/FidesOrigin" target="_blank" rel="noopener">GitHub</a></li>
        <li><Link href="/tw/verification" prefetch={false}>公開驗證</Link></li>
      </ul>
    </aside>


    <div className="docs-content">
      <h1>API 參考 <span className="docs-version">REST API v1</span></h1>
      <p className="docs-lead">篩查地址，區分鏈下紀錄與 Sepolia 索引檔案，並管理風險規則。</p>

      <h2>基礎 URL</h2>
      <div className="docs-base-url">
        <code>https://api.fidesorigin.com/v1</code>
      </div>

      <h2>認證</h2>
      <p>需驗證的篩查介面使用唯讀金鑰。請聯絡團隊申請存取權限，修改規則需要另外的寫入金鑰。僅在伺服器端設定以下任一標頭，請勿將金鑰放入瀏覽器程式碼。 <Link href="/tw/contact" prefetch={false}>申請存取</Link></p>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>Header（Bearer）</span>
          <button className="docs-code-copy" aria-label="複製代碼">複製</button>
        </div>
        <pre tabIndex={0}><code>Authorization: Bearer YOUR_API_KEY</code></pre>
      </div>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>Header（X-API-Key）</span>
          <button className="docs-code-copy" aria-label="複製代碼">複製</button>
        </div>
        <pre tabIndex={0}><code>X-API-Key: YOUR_API_KEY</code></pre>
      </div>

      <DocsEndpoints lang="tw" />

      <h2>Guard 整合（鏈上）</h2>
      <p><strong>PreTransactionGuard</strong> 透過合約呼叫提供唯讀的地址與交易意圖評估，而非 REST 端點。支援的查詢請使用<Link href="/tw/docs/sdk#guard" prefetch={false}>鏈上 SDK</Link>。唯讀結果不會執行轉帳，也無法保護未整合的路徑。若在交易內部呼叫，執行成本與授權取決於呼叫上下文。</p>

      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>Solidity — Guard 介面節選</span>
          <button className="docs-code-copy" aria-label="複製代碼">複製</button>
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
      <p className="docs-note">介面節選自 <code>apps/contracts/contracts/interfaces/IPreTransactionGuard.sol</code>。Guard 評估與後續執行控制是需要分別設計的整合決策。</p>

      <h2>錯誤碼</h2>
      <div className="docs-table-wrap" tabIndex={0}>
        <table className="docs-table">
          <thead>
            <tr><th>代碼</th><th>狀態</th><th>描述</th></tr>
          </thead>
          <tbody>
            <tr><td><code>400</code></td><td>Bad Request</td><td>請求參數無效</td></tr>
            <tr><td><code>401</code></td><td>Unauthorized</td><td>缺少或無效的 API 密鑰</td></tr>
            <tr><td><code>403</code></td><td>Forbidden</td><td>狀態變更請求的 CSRF 來源不被允許</td></tr>
            <tr><td><code>404</code></td><td>Not Found</td><td>地址或資源未找到</td></tr>
            <tr><td><code>429</code></td><td>Rate Limited</td><td>已達到全域或單一介面的請求上限</td></tr>
            <tr><td><code>500</code></td><td>Server Error</td><td>內部伺服器錯誤</td></tr>
            <tr><td><code>502</code></td><td>Bad Gateway</td><td>後端代理不可用</td></tr>
          </tbody>
        </table>
      </div>

      <h2>速率限制</h2>
      <p>閘道預設每個 IP 每分鐘合計最多 60 次請求。以下三個公開介面另設獨立上限，每個 IP 存取每個介面每分鐘最多 20 次。</p>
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
