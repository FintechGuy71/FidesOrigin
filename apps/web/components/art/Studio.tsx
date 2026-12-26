import {
  abbreviateAddress, etherscanAddress, SEPOLIA_CHAIN_ID,
  RISK_REGISTRY_ADDRESS, MERKLE_RISK_REGISTRY_ADDRESS, POLICY_ENGINE_ADDRESS, COMPLIANCE_ENGINE_ADDRESS,
} from "@/lib/deployment";
import type { Locale } from "@/i18n/locales";
import comparison from "../../public/studio/address-comparison.json";
import snapshot from "../../public/studio/feed-snapshot.json";
import reserve from "../../public/studio/reserve-example.json";
import witness from "../../public/studio/merkle-proof.json";
import { StudioImage } from "./StudioImage";
import { FeedCount, FeedHeading, FeedMetrics } from "./FeedMetrics";
import { receiptUrl, rootUpdate, shortHash } from "./auditEvidence";

// Coordinates belong to the 600 × 450 camera frame, independent of locale and DPR.
type Position = [x: number, y: number, via?: string];
type Study = {
  anchors: [Position, Position];
  notes: Record<Locale, [title: string, detail: string, result: string, explanation: string]>;
  links?: [string | null, string | null];
};

// Pin the examples so every illustrated default can be inspected at its original source line.
const repository = "https://github.com/FintechGuy71/FidesOrigin/blob/6e0452feb169778878cb23cfc7975695877312de/apps/";
const contracts = repository + "contracts/contracts/";
const eligibility = repository + "web/components/legacy/pages/use-cases-rwa-tokenization.en.tsx#L58-L68";
const addressPair = `${shortHash(comparison.input)} ≠ ${shortHash(comparison.candidate)}`;
const mica = "https://www.esma.europa.eu/publications-and-data/interactive-single-rulebook/mica/article-3-definitions";
const asset = contracts + "examples/CompliantStableCoin.sol";
const wallet = contracts + "examples/CompliantSmartWalletBase.sol";
const batchTx = "0x98ef42da902cbf76ba9e6875f6ade1c50efbe881be7545a08d1d6d24d3a409bf";
const batch = `Sepolia #12346923 · ${shortHash(batchTx)}`;
const root = shortHash(witness.root);
const leaf = shortHash(witness.leaf);
const steps = witness.proof.length;
const checked = `#${witness.verificationBlock}`;

const { cashReserve, outstandingTokenValue, coveragePercent } = reserve.exampleCalculation;
const coverage = `${cashReserve} ÷ ${outstandingTokenValue} = ${coveragePercent}%`;

const archive = {
  en: ["Earlier records", "MERKLE ROOT · 10 DEC 2026", "3 risk receipts", "12 DEC 2026"],
  cn: ["历史记录", "Merkle 根 · 2026.12.10", "3 笔风险登记", "2026.12.12"],
  tw: ["歷史紀錄", "Merkle 根 · 2026.12.10", "3 筆風險登記", "2026.12.12"],
  jp: ["過去の記録", "Merkle ルート · 2026.12.10", "リスク登録 3 件", "2026.12.12"],
};
const supply = {
  en: "Supply example · 50 tokens",
  cn: "供应量示例 · 50 枚代币",
  tw: "供應量範例 · 50 枚代幣",
  jp: "供給量の例 · 50 トークン",
};

const boundary = {
  en: ["Allow", "1,000,000 tokens"],
  cn: ["放行", "1,000,000 枚"],
  tw: ["放行", "1,000,000 枚"],
  jp: ["許可", "1,000,000 トークン"],
};

const inputs = {
  en: ["US sanctions", "UK sanctions", "Sanctions", "Archived"],
  cn: ["美国制裁名单", "英国制裁名单", "全球制裁数据", "历史档案"],
  tw: ["美國制裁名單", "英國制裁名單", "全球制裁資料", "歷史檔案"],
  jp: ["米国制裁リスト", "英国制裁リスト", "各国の制裁情報", "過去の記録"],
};

const { ofac, uksl, openSanctions } = snapshot.sanctions.sources;
const feedCounts = [ofac, uksl, openSanctions, snapshot.phishing.scamSniffer];

const validation = {
  en: ["02 · Validate", "DEX A on allowlist"],
  cn: ["02 · 验证", "DEX A 在白名单内"],
  tw: ["02 · 驗證", "DEX A 在白名單內"],
  jp: ["02 · 検証", "DEX A は許可済み"],
};

const studies = {
  gates: {
    anchors: [[216, 139], [489, 317]],
    links: [asset + "#L116-L126", asset + "#L286-L297"],
    notes: {
      en: ["Sample transfer", "50 ≤ 1M tokens", "Over limit · Block", "1,000,001 tokens"],
      cn: ["转账示例", "50 ≤ 1M", "超额拦截", "1,000,001 枚"],
      tw: ["轉帳範例", "50 ≤ 1M", "超額攔截", "1,000,001 枚"],
      jp: ["送金の例", "50 ≤ 1M", "上限超過で拒否", "1,000,001 トークン"],
    },
  },
  proof: {
    anchors: [[511, 79], [92, 362]],
    links: [witness.source, "/studio/merkle-proof.json"],
    notes: {
      en: ["Sepolia · 16 Dec 2026", `Root ${root} · ${witness.treeSize} leaves`, `Leaf ${leaf}`, `${steps} steps · Verified at ${checked}`],
      cn: ["Sepolia · 2026.12.16", `根 ${root} · ${witness.treeSize} 个叶节点`, `叶节点 ${leaf}`, `${steps} 步证明 · 验证区块 ${checked}`],
      tw: ["Sepolia · 2026.12.16", `根 ${root} · ${witness.treeSize} 個葉節點`, `葉節點 ${leaf}`, `${steps} 步證明 · 驗證區塊 ${checked}`],
      jp: ["Sepolia · 2026.12.16", `ルート ${root} · 葉 ${witness.treeSize} 件`, `葉 ${leaf}`, `${steps} 段階 · 検証ブロック ${checked}`],
    },
  },
  "security-review": {
    anchors: [[142, 66], [405, 216, "V292L524 246L435 230"]],
    notes: {
      en: ["Review matrix", "4 rows × 5 checks", "EXAMPLE · B4", "19 passed · 1 pending review"],
      cn: ["审查矩阵", "4 行 × 5 个检查项", "示例 · B4", "19 项通过 · 1 项待复核"],
      tw: ["審查矩陣", "4 列 × 5 個檢查項目", "範例 · B4", "19 項通過 · 1 項待複核"],
      jp: ["レビュー項目", "4 行 × 5 項目", "例 · B4", "19 項目が合格 · 1 項目が審査待ち"],
    },
  },
  "use-case-stablecoin": {
    anchors: [[106, 371], [488, 316]],
    links: [asset + "#L135-L176", asset + "#L184-L207"],
    notes: {
      en: ["Mint", "Recipient A", "Burn", "B approved 50"],
      cn: ["发行", "向 A 铸造", "销毁", "B 已授权 50 枚"],
      tw: ["發行", "向 A 鑄造", "銷毀", "B 已授權 50 枚"],
      jp: ["発行", "受取人 A", "バーン", "B が 50 を承認"],
    },
  },
  "use-case-rwa": {
    anchors: [[70, 165], [532, 182]],
    links: [eligibility, "/studio/jurisdiction-example.json"],
    notes: {
      en: ["RWA eligibility", "Property token · A only", "Transfer blocked · Example", "Recipient in B · Outside A"],
      cn: ["资格审核", "房产代币仅限辖区 A", "限制转让 · 示例", "受让人位于辖区 B，不符合要求"],
      tw: ["資格審核", "房產代幣僅限轄區 A", "限制轉讓 · 範例", "受讓人位於轄區 B，不符合要求"],
      jp: ["適格性", "不動産トークンは法域 A 限定", "移転拒否 · 例", "受取人の法域 B は対象外"],
    },
  },
  "use-case-smart-wallet": {
    anchors: [[150, 143], [480, 337]],
    links: [wallet + "#L685-L695", wallet + "#L228-L240"],
    notes: {
      en: ["Target allowlist", "Example · Only DEX A", "Value limit", "101 ETH > 100 ETH → Block"],
      cn: ["钱包", "白名单示例 · 仅允许 DEX A", "金额上限", "101 ETH 超出 100 ETH，拦截"],
      tw: ["錢包", "白名單範例 · 僅允許 DEX A", "金額上限", "101 ETH 超出 100 ETH，攔截"],
      jp: ["ウォレット", "許可リストの例 · DEX A のみ", "金額上限", "101 ETH は上限 100 ETH を超え拒否"],
    },
  },
  "scenario-stablecoin-controls": {
    anchors: [[98, 83], [518, 280]],
    links: [null, "/studio/reserve-example.json"],
    notes: {
      en: ["EUR reserve attestation", `Example · €${cashReserve} cash / €${outstandingTokenValue} issued`, "Demo A · 10 Dec 2026", `Coverage · ${coverage}`],
      cn: ["欧元储备鉴证", `示例 · €${cashReserve} 现金 / €${outstandingTokenValue} 发行额`, "Demo A · 2026.12.10", `覆盖率 · ${coverage}`],
      tw: ["歐元儲備鑑證", `範例 · €${cashReserve} 現金 / €${outstandingTokenValue} 發行額`, "Demo A · 2026.12.10", `覆蓋率 · ${coverage}`],
      jp: ["ユーロ準備金の証明", `例 · 現金 €${cashReserve} / 発行額 €${outstandingTokenValue}`, "Demo A · 2026.12.10", `カバー率 · ${coverage}`],
    },
  },
  "scenario-rwa-controls": {
    anchors: [[113, 80], [455, 286]],
    notes: {
      en: ["RWA credentials · Example", "R1 and R2 valid", "R3 revoked · 10 Dec 2026", "Holder lost investor accreditation"],
      cn: ["RWA 凭证示例", "R1 和 R2 有效", "R3 于 2026.12.10 撤销", "持有人失去合格投资者资格"],
      tw: ["RWA 憑證範例", "R1 和 R2 有效", "R3 於 2026.12.10 撤銷", "持有人失去合格投資者資格"],
      jp: ["RWA 証明書の例", "R1 と R2 は有効", "R3 を 2026.12.10 に取消", "保有者が適格投資家の資格を喪失"],
    },
  },
  "scenario-wallet-controls": {
    anchors: [[86, 185], [510, 161]],
    notes: {
      en: ["01 · Sign", "Sample userOp · 1 ETH to DEX A", "03 · Execute", "Call DEX A"],
      cn: ["01 · 签名", "示例 userOp · 向 DEX A 发送 1 ETH", "03 · 执行", "调用 DEX A"],
      tw: ["01 · 簽章", "範例 userOp · 向 DEX A 發送 1 ETH", "03 · 執行", "呼叫 DEX A"],
      jp: ["01 · 署名", "userOp の例 · DEX A に 1 ETH を送金", "03 · 実行", "DEX A を呼び出す"],
    },
  },
  "travel-rule-on-chain": {
    anchors: [[266, 157, "V46H228L266 84"], [371, 244, "V339H402L371 308"]],
    notes: {
      en: ["PAYMENT REQUEST", "A · Sender VASP → B · Receiver VASP", "COMPLIANCE ACK", "B → A · Sample 07 received off-chain"],
      cn: ["支付请求", "A · 转出方 VASP → B · 接收方 VASP", "合规确认", "B → A · 示例 07 已在链下收悉"],
      tw: ["支付請求", "A · 轉出方 VASP → B · 接收方 VASP", "合規確認", "B → A · 範例 07 已在鏈下收悉"],
      jp: ["支払リクエスト", "A · 送信側 VASP → B · 受信側 VASP", "適合確認", "B → A · 例 07 をオフチェーンで受信"],
    },
  },
  "ofac-sanctions-screening-blockchain": {
    anchors: [[143, 110], [396, 157, "V281H520"]],
    links: [comparison.method, "/studio/address-comparison.json"],
    notes: {
      en: ["OFAC · SDN list", "Search method · FAQ 594", "Example · No exact match", addressPair],
      cn: ["OFAC · SDN 名单", "地址查询方法 · FAQ 594", "示例 · 完整地址不同", addressPair],
      tw: ["OFAC · SDN 名單", "地址查詢方法 · FAQ 594", "範例 · 完整地址不同", addressPair],
      jp: ["OFAC · SDN リスト", "アドレスの検索方法 · FAQ 594", "例 · アドレスの末尾が異なる", addressPair],
    },
  },
  "hong-kong-stablecoin-license": {
    anchors: [[465, 160], [96, 248]],
    links: [
      "https://www.hkma.gov.hk/media/eng/doc/key-functions/ifc/stablecoin-issuers/Guideline_on_supervision_of_licensed_stablecoin_issuers_eng.pdf#page=5",
      "https://www.hkma.gov.hk/eng/regulatory-resources/registers/register-of-licensed-stablecoin-issuers/",
    ],
    notes: {
      en: ["Reserve backing rule", "HKMA guideline § 2.2 · PDF", "Register example · FRS01", "Anchorpoint Financial Limited"],
      cn: ["储备资产要求", "香港金管局指引第 2.2 节 · PDF", "查册示例 · FRS01", "Anchorpoint Financial Limited"],
      tw: ["儲備資產要求", "香港金管局指引第 2.2 節 · PDF", "查冊範例 · FRS01", "Anchorpoint Financial Limited"],
      jp: ["準備資産の要件", "香港金融管理局の指針 2.2 節 · PDF", "登録簿の照合例 · FRS01", "Anchorpoint Financial Limited"],
    },
  },
  "mica-stablecoin-compliance": {
    anchors: [[67, 120], [514, 155]],
    links: [mica, mica],
    notes: {
      en: ["MiCA · ART · Art. 3(1)(6)", "Asset mix · Gold + EUR example", "MiCA · EMT · Art. 3(1)(7)", "One official currency · EUR example"],
      cn: ["MiCA · ART · 第 3(1)(6) 条", "资产参考代币 · 例如黄金与欧元", "MiCA · EMT · 第 3(1)(7) 条", "电子货币代币 · 参考一种官方货币，如欧元"],
      tw: ["MiCA · ART · 第 3(1)(6) 條", "資產參考代幣 · 例如黃金與歐元", "MiCA · EMT · 第 3(1)(7) 條", "電子貨幣代幣 · 參考一種官方貨幣，如歐元"],
      jp: ["MiCA · ART · 第3条1項6号", "資産参照トークン · 例は金とユーロ", "MiCA · EMT · 第3条1項7号", "電子マネートークン · 単一の公的通貨を参照（例：ユーロ）"],
    },
  },
  "why-on-chain-compliance": {
    anchors: [[148, 143], [525, 289]],
    links: [contracts + "RiskRegistry.sol#L277-L334", "https://sepolia.etherscan.io/tx/" + batchTx],
    notes: {
      en: ["RiskRegistry", "50 profiles updated · 0 skipped", "Batch receipt · 16 Dec 2026", batch],
      cn: ["执行", "RiskRegistry 更新 50 份档案 · 跳过 0 份", "批次回执 · 2026.12.16", batch],
      tw: ["執行", "RiskRegistry 更新 50 份檔案 · 略過 0 份", "批次回執 · 2026.12.16", batch],
      jp: ["実行", "RiskRegistry で 50 件更新 · 除外 0 件", "一括更新の記録 · 2026.12.16", batch],
    },
  },
} satisfies Record<string, Study>;

const network = `Sepolia · ${SEPOLIA_CHAIN_ID}`;
const groups = {
  signals: {
    summary: {
      en: "Address counts · 16 Dec 2026",
      cn: "4 个来源的地址数 · 2026.12.16",
      tw: "4 個來源的地址數 · 2026.12.16",
      jp: "4 ソースのアドレス数 · 2026.12.16",
    },
    titles: ["OFAC", "UKSL", "OpenSanctions", "Scam Sniffer"],
    colors: ["var(--studio-carbon)", "var(--studio-vermillion)", "var(--studio-chrome)", "var(--studio-copper)"],
    points: [[194, 82], [409, 87], [223, 258], [439, 255]],
  },
  "about-trust": {
    summary: { en: network, cn: network, tw: network, jp: network },
    titles: ["Risk", "Merkle", "Policy", "Compliance"],
    colors: ["var(--studio-copper)", "var(--studio-nickel)", "var(--studio-iron)", "var(--studio-brass)"],
    points: [[145, 88], [419, 67], [245, 288], [476, 253]],
  },
} satisfies Record<string, {
  summary: Record<Locale, string>;
  titles: string[];
  colors: string[];
  points: Position[];
}>;

const roles = {
  en: ["Risk profiles", "Root proofs", "Transfer rules", "Rule checks"],
  cn: ["风险档案", "根哈希核验", "转账规则", "合规检查"],
  tw: ["風險檔案", "根雜湊核驗", "轉帳規則", "合規檢查"],
  jp: ["リスク情報", "ルート検証", "送金ルール", "適合性の確認"],
};
const addresses = [RISK_REGISTRY_ADDRESS, MERKLE_RISK_REGISTRY_ADDRESS, POLICY_ENGINE_ADDRESS, COMPLIANCE_ENGINE_ADDRESS];

export type Subject = keyof typeof studies | keyof typeof groups;

export { StudioImage };

type NoteProps = { title: string; detail?: string; href?: string | null; kind?: React.ReactNode; right?: boolean; color?: string };

function Note({ title, detail, href, kind, right = false, color }: NoteProps) {
  const Label = href ? "a" : "div";
  return (
    <Label className={right ? "studio-note studio-end" : "studio-note"} href={href ?? undefined}>
      <svg role="img" aria-label={title}>
        {color && <circle cx={right ? "96%" : "4%"} cy=".7em" r=".3em" fill={color} />}
        <text x={right ? "100%" : "0"} dx={color ? (right ? "-1.1em" : "1.1em") : 0}
          y="1.06em" textAnchor={right ? "end" : "start"}>{title}</text>
      </svg>
      <strong>{title}</strong>
      {kind && <small>{kind}</small>}
      {detail && <span>{detail}{href && <i aria-hidden="true">↗</i>}</span>}
    </Label>
  );
}

function Leader({ point: [x, y, via], bottom = false, start, color }: {
  point: Position;
  bottom?: boolean;
  start?: number;
  color?: string;
}) {
  const origin = start ?? (bottom ? 570 : 30);
  const dx = Math.min(56, Math.abs(x - origin) * .65, (bottom ? 450 - y : y) - 41);
  const route = via ?? `V${y + (bottom ? dx : -dx)} H${x + (origin > x ? dx : -dx)}`;
  const path = `M${origin} ${bottom ? 422 : 28} ${route} L${x} ${y}`;
  return (
    <g>
      <path className="studio-halo" d={path} pathLength="1" />
      <path d={path} pathLength="1" />
      <circle cx={x} cy={y} r={color ? 8 : 6} fill={color ?? "var(--signal)"} />
    </g>
  );
}

function GroupStudy({ subject, lang, priority }: { subject: keyof typeof groups; lang: Locale; priority: boolean }) {
  const { titles, colors, points, summary } = groups[subject];
  const label = (index: number) => {
    const address = subject === "about-trust" ? addresses[index] : null;
    return <Note title={titles[index]} color={colors[index]} right={index % 2 === 1}
      kind={address ? roles[lang][index] : <>{inputs[lang][index]} · <FeedCount index={index} fallback={feedCounts[index]} /></>}
      detail={address ? abbreviateAddress(address) : undefined} href={address ? etherscanAddress(address) : undefined} />;
  };
  return (
    <div className="studio-key">
      <div className="studio-summary">
        {subject === "signals"
          ? <FeedHeading lang={lang} fallback={summary[lang]} />
          : summary[lang]}
      </div>
      <div className="studio-pair">{label(0)}{label(1)}</div>
      <div className="studio-frame">
        <StudioImage subject={subject} priority={priority} />
        <svg className="studio-leaders" viewBox="0 0 600 450" aria-hidden="true">
          {points.map((point, index) => (
            <Leader key={index} point={point} bottom={index >= 2} start={index % 2 ? 570 : 30} color={colors[index]} />
          ))}
        </svg>
      </div>
      <div className="studio-pair">{label(2)}{label(3)}</div>
    </div>
  );
}

function EarlierEvidence({ lang }: { lang: Locale }) {
  const [label, previous, risk, date] = archive[lang];
  return (
    <nav className="studio-history" aria-label={label}>
      <b>{label}</b>
      <a href={receiptUrl(rootUpdate.tx)}>
        <svg role="img" aria-label={previous}><text y="1.06em">{previous}</text></svg>
        <strong>{previous}</strong>
        <i aria-hidden="true">↗</i>
      </a>
      <a href="#risk-receipts">
        {risk} ·
        <svg role="img" aria-label={date}><text y="1.06em">{date}</text></svg>
        <strong>{date}</strong>
        <i aria-hidden="true">↗</i>
      </a>
    </nav>
  );
}

export function StudioPlate({ subject, lang, priority = false, compact = false }: {
  subject: Subject;
  lang: Locale;
  priority?: boolean;
  compact?: boolean;
}) {
  if (!Object.hasOwn(studies, subject) && !Object.hasOwn(groups, subject)) {
    throw new Error("Unknown illustration " + subject);
  }
  if (compact) return <div className="fio-plate"><StudioImage subject={subject} priority={priority} compact /></div>;
  if (subject === "signals" || subject === "about-trust") {
    const group = <GroupStudy subject={subject} lang={lang} priority={priority} />;
    return <div className="fio-plate">{subject === "signals" ? <FeedMetrics>{group}</FeedMetrics> : group}</div>;
  }
  const { notes, links, anchors: [first, last] }: Study = studies[subject];
  const [title, detail, result, explanation] = notes[lang];
  const middle = subject === "scenario-wallet-controls" ? validation[lang] : null;
  const paired = subject === "use-case-stablecoin";
  const proof = subject === "proof";
  const reverse = proof || subject === "hong-kong-stablecoin-license";
  const pass = subject === "gates" ? boundary[lang] : null;
  const start = <Note title={title} detail={detail} href={links?.[0]} right={reverse} />;
  return (
    <div className="fio-plate">
      <div className="studio-key" id={pass ? "transfer-limit" : undefined}>
        {paired ? <div className="studio-summary">{supply[lang]}</div> : pass ?
          <div className="studio-pair">{start}<Note title={pass[0]} detail={pass[1]} right /></div> : start}
        <div className="studio-frame">
          <StudioImage subject={subject} priority={priority} />
          <svg className="studio-leaders" viewBox="0 0 600 450" aria-hidden="true">
            <Leader point={first} start={paired ? 70 : reverse ? 570 : 30} bottom={paired} />
            {pass && <Leader point={[518, 94]} start={570} />}
            {subject === "scenario-rwa-controls" && <Leader point={[258, 89, "V39H208"]} start={162} />}
            {middle && <Leader point={[282, 239, "V399L282 278"]} start={161} bottom />}
            <Leader point={last} start={paired ? 530 : reverse ? 30 : 570} bottom />
          </svg>
        </div>
        <div className="studio-pair">
          {paired && start}
          {middle && <Note title={middle[0]} detail={middle[1]} />}
          <Note title={result} detail={explanation} href={links?.[1]} right={!reverse} />
        </div>
      </div>
      {proof && <EarlierEvidence lang={lang} />}
    </div>
  );
}
