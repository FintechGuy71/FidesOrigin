import { StudioImage } from "@/components/art/Studio";

export default function ContentChangelogEN() {
  return (
    <>
      <section className="cl-hero fio-page-hero">
      <div className="container">
          <div className="page-study"><StudioImage subject="release" compact priority /></div>
        <div className="reveal">
          <p className="micro">Changelog</p>
          <h1 className="display">Protocol <span>evolution</span></h1>
          <p className="lead" style={{ "maxWidth": "600px", "margin": "20px auto 0" }}>Track every milestone, from initial release to the latest security-hardened version.</p>
        </div>
      </div>
    </section>

    <section className="section" style={{ "paddingTop": "0" }}>
      <div className="container">
        <div className="timeline reveal">
          <div className="timeline-item">
            <div className="timeline-dot"></div>
            <span className="timeline-badge badge-latest">Latest</span>
            <h2>v3.1.0 — Security Audit Release</h2>
            <div className="date">August 2026</div>
            <ul>
              <li>Resolved all 53 findings from the documented security audit (6 High / 15 Medium / 26 Low / 6 Info)</li>
              <li>9 breaking changes across contracts, gateway API, and data pipeline — see CHANGELOG.md</li>
              <li>Fresh v3.1.0 contract set deployed on Sepolia; DEPLOYED.md published as the authoritative registry</li>
              <li>449/449 contract tests passing (15 new regression tests added)</li>
            </ul>
          </div>

          <div className="timeline-item">
            <div className="timeline-dot"></div>
            <span className="timeline-badge badge-major">Major</span>
            <h2>v2.8.0 — Real-Time Demo & Multilingual Expansion</h2>
            <div className="date">August 2026</div>
            <ul>
              <li>Live Sepolia demo page with MetaMask wallet integration and multi-RPC fallback</li>
              <li>Address Check V2.1 rewrite: real-time contract queries with Guard status monitoring</li>
              <li>15 new translated pages across CN / TW / JP</li>
              <li>Auto-generated sitemap with hreflang alternates; brand-consistent 404 page</li>
            </ul>
          </div>

          <div className="timeline-item">
            <div className="timeline-dot"></div>
            <span className="timeline-badge badge-major">Major</span>
            <h2>v2.7.0-A+ — Security Hardening</h2>
            <div className="date">August 2026</div>
            <ul>
              <li>A+ security audit report; Cloudflare Workers proxy for security headers</li>
              <li>391 passing contract tests; Subgraph v0.0.4 with Guard entities</li>
              <li>Website v2.1 full rebuild with EN/CN/TW/JP multilingual support</li>
            </ul>
          </div>

          <div className="timeline-item">
            <div className="timeline-dot"></div>
            <span className="timeline-badge badge-major">Major</span>
            <h2>v2.1.0 — Guard Architecture</h2>
            <div className="date">July 2026</div>
            <ul>
              <li>FidesCompliance V2.1 with PreTransactionGuard for read-only pre-transaction risk assessment</li>
              <li>GNN-powered address profiling</li>
              <li>Pluggable compliance modules via UUPS proxy</li>
            </ul>
          </div>

          <div className="timeline-item">
            <div className="timeline-dot"></div>
            <span className="timeline-badge badge-minor">Minor</span>
            <h2>v2.0.0 — RiskRegistryV2</h2>
            <div className="date">July 2026</div>
            <ul>
              <li>RiskRegistry V2 with CDD labels; PolicyEngine with per-wallet rules</li>
              <li>QuarantineVault for blocked funds; CompliantStableCoin (fUSD)</li>
            </ul>
          </div>

          <div className="timeline-item">
            <div className="timeline-dot"></div>
            <span className="timeline-badge badge-minor">Minor</span>
            <h2>v1.0.0 — Initial Release</h2>
            <div className="date">July 2026</div>
            <ul>
              <li>Initial protocol launch with basic KYC/AML screening</li>
              <li>OFAC blacklist checks; programmable policy rules</li>
            </ul>
          </div>
        </div>
      </div>
    </section>
    </>
  );
}
