/* Auto-generated from public/cn/use-cases/smart-wallet.html — do not edit by hand. */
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

export default function ContentUseCasesSmartWalletCN() {
  return (
    <>
      <style precedence="legacy-page" dangerouslySetInnerHTML={{ __html: "@layer legacy{" + PAGE_CSS + "}" }} />

    <section className="uc-hero fio-page-hero fio-art-hero">
      <div className="container">
        <Image className="editorial-hero-art" src="/art/use-case-smart-wallet.webp" alt="" width={1024} height={900} priority />
        <div className="reveal">
          <p className="micro">应用场景</p>
          <h1 className="display">智能钱包<br /><span>执行控制</span></h1>
          <p className="lead" style={{ "maxWidth": "700px", "marginTop": "20px" }}>将策略检查应用于示例钱包的直接执行与签名中继执行路径。覆盖范围由已实现的入口、已启用的钩子和本地策略决定，而非假定的 ERC-4337 集成。</p>
        </div>
      </div>
    </section>

    <section className="section" style={{ "paddingTop": "0" }}>
      <div className="container">
        <div className="uc-grid">
          <div className="reveal">
            <h2 className="h2">挑战</h2>
            <p className="body-sm" style={{ "marginTop": "16px" }}>智能钱包可以提供所有者直接调用、签名中继执行和批量操作。每个已实现的入口都需要明确的策略路径与失败行为。</p>
            <p className="body-sm" style={{ "marginTop": "16px" }}>仓库中的示例钱包并非 ERC-4337 账户验证实现。EntryPoint 适配器、Session Key 和委托权限需要独立源码、安全审查与测试。</p>

            <h2 className="h2" style={{ "marginTop": "48px" }}>解决方案</h2>
            <ul className="uc-checklist" style={{ "marginTop": "16px" }}>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 通过结构化 Operation 输入执行直接与签名中继操作</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 由所有者控制目标白名单、价值限额和每日代币限额</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 前置执行钩子失败会阻止适用操作；后置钩子失败不会回滚操作</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 示例钱包的合规引擎变更采用两天时间锁</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 明确的合规开关与针对部署的覆盖测试</li>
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
          <p className="micro">已实现示例</p>
          <h2 className="h2 section-title">执行路径与集成边界</h2>
        </div>
        <div className="uc-features">
          <div className="uc-feature reveal">
            <h3>直接与签名执行</h3>
            <p>示例源码提供所有者执行与 EIP-191 签名中继执行。防重放设计包括链 ID、钱包地址、nonce、salt 和截止时间。</p>
          </div>
          <div className="uc-feature reveal">
            <h3>结构化操作控制</h3>
            <p>Operation 输入包含目标、原生币价值、代币、代币数量和 calldata。具体检查哪些字段及调用语义由已配置的引擎决定。</p>
          </div>
          <div className="uc-feature reveal">
            <h3>所有者策略边界</h3>
            <p>示例支持目标白名单及交易或每日限额。合规启用开关与运营角色需要明确的治理。</p>
          </div>
          <div className="uc-feature reveal">
            <h3>ERC-4337 与委托边界</h3>
            <p>此处不宣称实现 EntryPoint 验证或 Session Key。这些能力需要单独实现与独立测试。</p>
          </div>
        </div>
      </div>
    </section>

    <section className="section">
      <div className="container">
        <div className="cta-section reveal">
          <h2 className="h1">评估智能钱包集成</h2>
          <p>查看示例源码，并测试部署所需的执行路径、角色、开关与证据。</p>
          <div className="cta-buttons">
            <a href="https://github.com/FintechGuy71/FidesOrigin/blob/main/apps/contracts/contracts/examples/CompliantSmartWalletBase.sol" target="_blank" rel="noreferrer" className="btn btn-primary">查看合约源码</a>
            <a href="mailto:contact@fidesorigin.com" className="btn btn-secondary">联系技术团队</a>
          </div>
        </div>
      </div>
    </section>

    </>
  );
}
