/* Auto-generated from public/cn/blog/mica-stablecoin-compliance.html — do not edit by hand. */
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

export default function ContentBlogMicaStablecoinComplianceCN() {
  return (
    <>
      <style precedence="legacy-page" dangerouslySetInnerHTML={{ __html: "@layer legacy{" + PAGE_CSS + "}" }} />

    <article className="blog-article">
      <div className="container">
        <div className="reveal">
          <p className="micro">博客 · 监管</p>
          <h1>MiCA 稳定币监管</h1>
          <div className="blog-meta">
            <span>2026 年 7 月</span>
            <span className="tag">监管</span>
            <span>6 分钟阅读</span>
          </div>
        </div>

        <div className="blog-content reveal">
          <p>欧盟第 2023/1114 号条例，即《加密资产市场条例》（MiCA），为资产参考代币（ART）和电子货币代币（EMT）建立了不同制度。架构设计之前必须先完成分类。ART 不是 EMT，它通过参考其他价值、权利或其组合来维持稳定价值；EMT 则参考单一官方货币。分析还应检查适用的排除条款及其他金融服务法律。</p>

          <h2>ART 与 EMT 的义务并不相同</h2>

          <p>用一份清单把相同的授权、储备和赎回规则套用到所有稳定币，会产生误导：</p>

          <ul>
            <li><strong>ART：</strong>适用范围内的发行方需要相应授权，并满足治理、披露、自有资金及始终维持储备资产等要求。第 39 条规定持续赎回权；根据发行方的详细政策，赎回以相当于参考资产市场价值的资金支付，或交付参考资产，并非普遍承诺按面值赎回。</li>
            <li><strong>EMT：</strong>发行方必须是获授权的信用机构或电子货币机构。适用规则包括收到资金时按面值发行、持有人可随时按面值赎回，以及白皮书、资金保障、投资和其他义务。</li>
            <li><strong>持续监管：</strong>治理、报告、恢复与赎回计划以及“重要性”评估可能增加要求。ESMA、EBA 和各成员国主管机关承担不同角色。</li>
          </ul>

          <h2>不要把 MiCA 写成指定技术栈</h2>

          <p>法律义务需要有证据支持的实现，但本文概括的条款并未普遍指定某个供应商、预言机或转账筛查模式：</p>

          <ol>
            <li><strong>没有统一的链上筛查规则：</strong>不要宣称 MiCA 要求每笔代币转账都接受确定性的链上筛查。反洗钱／反恐融资、限制措施控制和信息传输义务需要各自的法律与运营分析。</li>
            <li><strong>没有指定的储备证明产品：</strong>不要把 Chainlink Proof of Reserve 或每日链上证明描述为 MiCA 的统一要求。储备构成、估值、托管、报告和鉴证需要符合代币分类与适用规则的证据。</li>
            <li><strong>没有通用的发行方 CASP 牌照：</strong>不要把 ART 或 EMT 发行简化为一句“需要 CASP 牌照”。发行方身份、活动、代币分类和主管机关共同决定授权路径。</li>
          </ol>

          <h2>建立证据架构，而不是贴上合规标签</h2>

          <p>有效的实现应将每项经审查义务映射到责任人、控制和可供独立审查的证据：</p>

          <ul>
            <li><strong>分类与授权记录：</strong>在代币合约之外保留法律分析、实体许可、白皮书版本和监管往来记录。</li>
            <li><strong>储备与赎回证据：</strong>将代币供应量与托管、银行、估值、会计和鉴证记录核对，并保留赎回政策、请求、结算记录、例外及恢复或赎回计划。</li>
            <li><strong>代币控制证据：</strong>明确实际覆盖的入口、角色、策略版本、开关状态、风险数据来源和测试结果。事件与回执补充受保护的运营记录，但不会取代这些记录。</li>
          </ul>

          <h2>与源码一致的 FidesOrigin 范围</h2>

          <p>CompliantStableCoin 源码在 <code>_update</code> 中实现覆盖的转账检查，并提供独立的铸造与销毁钩子、角色管理、本地限额与接收方 KYC 设置，以及相互独立的引擎和本地策略开关。转账后钩子不会阻断转账。这些行为可以支持经过审查的集成，但不构成储备会计、赎回运营或 MiCA 授权材料。</p>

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

          <blockquote>FidesOrigin 可以帮助执行经审查的代币策略并生成证据输入，但它不会为资产分类、取得授权、证明储备资产或认证 MiCA 合规。</blockquote>

          <h2>实用审查顺序</h2>

          <p>先由法律顾问审查 ART／EMT 分类并建立义务矩阵，确认发行方与服务提供商角色，梳理储备和赎回流程，再配置并测试实际已实现的技术控制。独立核对链上与链下证据，并持续关注 EBA、ESMA 的现行资料与登记册。</p>

          <h2>官方资料</h2>
          <ul>
            <li><a href="https://eur-lex.europa.eu/eli/reg/2023/1114/oj/eng" target="_blank" rel="noreferrer" className="source-link">EUR-Lex：欧盟第 2023/1114 号条例（MiCA）</a></li>
            <li><a href="https://eur-lex.europa.eu/EN/legal-content/summary/european-crypto-assets-regulation-mica.html" target="_blank" rel="noreferrer" className="source-link">EUR-Lex：欧盟加密资产监管条例摘要</a></li>
            <li><a href="https://www.eba.europa.eu/regulation-and-policy/asset-referenced-and-e-money-tokens-mica" target="_blank" rel="noreferrer" className="source-link">EBA：MiCA 下的资产参考代币与电子货币代币</a></li>
            <li><a href="https://www.esma.europa.eu/esmas-activities/digital-finance-and-innovation/markets-crypto-assets-regulation-mica" target="_blank" rel="noreferrer" className="source-link">ESMA：MiCA 实施措施与登记册</a></li>
          </ul>

        </div>

      </div>
    </article>
  
      <BlogNav locale="cn" back="返回博客" prevLabel="上一篇" nextLabel="下一篇" prev={ { href: "/blog/hong-kong-stablecoin-license", title: "" } } next={ { href: "/blog/why-on-chain-compliance", title: "为何链上：API 合规模式的终结" } } />
    </>
  );
}
