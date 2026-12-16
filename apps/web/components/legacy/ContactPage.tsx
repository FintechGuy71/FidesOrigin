import Link from 'next/link';
import { StudioImage } from '@/components/art/StudioImage';
import { localize, type Locale } from '@/i18n/locales';
import ContactForm, { type ContactFormCopy } from './ContactForm';

const linkStyle = {
  display: 'inline-flex',
  minHeight: '44px',
  alignItems: 'center',
  color: 'var(--accent)',
  textDecoration: 'underline',
  textUnderlineOffset: '3px',
  fontSize: '0.875rem',
};

export type ContactCopy = {
  label: string;
  heading: [string, string];
  lead: string;
  form: ContactFormCopy;
  scope: string;
  guide: string;
  points: [string, string][];
  review: string;
  technical: string;
  resources: string;
  githubText: string;
  githubLink: string;
  docs: string;
  docsText: string;
  docsLink: string;
  email: string;
  emailText: string;
};

export default function ContactPage({ lang, copy }: { lang: Locale; copy: ContactCopy }) {
  return (
    <>
      <section className="section fio-page-hero contact-hero" style={{ paddingTop: '140px' }}>
        <div className="container">
          <div className="page-study">
            <StudioImage subject="connect" compact priority />
          </div>
          <div
            className="reveal"
            style={{ textAlign: 'center', maxWidth: '600px', margin: '0 auto' }}
          >
            <p className="micro">{copy.label}</p>
            <h1 className="display" style={{ fontSize: 'clamp(2rem, 4.5vw, 3.2rem)' }}>
              {copy.heading[0]}
              <span>{copy.heading[1]}</span>
            </h1>
            <p className="lead" style={{ marginTop: '20px' }}>
              {copy.lead}
            </p>
          </div>
        </div>
      </section>

      <section className="section form-section">
        <div className="contact-layout container">
          <div className="contact-form reveal">
            <ContactForm key={lang} copy={copy.form} />
          </div>
          <aside className="contact-context reveal" aria-labelledby="contact-context-title">
            <p className="micro">{copy.scope}</p>
            <h2 id="contact-context-title">{copy.guide}</h2>
            <ol>
              {copy.points.map(([title, text], index) => (
                <li key={title}>
                  <span>0{index + 1}</span>
                  <div>
                    <h3>{title}</h3>
                    <p>{text}</p>
                  </div>
                </li>
              ))}
            </ol>
            <p className="contact-context-note">{copy.review}</p>
          </aside>
        </div>
      </section>

      <section className="section bg-secondary">
        <div className="container">
          <div className="reveal section-intro">
            <p className="micro">{copy.technical}</p>
            <h2 className="h2 section-title">{copy.resources}</h2>
          </div>
          <div className="features-grid" style={{ marginTop: '48px' }}>
            <div className="feature-card reveal">
              <div className="feature-icon">
                <svg
                  aria-hidden="true"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  viewBox="0 0 24 24"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M10 20l4-16m4 4l4 4-4 4M6 16l-4-4 4-4"
                  />
                </svg>
              </div>
              <h3>GitHub</h3>
              <p>{copy.githubText}</p>
              <a
                href="https://github.com/FintechGuy71/FidesOrigin"
                target="_blank"
                rel="noopener noreferrer"
                style={linkStyle}
              >
                {copy.githubLink} →
              </a>
            </div>
            <div className="feature-card reveal">
              <div className="feature-icon">
                <svg
                  aria-hidden="true"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  viewBox="0 0 24 24"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M4 4h12a4 4 0 014 4v12H8a4 4 0 01-4-4V4z"
                  />
                  <path d="M8 8h8M8 12h6" />
                </svg>
              </div>
              <h3>{copy.docs}</h3>
              <p>{copy.docsText}</p>
              <Link href={localize('/docs', lang)} prefetch={false} style={linkStyle}>
                {copy.docsLink} →
              </Link>
            </div>
            <div className="feature-card reveal">
              <div className="feature-icon">
                <svg
                  aria-hidden="true"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  viewBox="0 0 24 24"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z"
                  />
                </svg>
              </div>
              <h3>{copy.email}</h3>
              <p>{copy.emailText}</p>
              <a href="mailto:contact@fidesorigin.com" style={linkStyle}>
                contact@fidesorigin.com
              </a>
            </div>
          </div>
        </div>
      </section>
    </>
  );
}
