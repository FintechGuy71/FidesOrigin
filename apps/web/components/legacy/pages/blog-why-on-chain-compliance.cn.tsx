/* Auto-generated from public/cn/blog/why-on-chain-compliance.html — do not edit by hand. */
import Link from "next/link";
import BlogNav from "../BlogNav";

const PAGE_CSS = `
.blog-hero {
      position: relative;
      padding: 160px 0 40px;
      overflow: hidden;
    }
    .blog-hero .glow {
      position: absolute;
      border-radius: 50%;
      filter: blur(100px);
      opacity: 0.08;
      pointer-events: none;
    }
    .blog-hero .glow-1 {
      width: 400px; height: 400px;
      background: var(--accent);
      top: -100px; right: -100px;
    }
    .blog-hero-content {
      position: relative;
      z-index: var(--z-content);
    }
    .blog-hero .display {
      font-size: clamp(2rem, 4.5vw, 3.2rem);
      font-weight: 700;
      line-height: 1.1;
      letter-spacing: -0.03em;
    }
    .blog-hero .display span {
      background: linear-gradient(135deg, var(--gold-bright) 0%, var(--fio-gold-2) 55%, var(--gold) 100%);
      -webkit-background-clip: text;
      -webkit-text-fill-color: transparent;
      background-clip: text;
    }
    .hr-fade {
      height: 1px;
      background: linear-gradient(90deg, transparent, var(--fio-border-light), transparent);
      margin: 0 auto;
      max-width: 800px;
    }
    .article {
      font-size: 1rem;
      line-height: 1.75;
      color: var(--text-secondary);
    }
    .article p { margin-bottom: 1.5rem; }
    .article h2 {
      color: var(--text);
      font-size: 1.5rem;
      font-weight: 600;
      margin-top: 2.5rem;
      margin-bottom: 1rem;
      letter-spacing: -0.02em;
    }
    .article h3 {
      color: var(--text);
      font-size: 1.125rem;
      font-weight: 600;
      margin-top: 2rem;
      margin-bottom: 0.75rem;
      letter-spacing: -0.01em;
    }
    .article ul { margin-bottom: 1.5rem; padding-left: 1.5rem; }
    .article ul li { margin-bottom: 0.5rem; }
    .article a { color: var(--accent); text-decoration: none; }
    .article a:hover { text-decoration: underline; }
    .article blockquote {
      border-left: 2px solid var(--accent);
      padding-left: 1.25rem;
      margin: 1.5rem 0;
      color: var(--text);
      font-weight: 500;
    }
    .article strong { color: var(--text); font-weight: 600; }
    .article em { color: var(--accent); font-style: italic; }
    .article .callout {
      background: var(--bg-card);
      border: 1px solid var(--border);
      border-radius: var(--radius-sm);
      padding: 1.25rem 1.5rem;
      margin: 1.5rem 0;
    }
    .article .callout p:last-child { margin-bottom: 0; }
    .blog-code-block {
      background: var(--bg-card);
      border: 1px solid var(--border);
      border-radius: var(--radius-sm);
      overflow: hidden;
      margin: 1.5rem 0;
    }
    .blog-code-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 0.5rem 1rem;
      background: var(--bg-elevated);
      border-bottom: 1px solid var(--border);
      font-size: 0.8rem;
      color: var(--text-muted);
      font-family: var(--font-mono);
    }
    .blog-code-body {
      padding: 1rem;
      overflow-x: auto;
    }
    .blog-code-body pre {
      font-family: var(--font-mono);
      font-size: 0.8rem;
      line-height: 1.7;
      color: var(--text-secondary);
      margin: 0;
    }
    .tk-keyword { color: var(--code-kw); }
    .tk-type { color: var(--code-type); }
    .tk-func { color: var(--code-func); }
    .tk-comment { color: var(--code-comment); }
    .tk-string { color: var(--code-str); }
    .blog-cta {
      text-align: center;
      padding: 80px 40px;
    }
    .blog-cta .btn-primary {
      background: var(--accent);
      color: var(--bg);
      box-shadow: none;
    }
    .blog-cta .btn-primary:hover {
      background: var(--gold);
      transform: translateY(-1px);
    }
    @media (max-width: 600px) {
      .blog-hero { padding: 120px 0 30px; }
      .blog-code-body pre { white-space: pre-wrap; word-break: break-all; }
    }
`;

export default function ContentBlogWhyOnChainComplianceCN() {
  return (
    <>
      <style precedence="legacy-page" dangerouslySetInnerHTML={{ __html: "@layer legacy{" + PAGE_CSS + "}" }} />


    <section className="blog-hero fio-page-hero">
      <div className="glow glow-1"></div>
      <div className="container blog-hero-content">
        <div className="reveal">
          <p className="micro">博客 — 2026 年 6 月 ·  · 约 3 分钟阅读</p>
          <h1 className="display">为何链上：<br /><span>API 合规模式的终结</span></h1>
          <p className="lead" style={{ "maxWidth": "600px", "marginTop": "20px" }}>现在所有做加密合规的人，都在犯同一个架构错误。他们在做错的事，而且他们自己也知道。</p>
        </div>
      </div>
    </section>

    <div className="hr-fade"></div>


    <article className="article container" style={{ "maxWidth": "720px", "paddingTop": "60px", "paddingBottom": "60px" }}>
      <p>有一件事没人愿意说出口：今天所有主流的加密合规方案，都建立在一个根本错误的 premise 之上。你发起一笔交易，它打到某个中心化 API，那个 API 去弗吉尼亚的某个数据库查一下，然后——希望如此，最终——告诉你这笔转账该不该拦。</p>

      <p>想一秒钟。区块链的全部承诺就是<em>去中心化、透明、抗审查</em>。而你的合规方案是弗吉尼亚的一个中心化 API。</p>

      <p>这不是功能。这是你要花钱买的 bug。</p>

      <p>我不是说做这些系统的人傻。Chainalysis、Elliptic、TRM——他们有聪明的工程师，也有好的数据。但他们用错了架构来解决错的问题。他们想把 Web2 的合规硬套到 Web3 的基础设施上，结果造出一个弗兰肯斯坦，两边最糟糕的东西它都继承了。</p>

      <h2>API 模式是错的</h2>

      <p>我们来具体说说 API 模式为什么错，因为空泛的批评没用。</p>

      <p><strong>延迟。</strong>每一次 API 调用都会在交易流程中增加毫秒，有时是秒。在 DeFi 里，这就是永恒。MEV 机器人不会等你合规 API 响应。DEX 上换代币的用户也不会。延迟不只是烦人——它是经济层面的破坏。你在要求一个为即时确定性设计的系统停下来，等弗吉尼亚阿什本的人查一条数据库记录。</p>

      <p><strong>单点故障。</strong>API 挂了怎么办？你的合规服务商宕机了怎么办？他们的 DNS 挂了？他们的限流触发了？我见过——一家大交易所因为 KYT 供应商的 API 挂了，不得不暂停提现。整个合规栈就是一个包在 SLA 里的单点故障。SLA 在上线时屁用没有。</p>

      <p><strong>信任假设。</strong>你得相信 API 返回的是正确答案。相信数据库是最新的。相信供应商没被黑。相信响应在传输过程中没被篡改。在一个"无需信任"就是全部意义的世界里，你搭了一个合规系统，要求你完全信任第三方。而且关于合规这块，它不是"无需信任"——它是<em>特别</em>需要信任。</p>

      <p><strong>绕过路径。</strong>API 检查发生在交易<em>外围</em>，而不是<em>内部</em>。如果 API 说"拦"，前端可以直接……不拦。智能合约不知道。区块链不知道。合规检查只是一个建议，不是规则。一个有决心的参与者完全可以绕过它。这种事我们见多了——制裁筛查只适用于用户看到的界面，不适用于底层智能合约。这是表演。</p>

      <p>Chainalysis KYT 是典型例子。它的工作方式是：你的交易打到你的后端，你的后端调用 Chainalysis，Chainalysis 返回结果，你的后端决定怎么做。区块链是最后一个知道的。合规层是一个 gatekeeper，住在它本该保护的系统之外。</p>

      <p>然后还有 Chainlink Functions。比纯 API 好一些，但仍然错。它推的是预言机模式：你发起请求，预言机网络抓取数据，预言机把数据返回到链上。但现在你在付预言机 gas，等预言机延迟，还要信任预言机网络的安全模型。这是改进，但仍然是往返。合规检查不是执行环境的原生部分。它是一个访客。</p>

      <h2>更合适的模式：链上原生执行</h2>

      <p>对已集成的代币或协议，风险数据与策略评估可以共享交易的执行上下文，从而在执行路径中省去单独的链下 API 请求。这不会消除区块确认时间、数据更新延迟，也不会免除对上游数据来源的评估。</p>

      <p>集成合约检查接收方时，未通过的策略评估可以使转账回滚，或进入明确的控制流程。这些结果属于同一笔原子交易，并可基于相同链上状态独立复现。</p>

      <p>需要关注五项工程属性：</p>

      <p><strong>1. 确定性执行。</strong>相同的链上状态与交易输入产生相同结果。风险数据仍可能在区块之间更新，因此集成方必须定义时效与更新策略，不能假设档案永久不变。</p>

      <p><strong>2. 无独立链下请求。</strong>集成合约在执行时读取已有链上状态，无需发起 HTTP 请求。但 gas、区块确认、RPC 可用性与预言机同步仍须计入性能和可靠性模型。</p>

      <p><strong>3. 明确的执行边界。</strong>在正确集成的调用中，检查失败会导致回滚。保护仅覆盖实际调用策略的入口；其他入口与未集成合约仍需单独审查。</p>

      <p><strong>4. 可验证的执行证据。</strong>交易回执与已实现的事件提供可审计的调用记录，但不能替代法律分析、组织控制、源数据审查或独立安全评估。</p>

      <p><strong>5. 合约级集成。</strong>代币、钱包与其他协议可以调用相同的注册表和策略接口。集成仍需要访问控制、升级、故障模式与覆盖范围测试。</p>

      <div className="callout">
        <p><strong>类比：</strong>API 筛查把检查放在独立服务中，集成的链上执行更像交易内部的数据库约束。这个类比说明的是执行边界，并不表示所有可能的系统路径都会自动受到保护。</p>
      </div>

      <p>这是从外部筛查依赖走向执行层控制的转变，其价值取决于正确集成、数据时效与明确的故障处理。</p>

      <h2>FidesOrigin 怎么做</h2>

      <p>FidesOrigin 就是基于这个原则构建的。风险数据同步到链上。策略引擎是智能合约。评估发生在转账 hook 里。</p>

      <p>实践上是这样的。你有一个稳定币。你希望每笔转账都经过制裁名单和风险画像的筛查。你继承合规合约。你重写 <code>_update</code> hook。在那个 hook 里，你调用链上风险引擎。如果转账违反了策略，交易回滚。就这样。</p>

      <div className="blog-code-block">
        <div className="blog-code-header">
          <span>CompliantStableCoin.sol</span>
          <span>Solidity 0.8.26</span>
        </div>
        <div className="blog-code-body">
<pre tabIndex={0}><span className="tk-comment">// 你的稳定币继承链上风险筛查</span>
{"\n"}<span className="tk-keyword">contract</span> <span className="tk-type">CompliantStableCoin</span> <span className="tk-keyword">is</span> <span className="tk-type">ERC20</span>, <span className="tk-type">IFidesCompliance</span> &#123;
{"\n"}
{"\n    "}<span className="tk-keyword">function</span> <span className="tk-func">_update</span>(
{"\n        "}<span className="tk-keyword">address</span> from, <span className="tk-keyword">address</span> to,
{"\n        "}<span className="tk-keyword">uint256</span> amount
{"\n    "}) <span className="tk-keyword">internal override</span> &#123;
{"\n        "}<span className="tk-comment">// 在转账执行前评估</span>
{"\n        "}(<span className="tk-keyword">bool</span> allowed, <span className="tk-keyword">uint256</span> risk) =
{"\n            "}fides.<span className="tk-func">evaluateTransaction</span>(
{"\n                "}from, to, amount, <span className="tk-keyword">address</span>(<span className="tk-keyword">this</span>)
{"\n            "});
{"\n"}
{"\n        "}<span className="tk-keyword">if</span> (!allowed)
{"\n            "}<span className="tk-keyword">revert</span> <span className="tk-func">ComplianceViolation</span>(from, to, risk);
{"\n"}
{"\n        "}<span className="tk-keyword">super</span>.<span className="tk-func">_update</span>(from, to, amount);
{"\n    "}&#125;
{"\n"}&#125;</pre>
        </div>
      </div>

      <p>没有 API key。没有限流。没有服务依赖。合规逻辑和转账本身在同一个执行上下文里。交易要么合法，要么不合法。没有"也许"。</p>

      <p>数据层按计划刷新支持的数据源。同步是后台流程，不是交易执行期间的链下请求。集成交易读取当前链上状态；其证据时效取决于最近一次已确认更新。</p>

      <p>这是<em>问</em>和<em>知道</em>的区别。API 模式问。链上模式知道。</p>

      <h2>定义这个品类：链上风险执行</h2>

      <p>我们需要一个新名字。"合规 API"是错的。"基于预言机的合规"是错的。我们在构建的是<em>链上风险执行</em>。</p>

      <p>风险执行，不是风险筛查。筛查是你看着什么东西然后决定。执行是系统自己决定。筛查是可选的。执行是强制的。</p>

      <p>链上，不是链下。不是混合。不是桥接。执行逻辑运行在被它治理的交易的同一层。风险数据是共识数据。策略执行是共识执行。结果是共识事实。</p>

      <p>这是一个新品类。它不会完全取代合规 API——调查工具、取证分析和报告永远有需求。但对于实时转账策略的执行，API 是错的工具。它们是方枘圆凿，而且这个洞每天都在变大。</p>

      <p>真正重要的平台——稳定币发行方、智能合约钱包、RWA 代币化、代理支付轨道——无法承受为核心风险控制依赖外部 API。一个每笔转账都要停下来等 KYT 响应的稳定币，不是稳定币。它是 banking API 多此一举。一个把合规委托给第三方服务的智能钱包，不是智能钱包。它是带后门的界面。</p>

      <p>未来是合约自己执行规则。协议自己筛查交易。钱包不需要请求许可，因为它们已经知道答案。</p>

      <p>FidesOrigin 为集成交易构建链上风险引擎：确定性执行、可验证证据、明确的覆盖边界，并在覆盖的执行路径中省去独立链下请求。</p>

      <p>如果你在构建下一代链上金融，你不需要一个合规供应商。你需要一个合规协议。</p>

      <p>加密合规的 API 时代正在终结。执行时代正在开始。</p>
    </article>

    <div className="hr-fade"></div>


    <section className="blog-cta">
      <div className="container" style={{ "maxWidth": "600px" }}>
        <h2 className="h2" style={{ "marginBottom": "16px" }}>构建链上风险执行</h2>
        <p className="lead" style={{ "marginBottom": "32px" }}>FidesOrigin 是一个原生链上风险引擎，面向稳定币、智能钱包、RWA 平台和代理支付轨道。</p>
        <div style={{ "display": "flex", "gap": "12px", "justifyContent": "center", "flexWrap": "wrap" }}>
          <Link href="/cn" className="btn btn-primary" prefetch={false}>
            探索 FidesOrigin
            <svg width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2"><path d="M5 12l5-5-5-5" /></svg>
          </Link>
          <a href="mailto:contact@fidesorigin.com" className="btn btn-secondary">联系我们</a>
        </div>
      </div>
    </section>

      <BlogNav locale="cn" back="返回博客" prevLabel="上一篇" nextLabel="下一篇" prev={ { href: "/blog/mica-stablecoin-compliance", title: "" } }  />
    </>
  );
}
