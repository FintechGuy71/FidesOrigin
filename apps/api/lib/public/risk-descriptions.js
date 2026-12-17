// The upstream API also accepts custom rules. Only translate messages whose
// provenance we can identify, keeping user-defined evidence and rule names intact.
/** @type {Array<[string|string[], RegExp, Record<string, string>]>} */
const messages = [
  [['sanctioned_list', 'registry_risk_signal'], /^Sepolia RiskRegistry 风险标记（链上回读）$/, {
    en: 'Sepolia RiskRegistry risk flag confirmed on-chain.',
    cn: 'Sepolia RiskRegistry 链上回读确认风险标记。',
    tw: 'Sepolia RiskRegistry 鏈上讀取確認風險標記。',
    jp: 'Sepolia RiskRegistry のリスクフラグをオンチェーンで確認しました。',
  }],
  [['sanctioned_list', 'database_risk_signal'], /^数据库风险标签（链上回读不可用，来源待核）$/, {
    en: 'Risk tag in the database. On-chain confirmation is unavailable and the source remains unverified.',
    cn: '数据库含风险标签，链上回读不可用，来源待核。',
    tw: '資料庫含風險標籤，無法讀取鏈上狀態，來源待核。',
    jp: 'データベースにリスクタグがあります。オンチェーンで確認できず、情報源も未確認です。',
  }],
  ['sanctioned_list', /^Sepolia RiskRegistry 官方制裁名单在册（链上回读）$/, {
    en: 'Sepolia RiskRegistry sanctions flag confirmed on-chain.',
    cn: 'Sepolia RiskRegistry 链上回读确认制裁标记。',
    tw: 'Sepolia RiskRegistry 鏈上讀取確認制裁標記。',
    jp: 'Sepolia RiskRegistry の制裁フラグをオンチェーンで確認しました。',
  }],
  ['sanctioned_list', /^OFAC\/SDN 官方制裁名单在册（链上回读不可用，回退数据库标签）$/, {
    en: 'Sanctions tag in the database. On-chain verification was unavailable.',
    cn: '数据库含制裁标签，链上回读不可用。',
    tw: '資料庫含制裁標籤，無法讀取鏈上狀態。',
    jp: 'データベースに制裁タグがあります。オンチェーンでの確認はできませんでした。',
  }],
  ['scam_list', /^风险情报库在册（钓鱼\/诈骗等社区情报；非官方制裁链上回读）$/, {
    en: 'Community risk intelligence flagged possible phishing or fraud.',
    cn: '社区风险情报标记了疑似钓鱼或诈骗活动。',
    tw: '社群風險情報標記了疑似網路釣魚或詐騙活動。',
    jp: 'コミュニティの情報によりフィッシングや詐欺の疑いが報告されています。',
  }],
  ['reported_address', /^地址被举报 (\d+) 次$/, {
    en: 'Reports for this address ($1).', cn: '该地址被举报 $1 次。', tw: '此地址遭檢舉 $1 次。', jp: 'このアドレスの報告件数は $1 件です。',
  }],
  ['high_frequency_transactions', /^24小时内交易 (\d+) 笔$/, {
    en: 'Transactions in the last 24 hours ($1).', cn: '24 小时内交易 $1 笔。', tw: '24 小時內有 $1 筆交易。', jp: '過去 24 時間の取引は $1 件です。',
  }],
  ['new_address', /^地址创建仅 (\d+) 天$/, {
    en: 'Address age in days ($1).', cn: '地址创建于 $1 天前。', tw: '地址建立於 $1 天前。', jp: 'アドレス作成から $1 日です。',
  }],
  ['large_amount_transfer', /^发现 (\d+) 笔大额交易，最大 (\d+(?:\.\d+)?) ETH$/, {
    en: 'Large transfers ($1). The largest was $2 ETH.', cn: '发现 $1 笔大额交易，最大金额为 $2 ETH。',
    tw: '發現 $1 筆大額交易，最大金額為 $2 ETH。', jp: '高額取引は $1 件で、最大 $2 ETH です。',
  }],
];

function localizeEvidence(data, language) {
  if (!Array.isArray(data?.risk_factors)) return data;
  const risk_factors = data.risk_factors.map(factor => {
    if (typeof factor?.description !== 'string') return factor;
    const entry = messages.find(([name, pattern]) =>
      (Array.isArray(name) ? name.includes(factor.name) : name === factor.name) && pattern.test(factor.description));
    if (!entry) return factor;
    const [, pattern, copy] = entry;
    return { ...factor, description: factor.description.replace(pattern, copy[language]) };
  });
  return { ...data, risk_factors };
}

module.exports = { localizeEvidence };
