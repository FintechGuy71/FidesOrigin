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
const ofacBoundaries = {
  en: 'It does not establish OFAC jurisdiction, identify every blocked person, or guarantee sanctions compliance.',
  cn: '它不会确立 OFAC 管辖权、识别每个被封锁人士或保证制裁合规。',
  tw: '它不會確立 OFAC 管轄權、識別每個被封鎖人士或保證制裁合規。',
  jp: 'OFAC 管轄権の成立、すべてのブロック対象者の特定、制裁コンプライアンスを保証するものではありません。',
};
const ofacHeadings = {
  en: 'OFAC Screening Controls', cn: 'OFAC 制裁筛查', tw: 'OFAC 制裁篩查', jp: 'OFACスクリーニング制御',
};
const ofacSeoTitles = {
  en: 'OFAC Blockchain Screening: Lists, Ownership, Risk Data and Control Boundaries',
  cn: 'OFAC 区块链筛查：名单、所有权、风险数据与控制边界',
  tw: 'OFAC 區塊鏈篩查：名單、所有權、風險資料與控制邊界',
  jp: 'OFAC ブロックチェーンスクリーニング：リスト、所有権、リスクデータ、制御の境界',
};
const ofacRegistry = fs.readFileSync(path.join(root, 'i18n/registry.ts'), 'utf8');
for (const locale of ['en', 'cn', 'tw', 'jp']) {
  const article = fs.readFileSync(path.join(root, `components/legacy/pages/blog-ofac-sanctions-screening-blockchain.${locale}.tsx`), 'utf8');
  const articleText = article.replace(/<[^>]+>/g, '');
  if (!article.includes(ofacBoundaries[locale]) || !articleText.includes(ofacHeadings[locale]) || !ofacRegistry.includes(ofacSeoTitles[locale])) failures.push(`OFAC ${locale}: missing refined title or compliance boundary`);
  if (!article.includes('ofac.treasury.gov/media/913571/download') || !article.includes('ofac.treasury.gov/faqs/topic/1626') || !article.includes('ofac.treasury.gov/faqs/all-faqs')) failures.push(`OFAC ${locale}: incomplete official sources`);
  if ((article.match(/className="source-link"/g) || []).length !== 3) failures.push(`OFAC ${locale}: expected three accessible source links`);
  if (/Every transfer must be evaluated before execution|Even direct contract calls trigger compliance checks|FidesOrigin uses Chainlink Functions|On-chain enforcement is the answer|legal requirement for any protocol operating in or serving US persons|On-chain registries must be updated autonomously|每笔转账在执行前都必须经过评估|每筆轉帳在執行前都必須經過評估|すべての送金は実行前に評価しなければならない/.test(article)) failures.push(`OFAC ${locale}: retired universal-coverage or autonomous-update claim remains`);
  if (/className="micro">[^<]*·\s*·/.test(article)) failures.push(`OFAC ${locale}: empty or duplicated metadata label remains`);
}
if (failures.length) {
  console.error(failures.join('\n'));
  process.exit(1);
}
console.log(`Content audit passed: ${files.length} source files, ${forbidden.length} claim families, four locale label sets.`);
