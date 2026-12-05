/* Auto-generated from public/tw/use-cases/stablecoin-compliance.html — do not edit by hand. */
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

export default function ContentUseCasesStablecoinComplianceTW() {
  return (
    <>
      <style precedence="legacy-page" dangerouslySetInnerHTML={{ __html: "@layer legacy{" + PAGE_CSS + "}" }} />


    <section className="uc-hero fio-page-hero fio-art-hero">
      <div className="container">
        <Image className="editorial-hero-art" src="/art/use-case-stablecoin.webp" alt="" width={1024} height={900} priority />
        <div className="reveal">
          <p className="micro">應用場景</p>
          <h1 className="display">穩定幣<br /><span>執行控制</span></h1>
          <p className="lead" style={{ "maxWidth": "700px", "marginTop": "20px" }}>為覆蓋的鑄造、銷毀與轉帳路徑配置代幣級限額、KYC 狀態與風險引擎鉤子。將經審查的義務映射到已啟用的控制、資料來源與留存證據。</p>
        </div>
      </div>
    </section>


    <section className="section" style={{ "paddingTop": "0" }}>
      <div className="container">
        <div className="uc-grid">
          <div className="reveal">
            <h2 className="h2">挑戰</h2>
            <p className="body-sm" style={{ "marginTop": "16px" }}>穩定幣控制橫跨代幣合約、身分提供方、風險資料來源與營運流程。團隊必須確定適用義務，以及每項義務由哪個元件提供證據。</p>
            <p className="body-sm" style={{ "marginTop": "16px" }}>鏈上鉤子可在覆蓋的呼叫中執行已配置策略。制裁名單覆蓋、儲備管理、旅行規則資料交換與發行方授權仍需獨立整合與法律審查。</p>

            <h2 className="h2" style={{ "marginTop": "48px" }}>解決方案</h2>
            <ul className="uc-checklist" style={{ "marginTop": "16px" }}>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 覆蓋的轉帳、鑄造與銷毀路徑呼叫已配置的控制</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 引擎與本地策略獨立開關，並明確停用狀態</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 在適用路徑執行交易限額、日限額與接收方 KYC 檢查</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 風險註冊表整合，明確資料來源與更新責任人</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 用於獨立審查的事件與交易回執</li>
            </ul>
          </div>
          <div className="reveal">
            <div className="uc-code fio-ticks">
              <div className="uc-code-header">
                <span>CompliantStableCoin.sol</span>
                <span>Solidity ^0.8.20</span>
              </div>
              <pre tabIndex={0}><span className="comment">// Source-aligned constructor excerpt</span>
{"\n"}<span className="kw">contract</span> <span className="type">MyStableCoin</span> <span className="kw">is</span> <span className="type">CompliantStableCoin</span> &#123;
{"\n"}
{"\n    "}<span className="kw">constructor</span>(<span className="kw">address</span> engine)
{"\n        "}<span className="type">CompliantStableCoin</span>(
{"\n            "}<span className="str">"MyStable"</span>,
{"\n            "}<span className="str">"MST"</span>,
{"\n            "}engine
{"\n        "}) &#123;&#125;
{"\n"}
{"\n    "}<span className="comment">// Base: 6 decimals; role-controlled mint and burn</span>
{"\n    "}<span className="comment">// Engine and local-policy switches are independent</span>
{"\n"}&#125;</pre>
            </div>
          </div>
        </div>
      </div>
    </section>


    <section className="section bg-secondary">
      <div className="container">
        <div className="reveal section-intro">
          <p className="micro">整合範圍</p>
          <h2 className="h2 section-title">代幣控制與營運邊界</h2>
        </div>
        <div className="uc-features">
          <div className="uc-feature reveal">
            <h3>MiCA 義務映射</h3>
            <p>將儲備證據要求與代幣策略及篩查鉤子分別記錄，並完成針對具體司法轄區的法律與營運審查。</p>
          </div>
          <div className="uc-feature reveal">
            <h3>香港要求映射</h3>
            <p>將經審查的發行方義務映射為技術控制與營運證據。許可與發行方流程仍在代幣合約之外。</p>
          </div>
          <div className="uc-feature reveal">
            <h3>制裁資料整合</h3>
            <p>為覆蓋的呼叫配置基於註冊表的地址篩查，明確資料來源、更新責任人及資料不可用或過期時的處理方式。</p>
          </div>
          <div className="uc-feature reveal">
            <h3>旅行規則整合邊界</h3>
            <p>匯款人與收款人資料交換及 VASP 盡職調查需要獨立流程。代幣鉤子本身並不實現旅行規則。</p>
          </div>
        </div>
      </div>
    </section>


    <section className="section">
      <div className="container">
        <div className="cta-section reveal">
          <h2 className="h1">評估穩定幣整合</h2>
          <p>核對代幣原始碼、已啟用的策略開關、資料來源，以及發行模式所需的鏈下證據。</p>
          <div className="cta-buttons">
            <a href="https://github.com/FintechGuy71/FidesOrigin/blob/main/apps/contracts/contracts/examples/CompliantStableCoin.sol" target="_blank" rel="noreferrer" className="btn btn-primary">檢視合約原始碼</a>
            <a href="mailto:contact@fidesorigin.com" className="btn btn-secondary">聯繫技術團隊</a>
          </div>
        </div>
      </div>
    </section>

    </>
  );
}
