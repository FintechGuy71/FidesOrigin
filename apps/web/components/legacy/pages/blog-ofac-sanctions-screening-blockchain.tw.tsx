/* Auto-generated from public/tw/blog/ofac-sanctions-screening-blockchain.html — do not edit by hand. */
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
    .blog-content blockquote { border-left: 1px solid var(--accent); padding-left: 20px; margin: 24px 0; color: var(--text-secondary); font-style: normal; }
    .blog-content .source-link { display: inline-flex; align-items: center; min-height: 44px; max-width: 100%; color: var(--accent); text-decoration: underline; text-underline-offset: 3px; overflow-wrap: anywhere; }
`;

export default function ContentBlogOfacSanctionsScreeningBlockchainTW() {
  return (
    <>
      <style precedence="legacy-page" dangerouslySetInnerHTML={{ __html: "@layer legacy{" + PAGE_CSS + "}" }} />

    <article className="blog-article">
      <div className="container">
        <div className="reveal">
          <p className="micro">部落格 · 制裁</p>
          <h1>OFAC 制裁篩查</h1>
          <div className="blog-meta">
            <span>2026 年 7 月</span>
            <span className="tag">合規</span>
            <span>6 分鐘閱讀</span>
          </div>
        </div>

        <div className="blog-content reveal">
          <p>OFAC 制裁義務適用於美國人士及其他受美國管轄的主體。其他主體可能面臨特定制裁項目的限制或制裁風險，需要獨立法律分析。數位貨幣交易不會消除這些義務。因此，區塊鏈整合應先分析管轄權、制裁項目、主體和交易，而不是宣稱全球每個協議都承擔完全相同的義務。</p>

          <h2>制裁名單不是完整的風險範圍</h2>

          <p>OFAC 的虛擬貨幣指引介紹了 SDN 名單、其他 OFAC 制裁名單、客戶盡職調查、交易篩查和基於風險的重新篩查。需要特別注意以下邊界：</p>

          <ul>
            <li><strong>名單會動態變化：</strong>識別碼、姓名和已公布的數位貨幣地址可能更新。應記錄來源版本或取得時間，並定義更新與歷史回查流程。</li>
            <li><strong>被封鎖主體不限於已列名條目：</strong>根據 OFAC 的 50% 規則，一個實體如被一個或多個被封鎖人士直接或間接、單獨或合計持有 50% 或以上，即使未被單獨列名，也會被視為被封鎖實體。</li>
            <li><strong>錢包匹配不是完整的身分判斷：</strong>需要調查潛在匹配、所有權、客戶資訊和交易背景。未命中已公布地址集合，並不能證明相關主體或交易已獲授權。</li>
          </ul>

          <h2>設計分層篩查流程</h2>

          <ol>
            <li><strong>範圍與責任：</strong>與專業法律顧問確定適用的制裁項目、禁止或獲授權行為、責任主體和升級路徑。</li>
            <li><strong>來源與匹配治理：</strong>記錄名單來源、取得和更新責任人、模糊或識別碼匹配、誤報調查和基於風險的重新篩查。</li>
            <li><strong>決定與回應：</strong>定義何時允許、拒絕、封鎖、升級或申報交易。封鎖財產、拒絕交易和技術性隔離資金並不是可以互相替代的法律結果。</li>
            <li><strong>證據與複核：</strong>保留資料快照、決定理由、複核人員操作、相關客戶與所有權證據，以及具體事實要求的許可、豁免或申報紀錄。</li>
          </ol>

          <h2>鏈上控制的作用與邊界</h2>

          <p>代幣或路由器可以在覆蓋的合約呼叫中執行已配置的地址策略決定，但必須明確整合邊界：</p>

          <ul>
            <li><strong>覆蓋範圍：</strong>測試實際入口、直接呼叫、替代路由、批次路徑、開關狀態和依賴不可用情況，不要宣稱覆蓋所有可能的交易路徑。</li>
            <li><strong>決定出處：</strong>將事件或回執關聯到註冊表版本、策略版本、來源時間戳記和受保護的鏈下案件紀錄。</li>
            <li><strong>營運控制：</strong>在適當的營運系統中保留所有權調查、客戶盡職調查、區塊鏈分析、案件複核、申報和許可流程。</li>
          </ul>

          <h2>與原始碼一致的 FidesOrigin 邊界</h2>

          <p>FidesOrigin 的註冊表與策略介面可以表示已配置的地址風險和制裁標記。CompliantStableCoin 原始碼根據本地策略與引擎開關，在覆蓋的轉帳、鑄造和銷毀路徑中呼叫控制。這些元件不會自主證明 OFAC 名單來源、判斷 50% 規則下的所有權，也不會建立始終最新的 Chainlink Functions 整合。</p>

          <blockquote>FidesOrigin 可以執行已配置的地址策略決定並保留證據輸入，但它不會確立 OFAC 管轄權、識別每個被封鎖人士或保證制裁合規。</blockquote>

          <h2>實用審查順序</h2>

          <p>先由法律顧問審查適用性矩陣，盤點資料來源和更新責任人，測試真實命中與誤報，驗證覆蓋的執行路徑和停用狀態，並記錄升級、申報和紀錄保存流程。當名單、所有權事實、產品或制裁項目變化時，應重新評估整合。</p>

          <h2>官方資料</h2>
          <ul>
            <li><a href="https://ofac.treasury.gov/media/913571/download" target="_blank" rel="noreferrer" className="source-link">OFAC：虛擬貨幣行業制裁合規指引</a></li>
            <li><a href="https://ofac.treasury.gov/faqs/topic/1626" target="_blank" rel="noreferrer" className="source-link">OFAC：虛擬貨幣問題，包括 FAQ 560</a></li>
            <li><a href="https://ofac.treasury.gov/faqs/all-faqs" target="_blank" rel="noreferrer" className="source-link">OFAC：常見問題與 50% 規則指引</a></li>
          </ul>

        </div>

      </div>
    </article>

      <BlogNav locale="tw" back="返回部落格" prevLabel="上一篇" nextLabel="下一篇" prev={ { href: "/blog/travel-rule-on-chain", title: "" } } next={ { href: "/blog/hong-kong-stablecoin-license", title: "" } } />
    </>
  );
}
