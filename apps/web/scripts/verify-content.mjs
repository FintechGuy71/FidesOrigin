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
  ['compatibility API alias in user-facing content', /fidesorigin-api\.vercel\.app/i],
  ['illustrative customer performance claim', /\$2B\+|\$50M|50K\+|&lt;10ms/i],
];
const failures = [];
for (const file of files) {
  const text = fs.readFileSync(file, 'utf8');
  for (const [label, pattern] of forbidden) if (pattern.test(text)) failures.push(`${path.relative(root, file)}: ${label}`);
}
const travelRuleBoundaries = {
  en: 'they do not by themselves satisfy Travel Rule information exchange or other legal obligations.',
  cn: '它们本身并不满足旅行规则的信息交换或其他法律义务。',
  tw: '它們本身並不滿足旅行規則的資訊交換或其他法律義務。',
  jp: 'それだけでトラベルルールの情報交換やその他の法的義務を満たすものではありません。',
};
const travelRuleTitles = {
  en: 'Travel Rule Architecture: VASP Messaging and On-Chain Controls',
  cn: '旅行规则架构：VASP 信息交换与链上控制',
  tw: '旅行規則架構：VASP 資訊交換與鏈上控制',
  jp: 'トラベルルールの設計：VASP 情報交換とオンチェーン制御',
};
const travelRuleHeadings = {
  en: 'Travel Rule Architecture',
  cn: '旅行规则架构',
  tw: '旅行規則架構',
  jp: 'トラベルルールの設計',
};
const travelRegistry = fs.readFileSync(path.join(root, 'i18n/registry.ts'), 'utf8');
for (const locale of ['en', 'cn', 'tw', 'jp']) {
  const article = fs.readFileSync(path.join(root, `components/legacy/pages/blog-travel-rule-on-chain.${locale}.tsx`), 'utf8');
  const articleText = article.replace(/<[^>]+>/g, '');
  if (!article.includes(travelRuleBoundaries[locale]) || !articleText.includes(travelRuleHeadings[locale]) || !travelRegistry.includes(travelRuleTitles[locale])) failures.push(`travel rule ${locale}: missing refined title or legal boundary`);
  if (!article.includes('Updated-Guidance-VA-VASP.pdf') || !article.includes('update-Recommendation-16-payment-transparency-june-2025') || !article.includes('eur-lex.europa.eu/eli/reg/2023/1113')) failures.push(`travel rule ${locale}: incomplete official sources`);
  if (/above USD 1,000|screening cannot be bypassed|impossible to rewrite|Total added latency: zero off-chain round-trips|2-12 seconds|2–12 seconds|超过 1000 美元|超過 1,000 美元|1,000 米ドルを超える送金について/.test(article)) failures.push(`travel rule ${locale}: retired threshold, latency, or absolute-control claim remains`);
  if (/className="micro">[^<]*·\s*·/.test(article)) failures.push(`travel rule ${locale}: empty or duplicated metadata label remains`);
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
const rwaDisclosures = {
  en: ['Technical controls do not establish compliance by themselves.', 'Illustrative interface'],
  cn: ['技术控制本身不构成合规。', '示意接口'],
  tw: ['技術控制本身不構成合規。', '示意介面'],
  jp: ['技術的制御だけでコンプライアンスが成立するわけではありません。', '例示インターフェース'],
};
for (const [locale, [boundary, interfaceLabel]] of Object.entries(rwaDisclosures)) {
  const rwa = fs.readFileSync(path.join(root, `components/legacy/pages/use-cases-rwa-tokenization.${locale}.tsx`), 'utf8');
  if (!rwa.includes(boundary) || !rwa.includes(interfaceLabel)) failures.push(`RWA ${locale}: missing legal-review boundary or illustrative-interface label`);
  if (/no bypass paths|150\+ jurisdictions|no API calls, no delays|Meet EU Markets in Crypto-Assets requirements|Full audit trail for securities regulators/i.test(rwa)) failures.push(`RWA ${locale}: unsupported coverage or automatic-compliance claim remains`);
}
const stablecoinBoundaries = {
  en: 'Token hooks alone do not implement the Travel Rule.',
  cn: '代币钩子本身并不实现旅行规则。',
  tw: '代幣鉤子本身並不實現旅行規則。',
  jp: 'トークンフックだけでトラベルルールは実装されません。',
};
const walletBoundaries = {
  en: 'No EntryPoint validation or session-key implementation is claimed here.',
  cn: '此处不宣称实现 EntryPoint 验证或 Session Key。',
  tw: '此處不宣稱實作 EntryPoint 驗證或 Session Key。',
  jp: 'EntryPoint 検証やセッションキーの実装はここでは主張しません。',
};
for (const locale of ['en', 'cn', 'tw', 'jp']) {
  const stable = fs.readFileSync(path.join(root, `components/legacy/pages/use-cases-stablecoin-compliance.${locale}.tsx`), 'utf8');
  if (!stable.includes(stablecoinBoundaries[locale]) || !stable.includes('Source-aligned constructor excerpt') || !stable.includes('examples/CompliantStableCoin.sol')) failures.push(`stablecoin ${locale}: missing source alignment or operational boundary`);
  if (/Meet MiCA, Hong Kong|OFAC\/UN sanctions screening for every transfer|Full audit trail for regulators|Every transfer is automatically screened|_requireKYC|_setMaxTransferAmount/i.test(stable)) failures.push(`stablecoin ${locale}: unsupported regulatory, coverage, or interface claim remains`);
  const wallet = fs.readFileSync(path.join(root, `components/legacy/pages/use-cases-smart-wallet.${locale}.tsx`), 'utf8');
  if (!wallet.includes(walletBoundaries[locale]) || !wallet.includes('IWalletCompliance.Operation') || !wallet.includes('compliantOp') || !wallet.includes('examples/CompliantSmartWalletBase.sol')) failures.push(`smart wallet ${locale}: missing source-aligned execution excerpt or integration boundary`);
  if (/any ERC-4337 entrypoint|any bundler|Automatic screening of all destination addresses and call data|Risk checks at the entrypoint level|Session Key Support|before bundler acceptance|_validateUserOp|userOp\.dest/i.test(wallet)) failures.push(`smart wallet ${locale}: unsupported ERC-4337, bundler, or session-key claim remains`);
}
const registry = fs.readFileSync(path.join(root, 'i18n/registry.ts'), 'utf8');
const refinedMetadataTitles = [
  'RWA Transfer Controls', 'RWA 代币化控制', 'RWA 代幣化控制', 'RWA 移転制御',
  'Smart Wallet Execution Controls', '智能钱包执行控制', '智能錢包執行控制', 'スマートウォレット実行制御',
  'Stablecoin Execution Controls', '稳定币执行控制', '穩定幣執行控制', 'ステーブルコイン実行制御',
];
for (const title of refinedMetadataTitles) if (!registry.includes(title)) failures.push(`metadata: missing refined title ${title}`);
if (/RWA Tokenization Compliance|Smart Wallet Compliance|Stablecoin Compliance Solution|Screen every userOp|Meet MiCA, Hong Kong|满足 MiCA、香港及全球|滿足 MiCA、香港及全球/i.test(registry)) failures.push('metadata: retired automatic-compliance claim remains');
const architectureBoundaries = {
  en: 'It cannot prove every real-world fact or protect an unintegrated path.',
  cn: '它无法证明每一个现实事实，也无法保护未集成的路径。',
  tw: '它無法證明每一個現實事實，也無法保護未整合的路徑。',
  jp: 'すべての現実事実を証明したり、未統合パスを保護したりすることはできません。',
};
const headingText = (markup) => markup.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
const architectureHeadings = {
  en: 'On-Chain Control Boundaries',
  cn: '链上控制边界',
  tw: '鏈上控制邊界',
  jp: 'オンチェーン制御の境界',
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
  const articleH1 = article.includes('</h1>') ? article.slice(article.indexOf('<h1'), article.indexOf('</h1>')) : '';
  if (!article.includes(architectureBoundaries[locale]) || !headingText(articleH1).includes(architectureHeadings[locale]) || !architectureRegistry.includes(architectureSeoTitles[locale])) failures.push(`architecture ${locale}: missing refined title or execution boundary`);
  if (!article.includes('Source-aligned execution excerpt') || !article.includes('Solidity ^0.8.20') || !article.includes('_checkCompliance') || !article.includes('<pre tabIndex={0}>')) failures.push(`architecture ${locale}: missing accessible source-aligned code excerpt`);
  if (!article.includes('examples/CompliantStableCoin.sol') || !article.includes('contracts/FidesCompliance.sol') || (article.match(/className="source-link"/g) || []).length !== 2) failures.push(`architecture ${locale}: incomplete implementation references`);
  if (/The End of API-Based Compliance|every major compliance stack|fundamentally broken premise|The API Model Is Wrong|No API key\. No rate limit|you don't need a compliance vendor|API era of crypto compliance is ending|evaluateTransaction|API 合规模式的终结|同一个架构错误|没有 API key/.test(article)) failures.push(`architecture ${locale}: retired adversarial or fictitious-interface claim remains`);
  if (/·\s*·/.test(article)) failures.push(`architecture ${locale}: empty or duplicated metadata label remains`);
}
const shell = fs.readFileSync(path.join(root, 'components/legacy/LegacyShell.tsx'), 'utf8');
if (!shell.includes('pagePath.startsWith("/blog/")') || !shell.includes('dict.footer.articleDisclaimer')) failures.push('blog articles: missing shared legal-scope disclaimer');
const micaBoundaries = {
  en: 'It does not classify the asset, obtain authorization, prove reserve assets, or certify MiCA compliance.',
  cn: '它不会为资产分类、取得授权、证明储备资产或认证 MiCA 合规。',
  tw: '它不會為資產分類、取得授權、證明儲備資產或認證 MiCA 合規。',
  jp: '資産分類、認可取得、リザーブ資産の証明、MiCA 適合の認証を行うものではありません。',
};
const micaHeadings = {
  en: 'MiCA Stablecoin Controls', cn: 'MiCA 稳定币监管', tw: 'MiCA 穩定幣監管', jp: 'MiCA のステーブルコイン規制',
};
const micaSeoTitles = {
  en: 'MiCA Stablecoins: ART/EMT Classification, Redemption and Control Boundaries',
  cn: 'MiCA 稳定币：ART／EMT 分类、赎回与控制边界',
  tw: 'MiCA 穩定幣：ART／EMT 分類、贖回與控制邊界',
  jp: 'MiCA ステーブルコイン：ART／EMT 分類、償還、制御の境界',
};
const micaRegistry = fs.readFileSync(path.join(root, 'i18n/registry.ts'), 'utf8');
for (const locale of ['en', 'cn', 'tw', 'jp']) {
  const article = fs.readFileSync(path.join(root, `components/legacy/pages/blog-mica-stablecoin-compliance.${locale}.tsx`), 'utf8');
  const articleText = article.replace(/<[^>]+>/g, '');
  if (!article.includes(micaBoundaries[locale]) || !articleText.includes(micaHeadings[locale]) || !micaRegistry.includes(micaSeoTitles[locale])) failures.push(`MiCA ${locale}: missing refined title or compliance boundary`);
  if (!article.includes('Source-aligned constructor excerpt') || !article.includes('address _complianceEngine')) failures.push(`MiCA ${locale}: missing source-aligned accessible code excerpt`);
  if (!article.includes('2023/1114/oj/eng') || !article.includes('european-crypto-assets-regulation-mica.html') || !article.includes('asset-referenced-and-e-money-tokens-mica') || !article.includes('markets-crypto-assets-regulation-mica')) failures.push(`MiCA ${locale}: incomplete official sources`);
  if ((article.match(/className="source-link"/g) || []).length !== 4) failures.push(`MiCA ${locale}: expected four accessible source links`);
  if (/within 5 business days|100-500ms|100–500ms|MiCA requires daily proof of reserves|Every transfer is screened on-chain|CASP license required for issuance|compliance\.evaluate|quarantine\.hold|保证 5 个工作日|保證按面額贖回，五個營業日|100-500 毫秒|100–500 毫秒|100〜500 ミリ秒|MiCA 要求每日|MiCA は準備資産の毎日の証明/.test(article)) failures.push(`MiCA ${locale}: retired redemption, latency, reserve, or fake-interface claim remains`);
  if (/className="micro">[^<]*·\s*·/.test(article)) failures.push(`MiCA ${locale}: empty or duplicated metadata label remains`);
}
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
const retiredDocumentationPatterns = [
  ['unqualified zero-cost claim', /zero[ -]?gas|gas-free|零\s*gas|免\s*gas|ゼロガス|ガスゼロ|ガス不要|ガスフリー/i],
  ['private contracts package presented as an import', /@fidesorigin\/contracts\/CompliantStableCoin\.sol/],
  ['historical QuarantineVault address', /0xF7c5c4DdcB0F868a6c271334131728CecA313DFb/i],
  ['historical FidesCompliance address', /0x1176db6ECa38AA9C4d153Ae4d21C3972c6335707/i],
];
for (const file of files) {
  const text = fs.readFileSync(file, 'utf8');
  for (const [label, pattern] of retiredDocumentationPatterns) if (pattern.test(text)) failures.push(`${path.relative(root, file)}: ${label}`);
}
const deploymentRegistry = JSON.parse(fs.readFileSync(path.join(root, '../../packages/config/deployments.json'), 'utf8'));
const contractPackage = JSON.parse(fs.readFileSync(path.join(root, '../contracts/package.json'), 'utf8'));
const restPackage = JSON.parse(fs.readFileSync(path.join(root, '../../packages/sdk/package.json'), 'utf8'));
const onchainPackage = JSON.parse(fs.readFileSync(path.join(root, '../../packages/on-chain-sdk/package.json'), 'utf8'));
if (!contractPackage.private) failures.push('documentation source setup: contracts package must remain explicitly private');
const sepolia = deploymentRegistry.networks.sepolia;
const sourceSetup = {
  en: 'The workspace contracts package is private, not a public npm dependency.',
  cn: '工作区合约包为私有包，不是公开 npm 依赖。',
  tw: '工作區合約套件為私有套件，不是公開 npm 相依項目。',
  jp: 'ワークスペースのコントラクトパッケージは非公開であり、公開 npm 依存関係ではありません。',
};
const invocationBoundaries = {
  en: 'Gas and authorization depend on the invocation context.',
  cn: 'gas 与授权取决于调用上下文。',
  tw: 'gas 與授權取決於呼叫上下文。',
  jp: 'ガスと認可は呼び出しコンテキストに依存します。',
};
const guardTargetBoundaries = {
  en: 'It does not deploy or enable',
  cn: '不会自动部署或启用',
  tw: '不會自動部署或啟用',
  jp: '自動でデプロイまたは有効化するものではありません',
};
for (const locale of ['en', 'cn', 'tw', 'jp']) {
  const docs = fs.readFileSync(path.join(root, `components/legacy/pages/docs.${locale}.tsx`), 'utf8');
  const sdk = fs.readFileSync(path.join(root, `components/legacy/pages/docs-sdk.${locale}.tsx`), 'utf8');
  for (const [page, source, pkg] of [['docs', docs, restPackage], ['sdk', sdk, restPackage], ['sdk', sdk, onchainPackage]]) {
    const install = `npm install ${pkg.name}@${pkg.version}${pkg === onchainPackage ? ' ethers@6' : ''} --save-exact`;
    if (!source.includes(`<code>${install}</code>`)) failures.push(`${page} ${locale}: expected ${install}`);
  }
  const api = fs.readFileSync(path.join(root, `components/legacy/pages/docs-api.${locale}.tsx`), 'utf8');
  if (!docs.includes('constructor(address engine) CompliantStableCoin("MyToken", "MTK", engine)') || !docs.includes('import "./CompliantStableCoin.sol";')) failures.push(`docs ${locale}: constructor or local source import is not aligned`);
  if (!sdk.includes('CompliantStableCoin("MyStableCoin", "MSC", engine)') || !sdk.includes('import "./CompliantStableCoin.sol";')) failures.push(`SDK ${locale}: source-aligned inheritance example missing`);
  if (docs.includes('constructor()') || sdk.includes('constructor()') || sdk.includes('policy = IssuerPolicy')) failures.push(`documentation ${locale}: obsolete token initialization remains`);
  if (!docs.includes(sourceSetup[locale]) || !sdk.includes(sourceSetup[locale]) || !docs.includes(invocationBoundaries[locale])) failures.push(`documentation ${locale}: missing source-installation or invocation boundary`);
  for (const name of ['RiskRegistry', 'PolicyEngine', 'ComplianceEngine', 'QuarantineVault', 'FidesCompliance', 'CompliantStableCoin']) {
    if (!docs.includes(sepolia.current[name])) failures.push(`docs ${locale}: missing current ${name} address`);
  }
  if (sepolia.diamond.diamond !== sepolia.current.ComplianceEngine || !docs.includes('ComplianceEngine (Diamond)') || !docs.includes('Diamond (EIP-2535)') || docs.includes('<td>ComplianceEngine (Proxy)</td>')) failures.push(`docs ${locale}: ComplianceEngine Diamond metadata is not aligned`);
  if ((docs.match(/className="docs-table docs-contract-table"/g) || []).length !== 1 || (docs.match(/data-label=/g) || []).length !== 18) failures.push(`docs ${locale}: responsive deployment cards need one table and eighteen localized cell labels`);
  if (!docs.includes(`v${deploymentRegistry.version}`) || docs.includes('<h3>RiskRegistryV2</h3>') || !docs.includes('<h3>RiskRegistry</h3>')) failures.push(`docs ${locale}: deployment generation or architecture label is stale`);
  const guide = { en: 'API guide', cn: '接口指南', tw: '介面指南', jp: 'API ガイド' }[locale];
  if (!sdk.includes('<code>issuerScreening</code>') || !sdk.includes('<code>precheckIssuerTransfer</code>')
      || !sdk.includes(`REST SDK v${restPackage.version} · ${guide}</span></h1>`)
      || !sdk.includes(`<h2 id="on-chain-sdk">On-Chain SDK <span className="docs-version">v${onchainPackage.version} · ${guide}</span></h2>`)) {
    failures.push(`SDK ${locale}: package version or issuer guide is not source-aligned`);
  }
  if (!sdk.includes(guardTargetBoundaries[locale]) || sdk.includes('riskOracle:') || !sdk.includes('const allowedOrFlagged =') || !sdk.includes('not a transaction simulation') && !sdk.includes('这不是交易模拟') && !sdk.includes('這不是交易模擬') && !sdk.includes('トランザクションシミュレーションではありません')) failures.push(`SDK ${locale}: Guard routing, deployment, or read-only result boundary missing`);
  if (!sdk.includes('enum Decision &#123; ALLOW = 0, BLOCK = 1, FLAG = 2, HOLD = 3 &#125;') || !sdk.includes('interface TransferValidation &#123;') || sdk.includes('interface TransferValidationResult') || sdk.includes('wouldSucceed:')) failures.push(`SDK ${locale}: on-chain return types do not match the source package`);
  if (!sdk.includes('unsubscribe();') || !sdk.includes('unsubSanction();')) failures.push(`SDK ${locale}: event-listener cleanup example is incomplete`);
  if (!api.includes('function assessBatch(address[] calldata addrs)') || !api.includes('function currentMerkleRoot()') || !api.includes('apps/contracts/contracts/interfaces/IPreTransactionGuard.sol')) failures.push(`API ${locale}: Guard interface excerpt is incomplete or unsourced`);
  if (!docs.includes('curl https://fidesorigin.com/api/v1/address/0x.../risk') || docs.includes('/api/v1/addresses/0x...') || !docs.includes('X-API-Key: YOUR_API_KEY') || !docs.includes('docs/sdk#rest-sdk')) failures.push(`docs ${locale}: REST path, SDK-authentication header, or package-installation prerequisite is stale`);
  if (!api.includes('REST API v1') || !api.includes('Authorization: Bearer YOUR_API_KEY') || !api.includes('X-API-Key: YOUR_API_KEY') || api.includes('docs-version">V2.1')) failures.push(`API ${locale}: REST generation or supported authentication headers are not aligned`);
  if (!api.includes('https://api.fidesorigin.com/v1')) failures.push(`API ${locale}: preferred production base URL is missing`);
}
const documentationCompileFixture = fs.readFileSync(path.join(root, '../contracts/contracts/test/WebsiteDocumentationQuickstart.sol'), 'utf8');
if (!documentationCompileFixture.includes('constructor(address engine) CompliantStableCoin("MyToken", "MTK", engine) {}')) failures.push('documentation compile fixture: source-aligned constructor missing');
if (failures.length) {
  console.error(failures.join('\n'));
  process.exit(1);
}
console.log(`Content audit passed: ${files.length} source files, ${forbidden.length} claim families, four locale label sets.`);
