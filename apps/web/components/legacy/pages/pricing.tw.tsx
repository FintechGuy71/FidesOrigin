import { StudioImage } from "@/components/art/Studio";
import Link from "next/link";

export default function ContentPricingTW() {
  return (
    <>
      <section className="pricing-hero fio-page-hero">
      <div className="container">
          <div className="page-study"><StudioImage subject="plans" compact priority /></div>
        <div className="reveal">
          <p className="micro">定價</p>
          <h1 className="display">簡單透明的<span>定價</span></h1>
          <p className="lead" style={{ "maxWidth": "600px", "margin": "20px auto 0" }}>免費起步，隨業務成長擴展。無隱藏費用、無長期合約。</p>
        </div>
      </div>
    </section>

    <section className="section" style={{ "paddingTop": "0" }}>
      <div className="container">
        <div className="pricing-grid">

          <div className="pricing-card reveal">
            <div className="pricing-name">Starter</div>
            <div className="pricing-desc">適合開發者與小型專案</div>
            <div className="pricing-price">$0<span>/月</span></div>
            <ul className="pricing-features">
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 每月 1,000 次 API 呼叫</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> Sepolia 測試網存取</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 社群支援</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 基礎風險篩查</li>
              <li className="missing"><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" /></svg> 主網部署</li>
              <li className="missing"><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" /></svg> 自訂策略</li>
            </ul>
            <Link href="/tw/docs" className="btn btn-secondary pricing-cta" prefetch={false}>免費開始</Link>
          </div>

          <div className="pricing-card featured reveal" data-plan-label="最受歡迎">
            <div className="pricing-name">Growth</div>
            <div className="pricing-desc">適合成長中的協議與穩定幣發行方</div>
            <div className="pricing-price">$499<span>/月</span></div>
            <ul className="pricing-features">
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 每月 100,000 次 API 呼叫</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> Sepolia 測試網</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 優先電子郵件支援</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 自訂風險策略</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 隔離金庫</li>
              <li className="missing"><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" /></svg> 專屬基礎設施</li>
            </ul>
            <Link href="/tw#contact" className="btn btn-primary pricing-cta" prefetch={false}>開始使用</Link>
          </div>

          <div className="pricing-card reveal">
            <div className="pricing-name">Enterprise</div>
            <div className="pricing-desc">適合機構與大規模部署</div>
            <div className="pricing-price">客製報價</div>
            <ul className="pricing-features">
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 不限次數 API 呼叫</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 客製網路評估</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 專屬支援選項</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 客製支援協議</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 客製合約開發</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 自建部署選項</li>
            </ul>
            <Link href="/tw#contact" className="btn btn-secondary pricing-cta" prefetch={false}>聯繫銷售</Link>
          </div>
        </div>

        <div className="pricing-note reveal">
          <p>所有方案均包含 <Link href="/tw/docs/sdk" prefetch={false}>SDK</Link>、<Link href="/tw/docs/api" prefetch={false}>REST API</Link> 與 <a href="https://github.com/FintechGuy71/FidesOrigin" rel="noopener noreferrer">開源合約</a> 的存取權限。需要客製化方案嗎？<a href="mailto:contact@fidesorigin.com">聯絡我們</a>。</p>
        </div>
      </div>
    </section>

    <section className="section bg-secondary">
      <div className="container">
        <div className="reveal section-intro">
          <p className="micro">方案比較</p>
          <h2 className="h2 section-title">功能比較</h2>
        </div>
        <div className="compare-table-wrap reveal" tabIndex={0} role="region" aria-label="方案比較">
          <table className="compare-table">
            <thead>
              <tr>
                <th>功能</th>
                <th>Starter</th>
                <th>Growth</th>
                <th>Enterprise</th>
              </tr>
            </thead>
            <tbody>
              <tr><td>每月 API 呼叫次數</td><td>1,000</td><td>100,000</td><td>不限</td></tr>
              <tr><td>網路</td><td>Sepolia</td><td>Sepolia</td><td>客製評估</td></tr>
              <tr><td>風險篩查</td><td className="check">✓</td><td className="check">✓</td><td className="check">✓</td></tr>
              <tr><td>隔離金庫</td><td className="dash">—</td><td className="check">✓</td><td className="check">✓</td></tr>
              <tr><td>自訂策略</td><td className="dash">—</td><td className="check">✓</td><td className="check">✓</td></tr>
              <tr><td>Subgraph 存取</td><td className="check">✓</td><td className="check">✓</td><td className="check">✓</td></tr>
              <tr><td>支援服務</td><td>社群</td><td>優先電子郵件</td><td>專屬支援選項</td></tr>
              <tr><td>支援協議</td><td className="dash">—</td><td className="dash">—</td><td>客製條款</td></tr>
              <tr><td>審計報告</td><td className="dash">—</td><td className="check">✓</td><td className="check">✓</td></tr>
              <tr><td>客製開發</td><td className="dash">—</td><td className="dash">—</td><td className="check">✓</td></tr>
            </tbody>
          </table>
        </div>
      </div>
    </section>
    </>
  );
}
