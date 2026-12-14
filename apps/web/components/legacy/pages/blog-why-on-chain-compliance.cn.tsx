import ArticleCover from "@/components/legacy/ArticleCover";
import Link from "next/link";
import BlogNav from "../BlogNav";

export default function ContentBlogWhyOnChainComplianceCN() {
  return (
    <>
      <ArticleCover slug="why-on-chain-compliance">
        <p className="micro">博客 — 2026 年 6 月 · 架构 · 6 分钟阅读</p>
        <h1>链上<br /><span>控制边界</span></h1>
        <p className="lead" style={{ "maxWidth": "600px", "marginTop": "20px" }}>链上执行与链下服务解决合规系统的不同问题。需要明确每层提供的保证、证据与失败行为。</p>
      </ArticleCover>

    <article className="article container" style={{ "maxWidth": "720px", "paddingTop": "60px", "paddingBottom": "60px" }}>
      <p>合规架构常被描述为外部 API 与智能合约之间的二选一，但这会掩盖真正的设计工作。身份、所有权、分析、调查、报告和交易执行具有不同的信任与证据要求。稳健系统会将每项责任分配给明确层级，并记录层级之间如何交互。</p>

      <h2>先确定决定边界</h2>

      <p>外部服务可以利用客户记录、所有权数据、区块链分析或人工复核丰富决定；合约可以对实际调用其钩子的路径执行已配置策略。两种能力不能自动相互替代：</p>

      <ul>
        <li><strong>链下服务：</strong>管理身份与所有权证据、动态分析、案件处理、报告，以及许可或授权响应。</li>
        <li><strong>链上控制：</strong>读取可用链上状态，在覆盖的执行路径中以原子成功或回滚语义应用确定性规则。</li>
        <li><strong>证据系统：</strong>关联来源版本、策略版本、交易回执和受保护的运营记录，同时避免公开不必要的个人数据。</li>
      </ul>

      <h2>测量可靠性，而不是使用口号</h2>

      <p>没有任何架构天然快速、可用或可信。需要为完整路径建立测量与失败模型：</p>

      <ol>
        <li><strong>延迟：</strong>测量服务调用、队列、RPC 访问、gas、区块确认和数据同步，不要用假设的 API 延迟或确认时间替代观测。</li>
        <li><strong>可用性：</strong>定义超时、幂等、限流处理、熔断、重试责任、人工复核，以及依赖失败时允许、拒绝、排队还是阻止操作。</li>
        <li><strong>信任与治理：</strong>记录来源出处、更新角色、访问控制、升级、开关状态、审计访问，以及复现决定所需的链上状态。</li>
      </ol>

      <h2>链上控制能够提供什么保证</h2>

      <p>对于相同链上状态和输入，确定性合约逻辑产生相同执行结果。当集成的代币或路由器调用策略钩子时，未通过检查可以使该调用回滚，回执或已实现事件则提供公开执行证据。</p>

      <p>这种保证有明确边界。它本身不能说明现实身份、受益所有权、法律授权、来源完整性、数据时效、未集成入口、停用开关或链下报告。</p>

      <div className="callout">
        <p><strong>边界：</strong>合约可以证明哪段逻辑在覆盖路径中执行，但它无法证明每一个现实事实，也无法保护未集成的路径。</p>
      </div>

      <h2>分层参考架构</h2>

      <ul>
        <li><strong>来源层：</strong>权威名单、客户与所有权记录、分析、证明及其出处。</li>
        <li><strong>决定层：</strong>经审查规则、案件决定、策略版本、更新角色和注册表同步。</li>
        <li><strong>执行层：</strong>实际调用已配置策略的代币、钱包或路由器入口。</li>
        <li><strong>证据层：</strong>回执、已实现事件、来源时间戳、复核操作和受保护的运营记录。</li>
      </ul>

      <h2>与源码一致的 FidesOrigin 实现</h2>

      <p>CompliantStableCoin 源码在 <code>_update</code> 中对非零地址转账调用 <code>_checkCompliance</code>。铸造与销毁有独立钩子，本地策略和引擎钩子有独立开关，转账后钩子不会阻断转账。以下摘录保留这些语义，而不是展示虚构的继承接口：</p>

      <div className="blog-code-block">
        <div className="blog-code-header">
          <span>CompliantStableCoin.sol</span>
          <span>Solidity ^0.8.20</span>
        </div>
        <div className="blog-code-body">
<pre tabIndex={0}><span className="tk-comment">// Source-aligned execution excerpt</span>
{"\n"}<span className="tk-keyword">function</span> <span className="tk-func">_update</span>(
{"\n    "}<span className="tk-keyword">address</span> from,
{"\n    "}<span className="tk-keyword">address</span> to,
{"\n    "}<span className="tk-keyword">uint256</span> amount
{"\n"}) <span className="tk-keyword">internal virtual override</span> &#123;
{"\n    "}<span className="tk-keyword">if</span> (from != <span className="tk-keyword">address</span>(0) &amp;&amp; to != <span className="tk-keyword">address</span>(0)) &#123;
{"\n        "}<span className="tk-func">_checkCompliance</span>(from, to, amount);
{"\n    "}&#125;
{"\n    "}<span className="tk-keyword">super</span>.<span className="tk-func">_update</span>(from, to, amount);
{"\n    "}<span className="tk-comment">// Daily accounting and a non-blocking post-hook follow.</span>
{"\n"}&#125;</pre>
        </div>
      </div>

      <p>覆盖的执行路径可以通过读取已有链上状态，避免在合约执行期间发起 HTTP 请求。但它仍依赖已配置注册表、上游更新流程、RPC 与网络状况以及已启用策略状态，这些依赖必须测试和监控。</p>

      <h2>审查清单</h2>

      <p>盘点每个入口与停用状态，验证角色、升级、数据来源、时效和失败行为，独立测试前置与后置钩子结果。为身份、所有权、调查和报告保留受保护的链下证据，并获得适合部署的法律与安全审查。</p>

      <h2>实现参考资料</h2>
      <ul>
        <li><a href="https://github.com/FintechGuy71/FidesOrigin/blob/main/apps/contracts/contracts/examples/CompliantStableCoin.sol" target="_blank" rel="noreferrer" className="source-link">CompliantStableCoin.sol——代币集成源码</a></li>
        <li><a href="https://github.com/FintechGuy71/FidesOrigin/blob/main/apps/contracts/contracts/FidesCompliance.sol" target="_blank" rel="noreferrer" className="source-link">FidesCompliance.sol——可编程合规源码</a></li>
      </ul>
</article>

    <div className="hr-fade"></div>

    <section className="blog-cta">
      <div className="container" style={{ "maxWidth": "600px" }}>
        <h2 className="h2" style={{ "marginBottom": "16px" }}>审查执行边界</h2>
        <p className="lead" style={{ "marginBottom": "32px" }}>查看真实合约接口，并在部署前梳理覆盖调用、角色、开关和运营证据。</p>
        <div style={{ "display": "flex", "gap": "12px", "justifyContent": "center", "flexWrap": "wrap" }}>
          <Link href="/cn/docs" className="btn btn-primary" prefetch={false}>阅读集成文档</Link>
          <a href="mailto:contact@fidesorigin.com" className="btn btn-secondary">联系技术团队</a>
        </div>
      </div>
    </section>

      <BlogNav locale="cn" back="返回博客" prevLabel="上一篇" nextLabel="下一篇" prev={ { href: "/blog/mica-stablecoin-compliance", title: "" } }  />
    </>
  );
}
