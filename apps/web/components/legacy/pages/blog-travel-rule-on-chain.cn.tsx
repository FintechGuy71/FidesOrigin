/* Auto-generated from public/cn/blog/travel-rule-on-chain.html — do not edit by hand. */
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

export default function ContentBlogTravelRuleOnChainCN() {
  return (
    <>
      <style precedence="legacy-page" dangerouslySetInnerHTML={{ __html: "@layer legacy{" + PAGE_CSS + "}" }} />

      <article className="blog-article">
        <div className="container">
          <div className="reveal">
            <p className="micro">博客 · 监管</p>
            <h1>旅行规则架构</h1>
            <div className="blog-meta">
              <span>2026 年 8 月</span>
              <span className="tag">监管</span>
              <span>5 分钟阅读</span>
            </div>
          </div>

          <div className="blog-content reveal">
            <p>FATF 第 16 号建议及其虚拟资产指引要求覆盖的 VASP 和其他义务主体获取、持有并传输指定的汇款人与收款人信息。司法辖区可以对某些虚拟资产转账采用最高 1,000 美元／欧元的微量交易门槛，但这不是全球统一豁免。具体实施、监管和记录保存义务仍因辖区而异。</p>

            <p>对于适用范围内的欧盟转账，欧盟第 2023/1113 号条例，即《资金转移条例》（TFR），在加密资产服务提供商（CASP）参与时适用信息要求，包括境内低额加密资产转账。条例对自托管地址另有规定。MiCA 与 TFR 是不同的法律工具，不应混为同一义务。</p>

            <h2>先确定法律适用范围，再设计转账钩子</h2>

            <p>旅行规则主要是义务主体之间的信息与交易对手流程。代币合约本身无法确定法律适用范围。集成审查至少应区分三项工作：</p>

            <ul>
              <li><strong>所需信息：</strong>确定适用框架要求的汇款人、收款人字段、验证义务与例外。</li>
              <li><strong>安全交换：</strong>按规定在转账前或转账同时通过适当渠道传输信息。欧盟规则并不要求把个人信息直接嵌入公开账本载荷。</li>
              <li><strong>治理与记录：</strong>明确交易对手尽职调查、信息缺失处理、访问控制、保存期限与数据保护责任。</li>
            </ul>

            <h2>仅依赖 API 的流程需要哪些明确控制</h2>

            <p>仅依赖双边 API 消息的流程仍须处理区块链结算与自托管钱包。工程团队需要回答以下具体问题：</p>

            <ol>
              <li><strong>执行顺序：</strong>定义授权、信息交换和结算何时发生。测量实际服务与网络延迟，不要假设统一的确认时间。</li>
              <li><strong>钱包与交易对手边界：</strong>确定何时有 VASP 或 CASP 参与、适用哪些自托管钱包规则，以及如何处理所有权或控制权证据。</li>
              <li><strong>证据完整性：</strong>通过访问控制与完整性措施保护链下记录。链上事件可以补充所需记录，但不会自动取代这些记录。</li>
            </ol>

            <h2>分层控制模式</h2>

            <p>链上控制适合执行经过审查的策略，同时避免公开不必要的个人数据：</p>

            <ul>
              <li><strong>资格证明：</strong>引用经过审查的声明，并明确签发方、过期、撤销和钱包归属语义。</li>
              <li><strong>覆盖调用的策略检查：</strong>在集成实际覆盖的代币或路由路径中评估已配置规则，并测试直接调用、替代入口、开关停用和依赖不可用情况。</li>
              <li><strong>证据引用：</strong>将事件与交易回执关联到策略版本和受保护的链下记录，而不公开身份证件或旅行规则载荷。</li>
            </ul>

            <blockquote>链上控制可以执行覆盖范围内的转账策略，但它们本身并不满足旅行规则的信息交换或其他法律义务。</blockquote>

            <h2>评估 FidesOrigin 集成</h2>

            <p>从已实现的接口开始。CompliantStableCoin 源码在 <code>_update</code> 中定义覆盖的转账逻辑，并提供独立的铸造与销毁钩子、本地策略设置和引擎启用开关。审查时应核对已配置的注册表、数据来源、策略角色，以及转账后钩子失败不阻断转账的行为。</p>

            <p>事件与回执可以为集成提供证据输入。VASP 消息交换、交易对手尽职调查、个人数据处理和按辖区报告仍是独立工作。在将任何部署描述为合规之前，应先记录这些边界。</p>

            <h2>官方资料</h2>
            <ul>
              <li><a href="https://www.fatf-gafi.org/content/dam/fatf/documents/recommendations/Updated-Guidance-VA-VASP.pdf" target="_blank" rel="noreferrer" className="source-link">FATF：虚拟资产与 VASP 风险为本方法更新指引</a></li>
              <li><a href="https://www.fatf-gafi.org/en/publications/Fatfrecommendations/update-Recommendation-16-payment-transparency-june-2025.html" target="_blank" rel="noreferrer" className="source-link">FATF：2025 年 6 月第 16 号建议修订（合规期限为 2030 年）</a></li>
              <li><a href="https://eur-lex.europa.eu/eli/reg/2023/1113/oj/eng" target="_blank" rel="noreferrer" className="source-link">欧盟：第 2023/1113 号条例（TFR）</a></li>
            </ul>

          </div>

        </div>
      </article>
      <BlogNav locale="cn" back="返回博客" prevLabel="上一篇" nextLabel="下一篇"  next={ { href: "/blog/ofac-sanctions-screening-blockchain", title: "" } } />
    </>
  );
}
