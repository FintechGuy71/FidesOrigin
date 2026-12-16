export default function ContentPrivacyEN() {
  return (
    <>
      <div className="legal-page">
    <div className="container">
      <h1>Privacy Policy</h1>
      <p className="last-updated">Updated 16 December 2026</p>

      <section className="legal-section">
        <h2>1. Overview</h2>
        <p>FidesOrigin runs a website, an off-chain screening service and smart contracts on Sepolia. This policy explains how each handles data.</p>
      </section>

      <section className="legal-section">
        <h2>2. Information We Collect</h2>
        <p><strong>Address screening</strong> When you run a public check, your browser sends the address and network to /api/v1/public/risk-check in the request URL. The backend can read public chain data, create or update an off-chain record for that address and network, and cache the score, risk level and factors. Requests may appear in service logs. A lookup does not submit a blockchain transaction.</p>
        <p><strong>Contact forms</strong> We store submissions to /api/v1/contact so we can respond. Records include your name, work email, message, optional company and use case, submission time and the IP address visible to the service.</p>
        <p><strong>Access and security</strong> We process administrator usernames and passwords at sign-in, session tokens, API keys for protected requests and records of sign-in attempts. We use request IP addresses to limit traffic and prevent abuse.</p>
        <p><strong>Wallet and network</strong> If you connect a wallet, the site reads the public address and network to query the contract. It may prompt you to switch to Sepolia. The lookup requires no transaction signature or private key. Public blockchain records remain visible independently of our service.</p>
        <p><strong>Web Vitals and reliability</strong> Plausible receives metric names, values, ratings, page paths and navigation types. Client error events report the error category and page path. These analytics payloads omit the addresses you screen, form fields, query strings, error messages, stack traces, failed resource URLs, persistent user IDs and performance entry details.</p>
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
        <p>We use essential cookies for administrator sessions and request verification. Session tokens use HttpOnly cookies. Disabling cookies may affect sign-in. The browser can also keep the last verified public totals in session storage. We do not use advertising cookies.</p>
      </section>

      <section className="legal-section">
        <h2>5. Third-Party Services</h2>
        <ul>
          <li>Vercel hosts the website and API gateway. Render hosts the backend.</li>
          <li>Plausible processes performance and reliability events.</li>
          <li>The Graph indexes blockchain data. RPC providers handle public blockchain reads. On the address check page, if the public API cannot return a usable result, the browser may send the address directly to The Graph to look up its public Sepolia profile.</li>
          <li>When enabled, Resend and webhook services deliver inquiry notifications. These can include your contact details, message and IP address. Configured alerts can also carry an address and risk indicators.</li>
        </ul>
      </section>

      <section className="legal-section">
        <h2>6. Data Security</h2>
        <p>Access controls protect stored inquiries and restricted services. Keep private keys and API keys out of public queries and contact forms.</p>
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
