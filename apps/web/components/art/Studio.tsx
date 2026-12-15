// Decorative Cycles renders. Keep print-size captions separate from the bitmap.
const legends = {
  check: ["ADDRESS", "SCREENING"],
  plans: ["USAGE", "VOLUME"],
  testnet: ["INPUT", "SIMULATION"],
  connect: ["INTERFACE", "INTEGRATION"],
  manual: ["GUIDE", "REFERENCE"],
  release: ["PROTOCOL", "HISTORY"],
  record: ["RECORD", "VERIFY"],
  signals: ["RISK INTELLIGENCE", "4 SOURCES"],
  gates: ["POLICY ENGINE", "ALLOW / BLOCK"],
  proof: ["12 DEC 2026", "MERKLE ROOT · 10 DEC 2026"],
  "about-trust": ["4 CONTRACTS", "SEPOLIA · 11155111"],
  "security-review": ["REVIEW MATRIX", "EXAMPLE"],
  "use-case-stablecoin": ["ISSUANCE", "MINT / BURN"],
  "use-case-rwa": ["ELIGIBILITY", "TRANSFER"],
  "use-case-smart-wallet": ["WALLET", "EXECUTION GUARD"],
  "scenario-stablecoin-controls": ["RESERVES", "ATTESTATION"],
  "scenario-rwa-controls": ["PROOF", "REVOCATION"],
  "scenario-wallet-controls": ["VALIDATE", "EXECUTE"],
  "travel-rule-on-chain": ["PAYMENT REQUEST", "COMPLIANCE ACK"],
  "ofac-sanctions-screening-blockchain": ["SANCTIONS", "SDN LIST"],
  "hong-kong-stablecoin-license": ["RESERVES", "HKMA · CAP. 656"],
  "mica-stablecoin-compliance": ["ART", "EMT"],
  "why-on-chain-compliance": ["EXECUTION", "EVIDENCE"],
  ledger: ["RECEIPT", "READBACK"],
  relay: ["DATA", "EXECUTION"],
} as const;

export type Subject = keyof typeof legends;

export function StudioImage({ subject, priority = false, compact = false }: {
  subject: Subject;
  priority?: boolean;
  compact?: boolean;
}) {
  const path = "/studio/" + subject;
  return (
    // The static export serves two precompressed sizes without an image service.
    // eslint-disable-next-line @next/next/no-img-element
    <img className="studio-image" src={path + ".avif"} alt="" width="1440" height="1080"
      srcSet={path + "-720.avif 720w, " + path + ".avif 1440w"}
      sizes={compact ? "(max-width: 720px) 93vw, 390px" : "(max-width: 800px) 96vw, (max-width: 1440px) 46vw, 680px"}
      loading={priority ? "eager" : "lazy"} decoding="async" />
  );
}

export function StudioPlate({ subject, priority = false, compact = false }: {
  subject: Subject;
  priority?: boolean;
  compact?: boolean;
}) {
  if (!Object.hasOwn(legends, subject)) throw new Error("Unknown illustration " + subject);
  const [first, last] = legends[subject];
  return (
    <div aria-hidden="true" className="fio-plate">
      <StudioImage subject={subject} priority={priority} compact={compact} />
      {!compact && (
        <svg className="studio-key" viewBox="0 0 620 44">
          <path d="M0 0h620" />
          <text x="10" y="32">{first}</text>
          <text x="610" y="32" textAnchor="end">{last}</text>
        </svg>
      )}
    </div>
  );
}
