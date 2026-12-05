import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const targets = [path.join(root, 'components/legacy/pages'), path.join(root, 'i18n')];
const files = [];
function collect(target) {
  const stat = fs.statSync(target);
  if (stat.isFile()) { if (/\.(ts|tsx)$/.test(target)) files.push(target); return; }
  for (const entry of fs.readdirSync(target)) collect(path.join(target, entry));
}
targets.forEach(collect);

const forbidden = [
  ['unqualified zero-latency claim', /zero[ -]latency|零延迟|零延遲|ゼロレイテンシ/i],
  ['unqualified bypass-proof claim', /un-?bypassable|no bypass possible|bypass impossible|impossible to bypass|无法绕过|無法繞過|迂回不可能|バイパスは一切不可能/i],
  ['unsubstantiated independent-audit label', /independent security audit|独立安全审计|獨立安全審計|独立セキュリティ監査/i],
  ['retired latency or network claim', /<50ms|6 Networks|6 条网络|6 ネットワーク/],
  ['historical RiskRegistry address', /0xdA4D86D812b4AdF3e0023a6D4b1FF20139abD3b3/i],
  ['retired public API hostname', /api\.fidesorigin\.com/i],
  ['illustrative customer performance claim', /\$2B\+|\$50M|50K\+|&lt;10ms/i],
];
const failures = [];
for (const file of files) {
  const text = fs.readFileSync(file, 'utf8');
  for (const [label, pattern] of forbidden) if (pattern.test(text)) failures.push(`${path.relative(root, file)}: ${label}`);
}
const caseStudies = fs.readFileSync(path.join(root, 'components/legacy/pages/case-studies.en.tsx'), 'utf8');
if (!caseStudies.includes('not customer deployments, measured outcomes, or endorsements')) failures.push('case studies: missing composite-scenario disclosure');
if (/testimonial/i.test(caseStudies)) failures.push('case studies: unsupported testimonials remain');
const securityDisclosures = {
  en: 'These organizations did not perform this review',
  cn: '这些机构并未执行本次审查',
  tw: '這些機構並未執行本次審查',
  jp: 'これらの組織が本レビューを実施したわけではありません',
};
for (const [locale, disclosure] of Object.entries(securityDisclosures)) {
  const security = fs.readFileSync(path.join(root, `components/legacy/pages/security.${locale}.tsx`), 'utf8');
  if (!security.includes(disclosure)) failures.push(`security ${locale}: missing third-party review-scope disclosure`);
  if (/battle-tested|Forta bots monitor all|without proxy risks|No single point of compromise|48-hour timelock on all sensitive operations/i.test(security)) failures.push(`security ${locale}: unsupported security absolute remains`);
}
const shell = fs.readFileSync(path.join(root, 'components/legacy/LegacyShell.tsx'), 'utf8');
if (!shell.includes('pagePath.startsWith("/blog/")') || !shell.includes('dict.footer.articleDisclaimer')) failures.push('blog articles: missing shared legal-scope disclaimer');
for (const locale of ['en', 'cn', 'tw', 'jp']) {
  const dictionary = fs.readFileSync(path.join(root, `i18n/dictionaries/${locale}.ts`), 'utf8');
  if (!dictionary.includes('articleDisclaimer:') || !dictionary.includes('copyFailed:') || !dictionary.includes('unavailable:')) failures.push(`${locale}: incomplete resilience or disclosure labels`);
}
if (failures.length) {
  console.error(failures.join('\n'));
  process.exit(1);
}
console.log(`Content audit passed: ${files.length} source files, ${forbidden.length} claim families, four locale label sets.`);
