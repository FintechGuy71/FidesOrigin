// [M-1/M-2 FIX] StandardMerkleTree 已弃用（leaf 格式与链上合约不兼容），改用共享 merkleBuilder
const { ethers } = require('ethers');
const fs = require('fs');
const path = require('path');
const axios = require('axios');
const xml2js = require('xml2js');
const { scoreToTier } = require('../src/merkleBuilder');
const { syncProfilesToChain } = require('../src/chainProfileSync');
const { tagsForEntry } = require('../src/riskGrading');
const {
  SOURCE_REGISTRY,
  getSource,
  validateBatch,
  compareWithPrevious,
  writeProvenance,
} = require('../src/provenance');

/**
 * [P1-7 FIX] 从 SDN_ADVANCED.XML 结构化提取 EVM 制裁地址。
 * 两步过滤：① 只取字典中名为「Digital Currency Address - *」的 Feature 块
 * （ETH/USDT/USDC/BSC/ARB…——USDT/USDC 等 ERC-20 地址与 ETH 同地址空间，必须覆盖；
 * 实证：OFAC 会把同一地址按币种拆成不同 FeatureTypeID，如 345=ETH、887=USDT）；
 * ② 块内只捕 0x+40hex 形态（XBT/XMR/LTC 等非 EVM 币种天然被格式滤掉）。
 * 原实现对 ~200MB 全文正则，任何 40 位 hex（参考编号/哈希）都会被当作制裁地址写链。
 */
function extractEvmAddresses(xml) {
  // 1. 字典区：FeatureTypeID → 名称（<FeatureType ID="345" ...>Digital Currency Address - ETH</FeatureType>）
  const typeNameById = new Map();
  for (const m of xml.matchAll(/<FeatureType ID="(\d+)"[^>]*>([^<]*)<\/FeatureType>/g)) {
    typeNameById.set(m[1], m[2].trim());
  }
  // 2. 逐 Feature 块过滤提取
  const out = new Set();
  const chunks = xml.split(/<Feature\s/i);
  for (let i = 1; i < chunks.length; i++) {
    const chunk = chunks[i];
    const gt = chunk.indexOf('>');
    if (gt < 0) continue;
    const idMatch = chunk.slice(0, gt).match(/FeatureTypeID="(\d+)"/);
    if (!idMatch) continue;
    const name = typeNameById.get(idMatch[1]) || '';
    if (!name.startsWith('Digital Currency Address')) continue;
    const m = chunk.match(/0x[a-fA-F0-9]{40}/g);
    if (m) for (const a of m) out.add(a.toLowerCase());
  }
  return [...out];
}

// Load environment variables from .env file
require('dotenv').config({ path: path.join(__dirname, '../.env') });

/**
 * @title DailySyncService
 * @notice 每日风险数据同步服务
 * @dev 1. 抓取 OFAC SDN_ADVANCED.XML（主源，Feature/VersionDetail 内含链上地址）
 *    2. 合并本地缓存 + Chainalysis 数据
 *    3. 构建 Merkle Tree
 *    4. 更新链上 RiskRegistry
 *
 * 运行: node data-sync/scripts/daily-sync.js [--dry-run]
 * 环境变量:
 *   - OFAC_ADVANCED_URL: OFAC SDN_ADVANCED.XML 主源（fetchOFAC 内读取）
 *   - CHAINALYSIS_API_KEY: Chainalysis API Key
 *   - RPC_URL: 链节点
 *   - PRIVATE_KEY: 部署/更新钱包私钥
 *   - RISK_REGISTRY_ADDRESS: RiskRegistry 合约地址
 */

const CONFIG = {
  chainalysisApiKey: process.env.CHAINALYSIS_API_KEY,
  rpcUrl: process.env.RPC_URL || 'https://rpc.sepolia.org',
  privateKey: process.env.SYNC_PRIVATE_KEY || process.env.PRIVATE_KEY,
  riskRegistryAddress: process.env.RISK_REGISTRY_ADDRESS || process.env.RISK_REGISTRY_CONTRACT,
  // MerkleRiskRegistry（v3.1.0 现役）：管道建树后推根上链
  merkleRegistryAddress: process.env.MERKLE_REGISTRY_ADDRESS || '0x31A034efbe22eDc1a78ceb37F52BA869D869c33B',
  batchSize: parseInt(process.env.BATCH_SIZE) || 50,
  cacheDir: path.join(__dirname, '../cache'),
  logDir: path.join(__dirname, '../logs'),
  // 链上写入重试策略（瞬时故障：RPC 抖动 / nonce 竞争 / 限流）
  retryAttempts: parseInt(process.env.CHAIN_RETRY_ATTEMPTS) || 3,
  retryBaseDelayMs: parseInt(process.env.CHAIN_RETRY_BASE_DELAY_MS) || 2000,
  retryMaxDelayMs: parseInt(process.env.CHAIN_RETRY_MAX_DELAY_MS) || 20000,
  // 溯源快照目录（跨轮次一致性比对）
  provenanceDir: path.join(__dirname, '../cache/provenance'),
};

// RiskRegistry ABI（与链上 v3.1.0 合约签名对齐）
// [AUDIT-FIX] 三处历史漂移修正：
//   1. getRiskProfile 真实返回 5 值（score/tier/tags/lastUpdated/sanctioned），原 4 字段 tuple 为旧版
//   2. emergencySanction 在当前合约中不存在（来自旧版 ABI），删除
//   3. RiskProfileUpdated 事件第二参为 uint256（原声明 uint8 导致 topic0 永远对不上）
const RISK_REGISTRY_ABI = [
  'function batchUpdateRiskProfiles(address[] calldata accounts, uint8[] calldata riskScores, uint8[] calldata tiers, bool[] calldata isSanctionedList, bytes32[][] calldata tags) external',
  'function updateRiskProfile(address addr, uint8 riskScore, uint8 tier, bytes32[] calldata tags, bool sanctioned) external',
  'function getRiskProfile(address account) external view returns (uint8 riskScore, uint8 tier, bytes32[] tags, uint256 lastUpdated, bool sanctioned)',
  'function isSanctioned(address account) external view returns (bool)',
  'function getSanctionedAddresses() external view returns (address[] memory)',
  'event RiskProfileUpdated(address indexed addr, uint256 riskScore, uint8 tier, bool isSanctioned)',
  'event BatchUpdateCompleted(uint256 successCount, uint256 gasUsed)',
  // [增量写入] 合约对「1 小时内已更新 / 零地址 / 分数越界 / tags 超限」的地址
  // 走 skip-and-continue（不 revert）。解析此事件可区分"交易成功但部分地址未生效"，
  // 否则会出现「写链成功但链上状态未变」的静默缺口。签名与 RiskRegistry.sol:111 对齐。
  'event BatchUpdateSkipped(uint256 indexed index, address addr, string reason)',
];

// MerkleRiskRegistry ABI（v3.1.0 现役）
const MERKLE_REGISTRY_ABI = [
  'function updateMerkleRootFromOracle(bytes32 newRoot) external',
  'function merkleRoot() view returns (bytes32)',
  'function lastOracleRootUpdate() view returns (uint256)',
  'event MerkleRootUpdated(bytes32 indexed oldRoot, bytes32 indexed newRoot, uint256 timestamp, string version)',
];

class DailySyncService {
  constructor() {
    this.riskDatabase = new Map(); // address -> { riskScore, tier, tags, source }
    this.provider = null;
    this.wallet = null;
    this.contract = null;
    // [P1-1] OFAC 主源（SDN_ADVANCED）是否成功产出：false 时禁止下架 diff（防数据源故障被误判为大面积下架）
    this.primarySourceOk = false;
    // [HMT 接入] 次源（OFSI）健康位。下架 diff 的公式是「链上全集 − 今日名单」，
    // 因此**任一**参与源当天抓取失败，其独有地址都会落进"下架集"被清零。
    // HMT 独有 2 个地址（OFAC 未覆盖），一旦 HMT 某天挂掉就会被误删、次日又加回，
    // 形成写链抖动。故次源也必须纳入下架保护，与主源同等对待。
    this.hmtSourceOk = false;
    // [OpenSanctions 接入] 聚合源健康位，同上理由（独有 13 个以色列 NBCTF 地址）。
    this.openSanctionsOk = false;
    // [Scam Sniffer 接入] 风险源健康位。风险地址不写链、不参与下架 diff，
    // 故无需纳入 SECONDARY_SOURCES 保留集；健康位仅用于快照新鲜度告警。
    this.scamSnifferOk = false;
    
    // 确保目录存在
    [CONFIG.cacheDir, CONFIG.logDir].forEach(dir => {
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    });
  }

  async init(dryRun = false) {
    console.log('🚀 DailySync initializing...');
    
    const rpcUrls = (process.env.RPC_URLS || CONFIG.rpcUrl)
      .split(',').map(value => value.trim()).filter(Boolean);
    const providers = rpcUrls.map(url => new ethers.JsonRpcProvider(url, 11155111));
    this.provider = providers.length > 1
      ? new ethers.FallbackProvider(providers, 11155111, { quorum: 1 })
      : providers[0];
    
    if (CONFIG.privateKey) {
      if (process.env.NODE_ENV === 'production') {
        throw new Error('Plaintext private keys are forbidden in production; configure AWS KMS instead');
      }
      this.wallet = new ethers.Wallet(CONFIG.privateKey, this.provider);
    } else if (process.env.KMS_PROVIDER === 'aws' || process.env.AWS_KMS_KEY_ID) {
      const { createSigner } = require('../../packages/shared/dist/index.js');
      this.wallet = await createSigner({ providerInstance: this.provider });
    }

    if (!dryRun && (CONFIG.riskRegistryAddress || CONFIG.merkleRegistryAddress) && !this.wallet) {
      throw new Error('No signing capability configured; refusing to report skipped writes as a successful sync');
    }
    if (this.wallet) {
      const address = await this.wallet.getAddress();
      console.log(`🔑 Operator: ${address}`);
      const balance = await this.provider.getBalance(address);
      console.log(`💰 Balance: ${ethers.formatEther(balance)} ETH`);
    }
    
    if (CONFIG.riskRegistryAddress) {
      const signer = this.wallet || this.provider;
      this.contract = new ethers.Contract(CONFIG.riskRegistryAddress, RISK_REGISTRY_ABI, signer);
      console.log(`📋 RiskRegistry: ${CONFIG.riskRegistryAddress}`);
    }

    if (CONFIG.merkleRegistryAddress) {
      const signer = this.wallet || this.provider;
      this.merkleContract = new ethers.Contract(CONFIG.merkleRegistryAddress, MERKLE_REGISTRY_ABI, signer);
      console.log(`🌲 MerkleRiskRegistry: ${CONFIG.merkleRegistryAddress}`);
    }
    
    console.log('✅ Ready\n');
  }

  // ========== 1. 加载 OFAC 加密货币制裁地址 ==========
  /**
   * @dev OFAC 公开 XML/CSV/TXT 文件只包含实体名称，不含链上地址。
   *      加密货币制裁地址来自 OFAC 专项公告，变化频率低，静态维护为主。
   */
  async fetchOFAC() {
    console.log('📥 Loading OFAC crypto sanctions...');
    let addresses = [];

    // 0. 主源：OFAC 官方 SDN_ADVANCED.XML（每日更新，Feature/VersionDetail 内含链上地址）
    const advUrl = process.env.OFAC_ADVANCED_URL
      || 'https://sanctionslistservice.ofac.treas.gov/api/PublicationPreview/exports/SDN_ADVANCED.XML';
    const rawCache = path.join(CONFIG.cacheDir, 'ofac-sdn-advanced.xml');
    const parsePrimary = (xml, sourceLabel) => {
      const unique = extractEvmAddresses(xml);
      if (unique.length === 0) {
        throw new Error('SDN_ADVANCED structured parse yielded 0 EVM addresses (OFAC format changed?)');
      }
      this.primarySourceOk = true;
      console.log(`   📥 OFAC SDN_ADVANCED: ${unique.length} EVM addresses (${sourceLabel})`);
      for (const addr of unique) {
        addresses.push({ address: addr, source: 'OFAC_SDN_ADVANCED', riskScore: 100, reason: 'OFAC Sanctioned' });
      }
    };
    try {
      const { downloadTextWithResume } = require('../src/services/resilientDownload');
      const { text, metadata } = await downloadTextWithResume(advUrl, rawCache, {
        inactivityMs: Number(process.env.OFAC_DOWNLOAD_INACTIVITY_MS) || 60000,
        maxDurationMs: Number(process.env.OFAC_DOWNLOAD_MAX_DURATION_MS) || 15 * 60 * 1000,
        attempts: 3,
        requireDigest: true,
      });
      parsePrimary(text, `official, sha256=${metadata.sha256.slice(0, 12)}…, resumed=${metadata.resumed}`);
    } catch (e) {
      console.log(`   ⚠️ SDN_ADVANCED fetch failed: ${e.message} — checking fresh raw cache`);
      let recovered = false;
      if (fs.existsSync(rawCache)) {
        const ageMs = Date.now() - fs.statSync(rawCache).mtimeMs;
        const maxAge = Number(process.env.OFAC_CACHE_MAX_AGE_MS) || 24 * 60 * 60 * 1000;
        if (ageMs <= maxAge) {
          try {
            parsePrimary(fs.readFileSync(rawCache, 'utf8'), `fresh raw cache, age=${Math.round(ageMs / 60000)}m`);
            recovered = true;
          } catch (cacheError) {
            console.log(`   ⚠️ Raw cache parse failed: ${cacheError.message}`);
          }
        }
      }
      if (!recovered) console.log('   ⚠️ No fresh raw cache; falling back to static sources with delisting protection');
    }

    // 1. 加载本地静态列表（后备来源：ofac-crypto-sanctions.json 或 ofac-eth-source.txt）
    const staticFile = path.join(CONFIG.cacheDir, 'ofac-crypto-sanctions.json');
    const txtSourceFile = path.join(CONFIG.cacheDir, 'ofac-eth-source.txt');

    if (fs.existsSync(staticFile)) {
      try {
        const data = JSON.parse(fs.readFileSync(staticFile, 'utf8'));
        const cached = Array.isArray(data) ? data : data.addresses || [];
        console.log(`   📦 Static cache: ${cached.length} addresses`);
        for (const entry of cached) {
          const addr = (entry.address || entry).toLowerCase();
          if (!addresses.find(a => a.address === addr)) {
            addresses.push({
              address: addr,
              source: entry.source || 'STATIC_CACHE',
              riskScore: entry.riskScore ?? 100,
              reason: entry.reason || 'OFAC Sanctioned',
            });
          }
        }
      } catch (e) {
        console.warn('   ⚠️ Failed to load static OFAC cache');
      }
    } else if (fs.existsSync(txtSourceFile)) {
      // ofac-eth-source.txt：每行一个地址的既有快照
      const lines = fs.readFileSync(txtSourceFile, 'utf8').split('\n')
        .map(l => l.trim().toLowerCase())
        .filter(l => /^0x[a-f0-9]{40}$/.test(l));
      console.log(`   📦 Static snapshot (ofac-eth-source.txt): ${lines.length} addresses`);
      for (const addr of lines) {
        if (!addresses.find(a => a.address === addr)) {
          addresses.push({
            address: addr,
            source: 'STATIC_SNAPSHOT',
            riskScore: 100,
            reason: 'OFAC Sanctioned',
          });
        }
      }
    }

    // 2. 尝试下载 OFAC sdnlist.txt 补充（通常没有加密地址，但试试）
    // [AUDIT-FIX] 移除 sdnlist.txt 补充源：OFAC 已迁移下载端点，该 URL 现返回 404
    // （2026-08-31 实测），且历史上的 SDN 文本版本就不含加密货币地址——每次运
    // 行白等最长 15 秒超时。主源 SDN_ADVANCED.XML + 本地静态后备已完整覆盖。

    console.log(`   ✅ OFAC total: ${addresses.length} addresses`);
    return addresses;
  }

  // ========== 1b. 加载英国 OFSI（HMT）制裁名单 ==========
  /**
   * @dev OFSI ConList.csv 是英国综合制裁名单（约 2 万条记录），加密钱包地址写在
   *      Other Information 自由文本中。三个必须注意的点：
   *      ① 首行是元数据（"Last Updated","<date>"），真表头在其后 —— 用
   *         findHeaderLine 按列名定位，不硬编码行号（OFSI 改版会静默失效，
   *         这正是原 HMTAdapter 产出 0 条的根因）。
   *      ② 真实列名是 Address 1..6 / Other Information / Name 1..6 / Group ID，
   *         不是 Address / Remarks。
   *      ③ 地址提取复用 sanctions-sync 的 extractCryptoAddresses（带格式校验、去重）。
   *      当前产量小（6 个 EVM 地址，其中 2 个为 OFAC 未覆盖的净新增），
   *      但它是每日更新的官方源，OFSI 后续新增的加密地址会自动进入。
   */
  async fetchHMT() {
    console.log('📥 Loading HMT/OFSI (UK) crypto sanctions...');
    let addresses = [];
    // 静态后备快照路径：与 OFAC 的 ofac-eth-source.txt 同模式。
    // 每次成功产出后落盘，供端点故障时兜底，防止其独有地址当天进不了名单。
    const snapshotFile = path.join(CONFIG.cacheDir, 'hmt-eth-source.txt');

    // 2026-01-28 起 UK Sanctions List (UKSL) 取代已停止更新的 OFSI ConList。
    const url = process.env.HMT_URL
      || 'https://sanctionslist.fcdo.gov.uk/docs/UK-Sanctions-List.csv';
    try {
      const { downloadTextWithResume } = require('../src/services/resilientDownload');
      const { text } = await downloadTextWithResume(url, path.join(CONFIG.cacheDir, 'uk-sanctions-list.csv'), {
        inactivityMs: 60000, maxDurationMs: 15 * 60 * 1000, attempts: 3,
      });

      const {
        parseCSV, findHeaderLine, HMT_KNOWN_COLUMNS, extractCryptoAddresses,
      } = require('../sanctions-sync');

      const headerLine = findHeaderLine(text.split('\n'), HMT_KNOWN_COLUMNS);
      const records = parseCSV(text, { headerLine });
      console.log(`   📄 HMT records: ${records.length} (header line ${headerLine})`);

      // 只有成功解析出记录才置健康位。0 条记录意味着 CSV 结构变了或抓到了空内容
      // （这正是原实现的静默失败形态），此时必须让下架 diff 停摆，不能放行。
      if (records.length > 0) this.hmtSourceOk = true;

      // OFSI 用别名行重复同一实体（如 AYASH / AYYASH 两行都列了同一批钱包），
      // 同一地址会被多行重复命中 —— 先去重再入列，否则 hmt 统计虚高（10 vs 实际 6）。
      //
      // [Q14 说明·有意为之] 只消费 crypto.ethereum：本管道是 EVM 链上数据管道，
      // 链上 RiskRegistry / Merkle leaf 只编码 0x 地址（合约地址语义=以太坊地址）。
      // OFSI 名单里的 BTC / TRON / LTC 地址（extractCryptoAddresses 也能提取，但属
      // 非 EVM 形态）不在本管道的管辖范围内，故按设计不接入。若未来需要多链，
      // 应走独立的非 EVM 通道，而非复用这里的 EVM 抓取器。
      const seen = new Set();
      for (const r of records) {
        const remarks = r['Other Information'] || '';
        const fullAddress = [
          r['Address Line 1'] || r['Address 1'], r['Address Line 2'] || r['Address 2'],
          r['Address Line 3'] || r['Address 3'], r['Address Line 4'] || r['Address 4'],
          r['Address Line 5'] || r['Address 5'], r['Address Line 6'] || r['Address 6'],
          r['Address Postal Code'] || r['Post/Zip Code'], r['Address Country'] || r['Country'],
        ].filter(Boolean).join(', ');

        const crypto = extractCryptoAddresses(`${remarks} ${fullAddress}`);
        for (const raw of (crypto.ethereum || [])) {
          const addr = raw.toLowerCase();
          if (seen.has(addr)) continue;
          seen.add(addr);
          addresses.push({
            address: addr,
            source: 'HMT_OFSI',
            riskScore: 100,
            reason: 'UK OFSI Sanctioned',
          });
        }
      }

      // 落盘静态后备快照（健康位已置，说明本次产出可信）
      if (this.hmtSourceOk) {
        try {
          fs.writeFileSync(snapshotFile, addresses.map(a => a.address).join('\n') + '\n');
        } catch (e) {
          console.log(`   ⚠️ HMT snapshot write failed: ${e.message}`);
        }
      }
    } catch (e) {
      // 端点故障 → 回退静态后备快照，避免其独有地址当天完全消失。
      // [Q13 FIX] 快照无时间戳语义上的"新鲜度"保证 —— 陈旧快照若照常置健康位，
      // 会放行下架 diff、掩盖"OFSI 今天真删了某地址"。故加年龄上限：超龄快照
      // 仍可用作兜底名单（保住筛查覆盖），但**不置健康位**，下架当日停摆并告警。
      console.log(`   ⚠️ HMT/OFSI fetch failed: ${e.message} — falling back to static snapshot`);
      try {
        if (fs.existsSync(snapshotFile)) {
          const lines = fs.readFileSync(snapshotFile, 'utf8').split('\n')
            .map(l => l.trim().toLowerCase())
            .filter(l => /^0x[a-f0-9]{40}$/.test(l));
          console.log(`   📦 HMT static snapshot: ${lines.length} addresses`);
          for (const addr of lines) {
            addresses.push({
              address: addr,
              source: 'HMT_OFSI_STATIC',
              riskScore: 100,
              reason: 'UK OFSI Sanctioned (static snapshot)',
            });
          }
          if (lines.length > 0) {
            const ageMs = Date.now() - fs.statSync(snapshotFile).mtimeMs;
            const SNAPSHOT_MAX_AGE_MS = 48 * 60 * 60 * 1000; // 48h
            if (ageMs <= SNAPSHOT_MAX_AGE_MS) {
              this.hmtSourceOk = true;
            } else {
              console.log(
                `   ⚠️ HMT snapshot is stale (${Math.round(ageMs / 3600000)}h > 48h)` +
                ` — using as fallback list but NOT marking source healthy, delisting paused`
              );
            }
          }
        } else {
          console.log('   ⚠️ No HMT snapshot available');
        }
      } catch (e2) {
        console.log(`   ⚠️ HMT snapshot load failed: ${e2.message}`);
      }
    }
    console.log(`   ✅ HMT/OFSI: ${addresses.length} addresses`);
    return addresses;
  }

  // ========== 1c. 加载 OpenSanctions 聚合制裁名单 ==========
  /**
   * @dev OpenSanctions 是跨司法辖区的制裁名单聚合器（OFAC/EU/UN/英国/瑞士/日本/
   *      以色列/法国/加拿大/澳大利亚等 11+ 辖区），统一为 targets.simple.csv。
   *      价值不在重复 OFAC 已覆盖的地址，而在补上 OFAC SDN_ADVANCED.XML 之外的
   *      官方制裁加密钱包地址（实测主要增量：以色列 NBCTF 加密钱包扣押名单）。
   *
   *      实测（2026-09-03，68MB CSV，137 个 EVM 唯一地址）：
   *      - 与现役 OFAC+HMT 名单重叠 124 个，净新增 13 个（全部来自以色列 NBCTF）。
   *      - 其余辖区（日/法/瑞士/欧盟等）的地址均为 OFAC 子集，零净增。
   *
   *      提取方式：simple.csv 每行一个实体，加密地址以 0x…40hex 形式出现在
   *      addresses/identifiers 字段，直接正则提取即可（与 OFAC 抓取器同思路）。
   *      只消费 EVM(0x) 地址——BTC/TRON/LTC 与 OFSI 同理，不在本 EVM 管道管辖。
   *
   *      许可：OpenSanctions 数据为 CC-BY-NC（非商业）；本管道仅做技术聚合与
   *      链上登记，原始制裁事实源仍是各司法辖区官方名单。
   */
  async fetchOpenSanctions() {
    console.log('📥 Loading OpenSanctions aggregated sanctions...');
    let addresses = [];
    // 静态后备快照路径：与 HMT 的 hmt-eth-source.txt 同模式，供端点故障时兜底。
    const snapshotFile = path.join(CONFIG.cacheDir, 'open-sanctions-source.txt');
    const url = process.env.OPEN_SANCTIONS_URL
      || 'https://data.opensanctions.org/datasets/latest/sanctions/targets.simple.csv';
    try {
      const { downloadTextWithResume } = require('../src/services/resilientDownload');
      const { text } = await downloadTextWithResume(url, path.join(CONFIG.cacheDir, 'open-sanctions-targets.csv'), {
        inactivityMs: 60000, maxDurationMs: 15 * 60 * 1000, attempts: 3,
      });

      const matches = text.match(/0x[a-fA-F0-9]{40}/g) || [];
      const seen = new Set();
      for (const raw of matches) {
        const addr = raw.toLowerCase();
        if (seen.has(addr)) continue;
        seen.add(addr);
        addresses.push({
          address: addr,
          source: 'OPEN_SANCTIONS',
          riskScore: 100,
          reason: 'OpenSanctions aggregated sanction',
        });
      }

      // 成功产出才置健康位 + 落盘快照（>0 才可信，空响应=端点故障/格式变更）
      if (addresses.length > 0) {
        this.openSanctionsOk = true;
        try {
          fs.writeFileSync(snapshotFile, addresses.map(a => a.address).join('\n') + '\n');
        } catch (e) {
          console.log(`   ⚠️ OpenSanctions snapshot write failed: ${e.message}`);
        }
      }
    } catch (e) {
      // 聚合源失败不阻断主源：OFAC/HMT 仍是事实源，OpenSanctions 只是增量补充。
      // 回退静态快照，保住其独有地址当天的筛查覆盖（不置健康位 → 下架保护介入）。
      console.log(`   ⚠️ OpenSanctions fetch failed: ${e.message} — falling back to static snapshot`);
      try {
        if (fs.existsSync(snapshotFile)) {
          const lines = fs.readFileSync(snapshotFile, 'utf8').split('\n')
            .map(l => l.trim().toLowerCase())
            .filter(l => /^0x[a-f0-9]{40}$/.test(l));
          console.log(`   📦 OpenSanctions static snapshot: ${lines.length} addresses`);
          for (const addr of lines) {
            addresses.push({
              address: addr,
              source: 'OPEN_SANCTIONS_STATIC',
              riskScore: 100,
              reason: 'OpenSanctions aggregated sanction (static snapshot)',
            });
          }
          // 快照年龄门槛（与 HMT/PR #54 一致的 48h）：新鲜才置健康位
          const ageMs = Date.now() - fs.statSync(snapshotFile).mtimeMs;
          if (lines.length > 0 && ageMs <= 48 * 60 * 60 * 1000) {
            this.openSanctionsOk = true;
          } else if (lines.length > 0) {
            console.log(
              `   ⚠️ OpenSanctions snapshot is stale (${Math.round(ageMs / 3600000)}h > 48h) — not marking healthy`
            );
          }
        } else {
          console.log('   ⚠️ No OpenSanctions snapshot available');
        }
      } catch (e2) {
        console.log(`   ⚠️ OpenSanctions snapshot load failed: ${e2.message}`);
      }
    }
    console.log(`   ✅ OpenSanctions: ${addresses.length} addresses`);
    return addresses;
  }

  // ========== 1d. 加载 Scam Sniffer 钓鱼/诈骗地址黑名单 ==========
  /**
   * @dev Scam Sniffer 是 web3 反诈骗安全团队，维护公开的钓鱼/诈骗地址黑名单
   *      （blacklist/address.json，GitHub raw，免费批量下载）。
   *
   *      与制裁源的本质区别：这是【风险情报】不是【官方制裁】。按 D-2 决策，
   *      ——不写链上 RiskRegistry（避免"举报当制裁"误封）
   *      ——只进后端库，source=SCAM_SNIFFER、riskScore=75（对齐链上后为 MEDIUM，
   *        低于制裁的 100/CRITICAL。注：2026-10-02 展示阈值对齐链上前，75 曾展示为 HIGH）
   *      由后端引擎的独立 RiskListStrategy 识别并给 75 分，与 SanctionedListStrategy 隔离。
   *
   *      实测（2026-09-03）：2,530 个 EVM 地址，与现役制裁名单零重叠。
   */
  async fetchScamSniffer() {
    console.log('📥 Loading Scam Sniffer phishing/scam blacklist...');
    let addresses = [];
    const snapshotFile = path.join(CONFIG.cacheDir, 'scam-sniffer-source.txt');
    const url = process.env.SCAM_SNIFFER_URL
      || 'https://raw.githubusercontent.com/scamsniffer/scam-database/main/blacklist/address.json';
    try {
      const response = await axios.get(url, {
        timeout: 120000,
        responseType: 'text',
        maxContentLength: 50 * 1024 * 1024,
        maxBodyLength: 50 * 1024 * 1024,
      });

      // address.json 是 JSON 字符串数组，元素即 0x 地址；直接正则提取兜底（防格式变化）
      const matches = response.data.match(/0x[a-fA-F0-9]{40}/g) || [];
      const seen = new Set();
      for (const raw of matches) {
        const addr = raw.toLowerCase();
        if (seen.has(addr)) continue;
        seen.add(addr);
        addresses.push({
          address: addr,
          // 注意：必须用复数 sources（与 mergeData 输出一致）——push-to-backend-db
          // 读的是 e.sources；若用单数 source 会读不到，兜底成 ['OFAC'] 被误判为制裁。
          sources: ['SCAM_SNIFFER'],
          riskScore: 75,
          reason: 'Scam Sniffer phishing/scam blacklist',
        });
      }

      if (addresses.length > 0) {
        this.scamSnifferOk = true;
        try {
          fs.writeFileSync(snapshotFile, addresses.map(a => a.address).join('\n') + '\n');
        } catch (e) {
          console.log(`   ⚠️ Scam Sniffer snapshot write failed: ${e.message}`);
        }
      }
    } catch (e) {
      // 风险源失败不阻断主源（制裁管道独立运行），回退静态快照
      console.log(`   ⚠️ Scam Sniffer fetch failed: ${e.message} — falling back to static snapshot`);
      try {
        if (fs.existsSync(snapshotFile)) {
          const lines = fs.readFileSync(snapshotFile, 'utf8').split('\n')
            .map(l => l.trim().toLowerCase())
            .filter(l => /^0x[a-f0-9]{40}$/.test(l));
          console.log(`   📦 Scam Sniffer static snapshot: ${lines.length} addresses`);
          for (const addr of lines) {
            addresses.push({
              address: addr,
              sources: ['SCAM_SNIFFER_STATIC'],
              riskScore: 75,
              reason: 'Scam Sniffer phishing/scam blacklist (static snapshot)',
            });
          }
          const ageMs = Date.now() - fs.statSync(snapshotFile).mtimeMs;
          if (lines.length > 0 && ageMs <= 48 * 60 * 60 * 1000) {
            this.scamSnifferOk = true;
          }
        } else {
          console.log('   ⚠️ No Scam Sniffer snapshot available');
        }
      } catch (e2) {
        console.log(`   ⚠️ Scam Sniffer snapshot load failed: ${e2.message}`);
      }
    }
    console.log(`   ✅ Scam Sniffer: ${addresses.length} addresses`);
    return addresses;
  }

  extractCryptoAddress(str) {
    if (!str) return null;
    const ethMatch = str.match(/0x[a-fA-F0-9]{40}/);
    if (ethMatch) return ethMatch[0].toLowerCase();
    const tronMatch = str.match(/T[a-zA-Z0-9]{33}/);
    if (tronMatch) return tronMatch[0];
    return null;
  }

  // ========== 2b. 来源可信度校验（逐条）==========
  /**
   * 对某一源的抓取产出做逐条校验 + 跨轮次一致性比对。
   *
   * 校验维度（validateRecord）：来源标识（受控词表）、时间戳（fetchedAt 逐条落库）、
   * 字段完整性（address 格式 / score 值域 / 归因文本）、分级一致性（tier 必须由 score 推导）、
   * 标签规范（bytes32 可编码 + 数量上限）。
   *
   * 拒绝语义：issues 非空的条目【不入库】，并计入 provenance.rejected 供审计——
   * 不静默丢弃，保证「不遗漏」可被追溯。
   *
   * @param {string} sourceId SOURCE_REGISTRY 中的 id
   * @param {Array} items 抓取产出
   * @returns {Array} 通过校验的记录（保留原字段 + 补充 tier/tags/provenance）
   */
  validateSource(sourceId, items) {
    const def = getSource(sourceId) || {};
    const fetchedAt = new Date().toISOString();
    const { accepted, rejected, warnings, stats } = validateBatch(items, { sourceId, fetchedAt });

    // 跨轮次一致性比对：产出骤降可能意味着源故障或解析器退化
    const cmp = compareWithPrevious(sourceId, accepted.length, {
      snapshotDir: CONFIG.provenanceDir,
      expectMin: def.expectMin || 0,
    });
    for (const w of cmp.warnings) console.log(`   ⚠️ ${w}`);

    if (rejected.length) {
      console.log(`   ⚠️ ${rejected.length} record(s) rejected by provenance validation:`);
      // 只打印前 3 条原因，避免日志爆炸；完整明细落 provenance 文件
      for (const r of rejected.slice(0, 3)) {
        console.log(`      - ${r.raw && r.raw.address}: ${r.issues.join('; ')}`);
      }
      if (rejected.length > 3) console.log(`      ... and ${rejected.length - 3} more`);
    }
    if (warnings.length) {
      console.log(`   ℹ️ ${warnings.length} validation warning(s) (non-blocking)`);
      for (const w of warnings.slice(0, 3)) console.log(`      - ${w.msg}`);
    }

    // 落盘溯源记录（供下一轮比对 + 审计）
    writeProvenance(sourceId, {
      ...stats,
      consistency: { previous: cmp.previous, warnings: cmp.warnings },
      rejectedSamples: rejected.slice(0, 10).map((r) => ({
        address: r.raw && r.raw.address,
        issues: r.issues,
      })),
    }, CONFIG.provenanceDir);

    // 累积到本轮汇总（summary.provenance 消费，审计"不遗漏/不重复"）
    this.lastProvenanceSummary = this.lastProvenanceSummary || {};
    this.lastProvenanceSummary[sourceId] = {
      input: stats.input,
      accepted: stats.accepted,
      rejected: stats.rejected,
      duplicates: stats.duplicates,
      warnings: stats.warnings,
      previousCount: cmp.previous,
      consistencyOk: cmp.ok,
    };

    console.log(`   🔏 ${sourceId}: ${accepted.length} validated / ${stats.input} fetched` +
      ` (rejected ${rejected.length}, dup ${stats.duplicates}, warn ${warnings.length})`);

    // 保留原字段结构（mergeData 消费 address/riskScore/source/reason），
    // 同时附上校验产出的 tier/tags/provenance 供写链与落库使用。
    const byAddr = new Map(accepted.map((a) => [a.address, a]));
    return items
      .map((it) => {
        const v = it && it.address ? byAddr.get(String(it.address).toLowerCase()) : null;
        if (!v) return null; // 校验未通过 → 剔除
        return {
          ...it,
          address: v.address,
          riskScore: v.riskScore,
          tier: v.tier,
          tags: v.tags,
          category: v.category,
          provenance: v.provenance,
        };
      })
      .filter(Boolean);
  }

  // ========== 2. 加载本地缓存 ==========
  loadLocalCache() {
    const cacheFile = path.join(CONFIG.cacheDir, 'risk-database.json');
    if (!fs.existsSync(cacheFile)) return [];
    
    try {
      const data = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
      console.log(`   📦 Local cache: ${data.length} addresses`);
      return data;
    } catch (e) {
      console.warn('   ⚠️ Failed to load local cache');
      return [];
    }
  }

  // ========== 3. 加载 Chainalysis 缓存 ==========
  loadChainalysisCache() {
    const cacheFile = path.join(CONFIG.cacheDir, 'chainalysis-sanctions.json');
    if (!fs.existsSync(cacheFile)) return [];
    
    try {
      const data = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
      const entries = Array.isArray(data) ? data : Object.values(data).flat();
      console.log(`   🔗 Chainalysis cache: ${entries.length} addresses`);
      return entries.map(e => ({
        address: (e.address || e).toLowerCase(),
        source: 'Chainalysis',
        riskScore: 95,
        reason: e.category || 'Sanctions',
      }));
    } catch (e) {
      console.warn('   ⚠️ Failed to load Chainalysis cache');
      return [];
    }
  }

  // ========== 4. 合并数据 ==========
  mergeData(sources) {
    console.log('\n🔀 Merging data sources...');
    
    const merged = new Map();
    
    for (const source of sources) {
      for (const item of source) {
        const addr = item.address.toLowerCase();
        const existing = merged.get(addr);
        // 兼容单数 source（fetcher 产出）与复数 sources（已校验/已归因记录）
        const itemSources = Array.isArray(item.sources) && item.sources.length
          ? item.sources
          : (item.source ? [item.source] : []);
        const itemReasons = Array.isArray(item.reasons) && item.reasons.length
          ? item.reasons
          : (item.reason ? [item.reason] : []);

        // [Q12 FIX] 多源归因：来源始终累积（同地址被多源命中时全部保留），
        // 分数与 tier 取各源最高（语义仍是"最严源说了算"）。
        // 原实现 `item.riskScore > existing.riskScore` 才并入 → 同分（如两官方源皆 100）
        // 的次源标签被丢弃，重叠地址拿不到多源归因。
        // 注：Merkle leaf 只编码 address+score+tier，本改动不影响根与计数。
        if (!existing) {
          merged.set(addr, {
            address: addr,
            riskScore: item.riskScore,
            // [P1-2 FIX] tier 统一由 score 推导（scoreToTier：100→4 CRITICAL），
            // 消灭源端硬编码 tier:3 导致的链上档案/Merkle leaf/引擎语义三方漂移
            tier: scoreToTier(item.riskScore),
            sources: [...itemSources],
            reasons: [...itemReasons],
            // 溯源：各源抓取时间戳（可信度审计的最小要素）
            provenance: {
              fetchedAt: item.provenance && item.provenance.fetchedAt,
              sources: itemSources.map((s) => ({
                source: s,
                fetchedAt: item.provenance && item.provenance.fetchedAt,
                authority: item.provenance && item.provenance.authority,
              })),
            },
          });
        } else {
          for (const s of itemSources) if (!existing.sources.includes(s)) existing.sources.push(s);
          for (const r of itemReasons) if (!existing.reasons.includes(r)) existing.reasons.push(r);
          existing.provenance.sources.push({
            source: itemSources.join(','),
            fetchedAt: item.provenance && item.provenance.fetchedAt,
            authority: item.provenance && item.provenance.authority,
          });
          if (item.riskScore > existing.riskScore) {
            existing.riskScore = item.riskScore;
            existing.tier = scoreToTier(item.riskScore);
          }
        }
      }
    }
    
    // 归因合并后统一重算规范标签集（有序/去重/限量），
    // 保证【本地存储 tags == 链上 tags == 后端库 tags】三端同源。
    const result = Array.from(merged.values()).map((e) => ({
      ...e,
      tags: tagsForEntry(e),
    }));
    console.log(`   📊 Total unique: ${result.length}`);
    return result;
  }

  // ========== 5. 构建 Merkle Tree ==========
  // [M-1/M-2 FIX] 改用共享 merkleBuilder（规范 leaf + OZ MerkleProof 兼容树）：
  // 原实现使用 @openzeppelin/merkle-tree 的 StandardMerkleTree —— 其 leaf 为
  // 单哈希 keccak256(abi.encode(...)) 且内部节点带排序/前缀，与仓库内合约的
  // 双哈希类型化 leaf + MerkleProof.verify 完全不兼容（链上永远验证不过）。
  buildMerkleTree(addresses) {
    console.log('\n🌲 Building Merkle Tree...');

    const { buildMerkleTree: buildTree, dumpTree } = require('../src/merkleBuilder');
    const tree = buildTree(addresses);

    console.log(`   Root: ${tree.root}`);
    console.log(`   Leaves: ${tree.count}`);

    // 保存树到缓存
    const treeFile = path.join(CONFIG.cacheDir, 'merkle-tree.json');
    fs.writeFileSync(treeFile, dumpTree(tree));

    // 保存根到单独文件（供脚本读取）
    const rootFile = path.join(CONFIG.cacheDir, 'merkle-root-latest.txt');
    fs.writeFileSync(rootFile, tree.root);

    return tree;
  }

  // ========== 6. 同步到链上（增量 + 幂等 + 重试 + tags 一致）==========
  /**
   * @dev 原实现每轮无条件重写全部地址，且 tags 恒传空数组，存在两个问题：
   *   1. 重复写入 —— 数据零变化时仍发 3 批交易（~3.5M gas），与 Merkle 根的
   *      幂等跳过（Root unchanged, skip）行为不一致；
   *   2. 字段不一致 —— 本地/后端库存有 sources 多源归因，链上 tags 却是空数组，
   *      「上链字段与本地存储一致」不成立。
   * 现委托 chainProfileSync：先读链上现状做 diff，只写状态不一致的地址；
   * tags 由 riskGrading.tagsForEntry 统一推导并编码为 bytes32[]；批次失败指数退避重试。
   */
  async syncToChain(addresses, dryRun = false) {
    if (!this.contract || !this.wallet) {
      console.log('\n⏭️ Skipping chain sync (no wallet/contract configured)');
      return { skipped: true, ok: true };
    }

    console.log('\n⛓️ Syncing to chain (incremental)...');

    return syncProfilesToChain(this.contract, addresses, {
      dryRun,
      batchSize: CONFIG.batchSize,
      wallet: this.wallet,
      retry: {
        attempts: CONFIG.retryAttempts,
        baseDelayMs: CONFIG.retryBaseDelayMs,
        maxDelayMs: CONFIG.retryMaxDelayMs,
      },
      onLog: (msg) => console.log(msg),
    });
  }

  // ========== 6b. 推 Merkle 根上链（D-1） ==========
  // MerkleRiskRegistry.updateMerkleRoot 需 ADMIN_ROLE（deployer 持有）。
  // 幂等：根未变化时跳过写链；失败返回 { error } 由 main() 转成非零退出码。
  async syncMerkleRoot(tree, dryRun = false) {
    if (!this.merkleContract || !this.wallet) {
      console.log('\n⏭️ Skipping merkle root push (no wallet/merkle contract configured)');
      return { skipped: true };
    }

    console.log('\n🌲 Pushing Merkle root on-chain...');

    if (dryRun) {
      console.log(`   [DRY RUN] Would push merkle root ${tree.root}`);
      return { dryRun: true, root: tree.root };
    }

    try {
      const onchainRoot = await this.merkleContract.merkleRoot();
      console.log(`   🔎 On-chain root: ${onchainRoot}`);

      if (onchainRoot.toLowerCase() === tree.root.toLowerCase()) {
        console.log('   ✅ Root unchanged, skip');
        return { unchanged: true, root: tree.root };
      }

      const gasEstimate = await this.merkleContract.updateMerkleRootFromOracle.estimateGas(tree.root);
      console.log(`   ⛽ Gas estimate: ${gasEstimate}`);

      const tx = await this.merkleContract.updateMerkleRootFromOracle(tree.root, {
        gasLimit: gasEstimate * 12n / 10n, // +20% buffer，与批次写链一致
      });
      console.log(`   📝 TX: ${tx.hash}`);

      const receipt = await tx.wait();
      if (receipt.status !== 1) throw new Error(`Merkle root transaction reverted: ${receipt.hash}`);
      const confirmedRoot = await this.merkleContract.merkleRoot();
      if (confirmedRoot.toLowerCase() !== tree.root.toLowerCase()) {
        throw new Error(`Merkle root post-write mismatch: ${confirmedRoot} != ${tree.root}`);
      }
      console.log(`   ✅ Root updated and verified (block ${receipt.blockNumber}, gas: ${receipt.gasUsed})`);

      return {
        root: tree.root,
        previousRoot: onchainRoot,
        confirmedRoot,
        verified: true,
        hash: receipt.hash,
        block: receipt.blockNumber,
        gasUsed: receipt.gasUsed.toString(),
      };
    } catch (e) {
      console.error(`   ❌ Merkle root push failed: ${e.message}`);
      return { error: e.message, root: tree.root };
    }
  }

  // ========== 6c. 制裁下架传播（P1-1） ==========
  // 管道原本只增不删：OFAC delist 后链上与后端库永久残留（误封 + 法律风险）。
  // 策略：链上制裁全集 − 今日名单 = 下架集；逐地址 updateRiskProfile(0, UNKNOWN, [], false)
  // （保留审计轨迹并触发 RiskProfileUpdated 供 subgraph 索引；合约内部自动从 sanctionedAddresses 移除）。
  // 保护：仅在 OFAC 主源成功产出时执行 diff——主源故障走静态后备时，下架集必然是假的。
  async syncDelisted(merged, dryRun = false) {
    if (!this.contract || !this.wallet) {
      return { skipped: true };
    }
    if (!this.primarySourceOk) {
      console.log('\n⚠️ OFAC 主源未成功产出，跳过下架 diff（防数据源故障误判为大面积下架）');
      return { skipped: true, reason: 'primary-source-down' };
    }

    // [Q12 FIX] 分区下架：不再"次源失败就全部停摆"。
    //  - OFAC 健康 → OFAC 贡献可信，其今日删除可下架；
    //  - 任一次源不健康 → 其地址真实状态未知，用【新鲜静态快照】作"保留集"：
    //      只下架"既不在今日健康源、也不在任一次源快照"的地址；
    //      若连快照都没有（该源从未成功产出）或超龄（>48h），无法归因 → 回退为完全跳过。
    //  这依赖 Q12a 的多源归因：merged 里每个地址的 sources 才是可信的分区依据。
    const SECONDARY_SOURCES = [
      { ok: this.hmtSourceOk, snapshot: 'hmt-eth-source.txt', name: 'HMT/OFSI' },
      { ok: this.openSanctionsOk, snapshot: 'open-sanctions-source.txt', name: 'OpenSanctions' },
    ];
    const SNAPSHOT_MAX_AGE_MS = 48 * 60 * 60 * 1000;
    let holdSet = new Set();
    for (const src of SECONDARY_SOURCES) {
      if (src.ok) continue; // 健康源今日产出已在 merged 里，无需保留集
      const snapshotFile = path.join(CONFIG.cacheDir, src.snapshot);
      if (!fs.existsSync(snapshotFile)) {
        console.log(`\n⚠️ ${src.name} 未产出且无快照可归因，跳过下架 diff（防误删）`);
        return { skipped: true, reason: `${src.name}-down-no-snapshot` };
      }
      const ageMs = Date.now() - fs.statSync(snapshotFile).mtimeMs;
      if (ageMs > SNAPSHOT_MAX_AGE_MS) {
        console.log(`\n⚠️ ${src.name} 未产出且快照超龄（${Math.round(ageMs / 3600000)}h > 48h），归因不可信，跳过下架 diff`);
        return { skipped: true, reason: `${src.name}-snapshot-stale` };
      }
      const lines = fs.readFileSync(snapshotFile, 'utf8').split('\n')
        .map(l => l.trim().toLowerCase())
        .filter(l => /^0x[a-f0-9]{40}$/.test(l));
      lines.forEach(a => holdSet.add(a));
      console.log(
        `\n⚠️ ${src.name} 未产出——用新鲜快照（${lines.length} 址）作保留集`
      );
    }
    if (holdSet.size > 0) {
      console.log(`   共 ${holdSet.size} 个地址纳入保留集，只下架既不在今日健康源、也不在快照的地址`);
    }

    console.log('\n🔎 Checking for delisted addresses...');

    let onchain;
    try {
      onchain = await this.contract.getSanctionedAddresses();
    } catch (e) {
      // 读链失败不猜、不删：告警并跳过（下架是破坏性操作，宁缺毋滥）
      console.error(`   ❌ 读取链上制裁名单失败：${e.message} —— 跳过下架步骤`);
      return { skipped: true, reason: 'read-failed' };
    }

    const current = new Set(merged.map(a => a.address.toLowerCase()));
    const delisted = onchain
      .map(a => a.toLowerCase())
      .filter(a => !current.has(a) && !holdSet.has(a));

    if (delisted.length === 0) {
      console.log('   ✅ 无下架地址');
      return { delisted: 0, addresses: [] };
    }

    console.log(`   🗑️ ${delisted.length} 个地址已不在最新名单，执行链上下架：`);

    if (dryRun) {
      for (const a of delisted) console.log(`      [DRY RUN] Would delist ${a}`);
      return { dryRun: true, delisted: delisted.length, addresses: delisted };
    }

    const results = [];
    for (const addr of delisted) {
      try {
        const tx = await this.contract.updateRiskProfile(addr, 0, 0, [], false);
        const receipt = await tx.wait();
        if (receipt.status !== 1) throw new Error(`Delist transaction reverted: ${receipt.hash}`);
        console.log(`      ✅ Delisted ${addr} (tx ${receipt.hash})`);
        results.push({ address: addr, hash: receipt.hash, status: receipt.status });
      } catch (e) {
        console.error(`      ❌ Delist failed ${addr}: ${e.message}`);
        results.push({ address: addr, error: e.message });
      }
    }

    let postWriteRemaining = [];
    let verificationError = null;
    try {
      const remaining = await this.contract.getSanctionedAddresses();
      const remainingSet = new Set(remaining.map(a => a.toLowerCase()));
      postWriteRemaining = delisted.filter(addr => remainingSet.has(addr));
    } catch (e) {
      verificationError = e.message;
    }
    return {
      delisted: delisted.length,
      addresses: delisted,
      results,
      postWriteRemaining,
      verificationError,
      ok: results.every(result => !result.error) && postWriteRemaining.length === 0 && !verificationError,
    };
  }

  // ========== 7. 保存最终数据库 ==========
  saveDatabase(addresses) {
    const dbFile = path.join(CONFIG.cacheDir, 'risk-database.json');
    fs.writeFileSync(dbFile, JSON.stringify(addresses, null, 2));
    console.log(`\n💾 Database saved: ${addresses.length} entries`);
  }

  // ========== 8. 写日志 ==========
  writeLog(summary) {
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const logFile = path.join(CONFIG.logDir, `sync-${timestamp}.json`);
    fs.writeFileSync(logFile, JSON.stringify(summary, null, 2));
    console.log(`📝 Log: ${logFile}`);
  }

  // ========== 主流程 ==========
  async run(dryRun = false) {
    const startTime = Date.now();
    console.log('='.repeat(60));
    console.log('FidesOrigin Daily Risk Sync');
    console.log(new Date().toISOString());
    console.log('='.repeat(60));
    
    // 重置本轮溯源汇总累加器（多次 run() 复用同一实例时不串轮）
    this.lastProvenanceSummary = {};
    
    await this.init(dryRun);
    
    // 1. 收集数据 —— 由 SOURCE_REGISTRY 驱动（全量自动发现）
    //    新增数据源只需在 src/provenance.js 的 SOURCE_REGISTRY 注册一项
    //    （id/method/category/expectMin/sourceTags…），无需改动本主流程。
    const fetched = {};   // sourceId → 校验通过的记录
    for (const src of SOURCE_REGISTRY) {
      const fn = this[src.method];
      if (typeof fn !== 'function') {
        // 注册表声明了不存在的方法：明确报错而非静默跳过（否则"漏采"不可见）
        console.error(`   ❌ SOURCE_REGISTRY 声明的方法不存在: ${src.id}.${src.method}`);
        fetched[src.id] = [];
        continue;
      }
      let raw = [];
      try {
        raw = (await fn.call(this)) || [];
      } catch (e) {
        // 单源抓取异常不阻断其余源（各 fetcher 内部已多有兜底，此处为最外层防线）
        console.error(`   ❌ ${src.id} fetch threw: ${e.message}`);
      }
      // 1b. 逐源可信度校验（来源标识/时间戳/字段完整性/分级一致/标签规范 + 跨轮次比对）
      //     校验不通过的条目在此被剔除并计入 provenance.rejected，不进入后续写链/入库。
      fetched[src.id] = this.validateSource(src.id, raw);
    }

    // [P1-1] 主源健康时昨日快照不参与合并——它就是昨天的合并结果，
    // 并入会让已下架地址自我复活；主源故障时它才作为后备参与。
    const localData = this.primarySourceOk ? [] : this.loadLocalCache();
    // Chainalysis 付费源：无 API key 时为空数组（凭证就位后自动生效）
    const chainalysisData = this.loadChainalysisCache();

    // 风险源（scam/phishing）不写链、不进 merged，单独走后端库
    const scamSnifferData = fetched.scamSniffer || [];

    // 2. 合并（只合并制裁源；scam 数据不进 merged，避免被写链/下架 diff 误处理）
    //    按注册表 category 动态选取，新增制裁源自动纳入。
    const sanctionSources = SOURCE_REGISTRY
      .filter((s) => s.category === 'sanction' && s.mergeIntoChain)
      .map((s) => fetched[s.id] || []);
    const merged = this.mergeData([...sanctionSources, localData, chainalysisData]);
    
    if (merged.length === 0) {
      // [AUDIT-FIX] 0 条数据不再静默成功：主源 SDN_ADVANCED.XML 常态应有百余个
      // 在册地址，归零几乎必然意味着全部数据源故障（端点迁移/网络问题）。
      // 原实现静默 return（exit 0），GitHub Actions 显示 success，故障不可见。
      // 静默跳过链上写入的同时，抛出让 workflow 反映 failure，提示排查数据源。
      console.error('\n💥 No data to sync — all sources empty (SDN_ADVANCED + static caches).');
      console.error('   This almost certainly indicates a data source failure, not an empty list.');
      throw new Error('No sanction addresses collected from any source — aborting (suspected data source outage)');
    }
    
    // 3. 构建 Merkle Tree
    const tree = this.buildMerkleTree(merged);
    
    // 4. 所有链上写操作与 data-publisher 共用同一把 Redis 所有权锁。
    let chainResult;
    let merkleResult;
    let delistResult;
    const { ChainWriteLock } = require('../src/services/chainWriteLock');
    const chainWriteLock = new ChainWriteLock();
    await chainWriteLock.runExclusive(async () => {
      chainResult = await this.syncToChain(merged, dryRun);
      merkleResult = await this.syncMerkleRoot(tree, dryRun);
      delistResult = await this.syncDelisted(merged, dryRun);
    });

    // 最后一次读取覆盖档案写入、Merkle 更新和下架之后的最终状态。
    let finalStateDiffCount = null;
    let finalStateReadErrors = [];
    if (!dryRun && this.contract) {
      const { diffAgainstChain } = require('../src/chainProfileSync');
      const finalState = await diffAgainstChain(this.contract, merged, {
        onLog: message => console.log(`   [Final verification] ${message}`),
      });
      finalStateDiffCount = finalState.changed.length;
      finalStateReadErrors = finalState.readErrors;
    }

    // 4c. 同步到后端 DB，并显式记录成功、跳过或失败，禁止含糊的“整体成功”。
    const backendDbResults = [];
    let backendDbError = null;
    if (!dryRun) {
      const { pushToBackendDb } = require('./push-to-backend-db');
      try {
        backendDbResults.push(await pushToBackendDb(merged, delistResult.addresses || []));
        backendDbResults.push(await pushToBackendDb(scamSnifferData));
      } catch (e) {
        backendDbError = e.message;
        console.error('   ⚠️ Backend DB sync failed (chain 已是事实源，明日重试):', e.message);
      }
    }

    // 5. 保存
    this.saveDatabase(merged);
    
    // 6. 汇总
    //    stats.sources 由注册表驱动 —— 新增源自动出现在汇总里，不会漏统计。
    const perSourceStats = {};
    for (const src of SOURCE_REGISTRY) {
      perSourceStats[src.id] = (fetched[src.id] || []).length;
    }
    const summary = {
      timestamp: new Date().toISOString(),
      dryRun,
      stats: {
        ...perSourceStats,
        local: localData.length,
        chainalysis: chainalysisData.length,
        merged: merged.length,
        unique: merged.length,
      },
      sources: perSourceStats,
      merkle: {
        root: tree.root,
        leaves: tree.count,
      },
      chain: chainResult,
      merkleOnChain: merkleResult,
      delist: delistResult,
      backendDb: {
        status: dryRun ? 'not_run' : backendDbError ? 'failed'
          : backendDbResults.length > 0 && backendDbResults.every(result => result && result.skipped) ? 'skipped' : 'success',
        results: backendDbResults,
        error: backendDbError,
      },
      sourceHealth: {
        ofac: this.primarySourceOk,
        hmt: this.hmtSourceOk,
        openSanctions: this.openSanctionsOk,
        scamSniffer: this.scamSnifferOk,
      },
      // 区分候选数、合约实际更新数、跳过数和写后回读结果，避免把 status=1 误报为业务成功。
      chainDiff: {
        candidateCount: chainResult.candidateCount ?? chainResult.toWrite ?? null,
        actualUpdated: chainResult.actualUpdated ?? null,
        contractSkipped: chainResult.contractSkipped ?? null,
        postWriteDiffCount: chainResult.postWriteDiffCount ?? null,
        postWriteReadErrors: chainResult.postWriteReadErrors ?? null,
        finalStateDiffCount,
        finalStateReadErrors: finalStateReadErrors.length,
        unchanged: chainResult.postWriteUnchanged ?? chainResult.unchanged ?? null,
        readErrors: (chainResult.readErrors || []).length,
        failedBatches: chainResult.failedBatches ?? 0,
      },
      // 可信度校验汇总（逐源 accepted/rejected/warnings，审计"不遗漏"）
      provenance: this.lastProvenanceSummary || null,
      duration: Date.now() - startTime,
    };

    const { sendAlert } = require('../src/alertManager');
    const unhealthySources = Object.entries(summary.sourceHealth)
      .filter(([, healthy]) => !healthy).map(([name]) => name);
    if (chainResult.ok === false) {
      await sendAlert(`Daily chain sync verification failed: ${chainResult.postWriteDiffCount} differences remain`);
    }
    if (finalStateDiffCount > 0 || finalStateReadErrors.length > 0) {
      await sendAlert(`Final on-chain verification failed: ${finalStateDiffCount} differences, ${finalStateReadErrors.length} read errors`);
    }
    if (delistResult && delistResult.ok === false) {
      await sendAlert(`Delist verification failed: ${(delistResult.postWriteRemaining || []).length} addresses remain`);
    }
    if (backendDbError) await sendAlert(`Backend DB sync failed: ${backendDbError}`);
    if (unhealthySources.length > 0) {
      await sendAlert(`Risk data sources unhealthy: ${unhealthySources.join(', ')}; delisting protection remains active`);
    }
    // 同步日志写入前完成独立的只读验收，报告与本次汇总使用同一文件。
    const { verifyDailyRuntime } = require('./verify-daily-runtime');
    summary.runtimeVerification = await verifyDailyRuntime(summary);
    if (!summary.runtimeVerification.pass) {
      await sendAlert('Daily runtime verification failed; inspect runtimeVerification.checks in the sync log');
    }
    this.writeLog(summary);
    
    console.log('\n' + '='.repeat(60));
    console.log('Sync Complete');
    console.log(`⏱️ Duration: ${summary.duration}ms`);
    console.log(`📊 Addresses: ${summary.stats.merged}`);
    console.log(`⛓️ Chain: ${summary.chainDiff.candidateCount ?? 'n/a'} candidates, ${summary.chainDiff.actualUpdated ?? 'n/a'} updated, ${summary.chainDiff.contractSkipped ?? 'n/a'} skipped, ${summary.chainDiff.postWriteDiffCount ?? 'n/a'} remaining`);
    console.log(`🌲 Merkle Root: ${summary.merkle.root}`);
    console.log('='.repeat(60));
    
    return summary;
  }

  sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }
}

// ========== CLI ==========
async function main() {
  const dryRun = process.argv.includes('--dry-run');

  const service = new DailySyncService();

  try {
    const result = await service.run(dryRun);

    // [AUDIT-FIX] 写链失败不再被吞成 exit 0：
    // 原实现 syncToChain 的每个 batch 失败被 try/catch 捕获后仅打印，
    // main() 无条件 process.exit(0)——GitHub Actions 永远显示 success，
    // 失败完全不可见（实证：run #15 三笔 tx 全 revert 仍 success）。
    // 现在只要有 batch error，就以非零码退出，让 workflow conclusion=failure。
    const failedBatches = (result?.chain?.results || []).filter((r) => r.error);
    const merkleError = result?.merkleOnChain?.error;
    const delistFailures = (result?.delist?.results || []).filter((r) => r.error);
    // [增量写入] 新结构下 chainResult.ok===false 表示有批次重试耗尽；
    // readErrors 表示读链失败（保守降级为重写，但需告警以便排查 RPC）。
    const chainNotOk = result?.chain?.ok === false;
    const delistNotOk = result?.delist?.ok === false || Boolean(result?.delist?.verificationError);
    const finalStateNotOk = (result?.chainDiff?.finalStateDiffCount ?? 0) > 0
      || (result?.chainDiff?.finalStateReadErrors ?? 0) > 0;
    const readErrors = (result?.chain?.readErrors || []).length;
    if (!dryRun && (failedBatches.length > 0 || chainNotOk || merkleError || delistFailures.length > 0 || delistNotOk || finalStateNotOk)) {
      if (failedBatches.length > 0) {
        console.error(`\n❌ ${failedBatches.length} batches failed after retries:`);
        for (const f of failedBatches) {
          console.error(`   Batch ${f.batch} (${f.count ?? '?'} addrs, ${f.attempts ?? '?'} attempts): ${f.error}`);
        }
      }
      if (chainNotOk && failedBatches.length === 0) {
        console.error('\n❌ Chain sync reported failure (see batch logs above)');
      }
      if (merkleError) {
        console.error(`\n❌ Merkle root push failed: ${merkleError}`);
      }
      if (delistFailures.length > 0) {
        console.error(`\n❌ ${delistFailures.length} delist ops failed:`);
        for (const f of delistFailures) {
          console.error(`   ${f.address}: ${f.error}`);
        }
      }
      if (delistNotOk) console.error('\n❌ Delist post-write verification failed');
      if (finalStateNotOk) console.error('\n❌ Final on-chain verification did not match the target');
      process.exit(1);
    }

    if (result?.runtimeVerification?.pass === false) {
      console.error('\n❌ Daily runtime verification failed (chain/public/local checks); see runtimeVerification in the sync log');
      process.exit(1);
    }

    // 非致命告警：读链失败与校验拒绝仍需醒目输出，但不阻断（已保守处理）
    if (readErrors > 0) {
      console.warn(`\n⚠️ ${readErrors} on-chain profile reads failed — those addresses were conservatively rewritten`);
    }
    const prov = result?.provenance || {};
    const totalRejected = Object.values(prov).reduce((n, s) => n + (s.rejected || 0), 0);
    if (totalRejected > 0) {
      console.warn(`\n⚠️ ${totalRejected} record(s) rejected by provenance validation (see cache/provenance/*.json)`);
    }
    for (const [src, s] of Object.entries(prov)) {
      if (!s.consistencyOk) {
        console.warn(`⚠️ ${src} consistency check flagged: ${s.input} fetched / ${s.accepted} accepted / prev ${s.previousCount}`);
      }
    }

    process.exit(0);
  } catch (e) {
    console.error('\n💥 Fatal error:', e);
    process.exit(1);
  }
}

if (require.main === module) {
  main();
}

module.exports = { DailySyncService };
