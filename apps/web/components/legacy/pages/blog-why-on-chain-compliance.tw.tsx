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
`;

export default function ContentBlogWhyOnChainComplianceTW() {
  return (
    <>
      <style precedence="legacy-page" dangerouslySetInnerHTML={{ __html: "@layer legacy{" + PAGE_CSS + "}" }} />


    <section className="blog-hero fio-page-hero">
      <div className="glow glow-1"></div>
      <div className="container blog-hero-content">
        <div className="reveal">
          <p className="micro">部落格 — 2026 年 6 月 ·  · 約 3 分鐘閱讀</p>
          <h1 className="display">為何鏈上：<br /><span>API 合規模式的終結</span></h1>
          <p className="lead" style={{ "maxWidth": "600px", "marginTop": "20px" }}>現在所有做加密合規的人，都在犯同一個架構錯誤。他們在做錯的事，而且他們自己也知道。</p>
        </div>
      </div>
    </section>

    <div className="hr-fade"></div>


    <article className="article container" style={{ "maxWidth": "720px", "paddingTop": "60px", "paddingBottom": "60px" }}>
      <p>有一件事沒人願意說出口：今天所有主流的加密合規方案，都建立在一個根本錯誤的 premise 之上。你發起一筆交易，它打到某個中心化 API，那個 API 去維吉尼亞的某個資料庫查一下，然後——希望如此，最終——告訴你這筆轉帳該不該攔。</p>

      <p>想一秒鐘。區塊鏈的全部承諾就是<em>去中心化、透明、抗審查</em>。而你的合規方案是維吉尼亞的一個中心化 API。</p>

      <p>這不是功能。這是你要花錢買的 bug。</p>

      <p>我不是說做這些系統的人傻。Chainalysis、Elliptic、TRM——他們有聰明的工程師，也有好的資料。但他們用錯了架構來解決錯的問題。他們想把 Web2 的合規硬套到 Web3 的基礎設施上，結果造出一個科學怪人，兩邊最糟糕的東西它都繼承了。</p>

      <h2>API 模式是錯的</h2>

      <p>我們來具體說說 API 模式為什麼錯，因為空泛的批評沒用。</p>

      <p><strong>延遲。</strong>每一次 API 呼叫都會在交易流程中增加毫秒，有時是秒。在 DeFi 裡，這就是永恆。MEV 機器人不會等你合規 API 回應。DEX 上換代幣的用戶也不會。延遲不只是煩人——它是經濟層面的破壞。你在要求一個為即時確定性設計的系統停下來，等維吉尼亞阿什本的人查一條資料庫記錄。</p>

      <p><strong>單點故障。</strong>API 掛了怎麼辦？你的合規服務商當機了怎麼辦？他們的 DNS 掛了？他們的限流觸發了？我見過——一家大交易所因為 KYT 供應商的 API 掛了，不得不暫停提領。整個合規棧就是一個包在 SLA 裡的單點故障。SLA 在正式上線時屁用沒有。</p>

      <p><strong>信任假設。</strong>你得相信 API 回傳的是正確答案。相信資料庫是最新的。相信供應商沒被黑。相信回應在傳輸過程中沒被竄改。在一個「無需信任」就是全部意義的世界裡，你搭了一個合規系統，要求你完全信任第三方。而且關於合規這塊，它不是「無需信任」——它是<em>特別</em>需要信任。</p>

      <p><strong>繞過路徑。</strong>API 檢查發生在交易<em>外圍</em>，而不是<em>內部</em>。如果 API 說「攔」，前端可以直接……不攔。智能合約不知道。區塊鏈不知道。合規檢查只是一個建議，不是規則。一個有決心的參與者完全可以繞過它。這種事我們見多了——制裁篩查只適用於用戶看到的介面，不適用於底層智能合約。這是表演。</p>

      <p>Chainalysis KYT 是典型例子。它的工作方式是：你的交易打到你的後端，你的後端呼叫 Chainalysis，Chainalysis 回傳結果，你的後端決定怎麼做。區塊鏈是最後一個知道的。合規層是一個 gatekeeper，住在它本該保護的系統之外。</p>

      <p>然後還有 Chainlink Functions。比純 API 好一些，但仍然錯。它推的是預言機模式：你發起請求，預言機網路抓取資料，預言機把資料回傳到鏈上。但現在你得付預言機 gas，等預言機延遲，還要信任預言機網路的安全模型。這是改進，但仍然是往返。合規檢查不是執行環境的原生部分。它是一個訪客。</p>

      <h2>更合適的模式：鏈上原生執行</h2>

      <p>對已整合的代幣或協議，風險資料與策略評估可以共享交易的執行上下文，從而在執行路徑中省去獨立的鏈下 API 請求。這不會消除區塊確認時間、資料更新延遲，也不會免除對上游資料來源的評估。</p>

      <p>整合合約檢查接收方時，未通過的策略評估可以使轉帳回滾，或進入明確的控制流程。這些結果屬於同一筆原子交易，並可基於相同鏈上狀態獨立重現。</p>

      <p>需要關注五項工程屬性：</p>

      <p><strong>1. 確定性執行。</strong>相同的鏈上狀態與交易輸入會產生相同結果。風險資料仍可能在區塊之間更新，因此整合方必須定義時效與更新策略，不能假設檔案永久不變。</p>

      <p><strong>2. 無獨立鏈下請求。</strong>整合合約在執行時讀取既有鏈上狀態，無需發出 HTTP 請求。但 gas、區塊確認、RPC 可用性與預言機同步仍須納入效能與可靠性模型。</p>

      <p><strong>3. 明確的執行邊界。</strong>在正確整合的呼叫中，檢查失敗會導致回滾。保護僅涵蓋實際呼叫策略的入口；其他入口與未整合合約仍需單獨審查。</p>

      <p><strong>4. 可驗證的執行證據。</strong>交易回執與已實作的事件提供可稽核的呼叫記錄，但不能取代法律分析、組織控制、來源資料審查或獨立安全評估。</p>

      <p><strong>5. 合約級整合。</strong>代幣、錢包與其他協議可以呼叫相同的註冊表與策略介面。整合仍需要存取控制、升級、故障模式與涵蓋範圍測試。</p>

      <div className="callout">
        <p><strong>類比：</strong>API 篩查把檢查放在獨立服務中，整合的鏈上執行更像交易內部的資料庫約束。這個類比說明的是執行邊界，並不表示所有可能的系統路徑都會自動受到保護。</p>
      </div>

      <p>這是從外部篩查依賴走向執行層控制的轉變，其價值取決於正確整合、資料時效與明確的故障處理。</p>

      <h2>FidesOrigin 怎麼做</h2>

      <p>FidesOrigin 就是基於這個原則構建的。風險資料同步到鏈上。策略引擎是智能合約。評估發生在轉帳 hook 裡。</p>

      <p>實務上是這樣的。你有一個穩定幣。你希望每筆轉帳都經過制裁名單和風險畫像的篩查。你繼承合規合約。你改寫 <code>_update</code> hook。在那個 hook 裡，你呼叫鏈上風險引擎。如果轉帳違反了策略，交易回滾。就這樣。</p>

      <div className="blog-code-block">
        <div className="blog-code-header">
          <span>CompliantStableCoin.sol</span>
          <span>Solidity 0.8.26</span>
        </div>
        <div className="blog-code-body">
<pre tabIndex={0}><span className="tk-comment">// 你的穩定幣繼承鏈上風險篩查</span>
{"\n"}<span className="tk-keyword">contract</span> <span className="tk-type">CompliantStableCoin</span> <span className="tk-keyword">is</span> <span className="tk-type">ERC20</span>, <span className="tk-type">IFidesCompliance</span> &#123;
{"\n"}
{"\n    "}<span className="tk-keyword">function</span> <span className="tk-func">_update</span>(
{"\n        "}<span className="tk-keyword">address</span> from, <span className="tk-keyword">address</span> to,
{"\n        "}<span className="tk-keyword">uint256</span> amount
{"\n    "}) <span className="tk-keyword">internal override</span> &#123;
{"\n        "}<span className="tk-comment">// 在轉帳執行前評估</span>
{"\n        "}(<span className="tk-keyword">bool</span> allowed, <span className="tk-keyword">uint256</span> risk) =
{"\n            "}fides.<span className="tk-func">evaluateTransaction</span>(
{"\n                "}from, to, amount, <span className="tk-keyword">address</span>(<span className="tk-keyword">this</span>)
{"\n            "});
{"\n"}
{"\n        "}<span className="tk-keyword">if</span> (!allowed)
{"\n            "}<span className="tk-keyword">revert</span> <span className="tk-func">ComplianceViolation</span>(from, to, risk);
{"\n"}
{"\n        "}<span className="tk-keyword">super</span>.<span className="tk-func">_update</span>(from, to, amount);
{"\n    "}&#125;
{"\n"}&#125;</pre>
        </div>
      </div>

      <p>沒有 API key。沒有限流。沒有服務依賴。合規邏輯和轉帳本身在同一個執行上下文裡。交易要麼合法，要麼不合法。沒有「也許」。</p>

      <p>資料層按計畫刷新支援的資料來源。同步是背景流程，不是交易執行期間的鏈下請求。整合交易讀取目前鏈上狀態；其證據時效取決於最近一次已確認更新。</p>

      <p>這是<em>問</em>和<em>知道</em>的區別。API 模式問。鏈上模式知道。</p>

      <h2>定義這個品類：鏈上風險執行</h2>

      <p>我們需要一個新名字。「合規 API」是錯的。「基於預言機的合規」是錯的。我們在構建的是<em>鏈上風險執行</em>。</p>

      <p>風險執行，不是風險篩查。篩查是你看著什麼東西然後決定。執行是系統自己決定。篩查是可選的。執行是強制的。</p>

      <p>鏈上，不是鏈下。不是混合。不是橋接。執行邏輯運行在被它治理的交易的同一層。風險資料是共識資料。策略執行是共識執行。結果是共識事實。</p>

      <p>這是一個新品類。它不會完全取代合規 API——調查工具、鑑識分析和報告永遠有需求。但對於即時轉帳策略的執行，API 是錯的工具。它們是方枘圓鑿，而且這個洞每天都在變大。</p>

      <p>真正重要的平台——穩定幣發行方、智能合約錢包、RWA 代幣化、代理支付軌道——無法承受為核心風險控制依賴外部 API。一個每筆轉帳都要停下來等 KYT 回應的穩定幣，不是穩定幣。它是 banking API 多此一舉。一個把合規委託給第三方服務的智能錢包，不是智能錢包。它是帶後門的介面。</p>

      <p>未來是合約自己執行規則。協議自己篩查交易。錢包不需要請求許可，因為它們已經知道答案。</p>

      <p>FidesOrigin 為整合交易構建鏈上風險引擎：確定性執行、可驗證證據、明確的涵蓋邊界，並在涵蓋的執行路徑中省去獨立鏈下請求。</p>

      <p>如果你在構建下一代鏈上金融，你不需要一個合規供應商。你需要一個合規協議。</p>

      <p>加密合規的 API 時代正在終結。執行時代正在開始。</p>
    </article>

    <div className="hr-fade"></div>


    <section className="blog-cta">
      <div className="container" style={{ "maxWidth": "600px" }}>
        <h2 className="h2" style={{ "marginBottom": "16px" }}>構建鏈上風險執行</h2>
        <p className="lead" style={{ "marginBottom": "32px" }}>FidesOrigin 是一個原生鏈上風險引擎，面向穩定幣、智能錢包、RWA 平台和代理支付軌道。</p>
        <div style={{ "display": "flex", "gap": "12px", "justifyContent": "center", "flexWrap": "wrap" }}>
          <Link href="/tw" className="btn btn-primary" prefetch={false}>
            探索 FidesOrigin
            <svg width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2"><path d="M5 12l5-5-5-5" /></svg>
          </Link>
          <a href="mailto:contact@fidesorigin.com" className="btn btn-secondary">聯繫我們</a>
        </div>
      </div>
    </section>

      <BlogNav locale="tw" back="返回部落格" prevLabel="上一篇" nextLabel="下一篇" prev={ { href: "/blog/mica-stablecoin-compliance", title: "" } }  />
    </>
  );
}
