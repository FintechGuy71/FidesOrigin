/**
 * Risk Grading — 风险分级与标签规范的【单一事实源】
 *
 * 为什么需要这个模块：
 *   分级阈值原先散落在 src/merkleBuilder.js（scoreToTier）与各 fetcher 的硬编码
 *   riskScore 里，标签则散落在 daily-sync.js / push-to-backend-db.js 的字符串字面量中。
 *   任何一处改动都可能造成「链上 tier / 后端 risk_level / 本地 tier」三方漂移
 *   （历史上 P1-2 就修过一次 tier 硬编码漂移）。
 *
 * 本模块集中定义：
 *   1. 分级判定条件（score 区间 → tier 0-4 → 标签名 → 后端 risk_level）
 *   2. 标签受控词表（TAG_VOCABULARY）：只允许表内标签上链/入库，杜绝拼写漂移
 *   3. 来源 → 标签 的规范映射（sourceTagMap）
 *   4. tagsForEntry()：从一条归因记录推导【确定性、有序、去重、限量】的标签集，
 *      供链上 bytes32[] 与本地存储共用，保证两端字段一致。
 *
 * 约束（与合约 RiskRegistry.sol 对齐）：
 *   - MAX_TAGS_PER_ADDRESS = 10 → 超出按优先级截断
 *   - bytes32 标签必须是 ≤31 字节的 ASCII（ethers.encodeBytes32String 限制）
 */

'use strict';

// tier 数值由 merkleBuilder 推导，避免两份阈值实现漂移
const { scoreToTier } = require('./merkleBuilder');

/**
 * 风险分级表：判定条件 + 标签取值范围（唯一权威定义）
 *
 * tier 编码与合约 `enum RiskTier { UNKNOWN, LOW, MEDIUM, HIGH, CRITICAL }` 一致。
 * score 区间为【左闭右开】下界判定（score >= min），与 merkleBuilder.scoreToTier 对齐。
 */
/**
 * 链上 tier 分级表（合约 enum RiskTier，与 merkleBuilder.scoreToTier 同源）
 *
 * [2026-10-02 更新] 展示分级已对齐链上 tier（原为分离的两套阈值 30/70/90，
 * 决策「展示对齐链上、不升合约」后统一）。现两套阈值【档位边界一致】，仅一处差异：
 *
 *   A. 链上 tier（本表）：30 / 50 / 80 / 95，含 UNKNOWN(0-29) 共 5 档。
 *      由 merkleBuilder.scoreToTier 定义，编码进 Merkle leaf 与 RiskRegistry 档案，
 *      被 PolicyEngine 阻断逻辑消费（PolicyEngine.sol:588 `tier == HIGH &&
 *      !allowHighRisk`）。改它属合约语义变更，需 UUPS 升级 + 时间锁。
 *
 *   B. 全站展示分级（SHARED_RISK_THRESHOLDS）：50 / 80 / 95，无 UNKNOWN 共 4 档，
 *      故链上 UNKNOWN(0-29) + LOW(30-49) 合并为展示 LOW(0-49)。
 *      由 packages/shared/src/constants RISK_THRESHOLDS 定义（单一事实源），
 *      后端两个引擎与前端均已对齐。
 *
 * 对齐后同一 score 两端档位一致（scam 75：链上 tier=2 MEDIUM，展示 risk_level=MEDIUM）。
 * 唯一区别是展示层无 UNKNOWN 档。历史上曾分离（75 链上 MEDIUM / 展示 HIGH），
 * push-to-backend-db 曾用 TIER_TO_LEVEL[tier] 把 A 当 B 写库导致不符，已改走 sharedRiskLevel()。
 *
 * ⚠️ 维护提醒：改 A（链上）是合约语义变更；改 B（展示）需同步
 *    packages/shared + backend risk_engine*.py + apps/web 硬编码 + 本文件，四处一致。
 */
const RISK_TIERS = Object.freeze({
  0: Object.freeze({ tier: 0, name: 'UNKNOWN',  min: 0,   max: 29 }),
  1: Object.freeze({ tier: 1, name: 'LOW',      min: 30,  max: 49 }),
  2: Object.freeze({ tier: 2, name: 'MEDIUM',   min: 50,  max: 79 }),
  3: Object.freeze({ tier: 3, name: 'HIGH',     min: 80,  max: 94 }),
  4: Object.freeze({ tier: 4, name: 'CRITICAL', min: 95,  max: 100 }),
});

/**
 * 全站展示分级阈值 —— 【注意】与 packages/shared/src/constants RISK_THRESHOLDS 并不逐值一致：
 *   shared 是 5 档（unknown 0-29 / low 30-49 / medium 50-79 / high 80-94 / critical 95-100），
 *   本表是 4 档（LOW 0-49 = shared 的 unknown + low 合并）。
 *   差异只落在 score 0-29：data-sync 写 risk_level='LOW'，按 shared 常量计算的消费方得到 'unknown'。
 *   以哪一侧为准属待决策项（N35），本轮只如实记录，不擅自改阈值。
 * 后端引擎、前端、SDK 在 data-sync 侧以本表为准。
 *
 * [FIX 2026-10-02] 原为 30/70/90，与链上 tier 阈值（30/50/80/95）不一致，
 * 导致同一 score 两端给不同档位（scam 75 → 链上 MEDIUM 不阻断 / 展示 HIGH）。
 * 按决策「展示对齐链上、不升合约」改为与 RISK_TIERS 相同的档位边界；
 * 展示层无 UNKNOWN，故链上 UNKNOWN(0-29)+LOW(30-49) 合并为展示 LOW(0-49)。
 * ⚠️ 本表与 packages/shared RISK_THRESHOLDS 的档位边界（50/80/95）一致，但【不是】逐值一致：
 *    shared 另有 unknown {0-29} 且 low 从 30 起，本表把 unknown+low 合并为 LOW {0-49}。
 *    test/provenance.test.js 的断言只锁定本表自身，并未真读 packages/shared（见 N36）。
 */
const SHARED_RISK_THRESHOLDS = Object.freeze({
  LOW:      Object.freeze({ min: 0,  max: 49 }),
  MEDIUM:   Object.freeze({ min: 50, max: 79 }),
  HIGH:     Object.freeze({ min: 80, max: 94 }),
  CRITICAL: Object.freeze({ min: 95, max: 100 }),
});

/**
 * score → 全站展示 risk_level（阈值 B）。
 * 用于后端库 address_risks.risk_level，与引擎重算结果保持一致。
 * @param {number} riskScore
 * @returns {'LOW'|'MEDIUM'|'HIGH'|'CRITICAL'}
 */
function sharedRiskLevel(riskScore) {
  const s = Number(riskScore) || 0;
  if (s >= SHARED_RISK_THRESHOLDS.CRITICAL.min) return 'CRITICAL';
  if (s >= SHARED_RISK_THRESHOLDS.HIGH.min) return 'HIGH';
  if (s >= SHARED_RISK_THRESHOLDS.MEDIUM.min) return 'MEDIUM';
  return 'LOW';
}

/**
 * 标签受控词表 —— 只有这里列出的标签才允许出现在链上 tags / 本地存储 tags。
 *
 * 分类语义：
 *   - category：该地址属于哪一类风险事实（决定走哪个引擎策略、是否写链）
 *       * sanction → 官方制裁（写链 sanctioned=true，引擎 SanctionedListStrategy 满分）
 *       * risk     → 链上风险情报（不写链，引擎 RiskListStrategy 75 分）
 *   - source：归因来源标识（多源可并存，用于审计追溯）
 *   - marker：引擎命中标记（必须与后端 MARKERS 子串匹配语义兼容，改动需同步后端）
 *
 * ⚠️ 后端引擎 MARKERS 是【大小写敏感】子串匹配：
 *     SanctionedListStrategy = ("OFAC","sanctioned","sdn","STATIC_SNAPSHOT")
 *     RiskListStrategy       = ("scam","phishing","SCAM_SNIFFER","fraud","hack")
 *   因此 marker 值不可随意改大小写，否则命中失败（历史上踩过：新源标签一个都匹配不上
 *   → 引擎静默判 0 分）。
 */
const TAG_VOCABULARY = Object.freeze({
  // --- category markers ---
  SANCTIONED: { tag: 'sanctioned', category: 'sanction', marker: true },
  SCAM:       { tag: 'scam',       category: 'risk',     marker: true },

  // --- source tags ---
  // 命名必须与 daily-sync.js 各 fetcher 的 `source:` 字面量逐字一致，
  // 且不可改大小写 —— 后端 SanctionedListStrategy.MARKERS 含 "STATIC_SNAPSHOT"
  // 做大小写敏感子串匹配，改名会导致引擎命中失败（静默判 0 分）。
  OFAC_SDN_ADVANCED:      { tag: 'OFAC_SDN_ADVANCED',      category: 'sanction' },
  OFAC_SDN_ADVANCED_STATIC:{ tag: 'OFAC_SDN_ADVANCED_STATIC', category: 'sanction' },
  STATIC_CACHE:           { tag: 'STATIC_CACHE',           category: 'sanction' },
  STATIC_SNAPSHOT:        { tag: 'STATIC_SNAPSHOT',        category: 'sanction' },
  HMT_OFSI:               { tag: 'HMT_OFSI',               category: 'sanction' },
  HMT_OFSI_STATIC:        { tag: 'HMT_OFSI_STATIC',        category: 'sanction' },
  OPEN_SANCTIONS:         { tag: 'OPEN_SANCTIONS',         category: 'sanction' },
  OPEN_SANCTIONS_STATIC:  { tag: 'OPEN_SANCTIONS_STATIC',  category: 'sanction' },
  // fetchChainalysisData.js 产出的是 'Chainalysis'（首字母大写，非全大写）
  CHAINALYSIS:            { tag: 'Chainalysis',            category: 'sanction' },
  LOCAL_CACHE:            { tag: 'LOCAL_CACHE',            category: 'sanction' },
  INTERNAL:               { tag: 'INTERNAL',               category: 'sanction' },
  SCAM_SNIFFER:           { tag: 'SCAM_SNIFFER',           category: 'risk' },
  SCAM_SNIFFER_STATIC:    { tag: 'SCAM_SNIFFER_STATIC',    category: 'risk' },

  // --- 适配器来源标识（src/adapters/* 实际产出） ---
  // [FIX 2026-12-08] 这些 source 字符串此前不在受控词表内 → provenance 每条都告警
  // 「source not in controlled vocabulary」；且 categoryOfSource 对未知来源一律按
  // sanction 处理 —— Etherscan / Community / OpenSource 属于【风险情报】，
  // 被误判成 sanction 会产出 sanctioned marker（后端满分硬封），
  // 违反 D-2 决策「风险情报不得当制裁写链」。故显式入表并给出正确类别。
  OFAC_SDN:               { tag: 'OFAC_SDN',               category: 'sanction' },
  OFAC_SDN_FALLBACK:      { tag: 'OFAC_SDN_FALLBACK',      category: 'sanction' },
  Etherscan:              { tag: 'Etherscan',              category: 'risk' },
  Community:              { tag: 'Community',              category: 'risk' },
  OpenSource:             { tag: 'OpenSource',             category: 'risk' },
  EthereumScamDB:         { tag: 'EthereumScamDB',         category: 'risk' },
  MetaMask_Phishing:      { tag: 'MetaMask_Phishing',      category: 'risk' },

  // 低置信标记：来源是自由文本正则抓取，未经结构化名单（如 idType="Digital Currency
  // Address"）交叉验证。原 [Audit-Fix #2] 的 low_confidence 字段是 no-op（恒 false），
  // 现提升为受控标签，使低置信在 provenance / riskGrading / 链上 tags 中均可见。
  LOW_CONFIDENCE:         { tag: 'low_confidence',         category: 'risk' },
});

/**
 * 来源 → 权威性（official | aggregator | security-vendor）。
 *
 * [FIX 2026-12-08] provenance 原先用「抓取管道」的 sourceId 决定 authority，
 * 导致本地静态快照（STATIC_CACHE）被标成 authority=official —— 审计轨迹谎报来源权威性。
 * 现按【记录自身的来源】判定。
 */
const SOURCE_AUTHORITY = Object.freeze({
  OFAC_SDN_ADVANCED:       'official',
  OFAC_SDN_ADVANCED_STATIC: 'official',
  OFAC_SDN:                'official',
  OFAC_SDN_FALLBACK:       'official',
  STATIC_CACHE:            'official',
  STATIC_SNAPSHOT:         'official',
  LOCAL_CACHE:             'official',
  HMT_OFSI:                'official',
  HMT_OFSI_STATIC:         'official',
  OPEN_SANCTIONS:          'aggregator',
  OPEN_SANCTIONS_STATIC:   'aggregator',
  Chainalysis:             'security-vendor',
  SCAM_SNIFFER:            'security-vendor',
  SCAM_SNIFFER_STATIC:     'security-vendor',
  Etherscan:               'security-vendor',
  Community:               'security-vendor',
  OpenSource:              'aggregator',
  EthereumScamDB:          'security-vendor',
  MetaMask_Phishing:       'security-vendor',
});

/** 受控词表反查：tag 字符串 → 定义 */
const TAG_BY_STRING = Object.freeze(
  Object.values(TAG_VOCABULARY).reduce((acc, def) => {
    acc[def.tag] = def;
    return acc;
  }, {})
);

/** 合约上限（与 RiskRegistry.MAX_TAGS_PER_ADDRESS 一致） */
const MAX_TAGS_PER_ADDRESS = 10;

/** bytes32 编码上限（ethers.encodeBytes32String 要求 ≤31 字节 ASCII） */
const MAX_BYTES32_STRING_LEN = 31;

/**
 * 由 source 名推导 category（sanction | risk）。
 * 未在词表中的 source 视为未知 → 归为 sanction（保守：宁可当制裁也不漏判），
 * 但会被 provenance 校验标记为「词表外来源」告警。
 */
function categoryOfSource(source) {
  const def = TAG_BY_STRING[String(source || '')];
  return def ? def.category : 'sanction';
}

/**
 * 判断一条记录是否为「低置信」（自由文本正则抓取，而非结构化名单交叉验证）。
 *
 * 支持三种承载方式：
 *   - entry.low_confidence === true
 *   - entry.lowConfidence === true
 *   - entry.metadata.low_confidence === true（metadata 可以是对象或 JSON 字符串）
 *
 * [FIX 2026-12-08] 之前适配器虽然写了 low_confidence 字段，但下游无人读取，
 * 等价于 no-op —— 正则抓到的任意 0x+40hex 都被当作已核验的 OFAC 制裁地址入库。
 */
function isLowConfidence(entry) {
  if (!entry || typeof entry !== 'object') return false;
  if (entry.low_confidence === true || entry.lowConfidence === true) return true;

  let meta = entry.metadata;
  if (typeof meta === 'string') {
    try { meta = JSON.parse(meta); } catch { return false; }
  }
  if (meta && typeof meta === 'object') {
    return meta.low_confidence === true || meta.lowConfidence === true;
  }
  return false;
}

/**
 * 由一组来源推导 category（sanction | risk）。
 *
 * 与 tagsForEntry 使用【完全相同】的判定：任一来源为制裁 → 整体按制裁（更严）处理。
 * [FIX 2026-12-08] provenance 原先只按 srcs[0] 判定，riskGrading 按「制裁优先」判定，
 * 同一条记录在两个字段里得到两个不同分类 → 后端两个引擎给出不同的分数/封禁结论。
 */
function categoryOfSources(sources) {
  const list = Array.isArray(sources) ? sources : (sources ? [sources] : []);
  if (list.length === 0) return 'sanction';
  let category = null;
  for (const s of list) {
    const c = categoryOfSource(s);
    if (c === 'sanction') return 'sanction'; // 制裁优先（更严）
    if (!category) category = c;
  }
  return category || 'sanction';
}

/**
 * 计算一条记录的规范标签集（确定性：排序 + 去重 + 限量）。
 *
 * @param {{sources?: string[], source?: string, category?: string}} entry
 * @returns {string[]} 有序标签数组，长度 ≤ MAX_TAGS_PER_ADDRESS
 */
function tagsForEntry(entry) {
  const srcs = entry && Array.isArray(entry.sources) && entry.sources.length
    ? entry.sources
    : (entry && entry.source ? [entry.source] : []);

  const set = new Set();
  let category = entry && entry.category;

  for (const s of srcs) {
    const tag = String(s);
    set.add(tag);
    if (!category) category = categoryOfSource(tag);
    // 来源自带 category 时以其为准（多源混合时取更严：sanction 优先于 risk）
    else if (categoryOfSource(tag) === 'sanction') category = 'sanction';
  }

  // 兜底 category marker：引擎按 marker 命中，缺了会静默判 0 分
  if (!category) category = 'sanction';
  set.add(category === 'risk' ? TAG_VOCABULARY.SCAM.tag : TAG_VOCABULARY.SANCTIONED.tag);

  // 低置信标记：让 low_confidence 在下游可见（标签集 → 本地存储/链上 tags）
  if (isLowConfidence(entry)) set.add(TAG_VOCABULARY.LOW_CONFIDENCE.tag);

  // 确定性排序（字典序），保证同一输入永远产出同一标签序列 —— 幂等比对的前提
  const sorted = [...set].sort();

  if (sorted.length > MAX_TAGS_PER_ADDRESS) {
    // 超限时优先保留 marker（sanctioned/scam）与前 N-1 个来源，确保引擎仍能命中
    const markers = sorted.filter(
      (t) => TAG_BY_STRING[t] && (TAG_BY_STRING[t].marker || t === TAG_VOCABULARY.LOW_CONFIDENCE.tag)
    );
    const rest = sorted.filter((t) => !markers.includes(t));
    return [...markers, ...rest].slice(0, MAX_TAGS_PER_ADDRESS).sort();
  }
  return sorted;
}

/**
 * 校验标签是否可安全编码为 bytes32（≤31 字节 ASCII）。
 * @returns {{ok: boolean, reason?: string}}
 */
function checkBytes32Safe(tag) {
  const s = String(tag);
  if (s.length === 0) return { ok: false, reason: 'empty tag' };
  if (s.length > MAX_BYTES32_STRING_LEN) {
    return { ok: false, reason: `tag exceeds ${MAX_BYTES32_STRING_LEN} bytes: ${s}` };
  }
  // eslint-disable-next-line no-control-regex
  if (/[^\x20-\x7E]/.test(s)) return { ok: false, reason: `non-ASCII tag: ${s}` };
  return { ok: true };
}

/**
 * 分级：score → { tier, tierName, riskLevel }
 *
 * [2026-10-02 更新] 展示分级已对齐链上 tier，两套阈值档位边界一致：
 *   - tier / tierName：链上体系（30/50/80/95，含 UNKNOWN 共 5 档），编码进 Merkle
 *     leaf、RiskRegistry 档案，被 PolicyEngine 阻断逻辑消费。
 *   - riskLevel：全站展示体系（50/80/95，无 UNKNOWN 共 4 档，= packages/shared），
 *     用于后端库 address_risks.risk_level，与引擎/前端一致。
 *
 * 例：score=75 → tier=2/MEDIUM（链上），riskLevel=MEDIUM（展示），二者一致。
 * 唯一差异：链上 UNKNOWN(0-29) 档在展示层并入 LOW，故 score=10 → tier=0/UNKNOWN、
 * riskLevel=LOW。
 */
function grade(riskScore) {
  const score = Number(riskScore) || 0;
  const tier = scoreToTier(score);
  const def = RISK_TIERS[tier] || RISK_TIERS[0];
  return {
    tier,
    tierName: def.name,
    riskLevel: sharedRiskLevel(score),
    min: def.min,
    max: def.max,
  };
}

module.exports = {
  RISK_TIERS,
  SHARED_RISK_THRESHOLDS,
  TAG_VOCABULARY,
  TAG_BY_STRING,
  SOURCE_AUTHORITY,
  MAX_TAGS_PER_ADDRESS,
  MAX_BYTES32_STRING_LEN,
  scoreToTier,
  sharedRiskLevel,
  grade,
  tagsForEntry,
  categoryOfSource,
  categoryOfSources,
  isLowConfidence,
  checkBytes32Safe,
};
