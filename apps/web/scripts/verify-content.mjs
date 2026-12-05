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
const hkBoundaries = {
  en: 'It does not by itself obtain an HKMA licence, establish reserve backing, or certify legal compliance.',
  cn: '它本身不会取得 HKMA 牌照、建立储备支持或证明法律合规。',
  tw: '它本身不會取得 HKMA 牌照、建立儲備支持或證明法律合規。',
  jp: 'それだけで HKMA ライセンスの取得、リザーブ裏付けの成立、法的コンプライアンスの認証を行うものではありません。',
};
const hkHeadings = {
  en: 'Hong Kong Stablecoin Licensing',
  cn: '中国香港稳定币牌照',
  tw: '中國香港穩定幣牌照',
  jp: '香港のステーブルコイン規制',
};
const hkSeoTitles = {
  en: 'Hong Kong Stablecoin Issuer Licensing: Requirements and Control Boundaries',
  cn: '中国香港稳定币发行方牌照：要求与控制边界',
  tw: '中國香港穩定幣發行方牌照：要求與控制邊界',
  jp: '香港のステーブルコイン発行者ライセンス：要件と制御の境界',
};
const hkRegistry = fs.readFileSync(path.join(root, 'i18n/registry.ts'), 'utf8');
for (const locale of ['en', 'cn', 'tw', 'jp']) {
  const article = fs.readFileSync(path.join(root, `components/legacy/pages/blog-hong-kong-stablecoin-license.${locale}.tsx`), 'utf8');
  const articleText = article.replace(/<[^>]+>/g, '');
  if (!article.includes(hkBoundaries[locale]) || !articleText.includes(hkHeadings[locale]) || !hkRegistry.includes(hkSeoTitles[locale])) failures.push(`Hong Kong stablecoin ${locale}: missing refined title or licensing boundary`);
  if (!article.includes('20250729-4') || !article.includes('Guideline_on_supervision_of_licensed_stablecoin_issuers_eng.pdf') || !article.includes('Explanatory_Notes_on_Licensing_of_Stablecoin_Issuers_eng.pdf') || !article.includes('20260410-4') || !article.includes('stablecoin-issuers/')) failures.push(`Hong Kong stablecoin ${locale}: incomplete official sources`);
  if ((article.match(/className="source-link"/g) || []).length !== 5) failures.push(`Hong Kong stablecoin ${locale}: expected five accessible source links`);
  if (/introduced its stablecoin issuer licensing regime in 2024|All transfers must be screened|Continuous monitoring of all wallets|Automatic flagging and reporting|No API dependency means no downtime|Risk profiles are updated via Chainlink Functions|于 2024 年推出|於 2024 年推出|2024 年にステーブルコイン発行者|8000 港元|8,000 港元|8,000 HKD/.test(article)) failures.push(`Hong Kong stablecoin ${locale}: retired timeline, threshold, or absolute-control claim remains`);
  if (/className="micro">[^<]*·\s*·/.test(article)) failures.push(`Hong Kong stablecoin ${locale}: empty or duplicated metadata label remains`);
}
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
