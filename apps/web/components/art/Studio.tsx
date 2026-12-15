import type { Locale } from "@/i18n/locales";

// The labels stay live text so the same render works in every language.
const legends = {
  signals: {
    en: ["RISK INTELLIGENCE", "4 SOURCES"], cn: ["风险情报", "4 个来源"],
    tw: ["風險情報", "4 個來源"], jp: ["リスク情報", "4 つの情報源"],
  },
  gates: {
    en: ["POLICY ENGINE", "ALLOW / BLOCK"], cn: ["策略引擎", "放行 / 拦截"],
    tw: ["策略引擎", "放行 / 攔截"], jp: ["ポリシーエンジン", "許可 / 拒否"],
  },
  proof: {
    en: ["12 DEC 2026", "MERKLE ROOT · 10 DEC 2026"], cn: ["2026.12.12", "Merkle 根 · 2026.12.10"],
    tw: ["2026.12.12", "Merkle 根 · 2026.12.10"], jp: ["2026.12.12", "Merkle ルート · 2026.12.10"],
  },
  "about-trust": {
    en: ["4 CONTRACTS", "SEPOLIA · 11155111"], cn: ["4 份合约", "Sepolia · 11155111"],
    tw: ["4 份合約", "Sepolia · 11155111"], jp: ["4 件のコントラクト", "Sepolia · 11155111"],
  },
  "security-review": {
    en: ["REVIEW MATRIX", "EXAMPLE"], cn: ["审查矩阵", "示例"],
    tw: ["審查矩陣", "範例"], jp: ["レビュー項目", "例"],
  },
  "use-case-stablecoin": {
    en: ["ISSUANCE", "MINT / BURN"], cn: ["发行", "铸造 / 销毁"],
    tw: ["發行", "鑄造 / 銷毀"], jp: ["発行", "ミント / バーン"],
  },
  "use-case-rwa": {
    en: ["ELIGIBILITY", "TRANSFER"], cn: ["资格审核", "转让"],
    tw: ["資格審核", "轉讓"], jp: ["適格性", "移転"],
  },
  "use-case-smart-wallet": {
    en: ["WALLET", "EXECUTION GUARD"], cn: ["钱包", "执行防护"],
    tw: ["錢包", "執行防護"], jp: ["ウォレット", "実行制御"],
  },
  "scenario-stablecoin-controls": {
    en: ["RESERVES", "ATTESTATION"], cn: ["储备金", "鉴证"],
    tw: ["儲備金", "鑑證"], jp: ["準備資産", "証明"],
  },
  "scenario-rwa-controls": {
    en: ["PROOF", "REVOCATION"], cn: ["证明", "撤销"],
    tw: ["證明", "撤銷"], jp: ["証明", "失効"],
  },
  "scenario-wallet-controls": {
    en: ["VALIDATE", "EXECUTE"], cn: ["验证", "执行"],
    tw: ["驗證", "執行"], jp: ["検証", "実行"],
  },
  "travel-rule-on-chain": {
    en: ["PAYMENT REQUEST", "COMPLIANCE ACK"], cn: ["支付请求", "合规确认"],
    tw: ["支付請求", "合規確認"], jp: ["支払リクエスト", "適合確認"],
  },
  "ofac-sanctions-screening-blockchain": {
    en: ["SANCTIONS", "SDN LIST"], cn: ["制裁", "SDN 名单"],
    tw: ["制裁", "SDN 名單"], jp: ["制裁", "SDN リスト"],
  },
  "hong-kong-stablecoin-license": {
    en: ["RESERVES", "HKMA · CAP. 656"], cn: ["储备资产", "香港法例第 656 章"],
    tw: ["儲備資產", "香港法例第 656 章"], jp: ["準備資産", "香港法例第 656 章"],
  },
  "mica-stablecoin-compliance": {
    en: ["ART", "EMT"], cn: ["资产参考代币", "电子货币代币"],
    tw: ["資產參考代幣", "電子貨幣代幣"], jp: ["資産参照トークン", "電子マネートークン"],
  },
  "why-on-chain-compliance": {
    en: ["EXECUTION", "EVIDENCE"], cn: ["执行", "证据"],
    tw: ["執行", "證據"], jp: ["実行", "証拠"],
  },
} satisfies Record<string, Record<Locale, [string, string]>>;

export type Subject = keyof typeof legends;
type ImageSubject = Subject | "check" | "plans" | "testnet" | "connect" | "manual" | "release" | "record" | "ledger" | "relay";

export function StudioImage({ subject, priority = false, compact = false }: {
  subject: ImageSubject;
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

export function StudioPlate({ subject, lang, priority = false, compact = false }: {
  subject: Subject;
  lang: Locale;
  priority?: boolean;
  compact?: boolean;
}) {
  if (!Object.hasOwn(legends, subject)) throw new Error("Unknown illustration " + subject);
  const [first, last] = legends[subject][lang];
  const image = <StudioImage subject={subject} priority={priority} compact={compact} />;
  return (
    <div aria-hidden="true" className="fio-plate">
      <div className="studio-frame">
        {subject === "use-case-stablecoin" ? <div className="studio-roll">{image}</div> : image}
      </div>
      {!compact && (
        <svg className="studio-key">
          <line x1="0" x2="100%" y1="0" y2="0" />
          <text x="1.5%" y="1.65em">{first}</text>
          <text x="98.5%" y="1.65em" textAnchor="end">{last}</text>
        </svg>
      )}
    </div>
  );
}
