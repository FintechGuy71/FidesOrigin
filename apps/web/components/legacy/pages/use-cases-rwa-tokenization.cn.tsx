/* Auto-generated from public/cn/use-cases/rwa-tokenization.html — do not edit by hand. */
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

export default function ContentUseCasesRwaTokenizationCN() {
  return (
    <>
      <style precedence="legacy-page" dangerouslySetInnerHTML={{ __html: "@layer legacy{" + PAGE_CSS + "}" }} />


    <section className="uc-hero fio-page-hero fio-art-hero">
      <div className="container">
        <Image className="editorial-hero-art" src="/art/use-case-rwa.webp" alt="" width={1024} height={900} priority />
        <div className="reveal">
          <p className="micro">应用场景</p>
          <h1 className="display">RWA<br /><span>代币化控制</span></h1>
          <p className="lead" style={{ "maxWidth": "700px", "marginTop": "20px" }}>设计具有明确资格、司法辖区与转账控制的资产代币化集成。将法律义务映射到实际的证明提供方、策略注册表和覆盖的合约调用。</p>
        </div>
      </div>
    </section>


    <section className="section" style={{ "paddingTop": "0" }}>
      <div className="container">
        <div className="uc-grid">
          <div className="reveal">
            <h2 className="h2">挑战</h2>
            <p className="body-sm" style={{ "marginTop": "16px" }}>代币化团队必须确定每项资产和转账适用哪些法律与投资者规则。技术设计需要明确规则负责人、资格证据来源和更新流程。</p>
            <p className="body-sm" style={{ "marginTop": "16px" }}>链上注册表可以让已批准的规则可检查，但它本身不能证明投资者资格、居住地或法律合规。提供方、撤销、数据保护和部署治理仍是集成的一部分。</p>

            <h2 className="h2" style={{ "marginTop": "48px" }}>解决方案</h2>
            <ul className="uc-checklist" style={{ "marginTop": "16px" }}>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 按资产区分的策略标识与版本化司法辖区规则</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 在覆盖的代币调用中检查资格证据</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 明确证明签发、过期、撤销和失败行为</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 基于角色的策略管理与经审查的升级路径</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 用于独立审查的交易回执与策略引用</li>
            </ul>
          </div>
          <div className="reveal">
            <div className="uc-code fio-ticks">
              <div className="uc-code-header">
                <span>RWAToken.sol</span>
                <span>示意接口</span>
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
          <h2 className="h2 section-title">将义务映射为技术控制</h2>
        </div>
        <div className="uc-features">
          <div className="uc-feature reveal">
            <h3>投资者资格规则</h3>
            <p>使用证明接口表示经过审查的资格决定。法律标准与提供方流程仍在合约之外。</p>
          </div>
          <div className="uc-feature reveal">
            <h3>按司法辖区设置策略</h3>
            <p>为每项资产和司法辖区分配经过审查的转账限制，并测试规则更新对处理中和未来转账的影响。</p>
          </div>
          <div className="uc-feature reveal">
            <h3>披露与报告接口</h3>
            <p>明确需要哪些事件、回执和链下报告。仅有公开证明未必满足报告义务。</p>
          </div>
          <div className="uc-feature reveal">
            <h3>法律审查边界</h3>
            <p>Reg D、Reg S、MiCA、MAS、瑞士 DLT 等框架需要按司法辖区分析。技术控制本身不构成合规。</p>
          </div>
        </div>

        <div style={{ "marginTop": "48px" }}>
          <div className="reg-card reveal">
            <h3>资格证明生命周期</h3>
            <p>集成具有明确签发、验证、过期和撤销语义的证明提供方。在覆盖的调用中验证证明，并记录集成使用的提供方和注册表版本。</p>
          </div>
          <div className="reg-card reveal">
            <h3>司法辖区与元数据边界</h3>
            <p>除非明确要求，不要将居住地与身份数据放入公开载荷。评估元数据泄露，并定义规则变化对现有持有者和待处理转账的影响。</p>
          </div>
          <div className="reg-card reveal">
            <h3>KYC 提供方集成</h3>
            <p>提供方可以在注册表写入或引用资格证据，但仍需检查钱包归属与证明有效性。直接合约调用、替代入口和数据不可用情况需要单独测试。</p>
          </div>
        </div>
      </div>
    </section>


    <section className="section">
      <div className="container">
        <div className="cta-section reveal">
          <h2 className="h1">评估 RWA 集成</h2>
          <p>查看测试网合约、证明接口，以及你的资产和司法辖区所需的策略证据。</p>
          <div className="cta-buttons">
            <Link href="/cn/docs" className="btn btn-primary" prefetch={false}>阅读文档</Link>
            <a href="mailto:contact@fidesorigin.com" className="btn btn-secondary">联系销售</a>
          </div>
        </div>
      </div>
    </section>

    </>
  );
}
