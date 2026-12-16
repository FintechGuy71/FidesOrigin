import CaseStudiesPage, { type CaseStudiesCopy } from "../CaseStudiesPage";

const copy: CaseStudiesCopy = {
  label: "Integration scenarios",
  heading: ["Compliance ", "by design"],
  lead: "Explore where to check a token transfer, an investor credential, or a smart-wallet operation.",
  disclosure: "These are design examples, not customer deployments, measured outcomes, or endorsements.",
  pseudocode: "Pseudocode",
  scenarios: {
    stablecoin: {
      tag: "Stablecoin",
      title: "Setting rules for a euro-backed stablecoin",
      context: "An issuer planning a euro-backed token for the EU market needs to coordinate sanctions screening, reserve checks, and transaction limits. Each source needs an owner and an update schedule.",
      controls: "Check the policy at each covered mint, burn, and transfer. Review the legal requirements for reserves and investor eligibility, then test the deployed interfaces against them. A configuration switch alone cannot establish compliance.",
      checks: [
        ["3 paths", "Mint, burn, and transfer"],
        ["Versioned", "Policy and source inputs"],
        ["Receipts", "Decisions and final state"]
      ],
      alt: "Example reserve check comparing cash reserves to the amount of stablecoins issued.",
      caption: "Sample reserve data. Verify its source and applicable requirements before use."
    },
    rwa: {
      tag: "RWA",
      title: "Investor eligibility across jurisdictions",
      context: "A real estate platform offers tokens for properties in different jurisdictions. The same investor may qualify for one property and be ineligible for another.",
      controls: "Assign each token a policy and define how to update it. A Merkle proof can establish membership without publishing an identity record. Review how to revoke proofs, manage keys, limit metadata exposure, and protect records held off-chain.",
      checks: [
        ["Per asset", "Policy and jurisdiction"],
        ["Revocable", "Eligibility credentials"],
        ["Selective", "Proof-based disclosure"]
      ],
      alt: "Example property token with two valid credentials and a third withdrawn after eligibility changed.",
      caption: "Sample credentials. Review revocation and metadata exposure."
    },
    wallet: {
      tag: "Smart wallet",
      title: "Exploring an ERC-4337 integration",
      context: "The CompliantSmartWallet example supports direct and signature-relayed execution. It has no ERC-4337 account validation implementation and is not deployed on Sepolia.",
      controls: "A separate ERC-4337 account could check destinations and call data in validateUserOp. This would only cover operations reaching that validation path. Test alternate entry points, including operations submitted directly to a bundler, and measure the gas overhead.",
      checks: [
        ["Entry points", "List protected calls"],
        ["Validation", "Check each target and payload"],
        ["Gas", "Measure success and failure paths"]
      ],
      alt: "A hypothetical wallet operation runs through signing, validation, and execution.",
      caption: "Proposed userOp flow. An EntryPoint integration needs its own implementation and tests."
    }
  },
  walletLink: "Review the example wallet’s actual execution paths",
  checklist: "Evaluation checklist",
  beforeDeployment: "What to verify before deployment",
  criteria: [
    ["Integration coverage", "List every mint, transfer, user operation, admin, and upgrade entry point. Test accepted and rejected calls."],
    ["Data provenance and freshness", "Record the sources, update schedules, revocations, failure behavior, and timestamps behind each result."],
    ["Operational evidence", "Measure latency, review access controls, retain transaction receipts, and arrange legal and security reviews for the intended deployment."]
  ],
  evaluate: "Evaluate the reference integration",
  invitation: "Inspect the deployed testnet contracts or discuss the controls your architecture needs.",
  verify: "Verify Deployment",
  contact: "Contact Us"
};

export default function ContentCaseStudiesEN() {
  return <CaseStudiesPage lang="en" copy={copy} />;
}
