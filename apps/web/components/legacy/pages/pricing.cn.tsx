import { StudioImage } from "@/components/art/Studio";
import Link from "next/link";

export default function ContentPricingCN() {
  return (
    <>
      <section className="pricing-hero fio-page-hero">
      <div className="container">
          <div className="page-study"><StudioImage subject="plans" compact priority /></div>
        <div className="reveal">
          <p className="micro">定价</p>
          <h1 className="display">简单透明的<span>定价</span></h1>
          <p className="lead" style={{ "maxWidth": "600px", "margin": "20px auto 0" }}>免费开始。随业务增长而扩展。无隐藏费用，无长期合约。</p>
        </div>
      </div>
    </section>

    <section className="section" style={{ "paddingTop": "0" }}>
      <div className="container">
        <div className="pricing-grid">

          <div className="pricing-card reveal">
            <div className="pricing-name">入门版</div>
            <div className="pricing-desc">面向开发者和小型项目</div>
            <div className="pricing-price">$0<span>/月</span></div>
            <ul className="pricing-features">
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 每月 1,000 次 API 调用</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> Sepolia 测试网访问</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 社区支持</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 基础风险筛查</li>
              <li className="missing"><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" /></svg> 主网部署</li>
              <li className="missing"><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" /></svg> 自定义策略</li>
            </ul>
            <Link href="/cn/docs" className="btn btn-secondary pricing-cta" prefetch={false}>免费开始</Link>
          </div>

          <div className="pricing-card featured reveal" data-plan-label="最受欢迎">
            <div className="pricing-name">成长版</div>
            <div className="pricing-desc">面向成长中的协议和稳定币发行方</div>
            <div className="pricing-price">$499<span>/月</span></div>
            <ul className="pricing-features">
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 每月 100,000 次 API 调用</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> Sepolia 测试网</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 优先邮件支持</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 自定义风险策略</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 隔离金库</li>
              <li className="missing"><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" /></svg> 专属基础设施</li>
            </ul>
            <Link href="/cn#contact" className="btn btn-primary pricing-cta" prefetch={false}>开始使用</Link>
          </div>

          <div className="pricing-card reveal">
            <div className="pricing-name">企业版</div>
            <div className="pricing-desc">面向机构和大型部署</div>
            <div className="pricing-price">定制</div>
            <ul className="pricing-features">
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 无限 API 调用</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 定制网络评估</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 专属支持选项</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 定制支持协议</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 自定义合约开发</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 本地部署选项</li>
            </ul>
            <Link href="/cn#contact" className="btn btn-secondary pricing-cta" prefetch={false}>联系销售</Link>
          </div>
        </div>

        <div className="pricing-note reveal">
          <p>所有套餐均包含我们的 <Link href="/cn/docs/sdk" prefetch={false}>SDK</Link>、<Link href="/cn/docs/api" prefetch={false}>REST API</Link> 和 <a href="https://github.com/FintechGuy71/FidesOrigin" rel="noopener noreferrer">开源合约</a> 访问权限。需要定制方案？<a href="mailto:contact@fidesorigin.com">联系我们</a>。</p>
        </div>
      </div>
    </section>

    <section className="section bg-secondary">
      <div className="container">
        <div className="reveal section-intro">
          <p className="micro">对比</p>
          <h2 className="h2 section-title">功能对比</h2>
        </div>
        <div className="compare-table-wrap reveal" tabIndex={0} role="region" aria-label="方案对比">
          <table className="compare-table">
            <thead>
              <tr>
                <th>功能</th>
                <th>入门版</th>
                <th>成长版</th>
                <th>企业版</th>
              </tr>
            </thead>
            <tbody>
              <tr><td>每月 API 调用次数</td><td>1,000</td><td>100,000</td><td>无限</td></tr>
              <tr><td>网络</td><td>Sepolia</td><td>Sepolia</td><td>定制评估</td></tr>
              <tr><td>风险筛查</td><td className="check">✓</td><td className="check">✓</td><td className="check">✓</td></tr>
              <tr><td>隔离金库</td><td className="dash">—</td><td className="check">✓</td><td className="check">✓</td></tr>
              <tr><td>自定义策略</td><td className="dash">—</td><td className="check">✓</td><td className="check">✓</td></tr>
              <tr><td>子图访问</td><td className="check">✓</td><td className="check">✓</td><td className="check">✓</td></tr>
              <tr><td>支持</td><td>社区</td><td>优先邮件</td><td>专属选项</td></tr>
              <tr><td>支持协议</td><td className="dash">—</td><td className="dash">—</td><td>定制条款</td></tr>
              <tr><td>审计报告</td><td className="dash">—</td><td className="check">✓</td><td className="check">✓</td></tr>
              <tr><td>定制开发</td><td className="dash">—</td><td className="dash">—</td><td className="check">✓</td></tr>
            </tbody>
          </table>
        </div>
      </div>
    </section>
    </>
  );
}
