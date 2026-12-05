/* Auto-generated from public/tw/blog/why-on-chain-compliance.html — do not edit by hand. */
import Link from "next/link";
import BlogNav from "../BlogNav";

const PAGE_CSS = `
.blog-hero {
      position: relative;
      padding: 160px 0 40px;
      overflow: hidden;
    }
    .blog-hero .glow {
      position: absolute;
      border-radius: 50%;
      filter: blur(100px);
      opacity: 0.08;
      pointer-events: none;
    }
    .blog-hero .glow-1 {
      width: 400px; height: 400px;
      background: var(--accent);
      top: -100px; right: -100px;
    }
    .blog-hero-content {
      position: relative;
      z-index: var(--z-content);
    }
    .blog-hero .display {
      font-size: clamp(2rem, 4.5vw, 3.2rem);
      font-weight: 700;
      line-height: 1.1;
      letter-spacing: -0.03em;
    }
    .blog-hero .display span {
      background: linear-gradient(135deg, var(--gold-bright) 0%, var(--fio-gold-2) 55%, var(--gold) 100%);
      -webkit-background-clip: text;
      -webkit-text-fill-color: transparent;
      background-clip: text;
    }
    .hr-fade {
      height: 1px;
      background: linear-gradient(90deg, transparent, var(--fio-border-light), transparent);
      margin: 0 auto;
      max-width: 800px;
    }
    .article {
      font-size: 1rem;
      line-height: 1.75;
      color: var(--text-secondary);
    }
    .article p { margin-bottom: 1.5rem; }
    .article h2 {
      color: var(--text);
      font-size: 1.5rem;
      font-weight: 600;
      margin-top: 2.5rem;
      margin-bottom: 1rem;
      letter-spacing: -0.02em;
    }
    .article h3 {
      color: var(--text);
      font-size: 1.125rem;
      font-weight: 600;
      margin-top: 2rem;
      margin-bottom: 0.75rem;
      letter-spacing: -0.01em;
    }
    .article ul { margin-bottom: 1.5rem; padding-left: 1.5rem; }
    .article ul li { margin-bottom: 0.5rem; }
    .article a { color: var(--accent); text-decoration: none; }
    .article a:hover { text-decoration: underline; }
    .article blockquote {
      border-left: 2px solid var(--accent);
      padding-left: 1.25rem;
      margin: 1.5rem 0;
      color: var(--text);
      font-weight: 500;
    }
    .article strong { color: var(--text); font-weight: 600; }
    .article em { color: var(--accent); font-style: italic; }
    .article .callout {
      background: var(--bg-card);
      border: 1px solid var(--border);
      border-radius: var(--radius-sm);
      padding: 1.25rem 1.5rem;
      margin: 1.5rem 0;
    }
    .article .callout p:last-child { margin-bottom: 0; }
    .blog-code-block {
      background: var(--bg-card);
      border: 1px solid var(--border);
      border-radius: var(--radius-sm);
      overflow: hidden;
      margin: 1.5rem 0;
    }
    .blog-code-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 0.5rem 1rem;
      background: var(--bg-elevated);
      border-bottom: 1px solid var(--border);
      font-size: 0.8rem;
      color: var(--text-muted);
      font-family: var(--font-mono);
    }
    .blog-code-body {
      padding: 1rem;
      overflow-x: auto;
    }
    .blog-code-body pre {
      font-family: var(--font-mono);
      font-size: 0.8rem;
      line-height: 1.7;
      color: var(--text-secondary);
      margin: 0;
    }
    .tk-keyword { color: var(--code-kw); }
    .tk-type { color: var(--code-type); }
    .tk-func { color: var(--code-func); }
    .tk-comment { color: var(--code-comment); }
    .tk-string { color: var(--code-str); }
    .blog-cta {
      text-align: center;
      padding: 80px 40px;
    }
    .blog-cta .btn-primary {
      background: var(--accent);
      color: var(--bg);
      box-shadow: none;
    }
    .blog-cta .btn-primary:hover {
      background: var(--gold);
      transform: translateY(-1px);
    }
    @media (max-width: 600px) {
      .blog-hero { padding: 120px 0 30px; }
      .blog-code-body pre { white-space: pre-wrap; word-break: break-all; }
    }
    .article ul, .article ol { color: var(--text-secondary); line-height: 1.8; margin: 0 0 24px; padding-left: 24px; }
    .article li { margin-bottom: 10px; }
    .article .source-link { display: inline-flex; align-items: center; min-height: 44px; max-width: 100%; color: var(--accent); text-decoration: underline; text-underline-offset: 3px; overflow-wrap: anywhere; }
`;

export default function ContentBlogWhyOnChainComplianceTW() {
  return (
    <>
      <style precedence="legacy-page" dangerouslySetInnerHTML={{ __html: "@layer legacy{" + PAGE_CSS + "}" }} />


    <section className="blog-hero fio-page-hero">
      <div className="glow glow-1"></div>
      <div className="container blog-hero-content">
        <div className="reveal">
          <p className="micro">部落格 — 2026 年 6 月 · 架構 · 6 分鐘閱讀</p>
          <h1 className="display">鏈上<br /><span>控制邊界</span></h1>
          <p className="lead" style={{ "maxWidth": "600px", "marginTop": "20px" }}>鏈上執行與鏈下服務解決合規系統的不同問題。需要明確每層提供的保證、證據與失敗行為。</p>
        </div>
      </div>
    </section>

    <div className="hr-fade"></div>


    <article className="article container" style={{ "maxWidth": "720px", "paddingTop": "60px", "paddingBottom": "60px" }}>
      <p>合規架構常被描述為外部 API 與智能合約之間的二選一，但這會掩蓋真正的設計工作。身分、所有權、分析、調查、報告和交易執行具有不同的信任與證據要求。穩健系統會將每項責任分配給明確層級，並記錄層級之間如何互動。</p>

      <h2>先確定決定邊界</h2>

      <p>外部服務可以利用客戶紀錄、所有權資料、區塊鏈分析或人工複核豐富決定；合約可以對實際呼叫其鉤子的路徑執行已配置策略。兩種能力不能自動相互替代：</p>

      <ul>
        <li><strong>鏈下服務：</strong>管理身分與所有權證據、動態分析、案件處理、報告，以及許可或授權回應。</li>
        <li><strong>鏈上控制：</strong>讀取可用鏈上狀態，在覆蓋的執行路徑中以原子成功或回滾語義應用確定性規則。</li>
        <li><strong>證據系統：</strong>關聯來源版本、策略版本、交易回執和受保護的營運紀錄，同時避免公開不必要的個人資料。</li>
      </ul>

      <h2>測量可靠性，而不是使用口號</h2>

      <p>沒有任何架構天然快速、可用或可信。需要為完整路徑建立測量與失敗模型：</p>

      <ol>
        <li><strong>延遲：</strong>測量服務呼叫、佇列、RPC 存取、gas、區塊確認和資料同步，不要用假設的 API 延遲或確認時間替代觀測。</li>
        <li><strong>可用性：</strong>定義逾時、冪等、限流處理、熔斷、重試責任、人工複核，以及依賴失敗時允許、拒絕、排隊還是阻止操作。</li>
        <li><strong>信任與治理：</strong>記錄來源出處、更新角色、存取控制、升級、開關狀態、稽核存取，以及重現決定所需的鏈上狀態。</li>
      </ol>

      <h2>鏈上控制能夠提供什麼保證</h2>

      <p>對於相同鏈上狀態和輸入，確定性合約邏輯產生相同執行結果。當整合的代幣或路由器呼叫策略鉤子時，未通過檢查可以使該呼叫回滾，回執或已實作事件則提供公開執行證據。</p>

      <p>這種保證有明確邊界。它本身不能說明現實身分、受益所有權、法律授權、來源完整性、資料時效、未整合入口、停用開關或鏈下報告。</p>

      <div className="callout">
        <p><strong>邊界：</strong>合約可以證明哪段邏輯在覆蓋路徑中執行，但它無法證明每一個現實事實，也無法保護未整合的路徑。</p>
      </div>

      <h2>分層參考架構</h2>

      <ul>
        <li><strong>來源層：</strong>權威名單、客戶與所有權紀錄、分析、證明及其出處。</li>
        <li><strong>決定層：</strong>經審查規則、案件決定、策略版本、更新角色和註冊表同步。</li>
        <li><strong>執行層：</strong>實際呼叫已配置策略的代幣、錢包或路由器入口。</li>
        <li><strong>證據層：</strong>回執、已實作事件、來源時間戳記、複核操作和受保護的營運紀錄。</li>
      </ul>

      <h2>與原始碼一致的 FidesOrigin 實作</h2>

      <p>CompliantStableCoin 原始碼在 <code>_update</code> 中對非零地址轉帳呼叫 <code>_checkCompliance</code>。鑄造與銷毀有獨立鉤子，本地策略和引擎鉤子有獨立開關，轉帳後鉤子不會阻斷轉帳。以下摘錄保留這些語義，而不是展示虛構的繼承介面：</p>

      <div className="blog-code-block">
        <div className="blog-code-header">
          <span>CompliantStableCoin.sol</span>
          <span>Solidity ^0.8.20</span>
        </div>
        <div className="blog-code-body">
<pre tabIndex={0}><span className="tk-comment">// Source-aligned execution excerpt</span>
{"\n"}<span className="tk-keyword">function</span> <span className="tk-func">_update</span>(
{"\n    "}<span className="tk-keyword">address</span> from,
{"\n    "}<span className="tk-keyword">address</span> to,
{"\n    "}<span className="tk-keyword">uint256</span> amount
{"\n"}) <span className="tk-keyword">internal virtual override</span> &#123;
{"\n    "}<span className="tk-keyword">if</span> (from != <span className="tk-keyword">address</span>(0) &amp;&amp; to != <span className="tk-keyword">address</span>(0)) &#123;
{"\n        "}<span className="tk-func">_checkCompliance</span>(from, to, amount);
{"\n    "}&#125;
{"\n    "}<span className="tk-keyword">super</span>.<span className="tk-func">_update</span>(from, to, amount);
{"\n    "}<span className="tk-comment">// Daily accounting and a non-blocking post-hook follow.</span>
{"\n"}&#125;</pre>
        </div>
      </div>

      <p>覆蓋的執行路徑可以透過讀取已有鏈上狀態，避免在合約執行期間發起 HTTP 請求。但它仍依賴已配置註冊表、上游更新流程、RPC 與網路狀況以及已啟用策略狀態，這些依賴必須測試和監控。</p>

      <h2>審查清單</h2>

      <p>盤點每個入口與停用狀態，驗證角色、升級、資料來源、時效和失敗行為，獨立測試前置與後置鉤子結果。為身分、所有權、調查和報告保留受保護的鏈下證據，並獲得適合部署的法律與安全審查。</p>

      <h2>實作參考資料</h2>
      <ul>
        <li><a href="https://github.com/FintechGuy71/FidesOrigin/blob/main/apps/contracts/contracts/examples/CompliantStableCoin.sol" target="_blank" rel="noreferrer" className="source-link">CompliantStableCoin.sol——代幣整合原始碼</a></li>
        <li><a href="https://github.com/FintechGuy71/FidesOrigin/blob/main/apps/contracts/contracts/FidesCompliance.sol" target="_blank" rel="noreferrer" className="source-link">FidesCompliance.sol——可程式化合規原始碼</a></li>
      </ul>
</article>

    <div className="hr-fade"></div>


    <section className="blog-cta">
      <div className="container" style={{ "maxWidth": "600px" }}>
        <h2 className="h2" style={{ "marginBottom": "16px" }}>審查執行邊界</h2>
        <p className="lead" style={{ "marginBottom": "32px" }}>檢視真實合約介面，並在部署前梳理覆蓋呼叫、角色、開關和營運證據。</p>
        <div style={{ "display": "flex", "gap": "12px", "justifyContent": "center", "flexWrap": "wrap" }}>
          <Link href="/tw/docs" className="btn btn-primary" prefetch={false}>閱讀整合文件</Link>
          <a href="mailto:contact@fidesorigin.com" className="btn btn-secondary">聯繫技術團隊</a>
        </div>
      </div>
    </section>

      <BlogNav locale="tw" back="返回部落格" prevLabel="上一篇" nextLabel="下一篇" prev={ { href: "/blog/mica-stablecoin-compliance", title: "" } }  />
    </>
  );
}
