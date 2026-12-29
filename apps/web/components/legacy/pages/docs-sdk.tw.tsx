import deployments from "../../../../../packages/config/deployments.json";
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
        <li><Link href="/tw/verification" prefetch={false}>公開驗證</Link></li>
      </ul>
    </aside>


    <div className="docs-content">
<h1>SDK <span className="docs-version">REST SDK v0.6.1 · 介面指南</span></h1>
<p className="docs-note">接入前請核實套件的版本和來源。<code>issuerScreening</code> 命中經驗證的發行方限制時，風險評分至少為 75，需複核。舊版布林查詢不能用來放行交易。在以太坊主網查詢 USDC、USDT 或不指定資產時，發行方證據缺失需複核。使用批次統計前，請按索引逐項檢查評估狀態。</p>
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
      <p className="docs-note"><a href="https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-npm-registry" target="_blank" rel="noreferrer">GitHub Packages</a> · 先將具備 read:packages 權限且能讀取所需套件的 GitHub 個人存取權杖（classic）設為環境變數 GH_PACKAGES_TOKEN。將以下設定加入使用者目錄的 .npmrc 檔案，再以 npm 安裝。請勿將權杖提交至儲存庫。</p>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>~/.npmrc</span>
          <button className="docs-code-copy" aria-label="複製代碼">複製</button>
        </div>
        <pre tabIndex={0}><code>@fintechguy71:registry=https://npm.pkg.github.com
{"\n"}//npm.pkg.github.com/:_authToken=$&#123;GH_PACKAGES_TOKEN&#125;</code></pre>
      </div>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>npm</span>
          <button className="docs-code-copy" aria-label="複製代碼">複製</button>
        </div>
        <pre tabIndex={0}><code>npm install @fintechguy71/fidesorigin-sdk@0.6.1 --save-exact</code></pre>
      </div>

      <h2>快速開始</h2>

      <h3>伺服器端初始化</h3>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>TypeScript</span>
          <button className="docs-code-copy" aria-label="複製代碼">複製</button>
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
      <p className="docs-note">篩查請求使用 FidesOrigin 唯讀金鑰。GitHub 權杖僅用於安裝。SDK 禁止在瀏覽器中傳入任何 API 金鑰。 <Link href="/tw/docs/api" prefetch={false}>REST API</Link></p>

      <h3>檢查地址風險</h3>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>TypeScript</span>
          <button className="docs-code-copy" aria-label="複製代碼">複製</button>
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

      <h3>WebSocket 串流</h3>
      <p className="docs-note"><strong>僅限自託管：</strong>公網 REST 閘道不提供 WebSocket 串流連線。必須配置單獨驗證過的後端地址；預設公網 <code>baseUrl</code> 不會建立串流連線。</p>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>TypeScript</span>
          <button className="docs-code-copy" aria-label="複製代碼">複製</button>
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

            <tr><td><code>listRules(options?)</code></td><td>Promise&lt;RuleListResponse&gt;</td><td>分頁列出合規規則</td></tr>
            <tr><td><code>createRule(req)</code></td><td>Promise&lt;Rule&gt;</td><td>建立新的合規規則</td></tr>
            <tr><td><code>updateRule(id, req)</code></td><td>Promise&lt;Rule&gt;</td><td>更新既有規則</td></tr>
            <tr><td><code>deleteRule(id)</code></td><td>Promise&lt;void&gt;</td><td>刪除合規規則</td></tr>
            <tr><td><code>createWebSocket(config?)</code></td><td>FidesOriginWebSocket</td><td>建立即時 WebSocket 連線</td></tr>
          </tbody>
        </table>
      </div>


<h2 id="on-chain-sdk">On-Chain SDK <span className="docs-version">v0.3.3 · 介面指南</span></h2>
      <p><code>precheckIssuerTransfer</code> 透過 Sepolia 登錄合約核驗發行方證據。唯讀結果不能授權轉帳。</p>
      <p>如需直接與合約互動，請使用 On-Chain SDK，並沿用上述 GitHub Packages 註冊表設定。唯讀 <code>eth_call</code> 查詢本身不要求支付交易手續費。若在狀態變更交易中呼叫 view 函式，仍會在該交易內消耗 gas。</p>

      <h3>安裝</h3>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>npm</span>
          <button className="docs-code-copy" aria-label="複製代碼">複製</button>
        </div>
        <pre tabIndex={0}><code>npm install @fintechguy71/on-chain-sdk@0.3.3 ethers@6 --save-exact</code></pre>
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
{"\n  "}merkleRiskRegistry: '{deployments.networks.sepolia.current.MerkleRiskRegistry}',
{"\n  "}policyEngine: '0xCA12BB2daD2a6D429277823366D8C88a490EDDeA'
{"\n"}&#125;;
{"\n"}
{"\n"}const sdk = new FidesOriginSDK(addresses, provider);</code></pre>
      </div>

      <h3 id="guard">轉帳驗證與 Guard 邊界</h3>
      <p><code>validateTransfer</code> 查詢設定為 <code>complianceEngine</code> 的合約，不會自動部署或啟用 <strong>PreTransactionGuard</strong>。只有所選目標經由 <strong>GuardedComplianceEngine</strong> 或其他相容整合路由時，Guard 才會參與。</p>
      <p className="docs-note">僅有 RPC 提供者時，請使用 <code>precheckTransfer</code>。SDK 讀取檔案與限額，不執行 PolicyEngine 規則鉤子。任一方缺少檔案時，預檢預設回傳 BLOCK。預檢不會執行轉帳。在 Sepolia 上，<code>validateTransfer</code> 和 <code>wouldTransferSucceed</code> 僅限發送方或持有 <code>OPERATOR_ROLE</code> 的帳戶呼叫。</p>

      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>TypeScript — 唯讀評估</span>
          <button className="docs-code-copy" aria-label="複製代碼">複製</button>
        </div>
        <pre tabIndex={0}><code>import &#123; Decision &#125; from '@fintechguy71/on-chain-sdk';
{"\n"}
{"\n"}// 請將範例帳戶替換為待預檢的地址。
{"\n"}const sender = '0x0000000000000000000000000000000000000001';
{"\n"}const recipient = '0x0000000000000000000000000000000000000002';
{"\n"}const asset = '{deployments.networks.sepolia.current.CompliantStableCoin}';
{"\n"}const amount = 1_000_000n; // 1 fUSD (Sepolia, 6 decimals)
{"\n"}
{"\n"}const precheck = await sdk.precheckTransfer(sender, recipient, amount, asset);
{"\n"}console.log(Decision[precheck.decision], precheck.reason);
{"\n"}console.log(precheck.unknownProfile, precheck.policyHooksEvaluated);
{"\n"}
{"\n"}// 僅 ALLOW 或 FLAG 時為 true；這不是交易模擬。
{"\n"}const allowedOrFlagged = precheck.decision === Decision.ALLOW || precheck.decision === Decision.FLAG;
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
{"\n"}const check = await sdk.getSanctionStatus(sender);
{"\n"}console.log(check.status, check.quality, check.scope, check.blockHash);
{"\n"}if (check.status === 'unknown') throw new Error(check.reasonCode);
{"\n"}const tier = await sdk.getRiskTier(sender);
{"\n"}const tags = await sdk.getTags(sender);</code></pre>
      </div>
      <p className="docs-note">證明無效或缺失時，名單狀態仍可能未知。單獨的 100 分不能證明被列入制裁名單。請核對適用範圍和區塊。本結果不授予轉帳權限。</p>

      <h3>事件監聽</h3>
      <p className="docs-note">Sepolia 引擎在轉帳後鉤子中發出 <code>TransferRecorded</code> 事件。<code>success</code> 僅表示底層轉帳是否成功，不代表合規結論。SDK 從檔案更新中擷取制裁通知。結束監聽時呼叫 <code>stopListening()</code>。</p>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>TypeScript</span>
          <button className="docs-code-copy" aria-label="複製代碼">複製</button>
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
      <p className="docs-note">將範例網域替換為自己的後端地址。後端驗證訪客身分與地址格式後，僅轉送含 chain 參數的 GET /api/v1/address/&#123;address&#125;/risk 請求，並在伺服器端加入唯讀金鑰。</p>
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
