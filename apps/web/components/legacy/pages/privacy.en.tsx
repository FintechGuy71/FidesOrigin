export default function ContentPrivacyEN() {
  return (
    <>
      <div className="legal-page">
    <div className="container">
      <h1>Privacy Policy</h1>
      <p className="last-updated">Last updated: November 2026</p>

      <section className="legal-section">
        <h2>1. Overview</h2>
        <p>FidesOrigin is an on-chain compliance protocol. By design, we minimize data collection. This policy explains what limited data we handle and how we protect it.</p>
      </section>

      <section className="legal-section">
        <h2>2. Information We Collect</h2>
        <p><strong>On-chain data:</strong> All risk assessments and compliance checks happen on-chain. Transaction data is public by nature of blockchain technology and is not collected by us.</p>
        <p><strong>Website analytics:</strong> We use minimal analytics to understand website usage. This may include IP address (anonymized), browser type, and pages visited.</p>
        <p><strong>Web Vitals and reliability:</strong> We collect performance metric names, values, ratings, page paths, and navigation types through Plausible. Generic client-error events contain only an error category and normalized page path. We do not send wallet addresses, form contents, query strings, error messages or stacks, failed resource URLs, persistent user identifiers, or performance entry details.</p>
        <p><strong>Wallet connections:</strong> When you connect a wallet, we only read your public address. We never request transaction signing or access to private keys.</p>
      </section>

      <section className="legal-section">
        <h2>3. How We Use Information</h2>
        <ul>
          <li>To provide and improve our services</li>
          <li>To respond to support requests</li>
          <li>To analyze website usage patterns</li>
          <li>To comply with legal obligations</li>
        </ul>
      </section>

      <section className="legal-section">
        <h2>4. Cookies</h2>
        <p>We use essential cookies for website functionality. We do not use tracking cookies for advertising purposes. You can disable cookies in your browser settings.</p>
      </section>

      <section className="legal-section">
        <h2>5. Third-Party Services</h2>
        <p>We use the following third-party services:</p>
        <ul>
          <li><strong>Vercel:</strong> Website hosting</li>
          <li><strong>Plausible:</strong> Minimal website and Web Vitals analytics</li>
          <li><strong>The Graph:</strong> Blockchain data indexing</li>
          <li><strong>RPC Providers:</strong> Blockchain node access</li>
        </ul>
      </section>

      <section className="legal-section">
        <h2>6. Data Security</h2>
        <p>We implement industry-standard security measures. However, no system is completely secure. Users are responsible for securing their own wallet private keys.</p>
      </section>

      <section className="legal-section">
        <h2>7. Your Rights</h2>
        <p>Depending on your jurisdiction, you may have rights to access, correct, or delete your personal data. Contact us at <a href="mailto:privacy@fidesorigin.com">privacy@fidesorigin.com</a>.</p>
      </section>

      <section className="legal-section">
        <h2>8. Changes to This Policy</h2>
        <p>We may update this policy from time to time. Changes will be posted on this page with an updated date.</p>
      </section>

      <section className="legal-section">
        <h2>9. Contact</h2>
        <p>For privacy-related questions, contact us at <a href="mailto:privacy@fidesorigin.com">privacy@fidesorigin.com</a>.</p>
      </section>
    </div>
  </div>
    </>
  );
}
