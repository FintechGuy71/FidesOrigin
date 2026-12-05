/* Auto-generated from public/tw/docs/index.html — do not edit by hand. */
import Link from "next/link";
import { siteMetrics } from "@/i18n/metrics.generated";

export default function ContentDocsTW() {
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
        <li><Link href="/tw/docs" className="active" prefetch={false}>概覽</Link></li>
        <li><Link href="/tw/docs/api" prefetch={false}>API 參考</Link></li>
        <li><Link href="/tw/docs/sdk" prefetch={false}>SDK</Link></li>
        <li><Link href="/tw/demo" prefetch={false}>Demo</Link></li>
      </ul>
      <div className="docs-sidebar-title">資源</div>
      <ul className="docs-nav-tree">
        <li><Link href="/tw/blog" prefetch={false}>部落格</Link></li>
        <li><a href="https://github.com/FintechGuy71/FidesOrigin" target="_blank" rel="noopener">GitHub</a></li>
        <li><Link href="/admin/dashboard" prefetch={false}>控制台</Link></li>
      </ul>
    </aside>


    <div className="docs-content">
      <h1>文件 <span className="docs-version">協議 v3.1.0</span></h1>
      <p className="docs-lead">整合明確的鏈上風險檢查，查閱目前 Sepolia 部署，並理解每項控制的執行邊界。</p>

      <div className="docs-cards">
        <Link href="/tw/docs/api" className="docs-card" prefetch={false}>
          <div className="docs-card-icon">
            <svg width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M13 10V3L4 14h7v7l9-11h-7z" /></svg>
          </div>
          <h2>API 參考</h2>
          <p>地址風險檢查、規則管理和風險評估的 REST API 端點。</p>
        </Link>
        <Link href="/tw/docs/sdk" className="docs-card" prefetch={false}>
          <div className="docs-card-icon">
            <svg width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M20 7l-8-4-8 4m16 0l-8 4m8-4v10l-8 4m0-10L4 7m8 4v10M4 7v10l8 4" /></svg>
          </div>
          <h2>SDK</h2>
          <p>用於錢包集成、地址篩選和事件訂閱的 JavaScript SDK。</p>
        </Link>
        <Link href="/tw/demo" className="docs-card" prefetch={false}>
          <div className="docs-card-icon">
            <svg width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M14.752 11.168l-3.197-2.132A1 1 0 0010 9.87v4.263a1 1 0 001.555.832l3.197-2.132a1 1 0 000-1.664z" /><path strokeLinecap="round" strokeLinejoin="round" d="M21 12a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
          </div>
          <h2>Demo</h2>
          <p>Sepolia 測試網上的互動式演示。篩查地址、檢視風險分數，並體驗 Guard 的實際效果。</p>
        </Link>
        <a href="https://github.com/FintechGuy71/FidesOrigin" className="docs-card" target="_blank" rel="noopener">
          <div className="docs-card-icon">
            <svg width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M10 20l4-16m4 4l4 4-4 4M6 16l-4-4 4-4" /></svg>
          </div>
          <h2>GitHub</h2>
          <p>源代碼、問題和貢獻。</p>
        </a>
      </div>

      <h2>快速開始</h2>

      <h3>1. 檢查地址</h3>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>cURL</span>
          <button className="docs-code-copy" aria-label="複製代碼">複製</button>
        </div>
        <pre tabIndex={0}><code>curl https://fidesorigin.com/api/v1/address/0x.../risk \
{"\n  "}-H "X-API-Key: YOUR_API_KEY"</code></pre>
      </div>

      <h3>2. 安裝 SDK</h3>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>Shell</span>
          <button className="docs-code-copy" aria-label="複製代碼">複製</button>
        </div>
        <pre tabIndex={0}><code>npm install @fintechguy71/fidesorigin-sdk</code></pre>
      </div>
      <p className="docs-note">SDK 透過 GitHub Packages 分發。執行安裝指令前，請在 <Link href="/tw/docs/sdk#rest-sdk" prefetch={false}>SDK 安裝指南</Link>中設定註冊表與存取權杖。</p>

      <h3>3. Solidity 整合</h3>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>Solidity ^0.8.20</span>
          <button className="docs-code-copy" aria-label="複製代碼">複製</button>
        </div>
        <pre tabIndex={0}><code>import "./CompliantStableCoin.sol";
{"\n"}
{"\n"}contract MyToken is CompliantStableCoin &#123;
{"\n    "}constructor(address engine) CompliantStableCoin("MyToken", "MTK", engine) &#123;&#125;
{"\n"}&#125;</code></pre>
      </div>
      <p className="docs-note"><strong>原始碼準備：</strong>將 <code>apps/contracts/contracts/examples/CompliantStableCoin.sol</code> 及其相依項目複製到 Hardhat 專案。工作區合約套件為私有套件，不是公開 npm 相依項目。請傳入實作 <code>IAssetCompliance</code> 的非零 <code>engine</code> 地址。</p>

      <h2>核心概念</h2>
      <div className="docs-concept-grid">
        <div className="docs-concept">
          <h3>鏈上風險執行</h3>
          <p>風險檢查在整合的合約呼叫中執行，而非僅停留在外部介面。結果具有確定性，並可獨立驗證。</p>
        </div>
        <div className="docs-concept">
          <h3>交易前 Guard</h3>
          <p>Guard 透過唯讀呼叫評估地址與交易意圖。阻止與警告門檻可設定；整合方決定如何執行返回的評估結果。gas 與授權取決於呼叫上下文。</p>
        </div>
        <div className="docs-concept">
          <h3>風險等級</h3>
          <p>五個級別：UNKNOWN、LOW、MEDIUM、HIGH、CRITICAL。整合方將等級與評分映射到設定的操作；Guard 應用阻止與警告門檻。</p>
        </div>
        <div className="docs-concept">
          <h3>策略引擎</h3>
          <p>每個資產可配置規則：最大交易金額、日限額、制裁地址攔截、KYC 要求、冷卻期。</p>
        </div>
        <div className="docs-concept">
          <h3>隔離金庫</h3>
          <p>整合路徑中的轉帳可依所設定的控制流程進入託管，等待審核。</p>
        </div>
        <div className="docs-concept">
          <h3>合規規則</h3>
          <p>透過 REST API 建立、更新與管理可程式化合規規則。基於優先級的評估，支援條件—動作邏輯。</p>
        </div>
      </div>

      <h2>Sepolia 測試網合約</h2>
      <p>在 Sepolia 測試網（chainId: 11155111）上與協議互動。</p>
      <p className="docs-note"><strong>註冊表 v3.1.0：</strong>Sepolia 為測試網。整合前請核對目前註冊表與合約介面；歷史地址不可互換使用。</p>
      <div className="docs-table-wrap" tabIndex={0}>
        <table className="docs-table docs-contract-table">
          <thead>
            <tr>
              <th>合約</th>
              <th>地址</th>
              <th>類型</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td data-label="合約">RiskRegistry (Proxy)</td>
              <td data-label="地址"><code className="copyable" data-copy="0x953f985f38f94d6159c0600d1f15D543895cE896" title="Click to copy">0x953f985f38f94d6159c0600d1f15D543895cE896</code></td>
              <td data-label="類型">UUPS Proxy</td>
            </tr>
            <tr>
              <td data-label="合約">PolicyEngine (Proxy)</td>
              <td data-label="地址"><code className="copyable" data-copy="0xCA12BB2daD2a6D429277823366D8C88a490EDDeA" title="Click to copy">0xCA12BB2daD2a6D429277823366D8C88a490EDDeA</code></td>
              <td data-label="類型">UUPS Proxy</td>
            </tr>
            <tr>
              <td data-label="合約">ComplianceEngine (Diamond)</td>
              <td data-label="地址"><code className="copyable" data-copy="0xdF36A8b16F064308eeDE21A740FAc4e87b724F0E" title="Click to copy">0xdF36A8b16F064308eeDE21A740FAc4e87b724F0E</code></td>
              <td data-label="類型">Diamond (EIP-2535)</td>
            </tr>
            <tr>
              <td data-label="合約">QuarantineVault</td>
              <td data-label="地址"><code className="copyable" data-copy="0xa5Db586Fd93F49582405803eaB99C147267EfCbE" title="Click to copy">0xa5Db586Fd93F49582405803eaB99C147267EfCbE</code></td>
              <td data-label="類型">Direct Deploy</td>
            </tr>
            <tr>
              <td data-label="合約">FidesCompliance (Proxy)</td>
              <td data-label="地址"><code className="copyable" data-copy="0x2625eA99A0E7D419b8051C4f2B3cC0b5d78d79D5" title="Click to copy">0x2625eA99A0E7D419b8051C4f2B3cC0b5d78d79D5</code></td>
              <td data-label="類型">UUPS Proxy</td>
            </tr>
            <tr>
              <td data-label="合約">CompliantStableCoin (fUSD)</td>
              <td data-label="地址"><code className="copyable" data-copy="0x2245A8FCf6aca017327eA8950Ba510e9596595E9" title="Click to copy">0x2245A8FCf6aca017327eA8950Ba510e9596595E9</code></td>
              <td data-label="類型">Direct Deploy</td>
            </tr>
          </tbody>
        </table>
      </div>

      <h2>架構概覽</h2>
      <div style={{ "background": "var(--bg-card)", "border": "1px solid var(--border)", "borderRadius": "var(--radius-md)", "padding": "8px" }}>
        <div className="docs-arch-item">
          <div className="docs-arch-icon">&#128279;</div>
          <div>
            <h3>RiskRegistry</h3>
            <p>鏈上存儲 {siteMetrics.riskAddresses} 風險檔案、制裁名單和實體標籤。UUPS 可升級代理位於 <code>0x953f...E896</code>。</p>
          </div>
        </div>
        <div className="docs-arch-item">
          <div className="docs-arch-icon">&#9881;&#65039;</div>
          <div>
            <h3>ComplianceEngine</h3>
            <p>位於 <code>0xdF36...4F0E</code> 的 Diamond（EIP-2535），提供策略評估、轉帳鉤子、保留管理與隔離編排。</p>
          </div>
        </div>
        <div className="docs-arch-item">
          <div className="docs-arch-icon">&#128737;&#65039;</div>
          <div>
            <h3>PreTransactionGuard</h3>
            <p>提供門檻可設定的唯讀風險評估。GuardedComplianceEngine 可將評估結果與後備引擎結合。請在實際整合中測量 gas、授權和失敗行為。</p>
          </div>
        </div>
        <div className="docs-arch-item">
          <div className="docs-arch-icon">&#129689;</div>
          <div>
            <h3>CompliantStableCoin</h3>
            <p>內置合規鉤子的 ERC20 示例。繼承用於您自己的代幣。Sepolia 上的 fUSD 位於 <code>0x2245...95E9</code>。</p>
          </div>
        </div>
        <div className="docs-arch-item">
          <div className="docs-arch-icon">&#128202;</div>
          <div>
            <h3>Subgraph</h3>
            <p>索引鏈上事件，用於實時查詢和分析。</p>
          </div>
        </div>
      </div>
    </div>
  </div>
    </>
  );
}
