/* Auto-generated from public/tw/docs/api.html — do not edit by hand. */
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
        <li><Link href="/admin/dashboard" prefetch={false}>控制台</Link></li>
      </ul>
    </aside>


    <div className="docs-content">
      <h1>API 參考 <span className="docs-version">REST API v1</span></h1>
      <p className="docs-lead">鏈上合規與風險評估的 REST API。</p>

      <h2>基礎 URL</h2>
      <div className="docs-base-url">
        <code>https://fidesorigin.com/api/v1</code>
      </div>

      <h2>認證</h2>
      <p>需要鑑權的端點接受兩種 API Key 請求標頭：<code>Authorization</code> Bearer token 或 <code>X-API-Key</code>。</p>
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

      <h2>接口</h2>

      <div className="docs-endpoint">
        <div className="docs-endpoint-header">
          <span className="docs-method get">GET</span>
          <code className="docs-endpoint-path">/rules</code>
        </div>
        <p>列出所有活躍的合規規則。</p>
        {/* [AUDIT FIX R2-003] 补 GET /rules 查询参数节，与 EN/cn 对齐 */}
        <h4>查詢參數</h4>
        <ul>
          <li><code>status</code>（可選）— 依狀態過濾：<code>active</code>、<code>inactive</code>、<code>draft</code>。</li>
          <li><code>limit</code>（可選）— 每頁筆數，最大 100，預設 50。</li>
          <li><code>offset</code>（可選）— 分頁偏移量，預設 0。</li>
        </ul>
        <h4>響應</h4>
        <div className="docs-code-block">
          <div className="docs-code-header">
            <span>JSON</span>
            <button className="docs-code-copy" aria-label="複製代碼">複製</button>
          </div>
          <pre tabIndex={0}><code>&#123;
{"\n  "}"rules": [
{"\n    "}&#123;
{"\n      "}"id": "rule_1",
{"\n      "}"name": "Block Critical Risk Addresses",
{"\n      "}"description": "Automatically block transactions to addresses with critical risk score",
{"\n      "}"status": "active",
{"\n      "}"priority": 100,
{"\n      "}"conditions": [&#123; "field": "risk.score", "operator": "greater_than", "value": 90 &#125;],
{"\n      "}"actions": [&#123; "type": "block", "params": &#123; "reason": "Critical risk score exceeded" &#125; &#125;],
{"\n      "}"createdAt": "2026-08-01T10:00:00Z",
{"\n      "}"updatedAt": "2026-08-01T10:00:00Z"
{"\n    "}&#125;
{"\n  "}],
{"\n  "}"total": 3,
{"\n  "}"page": 1,
{"\n  "}"limit": 50
{"\n"}&#125;</code></pre>
        </div>
      </div>

      <div className="docs-endpoint">
        <div className="docs-endpoint-header">
          <span className="docs-method get">GET</span>
          <code className="docs-endpoint-path">/address/&#123;address&#125;/risk</code>
        </div>
        <p>取得指定以太坊地址的最新風險檔案。</p>
        <h4>查詢參數</h4>
        <ul>
          <li><code>chainId</code>（選填）— 鏈 ID，預設為 1（以太坊）。支援 <code>sepolia</code>（11155111）、<code>base</code>（8453）等。</li>
          <li><code>amount</code>（選填）— 預留欄位：為前向相容而接受，目前不參與評估。</li>
        </ul>
        <h4>響應</h4>
        <div className="docs-code-block">
          <div className="docs-code-header">
            <span>JSON</span>
            <button className="docs-code-copy" aria-label="複製代碼">複製</button>
          </div>
          <pre tabIndex={0}><code>&#123;
{"\n  "}"address": "0x742d35cc6634c0532925a3b844bc9e7595f8deee",
{"\n  "}"chain": "ethereum",
{"\n  "}"risk_score": 12,
{"\n  "}"risk_level": "low",
{"\n  "}"scores": [
{"\n    "}&#123; "score": 12, "level": "low", "confidence": 0.85, "category": "overall" &#125;
{"\n  "}],
{"\n  "}"risk_factors": [
{"\n    "}&#123; "name": "Behavioral Risk Pattern", "category": "Behavior", "severity": "low" &#125;
{"\n  "}],
{"\n  "}"addressType": "wallet",
{"\n  "}"timestamp": "2026-08-07T15:23:00Z",
{"\n  "}"relatedEntities": [],
{"\n  "}"transactionStats": &#123;
{"\n    "}"totalTransactions": 3421,
{"\n    "}"totalVolume": 892000
{"\n  "}&#125;
{"\n"}&#125;</code></pre>
        </div>
      </div>

      <div className="docs-endpoint">
        <div className="docs-endpoint-header">
          <span className="docs-method get">GET</span>
          <code className="docs-endpoint-path">/risk/check</code>
        </div>
        <p>地址風險檢查的代理端點，代理至 Python 後端風險引擎。</p>
        <h4>查詢參數</h4>
        <ul>
          <li><code>address</code>（必填）— 要檢查的以太坊地址。</li>
          <li><code>chainId</code>（選填）— 鏈 ID，預設為 1。</li>
        </ul>
        <h4>響應</h4>
        <div className="docs-code-block">
          <div className="docs-code-header">
            <span>JSON</span>
            <button className="docs-code-copy" aria-label="複製代碼">複製</button>
          </div>
          <pre tabIndex={0}><code>&#123;
{"\n  "}"address": "0x742d35cc6634c0532925a3b844bc9e7595f8deee",
{"\n  "}"chain": "ethereum",
{"\n  "}"overallScore": 12,
{"\n  "}"overallLevel": "low",
{"\n  "}"scores": [&#123; "score": 12, "level": "low", "confidence": 0.85 &#125;],
{"\n  "}"flags": [],
{"\n  "}"addressType": "wallet",
{"\n  "}"timestamp": "2026-08-07T15:23:00Z"
{"\n"}&#125;</code></pre>
        </div>
      </div>

      <div className="docs-endpoint">
        <div className="docs-endpoint-header">
          <span className="docs-method post">POST</span>
          <code className="docs-endpoint-path">/address/search</code>
        </div>
        <p>在單一請求中對多個地址進行批次風險檢查。</p>
        <h4>請求體</h4>
        <div className="docs-code-block">
          <div className="docs-code-header">
            <span>JSON</span>
            <button className="docs-code-copy" aria-label="複製代碼">複製</button>
          </div>
          <pre tabIndex={0}><code>&#123;
{"\n  "}"chainId": 1,
{"\n  "}"addresses": [
{"\n    "}"0x742d35Cc6634C0532925a3b844Bc9e7595f8dEee",
{"\n    "}"0xdAC17F958D2ee523a2206206994597C13D831ec7"
{"\n  "}],
{"\n  "}"amount": "1000000000000000000"
{"\n"}&#125;</code></pre>
        </div>
        <h4>響應</h4>
        <div className="docs-code-block">
          <div className="docs-code-header">
            <span>JSON</span>
            <button className="docs-code-copy" aria-label="複製代碼">複製</button>
          </div>
          <pre tabIndex={0}><code>&#123;
{"\n  "}"results": [
{"\n    "}&#123;
{"\n      "}"address": "0x742d35cc6634c0532925a3b844bc9e7595f8deee",
{"\n      "}"chain": "ethereum",
{"\n      "}"type": "wallet",
{"\n      "}"risk": &#123; "score": 12, "level": "low", "confidence": 0.85 &#125;,
{"\n      "}"flags": [],
{"\n      "}"assessedAt": "2026-08-07T15:23:00Z"
{"\n    "}&#125;
{"\n  "}],
{"\n  "}"summary": &#123;
{"\n    "}"total": 2,
{"\n    "}"highRisk": 0,
{"\n    "}"mediumRisk": 0,
{"\n    "}"lowRisk": 2
{"\n  "}&#125;
{"\n"}&#125;</code></pre>
        </div>
      </div>

      <div className="docs-endpoint">
        <div className="docs-endpoint-header">
          <span className="docs-method post">POST</span>
          <code className="docs-endpoint-path">/rules</code>
        </div>
        <p>建立新的合規規則。</p>
        <h4>請求體</h4>
        <div className="docs-code-block">
          <div className="docs-code-header">
            <span>JSON</span>
            <button className="docs-code-copy" aria-label="複製代碼">複製</button>
          </div>
          <pre tabIndex={0}><code>&#123;
{"\n  "}"name": "Flag High Risk Mixer",
{"\n  "}"description": "Flag transactions involving known mixer addresses",
{"\n  "}"conditions": [
{"\n    "}&#123; "field": "address.tags", "operator": "contains", "value": "mixer" &#125;
{"\n  "}],
{"\n  "}"actions": [
{"\n    "}&#123; "type": "flag", "params": &#123; "reason": "Mixer interaction detected" &#125; &#125;
{"\n  "}],
{"\n  "}"priority": 75
{"\n"}&#125;</code></pre>
        </div>
        <h4>響應</h4>
        <div className="docs-code-block">
          <div className="docs-code-header">
            <span>JSON</span>
            <button className="docs-code-copy" aria-label="複製代碼">複製</button>
          </div>
          <pre tabIndex={0}><code>&#123;
{"\n  "}"id": "rule_4",
{"\n  "}"name": "Flag High Risk Mixer",
{"\n  "}"description": "Flag transactions involving known mixer addresses",
{"\n  "}"status": "active",
{"\n  "}"priority": 75,
{"\n  "}"conditions": [...],
{"\n  "}"actions": [...],
{"\n  "}"createdAt": "2026-08-07T15:23:00Z",
{"\n  "}"updatedAt": "2026-08-07T15:23:00Z"
{"\n"}&#125;</code></pre>
        </div>
      </div>

      <div className="docs-endpoint">
        <div className="docs-endpoint-header">
          <span className="docs-method patch">PATCH</span>
          <code className="docs-endpoint-path">/rules/&#123;id&#125;</code>
        </div>
        <p>更新現有的合規規則。</p>
      </div>

      <div className="docs-endpoint">
        <div className="docs-endpoint-header">
          <span className="docs-method delete">DELETE</span>
          <code className="docs-endpoint-path">/rules/&#123;id&#125;</code>
        </div>
        <p>刪除合規規則。</p>
      </div>

      <div className="docs-endpoint">
        <div className="docs-endpoint-header">
          <span className="docs-method get">GET</span>
          <code className="docs-endpoint-path">/monitor/stats</code>
        </div>
        <p>取得儀表板統計資料——已評估地址總數、風險分佈與合規指標。</p>
        <h4>響應</h4>
        <div className="docs-code-block">
          <div className="docs-code-header">
            <span>JSON</span>
            <button className="docs-code-copy" aria-label="複製代碼">複製</button>
          </div>
          <pre tabIndex={0}><code>&#123;
{"\n  "}"totalAddresses": 20483,
{"\n  "}"highRiskCount": 142,
{"\n  "}"mediumRiskCount": 891,
{"\n  "}"lowRiskCount": 19450,
{"\n  "}"lastUpdated": "2026-08-07T15:23:00Z"
{"\n"}&#125;</code></pre>
        </div>
      </div>

      <div className="docs-endpoint">
        <div className="docs-endpoint-header">
          <span className="docs-method">STATUS</span>
          <code className="docs-endpoint-path">/monitor/stream</code>
        </div>
        <p>目前 Serverless 公網部署未開放 WebSocket 串流連線。請使用上述需鑑權的 REST 端點。只有在完成端到端驗證後，才會公布串流連線地址。</p>
      </div>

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
            <tr><td><code>429</code></td><td>Rate Limited</td><td>請求過於頻繁（每 IP 每分鐘 60 次）</td></tr>
            <tr><td><code>500</code></td><td>Server Error</td><td>內部伺服器錯誤</td></tr>
            <tr><td><code>502</code></td><td>Bad Gateway</td><td>後端代理不可用</td></tr>
          </tbody>
        </table>
      </div>

      <h2>速率限制</h2>
      <p>API 請求限速為<strong>每個 IP 位址每分鐘 60 次請求</strong>。WebSocket 串流不計入此限制。</p>
    </div>
  </div>
    </>
  );
}
