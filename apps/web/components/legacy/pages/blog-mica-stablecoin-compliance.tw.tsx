/* Auto-generated from public/tw/blog/mica-stablecoin-compliance.html — do not edit by hand. */
import BlogNav from "../BlogNav";

const PAGE_CSS = `
.blog-article { padding: 140px 0 60px; }
    .blog-article .container { max-width: 800px; }
    .blog-article h1 { font-size: clamp(1.8rem, 4vw, 2.5rem); font-weight: 700; line-height: 1.2; margin-bottom: 16px; }
    .blog-meta { display: flex; align-items: center; gap: 16px; margin-bottom: 32px; color: var(--text-muted); font-size: 0.875rem; }
    .blog-meta .tag { background: var(--accent-dim); color: var(--accent); padding: 2px 10px; border-radius: 4px; font-size: 0.75rem; font-weight: 600; }
    .blog-content h2 { font-size: 1.4rem; font-weight: 600; margin: 48px 0 20px; padding-bottom: 12px; border-bottom: 1px solid var(--border); }
    .blog-content h3 { font-size: 1.1rem; font-weight: 600; margin: 32px 0 12px; color: var(--accent); }
    .blog-content p { color: var(--text-secondary); line-height: 1.8; margin-bottom: 20px; }
    .blog-content ul, .blog-content ol { color: var(--text-secondary); line-height: 1.8; margin-bottom: 20px; padding-left: 24px; }
    .blog-content li { margin-bottom: 8px; }
    .blog-content code { font-family: var(--font-mono); font-size: 0.85em; background: var(--bg-elevated); padding: 2px 6px; border-radius: 4px; color: var(--accent); }
    .blog-content pre { background: var(--bg-elevated); border: 1px solid var(--border); border-radius: var(--radius-sm); padding: 20px; overflow-x: auto; font-family: var(--font-mono); font-size: 0.8rem; line-height: 1.7; color: var(--text-secondary); margin: 20px 0; }
    .blog-content blockquote { border-left: 1px solid var(--accent); padding-left: 20px; margin: 24px 0; color: var(--text-secondary); font-style: normal; }
    .blog-content .source-link { display: inline-flex; align-items: center; min-height: 44px; max-width: 100%; color: var(--accent); text-decoration: underline; text-underline-offset: 3px; overflow-wrap: anywhere; }
`;

export default function ContentBlogMicaStablecoinComplianceTW() {
  return (
    <>
      <style precedence="legacy-page" dangerouslySetInnerHTML={{ __html: "@layer legacy{" + PAGE_CSS + "}" }} />

    <article className="blog-article">
      <div className="container">
        <div className="reveal">
          <p className="micro">部落格 · 監管</p>
          <h1>MiCA 穩定幣監管</h1>
          <div className="blog-meta">
            <span>2026 年 7 月</span>
            <span className="tag">監管</span>
            <span>6 分鐘閱讀</span>
          </div>
        </div>

        <div className="blog-content reveal">
          <p>歐盟第 2023/1114 號條例，即《加密資產市場條例》（MiCA），為資產參考代幣（ART）和電子貨幣代幣（EMT）建立了不同制度。架構設計之前必須先完成分類。ART 不是 EMT，它透過參考其他價值、權利或其組合來維持穩定價值；EMT 則參考單一官方貨幣。分析還應檢查適用的排除條款及其他金融服務法律。</p>

          <h2>ART 與 EMT 的義務並不相同</h2>

          <p>用一份清單把相同的授權、儲備和贖回規則套用到所有穩定幣，會產生誤導：</p>

          <ul>
            <li><strong>ART：</strong>適用範圍內的發行方需要相應授權，並滿足治理、揭露、自有資金及始終維持儲備資產等要求。第 39 條規定持續贖回權；根據發行方的詳細政策，贖回以相當於參考資產市場價值的資金支付，或交付參考資產，並非普遍承諾按面額贖回。</li>
            <li><strong>EMT：</strong>發行方必須是獲授權的信用機構或電子貨幣機構。適用規則包括收到資金時按面額發行、持有人可隨時按面額贖回，以及白皮書、資金保障、投資和其他義務。</li>
            <li><strong>持續監理：</strong>治理、報告、復原與贖回計畫以及「重要性」評估可能增加要求。ESMA、EBA 和各成員國主管機關承擔不同角色。</li>
          </ul>

          <h2>不要把 MiCA 寫成指定技術堆疊</h2>

          <p>法律義務需要有證據支持的實作，但本文概括的條款並未普遍指定某個供應商、預言機或轉帳篩查模式：</p>

          <ol>
            <li><strong>沒有統一的鏈上篩查規則：</strong>不要宣稱 MiCA 要求每筆代幣轉帳都接受確定性的鏈上篩查。反洗錢／反恐融資、限制措施控制和資訊傳輸義務需要各自的法律與營運分析。</li>
            <li><strong>沒有指定的儲備證明產品：</strong>不要把 Chainlink Proof of Reserve 或每日鏈上證明描述為 MiCA 的統一要求。儲備構成、估值、託管、報告和鑑證需要符合代幣分類與適用規則的證據。</li>
            <li><strong>沒有通用的發行方 CASP 牌照：</strong>不要把 ART 或 EMT 發行簡化為一句「需要 CASP 牌照」。發行方身分、活動、代幣分類和主管機關共同決定授權路徑。</li>
          </ol>

          <h2>建立證據架構，而不是貼上合規標籤</h2>

          <p>有效的實作應將每項經審查義務映射到責任人、控制和可供獨立審查的證據：</p>

          <ul>
            <li><strong>分類與授權紀錄：</strong>在代幣合約之外保留法律分析、實體許可、白皮書版本和監理往來紀錄。</li>
            <li><strong>儲備與贖回證據：</strong>將代幣供應量與託管、銀行、估值、會計和鑑證紀錄核對，並保留贖回政策、請求、結算紀錄、例外及復原或贖回計畫。</li>
            <li><strong>代幣控制證據：</strong>明確實際覆蓋的入口、角色、策略版本、開關狀態、風險資料來源和測試結果。事件與回執補充受保護的營運紀錄，但不會取代這些紀錄。</li>
          </ul>

          <h2>與原始碼一致的 FidesOrigin 範圍</h2>

          <p>CompliantStableCoin 原始碼在 <code>_update</code> 中實作覆蓋的轉帳檢查，並提供獨立的鑄造與銷毀鉤子、角色管理、本地限額與接收方 KYC 設定，以及相互獨立的引擎和本地策略開關。轉帳後鉤子不會阻斷轉帳。這些行為可以支持經過審查的整合，但不構成儲備會計、贖回營運或 MiCA 授權材料。</p>

          <pre tabIndex={0}><code>// Source-aligned constructor excerpt
{"\n"}constructor(
{"\n    "}string memory name,
{"\n    "}string memory symbol,
{"\n    "}address _complianceEngine
{"\n"}) ERC20(name, symbol) &#123;
{"\n    "}if (_complianceEngine == address(0)) revert InvalidAddress();
{"\n    "}complianceEngine = IAssetCompliance(_complianceEngine);
{"\n    "}// Role grants and default policy continue in source.
{"\n"}&#125;</code></pre>

          <blockquote>FidesOrigin 可以協助執行經審查的代幣策略並產生證據輸入，但它不會為資產分類、取得授權、證明儲備資產或認證 MiCA 合規。</blockquote>

          <h2>實用審查順序</h2>

          <p>先由法律顧問審查 ART／EMT 分類並建立義務矩陣，確認發行方與服務提供商角色，梳理儲備和贖回流程，再配置並測試實際已實作的技術控制。獨立核對鏈上與鏈下證據，並持續關注 EBA、ESMA 的現行資料與登記冊。</p>

          <h2>官方資料</h2>
          <ul>
            <li><a href="https://eur-lex.europa.eu/eli/reg/2023/1114/oj/eng" target="_blank" rel="noreferrer" className="source-link">EUR-Lex：歐盟第 2023/1114 號條例（MiCA）</a></li>
            <li><a href="https://eur-lex.europa.eu/EN/legal-content/summary/european-crypto-assets-regulation-mica.html" target="_blank" rel="noreferrer" className="source-link">EUR-Lex：歐盟加密資產監管條例摘要</a></li>
            <li><a href="https://www.eba.europa.eu/regulation-and-policy/asset-referenced-and-e-money-tokens-mica" target="_blank" rel="noreferrer" className="source-link">EBA：MiCA 下的資產參考代幣與電子貨幣代幣</a></li>
            <li><a href="https://www.esma.europa.eu/esmas-activities/digital-finance-and-innovation/markets-crypto-assets-regulation-mica" target="_blank" rel="noreferrer" className="source-link">ESMA：MiCA 實施措施與登記冊</a></li>
          </ul>

        </div>

      </div>
    </article>

      <BlogNav locale="tw" back="返回部落格" prevLabel="上一篇" nextLabel="下一篇" prev={ { href: "/blog/hong-kong-stablecoin-license", title: "" } } next={ { href: "/blog/why-on-chain-compliance", title: "為何鏈上：API 合規模式的終結" } } />
    </>
  );
}
