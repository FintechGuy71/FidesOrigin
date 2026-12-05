/* Auto-generated from public/tw/blog/travel-rule-on-chain.html — do not edit by hand. */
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

export default function ContentBlogTravelRuleOnChainTW() {
  return (
    <>
      <style precedence="legacy-page" dangerouslySetInnerHTML={{ __html: "@layer legacy{" + PAGE_CSS + "}" }} />

      <article className="blog-article">
        <div className="container">
          <div className="reveal">
            <p className="micro">部落格 · 監管</p>
            <h1>旅行規則架構</h1>
            <div className="blog-meta">
              <span>2026 年 8 月</span>
              <span className="tag">監管</span>
              <span>5 分鐘閱讀</span>
            </div>
          </div>

          <div className="blog-content reveal">
            <p>FATF 第 16 號建議及其虛擬資產指引要求覆蓋的 VASP 和其他義務主體取得、持有並傳輸指定的匯款人與收款人資訊。司法轄區可對某些虛擬資產轉帳採用最高 1,000 美元／歐元的微量交易門檻，但這不是全球統一豁免。具體實施、監理與紀錄保存義務仍因轄區而異。</p>

            <p>對於適用範圍內的歐盟轉帳，歐盟第 2023/1113 號條例，即《資金轉移條例》（TFR），在加密資產服務供應商（CASP）參與時適用資訊要求，包括境內低額加密資產轉帳。條例對自託管地址另有規定。MiCA 與 TFR 是不同的法律工具，不應混為同一義務。</p>

            <h2>先確定法律適用範圍，再設計轉帳鉤子</h2>

            <p>旅行規則主要是義務主體之間的資訊與交易對手流程。代幣合約本身無法確定法律適用範圍。整合審查至少應區分三項工作：</p>

            <ul>
              <li><strong>所需資訊：</strong>確定適用框架要求的匯款人、收款人欄位、驗證義務與例外。</li>
              <li><strong>安全交換：</strong>按規定在轉帳前或轉帳同時透過適當通道傳輸資訊。歐盟規則並不要求把個人資訊直接嵌入公開帳本載荷。</li>
              <li><strong>治理與紀錄：</strong>明確交易對手盡職調查、資訊缺失處理、存取控制、保存期限與資料保護責任。</li>
            </ul>

            <h2>僅依賴 API 的流程需要哪些明確控制</h2>

            <p>僅依賴雙邊 API 訊息的流程仍須處理區塊鏈結算與自託管錢包。工程團隊需要回答以下具體問題：</p>

            <ol>
              <li><strong>執行順序：</strong>定義授權、資訊交換和結算何時發生。測量實際服務與網路延遲，不要假設統一的確認時間。</li>
              <li><strong>錢包與交易對手邊界：</strong>確定何時有 VASP 或 CASP 參與、適用哪些自託管錢包規則，以及如何處理所有權或控制權證據。</li>
              <li><strong>證據完整性：</strong>透過存取控制與完整性措施保護鏈下紀錄。鏈上事件可以補充所需紀錄，但不會自動取代這些紀錄。</li>
            </ol>

            <h2>分層控制模式</h2>

            <p>鏈上控制適合執行經過審查的策略，同時避免公開不必要的個人資料：</p>

            <ul>
              <li><strong>資格證明：</strong>引用經過審查的聲明，並明確簽發方、過期、撤銷和錢包歸屬語義。</li>
              <li><strong>覆蓋呼叫的策略檢查：</strong>在整合實際覆蓋的代幣或路由路徑中評估已配置規則，並測試直接呼叫、替代入口、開關停用和依賴不可用情況。</li>
              <li><strong>證據引用：</strong>將事件與交易回執關聯到策略版本和受保護的鏈下紀錄，而不公開身分證件或旅行規則載荷。</li>
            </ul>

            <blockquote>鏈上控制可以執行覆蓋範圍內的轉帳策略，但它們本身並不滿足旅行規則的資訊交換或其他法律義務。</blockquote>

            <h2>評估 FidesOrigin 整合</h2>

            <p>從已實作的介面開始。CompliantStableCoin 原始碼在 <code>_update</code> 中定義覆蓋的轉帳邏輯，並提供獨立的鑄造與銷毀鉤子、本地策略設定和引擎啟用開關。審查時應核對已配置的註冊表、資料來源、策略角色，以及轉帳後鉤子失敗不阻斷轉帳的行為。</p>

            <p>事件與回執可以為整合提供證據輸入。VASP 訊息交換、交易對手盡職調查、個人資料處理和按轄區申報仍是獨立工作。在將任何部署描述為合規之前，應先記錄這些邊界。</p>

            <h2>官方資料</h2>
            <ul>
              <li><a href="https://www.fatf-gafi.org/content/dam/fatf/documents/recommendations/Updated-Guidance-VA-VASP.pdf" target="_blank" rel="noreferrer" className="source-link">FATF：虛擬資產與 VASP 風險為本方法更新指引</a></li>
              <li><a href="https://www.fatf-gafi.org/en/publications/Fatfrecommendations/update-Recommendation-16-payment-transparency-june-2025.html" target="_blank" rel="noreferrer" className="source-link">FATF：2025 年 6 月第 16 號建議修訂（合規期限為 2030 年）</a></li>
              <li><a href="https://eur-lex.europa.eu/eli/reg/2023/1113/oj/eng" target="_blank" rel="noreferrer" className="source-link">歐盟：第 2023/1113 號條例（TFR）</a></li>
            </ul>

          </div>

        </div>
      </article>
      <BlogNav locale="tw" back="返回部落格" prevLabel="上一篇" nextLabel="下一篇"  next={ { href: "/blog/ofac-sanctions-screening-blockchain", title: "" } } />
    </>
  );
}
