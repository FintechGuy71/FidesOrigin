/* Auto-generated from public/tw/docs/sdk.html — do not edit by hand. */
import Link from "next/link";
import { WEBSITE_REACT_EXAMPLE } from "./docs-sdk-react-example";

export default function ContentDocsSdkTW() {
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
        <li><Link href="/tw/docs/api" prefetch={false}>API 參考</Link></li>
        <li><Link href="/tw/docs/sdk" className="active" prefetch={false}>SDK</Link></li>
      </ul>
      <div className="docs-sidebar-title">資源</div>
      <ul className="docs-nav-tree">
        <li><Link href="/tw/blog" prefetch={false}>部落格</Link></li>
        <li><a href="https://github.com/FintechGuy71/FidesOrigin" target="_blank" rel="noopener">GitHub</a></li>
        <li><Link href="/admin/dashboard" prefetch={false}>控制台</Link></li>
      </ul>
    </aside>


    <div className="docs-content">
      <h1>SDK <span className="docs-version">REST SDK v0.3.5</span></h1>
      <p className="docs-lead">用於 REST API 整合、唯讀鏈上查詢和明確設定合約控制的 JavaScript SDK。</p>

      <h2>Packages</h2>
      {/* ⚠ 原為 style={{ gridTemplateColumns: "1fr 1fr" }}：未分層內聯樣式恆勝任何
          @layer 內宣告，把 legacy.css 的 @media (max-width:600px)
          {.docs-cards{grid-template-columns:1fr}} 直接擊穿 —— 行動裝置仍是兩欄，
          卡片被壓到約 160px 寬。.docs-cards 的基線本就是 repeat(2,1fr)，
          這裡無需重複宣告。 */}
      <div className="docs-cards">
        <a href="#rest-sdk" className="docs-card">
          <div className="docs-card-icon">
            <svg width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M13 10V3L4 14h7v7l9-11h-7z" /></svg>
          </div>
          <h3>REST SDK</h3>
          <p>API 客戶端、風險檢查、規則管理、WebSocket 串流。</p>
        </a>
        <a href="#on-chain-sdk" className="docs-card">
          <div className="docs-card-icon">
            <svg width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M20 7l-8-4-8 4m16 0l-8 4m8-4v10l-8 4m0-10L4 7m8 4v10M4 7v10l8 4" /></svg>
          </div>
          <h3>On-Chain SDK</h3>
          <p>直接合約查詢、明確 Guard 整合，以及相容的事件監聽。</p>
        </a>
      </div>

      <h2 id="rest-sdk">安裝</h2>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>npm</span>
          <button className="docs-code-copy" aria-label="複製代碼">複製</button>
        </div>
        <pre tabIndex={0}><code>npm install @fintechguy71/fidesorigin-sdk</code></pre>
      </div>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>yarn</span>
          <button className="docs-code-copy" aria-label="複製代碼">複製</button>
        </div>
        <pre tabIndex={0}><code>yarn add @fintechguy71/fidesorigin-sdk</code></pre>
      </div>
      <p className="docs-note"><strong>套件來源：</strong>SDK 發佈於 <strong>GitHub Packages</strong>。安裝前在 <code>.npmrc</code> 中加入 <code>@fintechguy71:registry=https://npm.pkg.github.com</code> 並以 GitHub token 鑑權，之後上方指令即可安裝。公共 npmjs.org 鏡像是下一步目標。</p>

      <h2>快速開始</h2>

      <h3>初始化客戶端</h3>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>TypeScript</span>
          <button className="docs-code-copy" aria-label="複製代碼">複製</button>
        </div>
        <pre tabIndex={0}><code>import &#123; FidesOriginClient &#125; from '@fintechguy71/fidesorigin-sdk';
{"\n"}
{"\n"}const fides = new FidesOriginClient(&#123;
{"\n  "}baseUrl: 'https://fidesorigin.com',
{"\n  "}apiKey: 'YOUR_API_KEY',
{"\n  "}timeout: 30000
{"\n"}&#125;);</code></pre>
      </div>
      <p className="docs-note"><strong>注意：</strong>在瀏覽器環境中只允許使用公開 API Key（前綴 <code>pk_</code>）。出於安全考慮，密鑰（secret key）會被嚴格禁止。</p>

      <h3>檢查地址風險</h3>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>TypeScript</span>
          <button className="docs-code-copy" aria-label="複製代碼">複製</button>
        </div>
        <pre tabIndex={0}><code>const result = await fides.checkRisk(&#123;
{"\n  "}address: '0x742d35Cc6634C0532925a3b844Bc9e7595f8dEee',
{"\n  "}chainId: 1  // 或 'ethereum'、'sepolia'、11155111
{"\n"}&#125;);
{"\n"}
{"\n"}console.log(result.risk_level);   // 'low' | 'medium' | 'high' | 'critical'
{"\n"}console.log(result.risk_score);   // 0-100
{"\n"}console.log(result.risk_factors); // 風險標記陣列</code></pre>
      </div>

      <h3>批量風險檢查</h3>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>TypeScript</span>
          <button className="docs-code-copy" aria-label="複製代碼">複製</button>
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

      <h3>WebSocket 串流</h3>
      <p className="docs-note"><strong>僅限自託管：</strong>公網 REST 閘道不提供 WebSocket 串流連線。必須配置單獨驗證過的後端地址；預設公網 <code>baseUrl</code> 不會建立串流連線。</p>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>TypeScript</span>
          <button className="docs-code-copy" aria-label="複製代碼">複製</button>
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
{"\n  "}console.log('風險已更新:', msg.data.address, msg.data.risk);
{"\n"}&#125;);
{"\n"}
{"\n"}ws.on('alert.new', (msg) =&gt; &#123;
{"\n  "}console.log('新告警:', msg.data);
{"\n"}&#125;);</code></pre>
      </div>

      <h2>核心 API</h2>
      <div className="docs-table-wrap" tabIndex={0}>
        <table className="docs-table">
          <thead>
            <tr><th>方法</th><th>返回</th><th>描述</th></tr>
          </thead>
          <tbody>
            <tr><td><code>checkRisk(input)</code></td><td>Promise&lt;RiskCheckResult&gt;</td><td>單地址風險評估</td></tr>
            <tr><td><code>batchCheckRisk(input)</code></td><td>Promise&lt;BatchRiskCheckResult&gt;</td><td>批量地址篩查</td></tr>
            <tr><td><code>getAddressRisk(address)</code></td><td>Promise&lt;AddressRisk&gt;</td><td>取得地址的最新風險快照</td></tr>
            <tr><td><code>getDashboardStats()</code></td><td>Promise&lt;DashboardStats&gt;</td><td>全域合規統計數據</td></tr>
            <tr><td><code>listRules(options?)</code></td><td>Promise&lt;RuleListResponse&gt;</td><td>分頁列出合規規則</td></tr>
            <tr><td><code>createRule(req)</code></td><td>Promise&lt;Rule&gt;</td><td>建立新的合規規則</td></tr>
            <tr><td><code>updateRule(id, req)</code></td><td>Promise&lt;Rule&gt;</td><td>更新既有規則</td></tr>
            <tr><td><code>deleteRule(id)</code></td><td>Promise&lt;void&gt;</td><td>刪除合規規則</td></tr>
            <tr><td><code>createWebSocket(config?)</code></td><td>FidesOriginWebSocket</td><td>建立即時 WebSocket 連線</td></tr>
          </tbody>
        </table>
      </div>


      <h2 id="on-chain-sdk">On-Chain SDK <span className="docs-version">v0.1.0</span></h2>
      <p>如需直接與合約互動，請使用 On-Chain SDK，並沿用上述 GitHub Packages 註冊表設定。唯讀 <code>eth_call</code> 查詢本身不要求支付交易手續費。若在狀態變更交易中呼叫 view 函式，仍會在該交易內消耗 gas。</p>

      <h3>安裝</h3>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>npm</span>
          <button className="docs-code-copy" aria-label="複製代碼">複製</button>
        </div>
        <pre tabIndex={0}><code>npm install @fintechguy71/on-chain-sdk</code></pre>
      </div>

      <h3>初始化 On-Chain SDK</h3>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>TypeScript</span>
          <button className="docs-code-copy" aria-label="複製代碼">複製</button>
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

      <h3 id="guard">轉帳驗證與 Guard 邊界</h3>
      <p><code>validateTransfer</code> 查詢設定為 <code>complianceEngine</code> 的合約，不會自動部署或啟用 <strong>PreTransactionGuard</strong>。只有所選目標經由 <strong>GuardedComplianceEngine</strong> 或其他相容整合路由時，Guard 才會參與。</p>
      <p className="docs-note">唯讀決策不會執行轉帳，也不能證明後續交易會成功。目標合約即使在 view 函式中也可能驗證呼叫者權限。請核對呼叫者上下文、後備行為和執行路徑，並在實際整合中測量 gas。</p>

      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>TypeScript — 唯讀評估</span>
          <button className="docs-code-copy" aria-label="複製代碼">複製</button>
        </div>
        <pre tabIndex={0}><code>import &#123; Decision &#125; from '@fintechguy71/on-chain-sdk';
{"\n"}
{"\n"}// 請替換範例帳戶，並確認目標合約的呼叫者授權。
{"\n"}const sender = '0x0000000000000000000000000000000000000001';
{"\n"}const recipient = '0x0000000000000000000000000000000000000002';
{"\n"}const asset = '0x34c76eE51f3A063365279f510dA9503dF809D374';
{"\n"}const amount = 1_000_000n; // 基礎單位；請使用資產的小數精度。
{"\n"}
{"\n"}const validation = await sdk.validateTransfer(sender, recipient, amount, asset);
{"\n"}
{"\n"}if (validation.decision === Decision.BLOCK) &#123;
{"\n  "}console.warn('BLOCK 決策:', validation.reason);
{"\n"}&#125; else if (validation.decision === Decision.FLAG) &#123;
{"\n  "}console.warn('FLAG 決策:', validation.reason);
{"\n"}&#125;
{"\n"}
{"\n"}// 僅 ALLOW 或 FLAG 時為 true；這不是交易模擬。
{"\n"}const allowedOrFlagged = await sdk.wouldTransferSucceed(sender, recipient, amount, asset);
{"\n"}console.log('ALLOW 或 FLAG 評估:', allowedOrFlagged);</code></pre>
      </div>

      <h3>風險檔案查詢（唯讀）</h3>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>TypeScript</span>
          <button className="docs-code-copy" aria-label="複製代碼">複製</button>
        </div>
        <pre tabIndex={0}><code>const profile = await sdk.getRiskProfile(sender);
{"\n"}console.log(profile.riskScore, profile.tier, profile.isSanctioned);
{"\n"}
{"\n"}const sanctioned = await sdk.isSanctioned(sender);
{"\n"}const tier = await sdk.getRiskTier(sender);
{"\n"}const tags = await sdk.getTags(sender);</code></pre>
      </div>

      <h3>事件監聽</h3>
      <p className="docs-note">唯讀查詢不會發出事件。依賴這些監聽器前，請確認目標部署會在整合的狀態變更路徑中發出相容的事件簽名。</p>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>TypeScript</span>
          <button className="docs-code-copy" aria-label="複製代碼">複製</button>
        </div>
        <pre tabIndex={0}><code>// 監聽轉帳驗證事件
{"\n"}const unsubscribe = sdk.onTransferValidated((asset, from, to, amount, decision, reason) =&gt; &#123;
{"\n  "}console.log(`Transfer $&#123;decision === Decision.ALLOW ? 'allowed' : 'blocked'&#125;: $&#123;reason&#125;`);
{"\n"}&#125;);
{"\n"}
{"\n"}// 監聽制裁新增事件
{"\n"}const unsubSanction = sdk.onSanctionAdded((account, reason) =&gt; &#123;
{"\n  "}console.log('新增制裁:', account, reason);
{"\n"}&#125;);
{"\n"}
{"\n"}// 清理
{"\n"}unsubscribe();
{"\n"}unsubSanction();
{"\n"}sdk.removeAllListeners();</code></pre>
      </div>

      <h2>Solidity 整合</h2>
      <p>使用以下與原始碼一致的繼承範例，無需假設存在可公開安裝的合約套件。</p>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>Solidity ^0.8.20</span>
          <button className="docs-code-copy" aria-label="複製代碼">複製</button>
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
      <p className="docs-note"><strong>原始碼準備：</strong>將 <code>apps/contracts/contracts/examples/CompliantStableCoin.sol</code> 及其相依項目複製到 Hardhat 專案。工作區合約套件為私有套件，不是公開 npm 相依項目。請傳入實作 <code>IAssetCompliance</code> 的非零 <code>engine</code> 地址；發行方策略應透過授權的合約介面單獨設定。</p>

      <h2>類型</h2>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>TypeScript</span>
          <button className="docs-code-copy" aria-label="複製代碼">複製</button>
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
          <button className="docs-code-copy" aria-label="複製代碼">複製</button>
        </div>
        <pre tabIndex={0}><code>{WEBSITE_REACT_EXAMPLE}</code></pre>
      </div>
    </div>
  </div>
    </>
  );
}
