import { StudioImage } from "@/components/art/Studio";
import Link from "next/link";

export default function ContentPricingEN() {
  return (
    <>
      <section className="pricing-hero fio-page-hero">
      <div className="container">
          <div className="page-study"><StudioImage subject="plans" compact priority /></div>
        <div className="reveal">
          <p className="micro">Pricing</p>
          <h1 className="display">Simple, transparent <span>pricing</span></h1>
          <p className="lead" style={{ "maxWidth": "600px", "margin": "20px auto 0" }}>Start free. Scale as you grow. No hidden fees, no long-term contracts.</p>
        </div>
      </div>
    </section>

    <section className="section" style={{ "paddingTop": "0" }}>
      <div className="container">
        <div className="pricing-grid">

          <div className="pricing-card reveal">
            <div className="pricing-name">Starter</div>
            <div className="pricing-desc">For developers and small projects</div>
            <div className="pricing-price">$0<span>/month</span></div>
            <ul className="pricing-features">
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 1,000 API calls/month</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> Sepolia testnet access</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> Community support</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> Basic risk screening</li>
              <li className="missing"><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" /></svg> Mainnet deployment</li>
              <li className="missing"><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" /></svg> Custom policies</li>
            </ul>
            <Link href="/docs" className="btn btn-secondary pricing-cta" prefetch={false}>Start Free</Link>
          </div>

          <div className="pricing-card featured reveal" data-plan-label="Most Popular">
            <div className="pricing-name">Growth</div>
            <div className="pricing-desc">For growing protocols and stablecoin issuers</div>
            <div className="pricing-price">$499<span>/month</span></div>
            <ul className="pricing-features">
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 100,000 API calls/month</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> Sepolia testnet</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> Priority email support</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> Custom risk policies</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> Quarantine vault</li>
              <li className="missing"><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" /></svg> Dedicated infrastructure</li>
            </ul>
            <Link href="/contact" className="btn btn-primary pricing-cta" prefetch={false}>Get Started</Link>
          </div>

          <div className="pricing-card reveal">
            <div className="pricing-name">Enterprise</div>
            <div className="pricing-desc">For institutions and large-scale deployments</div>
            <div className="pricing-price">Custom</div>
            <ul className="pricing-features">
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> Unlimited API calls</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> Custom network evaluation</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> Dedicated support options</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> Custom support agreement</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> Custom contract development</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> On-premise option</li>
            </ul>
            <Link href="/contact" className="btn btn-secondary pricing-cta" prefetch={false}>Contact Sales</Link>
          </div>
        </div>

        <div className="pricing-note reveal">
          <p>All plans include access to our <Link href="/docs/sdk" prefetch={false}>SDK</Link>, <Link href="/docs/api" prefetch={false}>REST API</Link>, and <a href="https://github.com/FintechGuy71/FidesOrigin" rel="noopener noreferrer">open-source contracts</a>. Need a custom solution? <a href="mailto:contact@fidesorigin.com">Let's talk</a>.</p>
        </div>
      </div>
    </section>

    <section className="section bg-secondary">
      <div className="container">
        <div className="reveal section-intro">
          <p className="micro">Compare</p>
          <h2 className="h2 section-title">Feature comparison</h2>
        </div>
        <div className="compare-table-wrap reveal" tabIndex={0} role="region" aria-label="Pricing comparison">
          <table className="compare-table">
            <thead>
              <tr>
                <th>Feature</th>
                <th>Starter</th>
                <th>Growth</th>
                <th>Enterprise</th>
              </tr>
            </thead>
            <tbody>
              <tr><td>API Calls / Month</td><td>1,000</td><td>100,000</td><td>Unlimited</td></tr>
              <tr><td>Networks</td><td>Sepolia</td><td>Sepolia</td><td>Custom evaluation</td></tr>
              <tr><td>Risk Screening</td><td className="check">✓</td><td className="check">✓</td><td className="check">✓</td></tr>
              <tr><td>Quarantine Vault</td><td className="dash">—</td><td className="check">✓</td><td className="check">✓</td></tr>
              <tr><td>Custom Policies</td><td className="dash">—</td><td className="check">✓</td><td className="check">✓</td></tr>
              <tr><td>Subgraph Access</td><td className="check">✓</td><td className="check">✓</td><td className="check">✓</td></tr>
              <tr><td>Support</td><td>Community</td><td>Priority Email</td><td>Dedicated options</td></tr>
              <tr><td>Support agreement</td><td className="dash">—</td><td className="dash">—</td><td>Custom terms</td></tr>
              <tr><td>Audit Reports</td><td className="dash">—</td><td className="check">✓</td><td className="check">✓</td></tr>
              <tr><td>Custom Development</td><td className="dash">—</td><td className="dash">—</td><td className="check">✓</td></tr>
            </tbody>
          </table>
        </div>
      </div>
    </section>
    </>
  );
}
