import Link from "next/link";
import Image from "@/components/ArtImage";

const stats = {
  stablecoin: [["3 paths", "Mint · burn · transfer coverage"], ["Versioned", "Policy and source inputs"], ["Receipted", "Decision and final-state evidence"]],
  rwa: [["Per-asset", "Policy and jurisdiction scope"], ["Revocable", "Eligibility proof lifecycle"], ["Selective", "Proof-based disclosure"]],
  wallet: [["Pre-execution", "Covered userOp validation"], ["Explicit", "Entry-point and bypass boundaries"], ["Measured", "Gas and failure-path testing"]],
};

function ScenarioStats({ items }: { items: string[][] }) {
  return <div className="case-study-stats">{items.map(([value, label]) => <div className="case-study-stat" key={label}><div className="num" style={{ fontSize: "1.35rem" }}>{value}</div><div className="label">{label}</div></div>)}</div>;
}

function ScenarioFigure({ slug, alt, caption }: { slug: string; alt: string; caption: string }) {
  return (
    <figure className="scenario-figure">
      <Image src={`/art/${slug}.webp`} className="scenario-art" alt={alt} width={1536} height={900} sizes="(min-width: 901px) 34rem, calc(100vw - 4rem)" />
      <figcaption><span>{caption}</span><a href={`/art/v2/${slug}-1536.webp`} target="_blank" rel="noopener noreferrer">View full size ↗</a></figcaption>
    </figure>
  );
}

export default function ContentCaseStudiesEN() {
  return (
    <>
      <section className="section fio-page-hero case-studies-hero" style={{ paddingTop: "140px", textAlign: "center" }}>
        <div className="container">
          <div className="reveal">
            <p className="micro">Integration scenarios</p>
            <h1 className="display" style={{ fontSize: "clamp(2rem, 4.5vw, 3.2rem)" }}>Compliance <span>by design</span></h1>
            <p className="lead" style={{ maxWidth: "650px", margin: "20px auto 0" }}>Explore how deterministic on-chain controls can be incorporated into stablecoin, RWA, and smart-wallet architectures.</p>
            <p style={{ fontSize: "0.875rem", color: "var(--text-muted)", marginTop: "16px", fontStyle: "normal" }}>Illustrative scenarios based on typical deployment patterns. They are anonymized composites, not customer deployments, measured outcomes, or endorsements.</p>
          </div>
        </div>
      </section>

      <section className="section" style={{ paddingTop: "0" }}>
        <div className="container">
          <div className="case-study-card reveal">
            <div>
              <span className="case-study-tag">Stablecoin</span>
              <h2>European stablecoin issuer — policy design scenario</h2>
              <p>Consider an issuer designing a EUR-backed token for the EU market. The architecture needs sanctions screening, reserve controls, transaction limits, and an explicit process for keeping source data current.</p>
              <p>An integration can evaluate policy during covered mint, burn, and transfer calls. Reserve and investor rules must be mapped to the actual legal obligations and tested against the deployed interfaces; enabling a flag alone does not establish regulatory compliance.</p>
              <ScenarioStats items={stats.stablecoin} />
              <ScenarioFigure
                slug="scenario-stablecoin-controls"
                alt="Illustrative stablecoin controls across reserve data, issuance, transfers, and evidence."
                caption="Illustrative lifecycle controls · source and legal review required"
              />
            </div>
            <div className="uc-code">
              <div className="uc-code-header"><span>PolicyConfig.sol</span><span>Illustrative interface</span></div>
              <pre tabIndex={0}><code>{`// Map reviewed requirements to explicit controls
function configurePolicies() external onlyGovernance {
    policy.setDailyLimit(reviewedLimit);
    policy.enableSanctionsScreening(true);
    // Reserve attestations require a separately reviewed data source.
}`}</code></pre>
            </div>
          </div>

          <div className="case-study-card reverse reveal">
            <div>
              <span className="case-study-tag">RWA</span>
              <h2>Tokenized real estate — multi-jurisdiction scenario</h2>
              <p>Consider a tokenization platform with different investor requirements per asset. Each token may need a distinct policy bundle, eligibility proof, jurisdiction rule, and update process.</p>
              <p>Per-token policy assignment keeps those controls explicit. Merkle proofs can verify membership without publishing the underlying identity record, but integrators must still assess metadata leakage, proof revocation, key management, and off-chain data protection.</p>
              <ScenarioStats items={stats.rwa} />
              <ScenarioFigure
                slug="scenario-rwa-controls"
                alt="Illustrative RWA controls linking asset policy, eligibility proof lifecycle, and transfer paths."
                caption="Illustrative proof boundary · revocation and metadata review required"
              />
            </div>
            <div className="uc-code">
              <div className="uc-code-header"><span>MultiPolicy.sol</span><span>Illustrative interface</span></div>
              <pre tabIndex={0}><code>{`// Assign a reviewed policy to each asset
function assignPolicy(address token, Policy calldata policy)
    external onlyGovernance {
    policies[token] = policy;
    emit PolicyAssigned(token, policy.id);
}`}</code></pre>
            </div>
          </div>

          <div className="case-study-card reveal">
            <div>
              <span className="case-study-tag">Smart Wallet</span>
              <h2>Institutional smart wallet — ERC-4337 scenario</h2>
              <p>Consider a wallet team designing pre-execution controls for professional users. Destination and call-data checks need a defined position in the userOp validation path, with an explicit list of covered entry points.</p>
              <p>Validation-phase integration can reject a userOp before execution when a policy fails. Direct bundler submission is covered only when it reaches that same validation logic. Teams should measure validation overhead and test alternate calls rather than assume zero impact or universal coverage.</p>
              <ScenarioStats items={stats.wallet} />
              <ScenarioFigure
                slug="scenario-wallet-controls"
                alt="Illustrative smart-wallet controls from userOperation input through validation and execution."
                caption="Illustrative validation boundary · alternate paths require explicit testing"
              />
            </div>
            <div className="uc-code">
              <div className="uc-code-header"><span>WalletValidation.sol</span><span>Illustrative interface</span></div>
              <pre tabIndex={0}><code>{`// Validate every covered userOp path
function validateUserOp(UserOperation calldata userOp)
    external override returns (uint256) {
    require(fides.isCompliant(userOp), "Policy rejected");
    return _validateSignature(userOp);
}`}</code></pre>
            </div>
          </div>
        </div>
      </section>

      <section className="section bg-secondary">
        <div className="container">
          <div className="reveal section-intro"><p className="micro">Evaluation checklist</p><h2 className="h2 section-title">What to verify before deployment</h2></div>
          <div className="features-grid" style={{ marginTop: "48px" }}>
            <div className="feature-card reveal"><h3>Integration coverage</h3><p>Enumerate every mint, transfer, userOp, admin, and upgrade entry point. Test both accepted and rejected paths.</p></div>
            <div className="feature-card reveal"><h3>Data provenance and freshness</h3><p>Document source lists, update schedules, failure behavior, revocation, and the timestamp attached to every displayed result.</p></div>
            <div className="feature-card reveal"><h3>Operational evidence</h3><p>Measure real latency, review access control, retain transaction receipts, and obtain independent legal and security review for the intended deployment.</p></div>
          </div>
        </div>
      </section>

      <section className="section">
        <div className="container">
          <div className="cta-section reveal">
            <h2 className="h1">Evaluate the reference integration</h2>
            <p>Inspect the deployed testnet contracts or discuss the controls your architecture needs.</p>
            <div className="cta-buttons"><Link href="/verification" className="btn btn-primary" prefetch={false}>Verify Deployment</Link><Link href="/contact" className="btn btn-secondary" prefetch={false}>Contact Us</Link></div>
          </div>
        </div>
      </section>
    </>
  );
}
