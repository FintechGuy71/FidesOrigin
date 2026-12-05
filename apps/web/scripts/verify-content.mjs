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
const architectureBoundaries = {
  en: 'It cannot prove every real-world fact or protect an unintegrated path.',
  cn: '它无法证明每一个现实事实，也无法保护未集成的路径。',
  tw: '它無法證明每一個現實事實，也無法保護未整合的路徑。',
  jp: 'すべての現実事実を証明したり、未統合パスを保護したりすることはできません。',
};
const architectureHeadings = {
  en: 'On-Chain<br /><span>Control Boundaries</span>',
  cn: '链上<br /><span>控制边界</span>',
  tw: '鏈上<br /><span>控制邊界</span>',
  jp: 'オンチェーン<br /><span>制御の境界</span>',
};
const architectureSeoTitles = {
  en: 'On-Chain Control Architecture: Execution, Evidence and Failure Boundaries',
  cn: '链上控制架构：执行、证据与失败边界',
  tw: '鏈上控制架構：執行、證據與失敗邊界',
  jp: 'オンチェーン制御アーキテクチャ：実行、証拠、障害の境界',
};
const architectureRegistry = fs.readFileSync(path.join(root, 'i18n/registry.ts'), 'utf8');
for (const locale of ['en', 'cn', 'tw', 'jp']) {
  const article = fs.readFileSync(path.join(root, `components/legacy/pages/blog-why-on-chain-compliance.${locale}.tsx`), 'utf8');
  if (!article.includes(architectureBoundaries[locale]) || !article.includes(architectureHeadings[locale]) || !architectureRegistry.includes(architectureSeoTitles[locale])) failures.push(`architecture ${locale}: missing refined title or execution boundary`);
  if (!article.includes('Source-aligned execution excerpt') || !article.includes('Solidity ^0.8.20') || !article.includes('_checkCompliance') || !article.includes('<pre tabIndex={0}>')) failures.push(`architecture ${locale}: missing accessible source-aligned code excerpt`);
  if (!article.includes('examples/CompliantStableCoin.sol') || !article.includes('contracts/FidesCompliance.sol') || (article.match(/className="source-link"/g) || []).length !== 2) failures.push(`architecture ${locale}: incomplete implementation references`);
  if (/The End of API-Based Compliance|every major compliance stack|fundamentally broken premise|The API Model Is Wrong|No API key\. No rate limit|you don't need a compliance vendor|API era of crypto compliance is ending|evaluateTransaction|API 合规模式的终结|同一个架构错误|没有 API key/.test(article)) failures.push(`architecture ${locale}: retired adversarial or fictitious-interface claim remains`);
  if (/·\s*·/.test(article)) failures.push(`architecture ${locale}: empty or duplicated metadata label remains`);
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
