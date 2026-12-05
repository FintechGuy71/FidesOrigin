/* Auto-generated from public/tw/use-cases/rwa-tokenization.html — do not edit by hand. */
import Image from "@/components/ArtImage";
import Link from "next/link";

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
       已上移到 css/legacy.css（共享）：case-studies.en.tsx 用同一套类名却
       没有 PAGE_CSS，导致该页代码块零样式。此处不再重复定义。 */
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
    .reg-card {
      padding: 24px;
      background: var(--bg-card);
      border: 1px solid var(--border);
      border-radius: var(--radius-sm);
      margin-bottom: 16px;
    }
    .reg-card h3 { font-size: 1rem; font-weight: 600; margin-bottom: 8px; color: var(--accent); }
    .reg-card p { font-size: 0.875rem; color: var(--text-secondary); line-height: 1.6; }
    @media (max-width: 900px) {
      .uc-grid { grid-template-columns: 1fr; }
      .uc-features { grid-template-columns: 1fr; }
    }
`;

export default function ContentUseCasesRwaTokenizationTW() {
  return (
    <>
      <style precedence="legacy-page" dangerouslySetInnerHTML={{ __html: "@layer legacy{" + PAGE_CSS + "}" }} />


    <section className="uc-hero fio-page-hero fio-art-hero">
      <div className="container">
        <Image className="editorial-hero-art" src="/art/use-case-rwa.webp" alt="" width={1024} height={900} priority />
        <div className="reveal">
          <p className="micro">應用場景</p>
          <h1 className="display">RWA<br /><span>代幣化控制</span></h1>
          <p className="lead" style={{ "maxWidth": "700px", "marginTop": "20px" }}>設計具有明確資格、司法轄區與轉帳控制的資產代幣化整合。將法律義務映射到實際的證明提供方、策略註冊表與覆蓋的合約呼叫。</p>
        </div>
      </div>
    </section>


    <section className="section" style={{ "paddingTop": "0" }}>
      <div className="container">
        <div className="uc-grid">
          <div className="reveal">
            <h2 className="h2">挑戰</h2>
            <p className="body-sm" style={{ "marginTop": "16px" }}>代幣化團隊必須確定每項資產與轉帳適用哪些法律及投資者規則。技術設計需要明確規則負責人、資格證據來源與更新流程。</p>
            <p className="body-sm" style={{ "marginTop": "16px" }}>鏈上註冊表可讓已批准的規則可供檢查，但它本身不能證明投資者資格、居住地或法律合規。提供方、撤銷、資料保護與部署治理仍是整合的一部分。</p>

            <h2 className="h2" style={{ "marginTop": "48px" }}>解決方案</h2>
            <ul className="uc-checklist" style={{ "marginTop": "16px" }}>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 按資產區分的策略識別碼與版本化司法轄區規則</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 在覆蓋的代幣呼叫中檢查資格證據</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 明確證明簽發、過期、撤銷與失敗行為</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 基於角色的策略管理與經審查的升級路徑</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 用於獨立審查的交易回執與策略引用</li>
            </ul>
          </div>
          <div className="reveal">
            <div className="uc-code fio-ticks">
              <div className="uc-code-header">
                <span>RWAToken.sol</span>
                <span>示意介面</span>
              </div>
              <pre tabIndex={0}><span className="comment">// Illustrative policy checks for covered token transfers</span>
{"\n"}<span className="kw">contract</span> <span className="type">RWAToken</span> <span className="kw">is</span> <span className="type">CompliantERC20</span> &#123;
{"\n"}
{"\n    "}<span className="kw">constructor</span>()
{"\n        "}<span className="type">CompliantERC20</span>(
{"\n            "}<span className="str">"Real Estate Token"</span>,
{"\n            "}<span className="str">"RET"</span>,
{"\n            "}<span className="num">18</span>,
{"\n            "}<span className="num">1_000_000</span> * <span className="num">1e18</span>
{"\n        "})
{"\n    "}&#123;&#125;
{"\n"}
{"\n    "}<span className="kw">function</span> <span className="func">_beforeTokenTransfer</span>(
{"\n        "}<span className="kw">address</span> from,
{"\n        "}<span className="kw">address</span> to,
{"\n        "}<span className="kw">uint256</span> amount
{"\n    "}) <span className="kw">internal override</span> &#123;
{"\n        "}<span className="comment">// Verify accredited investor status</span>
{"\n        "}<span className="kw">require</span>(
{"\n            "}fides.<span className="func">isAccredited</span>(to),
{"\n            "}<span className="str">"Recipient not accredited"</span>
{"\n        "});
{"\n"}
{"\n        "}<span className="comment">// Enforce jurisdiction restrictions</span>
{"\n        "}<span className="kw">require</span>(
{"\n            "}fides.<span className="func">isJurisdictionAllowed</span>(to),
{"\n            "}<span className="str">"Jurisdiction restricted"</span>
{"\n        "});
{"\n"}
{"\n        "}<span className="kw">super</span>.<span className="func">_beforeTokenTransfer</span>(from, to, amount);
{"\n    "}&#125;
{"\n"}&#125;</pre>
            </div>
          </div>
        </div>
      </div>
    </section>


    <section className="section bg-secondary">
      <div className="container">
        <div className="reveal section-intro">
          <p className="micro">策略映射</p>
          <h2 className="h2 section-title">將義務映射為技術控制</h2>
        </div>
        <div className="uc-features">
          <div className="uc-feature reveal">
            <h3>投資者資格規則</h3>
            <p>使用證明介面表示經過審查的資格決定。法律標準與提供方流程仍在合約之外。</p>
          </div>
          <div className="uc-feature reveal">
            <h3>按司法轄區設定策略</h3>
            <p>為每項資產與司法轄區分配經過審查的轉帳限制，並測試規則更新對處理中與未來轉帳的影響。</p>
          </div>
          <div className="uc-feature reveal">
            <h3>披露與報告介面</h3>
            <p>明確需要哪些事件、回執與鏈下報告。僅有公開證明未必滿足報告義務。</p>
          </div>
          <div className="uc-feature reveal">
            <h3>法律審查邊界</h3>
            <p>Reg D、Reg S、MiCA、MAS、瑞士 DLT 等框架需要按司法轄區分析。技術控制本身不構成合規。</p>
          </div>
        </div>

        <div style={{ "marginTop": "48px" }}>
          <div className="reg-card reveal">
            <h3>資格證明生命週期</h3>
            <p>整合具有明確簽發、驗證、過期與撤銷語義的證明提供方。在覆蓋的呼叫中驗證證明，並記錄整合使用的提供方與註冊表版本。</p>
          </div>
          <div className="reg-card reveal">
            <h3>司法轄區與元資料邊界</h3>
            <p>除非明確要求，不要將居住地與身份資料放入公開載荷。評估元資料洩露，並定義規則變化對現有持有者與待處理轉帳的影響。</p>
          </div>
          <div className="reg-card reveal">
            <h3>KYC 提供方整合</h3>
            <p>提供方可在註冊表寫入或引用資格證據，但仍需檢查錢包歸屬與證明有效性。直接合約呼叫、替代入口與資料不可用情況需要單獨測試。</p>
          </div>
        </div>
      </div>
    </section>


    <section className="section">
      <div className="container">
        <div className="cta-section reveal">
          <h2 className="h1">評估 RWA 整合</h2>
          <p>查看測試網合約、證明介面，以及你的資產與司法轄區所需的策略證據。</p>
          <div className="cta-buttons">
            <Link href="/tw/docs" className="btn btn-primary" prefetch={false}>閱讀文件</Link>
            <a href="mailto:contact@fidesorigin.com" className="btn btn-secondary">聯繫銷售</a>
          </div>
        </div>
      </div>
    </section>

    </>
  );
}
