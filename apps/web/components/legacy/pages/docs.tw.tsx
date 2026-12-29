import { StudioImage } from "@/components/art/Studio";
import Link from "next/link";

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
        <li><Link href="/tw/verification" prefetch={false}>公開驗證</Link></li>
      </ul>
    </aside>


    <div className="docs-content">
      <div className="docs-study"><StudioImage subject="manual" compact priority /></div>
      <h1>文件 <span className="docs-version">Sepolia 部署 v3.1.0</span></h1>
      <p className="docs-lead">整合明確的鏈上風險檢查，查閱目前 Sepolia 部署，並理解每項控制的執行邊界。</p>

      <div className="docs-cards">
        <Link href="/tw/docs/api" className="docs-card" prefetch={false}>
          <div className="docs-card-icon">
            <svg width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M13 10V3L4 14h7v7l9-11h-7z" /></svg>
          </div>
          <h2>API 參考</h2>
          <p>透過 REST 介面查詢單一或多個地址風險、讀取公開統計及管理規則。</p>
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
          <p>透過公開 API 篩查地址，查看風險分數與依據。</p>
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
      <p className="docs-note">請在伺服器端填入完整地址與唯讀金鑰。沒有金鑰時可試用<Link href="/tw/docs/api#public" prefetch={false}>公開介面</Link>。</p>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>cURL</span>
          <button className="docs-code-copy" aria-label="複製代碼">複製</button>
        </div>
        <pre tabIndex={0}><code>curl https://fidesorigin.com/api/v1/address/0x.../risk \
{"\n  "}-H "X-API-Key: YOUR_API_KEY"</code></pre>
      </div>

      <h3>2. 安裝 SDK</h3>
      <p className="docs-note">SDK 透過 GitHub Packages 分發。執行安裝指令前，請在 <Link href="/tw/docs/sdk#rest-sdk" prefetch={false}>SDK 安裝指南</Link>中設定註冊表與存取權杖。</p>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>Shell</span>
          <button className="docs-code-copy" aria-label="複製代碼">複製</button>
        </div>
        <pre tabIndex={0}><code>npm install @fintechguy71/fidesorigin-sdk@0.6.1 --save-exact</code></pre>
      </div>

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
          <p>獲授權人員可透過 REST API 設定已註冊的風險策略。鏈上轉帳策略需另行設定。</p>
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
      <div style={{ "background": "var(--bg-card)", "border": "1px solid var(--border)", "borderRadius": "0", "padding": "8px" }}>
        <div className="docs-arch-item">
          <div className="docs-arch-icon"><svg width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M13.828 10.172a4 4 0 00-5.656 0l-4 4a4 4 0 105.656 5.656l1.102-1.101m-.758-4.899a4 4 0 005.656 0l4-4a4 4 0 00-5.656-5.656l-1.1 1.1" /></svg></div>
          <div>
            <h3>RiskRegistry</h3>
            <p>Sepolia 子圖以 <code>onchain_profiles_total</code> 統計已索引的鏈上風險檔案。鏈下指標 <code>risk_addresses_total</code> 計算最近一期 Sepolia 篩查資料中不重複的地址，含待複核的地址，不計入歷史名單和查無相符資料的查詢。 <Link href="/tw/verification" prefetch={false}>公開驗證</Link></p>
          </div>
        </div>
        <div className="docs-arch-item">
          <div className="docs-arch-icon"><svg width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" /><path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" /></svg></div>
          <div>
            <h3>ComplianceEngine</h3>
            <p>位於 <code>0xdF36...4F0E</code> 的 Diamond（EIP-2535），提供策略評估、轉帳鉤子、保留管理與隔離編排。</p>
          </div>
        </div>
        <div className="docs-arch-item">
          <div className="docs-arch-icon"><svg width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z" /></svg></div>
          <div>
            <h3>PreTransactionGuard</h3>
            <p>提供門檻可設定的唯讀風險評估。GuardedComplianceEngine 可將評估結果與後備引擎結合。請在實際整合中測量 gas、授權和失敗行為。</p>
          </div>
        </div>
        <div className="docs-arch-item">
          <div className="docs-arch-icon"><svg width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M12 8c-1.657 0-3 .895-3 2s1.343 2 3 2 3 .895 3 2-1.343 2-3 2m0-8c1.11 0 2.08.402 2.599 1M12 8V7m0 1v8m0 0v1m0-1c-1.11 0-2.08-.402-2.599-1M21 12a9 9 0 11-18 0 9 9 0 0118 0z" /></svg></div>
          <div>
            <h3>CompliantStableCoin</h3>
            <p>內置合規鉤子的 ERC20 示例。繼承用於您自己的代幣。Sepolia 上的 fUSD 位於 <code>0x2245...95E9</code>。</p>
          </div>
        </div>
        <div className="docs-arch-item">
          <div className="docs-arch-icon"><svg width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z" /></svg></div>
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
