/* Auto-generated from public/cn/blog/ofac-sanctions-screening-blockchain.html — do not edit by hand. */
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

export default function ContentBlogOfacSanctionsScreeningBlockchainCN() {
  return (
    <>
      <style precedence="legacy-page" dangerouslySetInnerHTML={{ __html: "@layer legacy{" + PAGE_CSS + "}" }} />

    <article className="blog-article">
      <div className="container">
        <div className="reveal">
          <p className="micro">博客 · 制裁</p>
          <h1>OFAC 制裁筛查</h1>
          <div className="blog-meta">
            <span>2026 年 7 月</span>
            <span className="tag">合规</span>
            <span>6 分钟阅读</span>
          </div>
        </div>

        <div className="blog-content reveal">
          <p>OFAC 制裁义务适用于美国人士及其他受美国管辖的主体。其他主体可能面临特定制裁项目的限制或制裁风险，需要独立法律分析。数字货币交易不会消除这些义务。因此，区块链集成应先分析管辖权、制裁项目、主体和交易，而不是宣称全球每个协议都承担完全相同的义务。</p>

          <h2>制裁名单不是完整的风险范围</h2>

          <p>OFAC 的虚拟货币指引介绍了 SDN 名单、其他 OFAC 制裁名单、客户尽职调查、交易筛查和基于风险的重新筛查。需要特别注意以下边界：</p>

          <ul>
            <li><strong>名单会动态变化：</strong>标识符、姓名和已公布的数字货币地址可能更新。应记录来源版本或获取时间，并定义更新与历史回查流程。</li>
            <li><strong>被封锁主体不限于已列名条目：</strong>根据 OFAC 的 50% 规则，一个实体如被一个或多个被封锁人士直接或间接、单独或合计持有 50% 或以上，即使未被单独列名，也会被视为被封锁实体。</li>
            <li><strong>钱包匹配不是完整的身份判断：</strong>需要调查潜在匹配、所有权、客户信息和交易背景。未命中已公布地址集合，并不能证明相关主体或交易已获授权。</li>
          </ul>

          <h2>设计分层筛查流程</h2>

          <ol>
            <li><strong>范围与责任：</strong>与专业法律顾问确定适用的制裁项目、禁止或获授权行为、责任主体和升级路径。</li>
            <li><strong>来源与匹配治理：</strong>记录名单来源、获取和更新责任人、模糊或标识符匹配、误报调查和基于风险的重新筛查。</li>
            <li><strong>决定与响应：</strong>定义何时允许、拒绝、封锁、升级或报告交易。封锁财产、拒绝交易和技术性隔离资金并不是可以互相替代的法律结果。</li>
            <li><strong>证据与复核：</strong>保留数据快照、决定理由、复核人员操作、相关客户与所有权证据，以及具体事实要求的许可、豁免或报告记录。</li>
          </ol>

          <h2>链上控制的作用与边界</h2>

          <p>代币或路由器可以在覆盖的合约调用中执行已配置的地址策略决定，但必须明确集成边界：</p>

          <ul>
            <li><strong>覆盖范围：</strong>测试实际入口、直接调用、替代路由、批量路径、开关状态和依赖不可用情况，不要宣称覆盖所有可能的交易路径。</li>
            <li><strong>决定出处：</strong>将事件或回执关联到注册表版本、策略版本、来源时间戳和受保护的链下案件记录。</li>
            <li><strong>运营控制：</strong>在适当的运营系统中保留所有权调查、客户尽职调查、区块链分析、案件复核、报告和许可流程。</li>
          </ul>

          <h2>与源码一致的 FidesOrigin 边界</h2>

          <p>FidesOrigin 的注册表与策略接口可以表示已配置的地址风险和制裁标记。CompliantStableCoin 源码根据本地策略与引擎开关，在覆盖的转账、铸造和销毁路径中调用控制。这些组件不会自主证明 OFAC 名单来源、判断 50% 规则下的所有权，也不会建立始终最新的 Chainlink Functions 集成。</p>

          <blockquote>FidesOrigin 可以执行已配置的地址策略决定并保留证据输入，但它不会确立 OFAC 管辖权、识别每个被封锁人士或保证制裁合规。</blockquote>

          <h2>实用审查顺序</h2>

          <p>先由法律顾问审查适用性矩阵，盘点数据来源和更新责任人，测试真实命中与误报，验证覆盖的执行路径和停用状态，并记录升级、报告和记录保存流程。当名单、所有权事实、产品或制裁项目变化时，应重新评估集成。</p>

          <h2>官方资料</h2>
          <ul>
            <li><a href="https://ofac.treasury.gov/media/913571/download" target="_blank" rel="noreferrer" className="source-link">OFAC：虚拟货币行业制裁合规指引</a></li>
            <li><a href="https://ofac.treasury.gov/faqs/topic/1626" target="_blank" rel="noreferrer" className="source-link">OFAC：虚拟货币问题，包括 FAQ 560</a></li>
            <li><a href="https://ofac.treasury.gov/faqs/all-faqs" target="_blank" rel="noreferrer" className="source-link">OFAC：常见问题与 50% 规则指引</a></li>
          </ul>

        </div>

      </div>
    </article>
  
      <BlogNav locale="cn" back="返回博客" prevLabel="上一篇" nextLabel="下一篇" prev={ { href: "/blog/travel-rule-on-chain", title: "" } } next={ { href: "/blog/hong-kong-stablecoin-license", title: "" } } />
    </>
  );
}
