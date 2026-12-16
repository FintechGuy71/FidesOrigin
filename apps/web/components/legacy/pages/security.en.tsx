import Link from "next/link";
import Image from "@/components/ArtImage";

export default function ContentSecurityEN() {
  return (
    <>
      <section className="sec-hero fio-page-hero fio-art-hero">
      <div className="container">
        <Image className="editorial-hero-art" subject="security-review" lang="en" priority />
        <div className="reveal">
          <p className="micro">Security</p>
          <h1 className="display">Security review. <span>Public evidence.</span></h1>
          <p className="lead" style={{ "maxWidth": "600px", "margin": "20px auto 0" }}>Our <a href="https://github.com/FintechGuy71/FidesOrigin/blob/main/docs/audit-history/FINAL_REPORT_2026-07-27.md">July 2026 report</a> records three internal engineering reviews. Each round has its own scope. The figures below count observations from each round, including documentation and configuration issues.</p>
        </div>
        <div className="audit-stats reveal">
          <div className="audit-stat">
            <div className="num">3</div>
            <div className="label">Internal reviews</div>
          </div>
          <div className="audit-stat">
            <div className="num">158</div>
            <div className="label">Round 1 findings</div>
          </div>
          <div className="audit-stat">
            <div className="num">117+</div>
            <div className="label">Round 2 findings</div>
          </div>
          <div className="audit-stat">
            <div className="num">28+</div>
            <div className="label">Round 3 findings</div>
          </div>
        </div>
      </div>
    </section>

    <section className="section bg-secondary">
      <div className="container">
        <div className="reveal section-intro">
          <p className="micro">July 2026 · Internal review</p>
          <h2 className="h2 section-title">Review scope and examples</h2>
          <p>The <Link href="/changelog" prefetch={false}>v3.1.0 release notes</Link> track 53 separate release items. Combining these figures would count different scopes together. These reviews provide no third-party certification.</p>
        </div>

        <div className="audit-card reveal">
          <div className="audit-card-header">
            <h3>Round 1 · Contracts</h3>
            <span className="audit-badge badge-success">Completed</span>
          </div>
          <p style={{ "color": "var(--text-secondary)", "fontSize": "0.875rem", "marginBottom": "16px" }}>The first round covered contract permissions, storage and failure handling. The team recorded 158 findings.</p>
          <ul className="audit-list">
            <li><span className="severity sev-critical">Critical</span> Diamond Storage collision in BaseFacet — resolved by migrating to Diamond Storage pattern</li>
            <li><span className="severity sev-high">High</span> claimFunds overflow panic — fixed overflow in timestamp calculation</li>
            <li><span className="severity sev-high">High</span> postTransferHook access control — restored proper permission checks</li>
            <li><span className="severity sev-medium">Medium</span> DiamondCut proposal cancellation — added cancelDiamondCutProposal()</li>
            <li><span className="severity sev-medium">Medium</span> CompliantStableCoin silent failures — removed OPERATOR_ROLE dependency</li>
          </ul>
        </div>

        <div className="audit-card reveal">
          <div className="audit-card-header">
            <h3>Round 2 · Application and infrastructure</h3>
            <span className="audit-badge badge-success">Completed</span>
          </div>
          <p style={{ "color": "var(--text-secondary)", "fontSize": "0.875rem", "marginBottom": "16px" }}>The second round covered the website, backend and infrastructure. The team recorded at least 117 findings.</p>
          <ul className="audit-list">
            <li><span className="severity sev-high">High</span> CacheService.get() crash — removed invalid .decode() calls</li>
            <li><span className="severity sev-high">High</span> JWT token type validation — added type verification</li>
            <li><span className="severity sev-medium">Medium</span> ContextVar singleton fix — module-level instance</li>
            <li><span className="severity sev-medium">Medium</span> Login response validation — fixed Pydantic schema</li>
            <li><span className="severity sev-medium">Medium</span> WebSocket pre-authentication — added connection limits</li>
          </ul>
        </div>

        <div className="audit-card reveal">
          <div className="audit-card-header">
            <h3>Round 3 · Engineering practices</h3>
            <span className="audit-badge badge-success">Completed</span>
          </div>
          <p style={{ "color": "var(--text-secondary)", "fontSize": "0.875rem", "marginBottom": "16px" }}>The team used guidance published by industry organizations and recorded at least 28 findings. These organizations did not perform this review.</p>
          <ul className="audit-list">
            <li><span className="severity sev-medium">Medium</span> K8s Role permissions — restricted to specific Secret get</li>
            <li><span className="severity sev-medium">Medium</span> Container image pinning — added BASE_IMAGE build-arg</li>
            <li><span className="severity sev-low">Low</span> CI audit strictness — removed || true from pnpm audit</li>
            <li><span className="severity sev-low">Low</span> Git cleanup — added deployment artifacts to .gitignore</li>
            <li><span className="severity sev-low">Low</span> CSP nonce generation — per-request instead of hardcoded</li>
          </ul>
        </div>
      </div>
    </section>

    <section className="section">
      <div className="container">
        <div className="reveal section-intro">
          <p className="micro">Security Features</p>
          <h2 className="h2 section-title">Defense in depth</h2>
        </div>
        <div className="security-grid">
          <div className="security-item reveal">
            <div className="security-icon">
              <svg fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" /></svg>
            </div>
            <h3>Role-based governance</h3>
            <p>Contract administration uses explicit roles and timelock-controlled operations where implemented. Review the deployed role holders and operation-specific delays before integrating.</p>
          </div>
          <div className="security-item reveal">
            <div className="security-icon">
              <svg fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z" /></svg>
            </div>
            <h3>Operation-specific timelocks</h3>
            <p>Sensitive operations define their own delays and emergency paths. Verify current values in the deployed contracts rather than assuming one universal delay.</p>
          </div>
          <div className="security-item reveal">
            <div className="security-icon">
              <svg fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M13 10V3L4 14h7v7l9-11h-7z" /></svg>
            </div>
            <h3>Public verification and monitoring</h3>
            <p>Use the verification center, public statistics, and release evidence to inspect current state. Monitoring coverage and alert timing depend on the configured deployment.</p>
          </div>
          <div className="security-item reveal">
            <div className="security-icon">
              <svg fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" /></svg>
            </div>
            <h3>Inspectable source</h3>
            <p>You can inspect the Solidity source and deployment records. Check the compiler settings and verification status on the block explorer.</p>
          </div>
          <div className="security-item reveal">
            <div className="security-icon">
              <svg fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M4 7v10c0 2.21 3.582 4 8 4s8-1.79 8-4V7M4 7c0 2.21 3.582 4 8 4s8-1.79 8-4M4 7c0-2.21 3.582-4 8-4s8 1.79 8 4m0 5c0 2.21-3.582 4-8 4s-8-1.79-8-4" /></svg>
            </div>
            <h3>Upgrade boundary</h3>
            <p>Diamond and proxy-based components have explicit upgrade paths and storage considerations. Upgradability introduces risk and requires tested governance.</p>
          </div>
          <div className="security-item reveal">
            <div className="security-icon">
              <svg fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" /></svg>
            </div>
            <h3>Least-privilege access</h3>
            <p>OpenZeppelin AccessControl separates permissions, but administrative keys remain security-critical. Use least privilege and review role assignments.</p>
          </div>
        </div>
      </div>
    </section>
    </>
  );
}
