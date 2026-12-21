import ContactPage, { type ContactCopy } from '../ContactPage';

const copy: ContactCopy = {
  label: 'Contact',
  heading: ["Let's build ", 'together'],
  lead: 'Tell us which asset, integration path, and deployment environment you are evaluating.',
  form: {
    name: 'Full Name',
    nameExample: 'John Doe',
    email: 'Work Email',
    company: 'Company',
    companyExample: 'Acme Inc.',
    useCase: 'Use Case',
    choose: 'Select your use case',
    stablecoin: 'Stablecoin Issuance',
    rwa: 'RWA Tokenization',
    wallet: 'Smart Wallet',
    defi: 'DeFi Protocol',
    other: 'Other',
    message: 'Message',
    prompt: 'Tell us about your project and compliance requirements...',
    send: 'Send Message',
    sending: 'Sending...',
    success: 'Message sent! Your inquiry has been received by the contact service.',
    draft: 'We received your original message. Your recent edits have not been sent.',
    receipt: 'Reference number',
    invalid: 'Please check your input and try again.',
    rateLimit: 'Too many submissions. Please try again later.',
    server: 'Server error. Please try again later.',
    timeout: 'Request timed out. No automatic retry was made. Please try again later.',
    network: 'Network error. No automatic retry was made. Please try again later.',
    fallback: 'You can also email',
    emailUs: 'Prefer email? Reach us at',
  },
  scope: 'Scope the evaluation',
  guide: 'A useful first message includes',
  points: [
    [
      'Asset and integration path',
      'Identify the token, wallet, or protocol. List the mint, transfer, user operation, admin, or upgrade calls you need to cover.',
    ],
    [
      'Policy and data inputs',
      'Describe the policy inputs, source lists, update expectations, and what should happen when data is unavailable.',
    ],
    [
      'Evidence and constraints',
      'Share the receipts, audit trail, test coverage, and deployment constraints your evaluation must address.',
    ],
  ],
  review:
    'We can review technical fit and integration boundaries. Legal, licensing, and production-service commitments require separate review and agreement.',
  technical: 'Technical context',
  resources: 'Start with the source and deployment details',
  githubText: 'Explore the contract source code, SDK, and documentation.',
  githubLink: 'View on GitHub',
  docs: 'Documentation',
  docsText:
    'Review the API, SDK, and current Sepolia deployment references before the conversation.',
  docsLink: 'Open documentation',
  email: 'Email',
  emailText: 'For partnerships, press, and general inquiries.',
};

export default function ContentContactEN() {
  return <ContactPage lang="en" copy={copy} />;
}
