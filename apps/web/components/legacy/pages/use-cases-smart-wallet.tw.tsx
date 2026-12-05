/* Auto-generated from public/tw/use-cases/smart-wallet.html — do not edit by hand. */
import Image from "@/components/ArtImage";

const PAGE_CSS = `
.uc-hero { padding: 140px 0 60px; }
    .uc-hero .display { font-size: clamp(2rem, 4.5vw, 3.2rem); }
    .uc-grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 64px;
      align-items: center;
      margin-top: 48px;
    }
    /* .uc-code / .uc-code-header / .uc-code pre / .uc-code .{comment,kw,type,func,str,num}
       已上移到 css/legacy.css（共享）：这套类名跨 4 个 use-cases 家族 +
       case-studies 共用，原先每个页面各写一份且数值不一致
       （#5c6370 对比度仅 3.23:1、#c678dd 紫色破坏金色体系、缺 .str/.num）。
       此处不再重复定义。 */
    .uc-features {
      display: grid;
      grid-template-columns: repeat(2, 1fr);
      gap: 20px;
      margin-top: 48px;
    }
    .uc-feature {
      padding: 24px;
      background: var(--bg-card);
      border: 1px solid var(--border);
      border-radius: var(--radius-sm);
    }
    .uc-feature h3 { font-size: 1rem; font-weight: 600; margin-bottom: 8px; }
    .uc-feature p { font-size: 0.875rem; color: var(--text-secondary); line-height: 1.6; }
    .uc-checklist { list-style: none; padding: 0; }
    .uc-checklist li {
      display: flex;
      align-items: flex-start;
      gap: 12px;
      padding: 12px 0;
      border-bottom: 1px solid var(--fio-border-hairline);
      font-size: 0.9rem;
      color: var(--text-secondary);
    }
    .uc-checklist svg { width: 20px; height: 20px; color: var(--success); flex-shrink: 0; margin-top: 2px; }
    @media (max-width: 900px) {
      .uc-grid { grid-template-columns: 1fr; }
      .uc-features { grid-template-columns: 1fr; }
    }
`;

export default function ContentUseCasesSmartWalletTW() {
  return (
    <>
      <style precedence="legacy-page" dangerouslySetInnerHTML={{ __html: "@layer legacy{" + PAGE_CSS + "}" }} />

    <section className="uc-hero fio-page-hero fio-art-hero">
      <div className="container">
        <Image className="editorial-hero-art" src="/art/use-case-smart-wallet.webp" alt="" width={1024} height={900} priority />
        <div className="reveal">
          <p className="micro">應用場景</p>
          <h1 className="display">智能錢包<br /><span>執行控制</span></h1>
          <p className="lead" style={{ "maxWidth": "700px", "marginTop": "20px" }}>將策略檢查應用於範例錢包的直接執行與簽章中繼執行路徑。覆蓋範圍由已實作的入口、已啟用的鉤子與本地策略決定，而非假定的 ERC-4337 整合。</p>
        </div>
      </div>
    </section>

    <section className="section" style={{ "paddingTop": "0" }}>
      <div className="container">
        <div className="uc-grid">
          <div className="reveal">
            <h2 className="h2">挑戰</h2>
            <p className="body-sm" style={{ "marginTop": "16px" }}>智能錢包可提供擁有者直接呼叫、簽章中繼執行與批次操作。每個已實作的入口都需要明確的策略路徑與失敗行為。</p>
            <p className="body-sm" style={{ "marginTop": "16px" }}>儲存庫中的範例錢包並非 ERC-4337 帳戶驗證實作。EntryPoint 轉接器、Session Key 與委派權限需要獨立原始碼、安全審查與測試。</p>

            <h2 className="h2" style={{ "marginTop": "48px" }}>解決方案</h2>
            <ul className="uc-checklist" style={{ "marginTop": "16px" }}>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 透過結構化 Operation 輸入執行直接與簽章中繼操作</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 由擁有者控制目標白名單、價值限額與每日代幣限額</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 前置執行鉤子失敗會阻止適用操作；後置鉤子失敗不會回滾操作</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 範例錢包的合規引擎變更採用兩天時間鎖</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 明確的合規開關與針對部署的覆蓋測試</li>
            </ul>
          </div>
          <div className="reveal">
            <div className="uc-code fio-ticks">
              <div className="uc-code-header">
                <span>CompliantSmartWalletBase.sol</span>
                <span>Solidity ^0.8.20</span>
              </div>
              <pre tabIndex={0}><span className="comment">// Source-aligned execution excerpt; not ERC-4337 validation</span>
{"\n"}<span className="kw">function</span> <span className="func">execute</span>(
{"\n    "}<span className="type">IWalletCompliance.Operation</span> <span className="kw">calldata</span> op
{"\n"}) <span className="kw">external</span> <span className="func">onlyOwner</span> <span className="func">compliantOp</span>(op) <span className="func">notEmergency</span> <span className="func">nonReentrant</span>
{"\n    "}<span className="kw">returns</span> (<span className="kw">bytes memory</span>) &#123;
{"\n        "}<span className="kw">return</span> <span className="func">_executeOperation</span>(op);
{"\n    "}&#125;</pre>
            </div>
          </div>
        </div>
      </div>
    </section>

    <section className="section bg-secondary">
      <div className="container">
        <div className="reveal section-intro">
          <p className="micro">已實作範例</p>
          <h2 className="h2 section-title">執行路徑與整合邊界</h2>
        </div>
        <div className="uc-features">
          <div className="uc-feature reveal">
            <h3>直接與簽章執行</h3>
            <p>範例原始碼提供擁有者執行與 EIP-191 簽章中繼執行。防重放設計包括鏈 ID、錢包地址、nonce、salt 與截止時間。</p>
          </div>
          <div className="uc-feature reveal">
            <h3>結構化操作控制</h3>
            <p>Operation 輸入包含目標、原生幣價值、代幣、代幣數量與 calldata。具體檢查哪些欄位及呼叫語義由已配置的引擎決定。</p>
          </div>
          <div className="uc-feature reveal">
            <h3>擁有者策略邊界</h3>
            <p>範例支援目標白名單及交易或每日限額。合規啟用開關與營運角色需要明確治理。</p>
          </div>
          <div className="uc-feature reveal">
            <h3>ERC-4337 與委派邊界</h3>
            <p>此處不宣稱實作 EntryPoint 驗證或 Session Key。這些能力需要單獨實作與獨立測試。</p>
          </div>
        </div>
      </div>
    </section>

    <section className="section">
      <div className="container">
        <div className="cta-section reveal">
          <h2 className="h1">評估智能錢包整合</h2>
          <p>檢視範例原始碼，並測試部署所需的執行路徑、角色、開關與證據。</p>
          <div className="cta-buttons">
            <a href="https://github.com/FintechGuy71/FidesOrigin/blob/main/apps/contracts/contracts/examples/CompliantSmartWalletBase.sol" target="_blank" rel="noreferrer" className="btn btn-primary">檢視合約原始碼</a>
            <a href="mailto:contact@fidesorigin.com" className="btn btn-secondary">聯繫技術團隊</a>
          </div>
        </div>
      </div>
    </section>

    </>
  );
}
