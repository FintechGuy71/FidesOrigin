/* Auto-generated from public/cn/use-cases/stablecoin-compliance.html — do not edit by hand. */
import Image from "next/image";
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

export default function ContentUseCasesStablecoinComplianceCN() {
  return (
    <>
      <style precedence="legacy-page" dangerouslySetInnerHTML={{ __html: "@layer legacy{" + PAGE_CSS + "}" }} />

    
    <section className="uc-hero">
      <div className="container">
        <Image className="editorial-hero-art" src="/art/use-case-stablecoin.webp" alt="" width={1024} height={900} priority />
        <div className="reveal">
          <p className="micro">应用场景</p>
          <h1 className="display">稳定币<span>合规</span></h1>
          <p className="lead" style={{ "maxWidth": "700px", "marginTop": "20px" }}>通过确定性的链上风险筛查构建合规稳定币。满足 MiCA、中国香港及全球监管要求，且不牺牲去中心化。</p>
        </div>
      </div>
    </section>

    
    <section className="section" style={{ "paddingTop": "0" }}>
      <div className="container">
        <div className="uc-grid">
          <div className="reveal">
            <h2 className="h2">挑战</h2>
            <p className="body-sm" style={{ "marginTop": "16px" }}>稳定币发行方面临一个关键困境：如何在遵守 OFAC 制裁、FATF 旅行规则以及 MiCA 等新兴法规的同时，不引入有悖区块链初衷的中心化或链下依赖。</p>
            <p className="body-sm" style={{ "marginTop": "16px" }}>传统方案依赖基于 API 的筛查，会带来延迟、单点故障与信任假设。监管方正越来越要求证明合规是<strong>确定性且可审计</strong>的。</p>

            <h2 className="h2" style={{ "marginTop": "48px" }}>解决方案</h2>
            <ul className="uc-checklist" style={{ "marginTop": "16px" }}>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 每笔转账均进行链上 OFAC/UN 制裁筛查</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 智能合约层面的确定性策略执行</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 隔离金库，用于托管可疑交易</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 通过 Chainlink Functions 实时更新风险画像</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 面向监管方的完整审计留痕</li>
            </ul>
          </div>
          <div className="reveal">
            <div className="uc-code fio-ticks">
              <div className="uc-code-header">
                <span>CompliantStableCoin.sol</span>
                <span>Solidity 0.8.26</span>
              </div>
              <pre><span className="comment">// Inherit CompliantStableCoin for automatic screening</span>
{"\n"}<span className="kw">contract</span> <span className="type">MyStableCoin</span> <span className="kw">is</span> <span className="type">CompliantStableCoin</span> &#123;
{"\n"}
{"\n    "}<span className="kw">constructor</span>()
{"\n        "}<span className="type">CompliantStableCoin</span>(
{"\n            "}<span className="str">"MyStable"</span>,      <span className="comment">// name</span>
{"\n            "}<span className="str">"MST"</span>,           <span className="comment">// symbol</span>
{"\n            "}<span className="num">6</span>,               <span className="comment">// decimals</span>
{"\n            "}<span className="num">100_000_000</span> * <span className="num">1e6</span> <span className="comment">// max supply</span>
{"\n        "})
{"\n    "}&#123;
{"\n        "}<span className="comment">// Configure policies</span>
{"\n        "}_setMaxTransferAmount(<span className="num">100_000</span> * <span className="num">1e6</span>);
{"\n        "}_requireKYC(<span className="kw">true</span>);
{"\n    "}&#125;
{"\n"}
{"\n    "}<span className="comment">// Every transfer is automatically screened</span>
{"\n    "}<span className="comment">// against on-chain risk profiles</span>
{"\n"}&#125;</pre>
            </div>
          </div>
        </div>
      </div>
    </section>

    
    <section className="section bg-secondary">
      <div className="container">
        <div className="reveal section-intro">
          <p className="micro">核心能力</p>
          <h2 className="h2 section-title">为受监管的稳定币而生</h2>
        </div>
        <div className="uc-features">
          <div className="uc-feature reveal">
            <h3>MiCA 就绪</h3>
            <p>通过链上储备金认证与交易筛查，满足欧盟《加密资产市场法规》（MiCA）的要求。</p>
          </div>
          <div className="uc-feature reveal">
            <h3>中国香港牌照</h3>
            <p>符合 HKMA 稳定币发行方要求，包括实时制裁筛查与审计留痕。</p>
          </div>
          <div className="uc-feature reveal">
            <h3>OFAC 筛查</h3>
            <p>每笔转账均核验 SDN 名单，并通过去中心化预言机网络自主更新。</p>
          </div>
          <div className="uc-feature reveal">
            <h3>FATF 旅行规则</h3>
            <p>内置 VASP 验证与汇款人/收款人数据处理，支持跨境转账。</p>
          </div>
        </div>
      </div>
    </section>

    
    <section className="section">
      <div className="container">
        <div className="cta-section reveal">
          <h2 className="h1">准备好构建合规稳定币了吗？</h2>
          <p>获取我们的 SDK、测试网部署与合规文档。</p>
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
