import fs from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";

const root = path.resolve("public/art");
const sourceDir = path.resolve("art-source");
await fs.mkdir(sourceDir, { recursive: true });
await fs.mkdir(path.join(root, "v2"), { recursive: true });

const palette = {
  bg: "#edf3f5", panel: "#f9fbfb", ink: "#0b1822", muted: "#5a6d76", line: "#b8cbd3",
  cyan: "#20b9cc", cyanDark: "#0e7484", green: "#277b67", amber: "#b57928",
  dark: "#08131d", darkPanel: "#102430", darkLine: "#284652", onDark: "#edf5f7", darkMuted: "#a0b6c0",
};
const escape = value => String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

function diagram({ title, kicker, dark = false, blog = false, draw }) {
  const W = blog ? 1536 : 2048;
  const H = blog ? 900 : 1900;
  const S = Math.min(W / 1600, H / 1000);
  const c = dark
    ? { ...palette, bg: palette.dark, panel: palette.darkPanel, ink: palette.onDark, muted: palette.darkMuted, line: palette.darkLine }
    : palette;
  const X = value => value * W / 100;
  const Y = value => value * H / 100;
  const size = value => value * S;
  const parts = [];
  const text = (x, y, value, fontSize = 20, color = c.ink, weight = 500, anchor = "start", mono = false) => {
    parts.push(`<text x="${X(x)}" y="${Y(y)}" fill="${color}" font-family="${mono ? "Consolas, monospace" : "Arial, Helvetica, sans-serif"}" font-size="${size(fontSize)}" font-weight="${weight}" text-anchor="${anchor}">${escape(value)}</text>`);
  };
  const line = (x1, y1, x2, y2, color = c.line, width = 2, dash = "") => {
    parts.push(`<line x1="${X(x1)}" y1="${Y(y1)}" x2="${X(x2)}" y2="${Y(y2)}" stroke="${color}" stroke-width="${size(width)}" ${dash ? `stroke-dasharray="${size(dash)}"` : ""}/>`);
  };
  const rect = (x, y, w, h, fill = c.panel, stroke = c.line, radius = 12, strokeWidth = 2) => {
    parts.push(`<rect x="${X(x)}" y="${Y(y)}" width="${X(w)}" height="${Y(h)}" rx="${size(radius)}" fill="${fill}" stroke="${stroke}" stroke-width="${size(strokeWidth)}"/>`);
  };
  const circle = (x, y, r, fill = c.cyan, stroke = "none") => {
    parts.push(`<circle cx="${X(x)}" cy="${Y(y)}" r="${size(r)}" fill="${fill}" stroke="${stroke}" stroke-width="${size(2)}"/>`);
  };
  const arrow = (x1, y1, x2, y2, color = c.cyanDark, dash = "") => {
    line(x1, y1, x2, y2, color, 2.8, dash);
    const angle = Math.atan2(Y(y2) - Y(y1), X(x2) - X(x1));
    const length = size(12);
    const px = X(x2), py = Y(y2);
    const points = [
      [px, py],
      [px - length * Math.cos(angle - Math.PI / 6), py - length * Math.sin(angle - Math.PI / 6)],
      [px - length * Math.cos(angle + Math.PI / 6), py - length * Math.sin(angle + Math.PI / 6)],
    ].map(point => point.join(",")).join(" ");
    parts.push(`<polygon points="${points}" fill="${color}"/>`);
  };
  const panel = (x, y, w, h, heading, sub = "", accent = c.cyan) => {
    rect(x, y, w, h);
    circle(x + 2.2, y + 3.6, 5, accent);
    const headingSize = Math.max(15, Math.min(24, (w - 5) * 29 / Math.max(heading.length, 1)));
    text(x + 4, y + 4.3, heading, headingSize, c.ink, 650);
    if (sub) {
      const subSize = Math.max(14, Math.min(20, (w - 3) * 30 / Math.max(sub.length, 1)));
      text(x + 2.2, y + 8.1, sub, subSize, c.muted, 400);
    }
  };
  const chip = (x, y, value, color = c.cyanDark) => {
    const w = Math.max(10, value.length * 0.95 + 4);
    rect(x, y, w, 5.5, "transparent", color, 7, 1.8);
    text(x + 2, y + 3.7, value, 18, color, 600, "start", true);
  };
  const rows = (x, y, w, items, color = c.muted) => {
    items.forEach((item, index) => {
      const yy = y + index * 6.2;
      circle(x + 1, yy - 0.65, 3.5, index === items.length - 1 ? c.green : color);
      text(x + 3, yy, item, 20, c.ink, 450);
      if (index < items.length - 1) line(x, yy + 2.1, x + w, yy + 2.1, c.line, 1.2);
    });
  };
  draw({ text, line, rect, circle, arrow, panel, chip, rows, c, X, Y, size });
  const grid = `<defs><pattern id="grid" width="${size(56)}" height="${size(56)}" patternUnits="userSpaceOnUse"><path d="M ${size(56)} 0 L 0 0 0 ${size(56)}" fill="none" stroke="${c.line}" stroke-width="${size(0.7)}" opacity=".24"/></pattern></defs>`;
  const headerStart = parts.length;
  text(6, 6.5, kicker.toUpperCase(), 16, c.cyanDark, 600, "start", true);
  text(6, 12.5, title, 46, c.ink, 650);
  line(6, 16, 94, 16, c.line, 1.4);
  line(6, 93, 94, 93, c.line, 1.2);
  text(6, 96, "FIDESORIGIN / BUSINESS LOGIC MAP", 13, c.muted, 500, "start", true);
  text(94, 96, "INPUT > POLICY > EVIDENCE", 13, c.muted, 500, "end", true);
  const header = parts.splice(headerStart).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${grid}<rect width="${W}" height="${H}" fill="${c.bg}"/><rect width="${W}" height="${H}" fill="url(#grid)"/>${header}${parts.join("")}</svg>`;
}

const specs = [
  { slug: "hero-network", file: "hero-network-1200", title: "From risk signal to verifiable execution", kicker: "Compliance orchestration", dark: true, draw: d => {
    d.panel(6, 25, 22, 19, "01  RISK INPUT", "Address · profile · chain");
    d.panel(39, 25, 22, 19, "02  POLICY ENGINE", "Rules · limits · jurisdiction");
    d.panel(72, 25, 22, 19, "03  ON-CHAIN ACTION", "Allow · review · quarantine");
    d.arrow(28, 34.5, 38, 34.5); d.arrow(61, 34.5, 71, 34.5);
    d.panel(6, 55, 42, 27, "EVIDENCE PATH", "Every decision has a trace");
    d.rows(9, 66, 35, ["Policy version", "Transaction receipt", "Final-state readback"]);
    d.panel(54, 55, 40, 27, "REGISTRY STATE", "Published and independently queryable", d.c.green);
    d.chip(57, 66, "PROFILE SYNCED", d.c.cyan); d.chip(57, 74, "RECEIPT VERIFIED", d.c.green);
    d.circle(86, 70, 34, "none", d.c.cyan); d.circle(86, 70, 20, "none", d.c.line); d.circle(86, 70, 6, d.c.green);
  }},
  { slug: "risk-intelligence", title: "Normalize risk intelligence into explicit profiles", kicker: "Risk intelligence", draw: d => {
    d.text(7, 24, "SOURCE RECORDS", 15, d.c.muted, 600, "start", true);
    ["OFAC", "UKSL", "OpenSanctions", "Scam Sniffer"].forEach((value, i) => d.panel(6, 28 + i * 13, 22, 10, value, "Source-specific record"));
    d.panel(39, 35, 23, 33, "NORMALIZATION", "Identifier · chain · category");
    d.rows(42, 48, 17, ["Deduplicate", "Preserve provenance", "Map risk tags"]);
    d.panel(72, 28, 22, 53, "RISK PROFILE", "Queryable policy input", d.c.green);
    d.chip(75, 41, "ADDRESS / ID"); d.chip(75, 49, "CHAIN"); d.chip(75, 57, "RISK TAGS"); d.chip(75, 65, "SOURCE TIME");
    d.arrow(28, 48, 38, 48); d.arrow(62, 48, 71, 48);
  }},
  { slug: "policy-engine", title: "Evaluate every rule before execution", kicker: "Deterministic policy engine", draw: d => {
    ["KYC / ELIGIBILITY", "TRANSFER LIMIT", "JURISDICTION", "TIMELOCK"].forEach((value, i) => {
      const x = 6 + i * 23;
      d.panel(x, 28, 19, 18, `0${i + 1}  ${value}`, "Explicit rule input");
      if (i < 3) d.arrow(x + 19, 37, x + 22, 37);
    });
    d.panel(30, 57, 40, 20, "POLICY RESULT", "Same inputs produce the same decision");
    d.arrow(50, 46, 50, 56);
    d.chip(15, 83, "ALLOW", d.c.green); d.chip(42, 83, "REVIEW", d.c.amber); d.chip(70, 83, "QUARANTINE", d.c.amber);
    d.arrow(45, 77, 25, 82, d.c.green); d.arrow(50, 77, 50, 82, d.c.amber); d.arrow(55, 77, 76, 82, d.c.amber);
  }},
  { slug: "audit-ledger", title: "Reconstruct the decision from evidence", kicker: "Audit and proof trail", draw: d => {
    d.text(7, 24, "MERKLE VERIFICATION", 15, d.c.muted, 600, "start", true);
    [10, 25, 40, 55].forEach((x, i) => { d.panel(x - 5, 70, 10, 11, `LEAF ${i + 1}`, "Record"); d.arrow(x, 69, i % 2 ? 40 : 17.5, 55); });
    d.panel(12, 44, 12, 11, "NODE A", "Hash"); d.panel(34, 44, 12, 11, "NODE B", "Hash");
    d.arrow(18, 43, 28, 32); d.arrow(40, 43, 30, 32); d.panel(23, 24, 14, 10, "ROOT", "Published proof", d.c.green);
    d.panel(66, 27, 28, 55, "EVIDENCE BUNDLE", "Independent verification", d.c.green);
    d.rows(69, 42, 21, ["Policy identifier", "Transaction receipt", "Merkle proof", "Final state"]);
  }},
  { slug: "use-case-stablecoin", title: "A policy-bound stablecoin operating path", kicker: "Stablecoin issuer workflow", draw: d => {
    ["RESERVE ATTESTATION", "ISSUANCE POLICY", "TRANSFER SCREEN", "AUDIT RECEIPT"].forEach((value, i) => {
      const x = 6 + i * 23;
      d.panel(x, 28, 19, 20, `0${i + 1}`, value, i === 3 ? d.c.green : d.c.cyan);
      if (i < 3) d.arrow(x + 19, 38, x + 22, 38);
    });
    d.panel(6, 61, 88, 20, "REGULATORY MAPPING", "Technical controls mapped to reviewed legal obligations");
    d.chip(12, 70, "MICA POLICY MAP"); d.chip(38, 70, "HK REQUIREMENTS"); d.chip(65, 70, "SANCTIONS CONTROLS");
  }},
  { slug: "use-case-rwa", title: "Per-asset policy and eligibility proofs", kicker: "Tokenized real-world assets", draw: d => {
    d.panel(6, 29, 23, 39, "ASSET REGISTRY", "Token · jurisdiction · issuer");
    d.chip(9, 44, "ASSET ID"); d.chip(9, 52, "POLICY VERSION");
    d.panel(39, 25, 25, 48, "ASSET POLICY", "Scoped to each token");
    d.rows(42, 40, 18, ["Investor eligibility", "Jurisdiction rule", "Transfer restriction"]);
    d.panel(73, 29, 21, 39, "ELIGIBILITY PROOF", "Verify without exposing identity", d.c.green);
    d.arrow(29, 48, 38, 48); d.arrow(64, 48, 72, 48);
    d.chip(30, 82, "SCOPED TRANSFER"); d.chip(58, 82, "PROOF VERIFIED", d.c.green);
  }},
  { slug: "use-case-smart-wallet", title: "Screen intent before the wallet executes", kicker: "Smart wallet controls", draw: d => {
    d.panel(6, 29, 23, 24, "USER INTENT", "Call · amount · destination");
    d.panel(39, 25, 25, 34, "PRE-EXECUTION POLICY", "Evaluate before signing");
    d.rows(42, 40, 18, ["Session limits", "Contract allowlist", "Risk profile"]);
    d.panel(73, 29, 21, 24, "SMART ACCOUNT", "Execute or reject", d.c.green);
    d.arrow(29, 41, 38, 41); d.arrow(64, 41, 72, 41);
    d.panel(16, 70, 68, 13, "EXPLICIT OUTCOME", "Validated call path · rejection reason · execution receipt");
  }},
  { slug: "about-trust", title: "Trust comes from independently checkable state", kicker: "Verification over opacity", draw: d => {
    d.panel(6, 27, 25, 31, "PUBLISHED POLICY", "Explicit rules and versions");
    d.panel(37.5, 27, 25, 31, "INDEPENDENT DATA", "Provenance and timestamps");
    d.panel(69, 27, 25, 31, "VERIFIABLE EXECUTION", "Receipts and final state", d.c.green);
    d.arrow(20, 59, 42, 70); d.arrow(50, 59, 50, 70); d.arrow(80, 59, 58, 70);
    d.panel(22, 71, 56, 13, "SAME INPUTS > SAME RESULT > PUBLIC EVIDENCE", "Determinism instead of a black-box assurance", d.c.green);
  }},
  { slug: "security-review", title: "From code review to reproducible release evidence", kicker: "Security engineering", draw: d => {
    d.panel(6, 27, 25, 43, "01  REVIEW", "Trace trust boundaries");
    d.rows(9, 42, 18, ["Access control", "Failure paths", "Upgrade assumptions"]);
    d.panel(37.5, 27, 25, 43, "02  VERIFY", "Exercise the actual code");
    d.rows(40.5, 42, 18, ["Unit regression", "Integration paths", "Adversarial cases"]);
    d.panel(69, 27, 25, 43, "03  PUBLISH", "Make evidence inspectable", d.c.green);
    d.rows(72, 42, 18, ["Source commit", "Test record", "Release artifact"]);
    d.arrow(31, 48, 36.5, 48); d.arrow(62.5, 48, 68, 48);
  }},
  { slug: "travel-rule-on-chain", title: "Separate asset transfer from required information", kicker: "Travel Rule information flow", blog: true, draw: d => {
    ["ORIGINATOR", "ORIGINATING VASP", "BENEFICIARY VASP", "BENEFICIARY"].forEach((value, i) => d.panel(5 + i * 24, 28, 19, 17, value, "Participant"));
    d.arrow(24, 36.5, 28, 36.5); d.arrow(48, 36.5, 52, 36.5); d.arrow(72, 36.5, 76, 36.5);
    d.text(7, 57, "ASSET TRANSFER", 15, d.c.cyanDark, 600, "start", true); d.arrow(20, 60, 83, 60, d.c.cyanDark);
    d.text(7, 71, "REQUIRED INFORMATION", 15, d.c.amber, 600, "start", true); d.arrow(20, 74, 83, 74, d.c.amber, 8);
    d.chip(29, 82, "ORIGINATOR DATA"); d.chip(57, 82, "BENEFICIARY DATA");
  }},
  { slug: "ofac-sanctions-screening-blockchain", title: "A sanctions match must lead to an explicit decision", kicker: "Sanctions screening path", blog: true, draw: d => {
    d.panel(5, 29, 21, 25, "ADDRESS INPUT", "Chain · identifier");
    d.panel(38, 25, 24, 34, "LIST MATCHING", "Current source snapshot");
    d.rows(41, 40, 17, ["Identifier match", "Source timestamp", "Risk tag"]);
    d.panel(74, 29, 21, 25, "POLICY DECISION", "Allow · review · block", d.c.green);
    d.arrow(26, 41, 37, 41); d.arrow(62, 41, 73, 41);
    d.chip(12, 73, "PROVENANCE"); d.chip(44, 73, "DECISION REASON"); d.chip(75, 73, "AUDIT RECEIPT", d.c.green);
  }},
  { slug: "hong-kong-stablecoin-license", title: "Map issuer obligations to reviewed controls", kicker: "Hong Kong stablecoin requirements", blog: true, draw: d => {
    ["GOVERNANCE", "RESERVE", "REDEMPTION", "TRANSFERS"].forEach((value, i) => {
      const y = 25 + i * 14;
      d.panel(6, y, 24, 11, value, "Legal obligation");
      d.arrow(30, y + 5.5, 39, y + 5.5);
      d.panel(40, y, 54, 11, ["Issuer accountability", "Attestation interface", "Redemption process", "Screening and evidence"][i], "Technical mapping · legal review required", i === 3 ? d.c.green : d.c.cyan);
    });
    d.text(50, 86, "TECHNICAL MAPPING — NOT A LICENSE OR CERTIFICATION", 13, d.c.muted, 600, "middle", true);
  }},
  { slug: "mica-stablecoin-compliance", title: "Translate issuer obligations into testable policy evidence", kicker: "MiCA compliance architecture", blog: true, draw: d => {
    d.panel(6, 27, 23, 42, "ISSUER DUTIES", "Reviewed legal obligations");
    d.rows(9, 42, 16, ["Governance", "Reserve", "Disclosure"]);
    d.panel(39, 27, 23, 42, "POLICY MAPPING", "Explicit controls");
    d.rows(42, 42, 16, ["Roles", "Limits", "Evidence"]);
    d.panel(72, 27, 22, 42, "TEST RECORD", "Reproducible result", d.c.green);
    d.arrow(29, 48, 38, 48); d.arrow(62, 48, 71, 48);
    d.text(50, 84, "POLICY SUPPORT — NOT LEGAL CERTIFICATION", 13, d.c.muted, 600, "middle", true);
  }},
  { slug: "why-on-chain-compliance", title: "Move the decision boundary into verifiable execution", kicker: "Off-chain response vs on-chain policy", blog: true, draw: d => {
    d.panel(6, 25, 39, 50, "OFF-CHAIN API", "External decision boundary", d.c.amber);
    d.rows(10, 41, 29, ["Mutable response", "Hidden policy state", "External trust assumption"]);
    d.panel(55, 25, 39, 50, "ON-CHAIN POLICY", "Verifiable decision boundary", d.c.green);
    d.rows(59, 41, 29, ["Explicit policy state", "Deterministic execution", "Public transaction receipt"]);
    d.arrow(45, 50, 54, 50, d.c.cyanDark);
    d.chip(31, 84, "SHIFT THE VERIFICATION BOUNDARY");
  }},
  { slug: "scenario-stablecoin-controls", title: "Trace policy coverage across the asset lifecycle", kicker: "Illustrative stablecoin integration", blog: true, draw: d => {
    ["RESERVE DATA", "ISSUANCE", "TRANSFERS", "EVIDENCE"].forEach((value, i) => {
      const x = 5 + i * 24;
      d.panel(x, 28, 19, 20, `0${i + 1}  ${value}`, ["Attestation interface", "Mint and burn policy", "Covered call screening", "Receipt and final state"][i], i === 3 ? d.c.green : d.c.cyan);
      if (i < 3) d.arrow(x + 19, 38, x + 23, 38);
    });
    d.panel(5, 61, 90, 20, "DEPLOYMENT BOUNDARY", "Map each covered call to a versioned policy and an inspectable receipt");
    d.chip(9, 70, "SOURCE REVIEW"); d.chip(32, 70, "POLICY VERSION"); d.chip(55, 70, "CALL COVERAGE"); d.chip(77, 70, "FINAL STATE", d.c.green);
  }},
  { slug: "scenario-rwa-controls", title: "Keep asset eligibility and transfer policy explicit", kicker: "Illustrative RWA integration", blog: true, draw: d => {
    d.panel(5, 27, 25, 39, "ASSET POLICY", "Token and jurisdiction scope");
    d.rows(8, 42, 18, ["Policy identifier", "Investor rule", "Transfer restriction"]);
    d.panel(37.5, 27, 25, 39, "ELIGIBILITY", "Proof lifecycle");
    d.rows(40.5, 42, 18, ["Issue", "Verify", "Revoke"]);
    d.panel(70, 27, 25, 39, "TRANSFER PATH", "Covered asset calls", d.c.green);
    d.rows(73, 42, 18, ["Mint", "Transfer", "Receipt"]);
    d.arrow(30, 46.5, 36.5, 46.5); d.arrow(62.5, 46.5, 69, 46.5);
    d.panel(5, 75, 90, 11, "DATA BOUNDARY", "Keep identity records outside public proof payloads · review metadata leakage and revocation");
  }},
  { slug: "scenario-wallet-controls", title: "Define where userOperation validation begins and ends", kicker: "Illustrative smart-wallet integration", blog: true, draw: d => {
    d.panel(5, 27, 25, 31, "USEROP INPUT", "Call · amount · destination");
    d.rows(8, 42, 18, ["Sender", "Call data", "Value"]);
    d.panel(37.5, 27, 25, 31, "VALIDATION PATH", "Covered entry-point logic");
    d.rows(40.5, 42, 18, ["Session limits", "Contract allowlist", "Risk input"]);
    d.panel(70, 27, 25, 31, "EXECUTION PATH", "Allow or reject", d.c.green);
    d.rows(73, 42, 18, ["Execute", "Reject", "Receipt"]);
    d.arrow(30, 42.5, 36.5, 42.5); d.arrow(62.5, 42.5, 69, 42.5);
    d.panel(5, 70, 90, 20, "COVERAGE CHECK", "Enumerate direct calls, admin paths, upgrades, and failure behavior before deployment");
    d.chip(10, 82, "ENTRY POINT"); d.chip(38, 82, "ALTERNATE PATHS"); d.chip(69, 82, "MEASURE OVERHEAD", d.c.green);
  }},
];

const requested = new Set(process.argv.slice(2));
for (const spec of specs) {
  if (requested.size && !requested.has(spec.slug)) continue;
  const blog = Boolean(spec.blog);
  const svg = diagram(spec);
  await fs.writeFile(path.join(sourceDir, `${spec.slug}.svg`), svg);
  const widths = blog ? [480, 768, 1024, 1536] : [960, 1280, 1600, 2048];
  const W = blog ? 1536 : 2048;
  const H = blog ? 900 : 1900;
  const baseName = spec.file || spec.slug;
  await sharp(Buffer.from(svg)).resize(W, H).webp({ quality: 94, smartSubsample: true }).toFile(path.join(root, `${baseName}.webp`));
  for (const width of widths) {
    const height = Math.round(width * H / W);
    const image = sharp(Buffer.from(svg)).resize(width, height);
    await image.clone().webp({ quality: 92, smartSubsample: true }).toFile(path.join(root, "v2", `${spec.slug}-${width}.webp`));
    await image.clone().avif({ quality: 68, effort: 6 }).toFile(path.join(root, "v2", `${spec.slug}-${width}.avif`));
  }
  console.log(`${spec.slug}: SVG + ${widths.length * 2 + 1} raster assets`);
}
