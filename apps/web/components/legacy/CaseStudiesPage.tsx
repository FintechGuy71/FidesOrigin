import Link from 'next/link';
import Image from '@/components/ArtImage';
import { localize, type Locale } from '@/i18n/locales';

const scenarios = {
  stablecoin: {
    subject: 'scenario-stablecoin-controls',
    code: `policy.dailyLimit = reviewedLimit
policy.sanctionsScreening = true

for action in [mint, burn, transfer]:
    decision = evaluate(action, policy, inputs)
    record(action, decision, policy.version)`,
  },
  rwa: {
    subject: 'scenario-rwa-controls',
    code: `policies[token] = reviewedPolicy

eligible = validProof(recipient)
    and not revoked(recipient)
    and jurisdictionAllowed(recipient, policies[token])`,
  },
  wallet: {
    subject: 'scenario-wallet-controls',
    code: `for call in decodedCalls(userOp):
    if not permitted(call.target, call.data):
        reject(userOp)

continueAccountValidation(userOp)`,
  },
} as const;

type Scenario = {
  tag: string;
  title: string;
  context: string;
  controls: string;
  checks: [string, string][];
  alt: string;
  caption: string;
};

export type CaseStudiesCopy = {
  label: string;
  heading: [string, string];
  lead: string;
  disclosure: string;
  pseudocode: string;
  scenarios: Record<keyof typeof scenarios, Scenario>;
  walletLink: string;
  checklist: string;
  beforeDeployment: string;
  criteria: [string, string][];
  evaluate: string;
  invitation: string;
  verify: string;
  contact: string;
};

export default function CaseStudiesPage({ lang, copy }: { lang: Locale; copy: CaseStudiesCopy }) {
  return (
    <>
      <section
        className="section fio-page-hero case-studies-hero"
        style={{ paddingTop: '140px', textAlign: 'center' }}
      >
        <div className="container">
          <div className="reveal">
            <p className="micro">{copy.label}</p>
            <h1 className="display" style={{ fontSize: 'clamp(2rem, 4.5vw, 3.2rem)' }}>
              {copy.heading[0]}
              <span>{copy.heading[1]}</span>
            </h1>
            <p className="lead" style={{ maxWidth: '650px', margin: '20px auto 0' }}>
              {copy.lead}
            </p>
            <p style={{ fontSize: '1rem', margin: '16px auto 0', maxWidth: '650px' }}>
              {copy.disclosure}
            </p>
          </div>
        </div>
      </section>

      <section className="section" style={{ paddingTop: 0 }}>
        <div className="container">
          {(['stablecoin', 'rwa', 'wallet'] as const).map((key) => {
            const { subject, code } = scenarios[key];
            const item = copy.scenarios[key];
            return (
              <div
                key={key}
                className={
                  key === 'rwa' ? 'case-study-card reverse reveal' : 'case-study-card reveal'
                }
              >
                <div>
                  <span className="case-study-tag">{item.tag}</span>
                  <h2>{item.title}</h2>
                  <p>{item.context}</p>
                  <p>{item.controls}</p>
                  {key === 'wallet' && (
                    <Link
                      className="inline-flex min-h-11 items-center"
                      href={localize('/use-cases/smart-wallet', lang)}
                      prefetch={false}
                      style={{ textDecoration: 'underline', textUnderlineOffset: '3px' }}
                    >
                      {copy.walletLink} →
                    </Link>
                  )}
                  <div className="case-study-stats">
                    {item.checks.map(([value, label]) => (
                      <div className="case-study-stat" key={label}>
                        <div className="num" style={{ fontSize: '1.35rem' }}>
                          {value}
                        </div>
                        <div className="label">{label}</div>
                      </div>
                    ))}
                  </div>
                  <figure className="scenario-figure" aria-label={item.alt}>
                    <Image subject={subject} className="scenario-art" lang={lang} />
                    <figcaption>
                      <span>{item.caption}</span>
                    </figcaption>
                  </figure>
                </div>
                <div className="uc-code">
                  <div className="uc-code-header">
                    <span>{item.tag}</span>
                    <span>{copy.pseudocode}</span>
                  </div>
                  <pre tabIndex={0}>
                    <code>{code}</code>
                  </pre>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      <section className="section bg-secondary">
        <div className="container">
          <div className="reveal section-intro">
            <p className="micro">{copy.checklist}</p>
            <h2 className="h2 section-title">{copy.beforeDeployment}</h2>
          </div>
          <div className="features-grid" style={{ marginTop: '48px' }}>
            {copy.criteria.map(([title, text]) => (
              <div className="feature-card reveal" key={title}>
                <h3>{title}</h3>
                <p>{text}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="section">
        <div className="container">
          <div className="cta-section reveal">
            <h2 className="h1">{copy.evaluate}</h2>
            <p>{copy.invitation}</p>
            <div className="cta-buttons">
              <Link
                href={localize('/verification', lang)}
                className="btn btn-primary"
                prefetch={false}
              >
                {copy.verify}
              </Link>
              <Link
                href={localize('/contact', lang)}
                className="btn btn-secondary"
                prefetch={false}
              >
                {copy.contact}
              </Link>
            </div>
          </div>
        </div>
      </section>
    </>
  );
}
