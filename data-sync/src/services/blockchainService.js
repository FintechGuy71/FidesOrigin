/**
 * 区块链同步服务
 * 将本地数据库中的风险地址同步到智能合约
 *
 * P0 Fixes:
 * - 链上批次失败增加重试队列
 * - 链上交易增加Gas硬上限
 * - 私钥改为从环境变量读取，禁止明文存储
 *
 * Security Audit Fixes:
 * - [H] 修复 BigInt 与 Number 类型混用导致交易发送 100% 失败
 * - [H] 校验交易回执状态，防止链上 Revert 被误认为成功
 * - [H] 优雅停机机制，等待当前批次处理完成
 * - [M] 修复脏数据导致状态不一致（非法地址被错误标记为已同步）
 * - [M] 修复重试队列耗尽导致数据静默丢失（增加死信队列）
 * - [M] 修复数据库连接生命周期管理（移除 finally 中的 disconnect）
 * - [L] 生产环境缺少 HSM 时快速失败（抛出异常而非静默 return）
 * - [I] 移除硬编码默认 RPC URL，强制要求环境变量配置
 * - [I] 将所有 console.* 替换为 logger.*
 */

const { ethers } = require('ethers');
const { createSigner, createLocalSigner } = require('../../../packages/shared/dist/index.js');
const { DatabaseService } = require('./databaseService');
require('dotenv').config();

const { createLogger } = require('../utils/logger');
const logger = createLogger('blockchainService');

// [FIX 2026-12-08 P1] 复用仓库内既有的链上档案工具（bytes32 标签编解码 + 限流并发读取），
// 与 src/chainProfileSync.js 是同一套实现，避免两份标签语义漂移。
const { tagToBytes32, mapWithConcurrency } = require('../chainProfileSync');
// [FIX 2026-12-08 P1] 分级与标签词表的单一事实源（src/riskGrading.js）：
// tier 边界（30/50/80/95）与受控标签词表都从这里取，不再在同步服务里硬编码常量。
const { grade, checkBytes32Safe, tagsForEntry, MAX_TAGS_PER_ADDRESS } = require('../riskGrading');

const RETRY_CONFIG = {
  maxRetries: 3,
  baseDelayMs: 5000,
  maxDelayMs: 60000,
  multiplier: 2,
};

// Gas硬上限配置
const GAS_CONFIG = {
  maxGasLimit: 5000000,        // 单笔交易最大Gas限制 5M
  maxFeePerGas: ethers.parseUnits('100', 'gwei'),  // 最大基础费用 100 gwei
  maxPriorityFeePerGas: ethers.parseUnits('10', 'gwei'), // 最大优先费用 10 gwei
};

/**
 * [FIX 2026-12-09 P3-12] Gas 硬上限超限。
 * 旧实现用错误文案里的中文字面量做控制流判断（error.message.includes 加一段中文文案）：
 * 错误消息一旦被修改、国际化或被上层包装，批次拆分降级逻辑即失效 → 整批进入重试队列。
 * 现在用带 code 的专用错误类判断（error.code === 'GAS_LIMIT_EXCEEDED'）。
 */
class GasLimitExceededError extends Error {
  constructor(estimatedGas, maxGasLimit) {
    super(`Gas估算超出硬上限: ${estimatedGas} > ${maxGasLimit}. 请减少批次大小或优化合约。`);
    this.name = 'GasLimitExceededError';
    this.code = 'GAS_LIMIT_EXCEEDED';
    this.estimatedGas = estimatedGas;
    this.maxGasLimit = maxGasLimit;
  }
}

// 合约 ABI（仅包含需要的方法）
const CONTRACT_ABI = [
  {
    "inputs": [
      { "name": "accounts", "type": "address[]" },
      // [Audit-Fix #3] Fixed: riskScores should be uint8[] not uint256[].
      // Risk scores are 0-100, which fits in uint8. The smart contract expects uint8[].
      { "name": "riskScores", "type": "uint8[]" },
      { "name": "tiers", "type": "uint8[]" },
      { "name": "isSanctioned", "type": "bool[]" },
      { "name": "tags", "type": "bytes32[][]" }
    ],
    "name": "batchUpdateRiskProfiles",
    "outputs": [],
    "stateMutability": "nonpayable",
    "type": "function"
  },
  // [FIX 2026-12-08 P1] 读取链上档案现状 —— 单调递增写入（只升不降）的前提。
  // getRiskProfile 返回 (riskScore, tier, tags[], lastUpdated, sanctioned)。
  {
    "inputs": [{ "name": "addr", "type": "address" }],
    "name": "getRiskProfile",
    "outputs": [
      { "name": "riskScore", "type": "uint8" },
      { "name": "tier", "type": "uint8" },
      { "name": "tags", "type": "bytes32[]" },
      { "name": "lastUpdated", "type": "uint256" },
      { "name": "sanctioned", "type": "bool" }
    ],
    "stateMutability": "view",
    "type": "function"
  },
  // [FIX 2026-12-08 P1] 事件：合约批量写入时会【逐条跳过】不满足条件的地址
  // （MIN_UPDATE_INTERVAL=1h 频率限制、非法分数/等级、标签过多），而整笔交易依然
  // status=1。必须按事件判定哪些地址真正落链，否则被跳过的地址会被永久误标为
  // 「已同步」（没有任何机制会重新选中它 → 永久漏写）。
  {
    "anonymous": false,
    "inputs": [
      { "indexed": true,  "name": "index",  "type": "uint256" },
      { "indexed": false, "name": "addr",   "type": "address" },
      { "indexed": false, "name": "reason", "type": "string" }
    ],
    "name": "BatchUpdateSkipped",
    "type": "event"
  },
  {
    "anonymous": false,
    "inputs": [
      { "indexed": false, "name": "count",   "type": "uint256" },
      { "indexed": false, "name": "gasUsed", "type": "uint256" }
    ],
    "name": "BatchUpdateCompleted",
    "type": "event"
  },
  {
    "anonymous": false,
    "inputs": [
      { "indexed": true,  "name": "addr",         "type": "address" },
      { "indexed": false, "name": "riskScore",    "type": "uint256" },
      { "indexed": false, "name": "tier",         "type": "uint8" },
      { "indexed": false, "name": "isSanctioned", "type": "bool" }
    ],
    "name": "RiskProfileUpdated",
    "type": "event"
  }
];

// ==================== 单调递增（escalate-only）写入辅助 ====================

/** 读取链上档案现状的并发上限（避免打爆公共 RPC 限流） */
const ON_CHAIN_READ_CONCURRENCY = 10;

/** 单笔交易写入的地址数上限（合约 BATCH_MAX_SIZE=100，这里沿用既有的 50） */
const CHAIN_BATCH_SIZE = 50;

/** 风险分数夹取到合约允许的 0-100 */
function clampRiskScore(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(100, Math.round(n));
}

/**
 * 把「数组 / JSON 数组字符串 / 单值」统一解析成字符串数组。
 * Prisma 的 RiskAddress.tags 是 JSON 数组字符串；旧形状（src/scheduler.js）是单值 tag。
 */
function parseStringList(value) {
  const out = [];
  const visit = (v) => {
    if (v === null || v === undefined) return;
    if (Array.isArray(v)) { for (const x of v) visit(x); return; }
    if (typeof v === 'object') return;
    const s = String(v).trim();
    if (!s) return;
    if (s.startsWith('[')) {
      try {
        const parsed = JSON.parse(s);
        if (Array.isArray(parsed)) { for (const x of parsed) visit(x); return; }
      } catch { /* 不是 JSON 数组 → 按普通字符串处理 */ }
    }
    out.push(s);
  };
  visit(value);
  return out;
}

/**
 * 规范化链上档案读取结果（兼容 ethers v6 Result 数组与普通对象两种形态）。
 */
function normalizeChainProfile(raw) {
  const isArray = Array.isArray(raw);
  const pick = (i, key) => (isArray ? raw[i] : (raw ? raw[key] : undefined));
  const riskScore = Number(pick(0, 'riskScore'));
  const tier = Number(pick(1, 'tier'));
  const lastUpdated = Number(pick(3, 'lastUpdated'));
  const sanctioned = Boolean(pick(4, 'sanctioned'));
  const rawTags = pick(2, 'tags');
  const tags = [];
  for (const t of (Array.isArray(rawTags) ? rawTags : [])) {
    if (typeof t === 'string' && /^0x[0-9a-fA-F]{64}$/.test(t)) tags.push(t);
  }
  return {
    riskScore: Number.isFinite(riskScore) ? riskScore : 0,
    tier: Number.isFinite(tier) ? tier : 0,
    tags,
    lastUpdated: Number.isFinite(lastUpdated) ? lastUpdated : 0,
    sanctioned,
    // 链上不存在档案时 lastUpdated = 0
    exists: Number.isFinite(lastUpdated) ? lastUpdated > 0 : false,
  };
}

/**
 * 取出 DB 行携带的标签：
 *   1) 行内显式标签（Prisma 列 tags 为 JSON 数组字符串；旧形状为单值 tag）
 *   2) 用受控词表从来源推导（src/riskGrading.js 的单一事实源）
 */
function resolveDbTags(row) {
  const tags = [];
  const seen = new Set();
  const add = (t) => {
    const s = String(t === null || t === undefined ? '' : t).trim();
    if (!s) return;
    const k = s.toLowerCase();
    if (seen.has(k)) return;
    seen.add(k);
    tags.push(s);
  };

  for (const t of parseStringList(row.tags)) add(t);
  for (const t of parseStringList(row.tag)) add(t);

  // 来源推导：仅在有来源时进行。tagsForEntry 在无来源时会无条件补 'sanctioned'
  // 标记（把风险情报误标成制裁），故此处不用。
  const sources = parseStringList(row.sources).concat(parseStringList(row.source));
  if (sources.length > 0) {
    for (const t of tagsForEntry({ sources })) add(t);
  }
  return tags;
}

/**
 * 合并链上标签与 DB 标签（bytes32）。
 * 【链上标签优先且必须完整保留】：合约 _updateRiskProfileInternal 会先
 * `delete profile.tags` 再逐个 push 传入的标签 —— 少传一个就是永久删除该标签。
 */
function mergeTags(chainTagsB32, dbTags) {
  const merged = [];
  const seen = new Set();
  const push = (b32) => {
    const key = String(b32).toLowerCase();
    if (!key || seen.has(key)) return;
    if (merged.length >= MAX_TAGS_PER_ADDRESS) return;
    seen.add(key);
    merged.push(b32);
  };
  for (const b32 of chainTagsB32) {
    if (typeof b32 === 'string' && /^0x[0-9a-fA-F]{64}$/.test(b32)) push(b32);
  }
  for (const t of dbTags) {
    if (!checkBytes32Safe(t).ok) continue;
    let b32 = null;
    try { b32 = tagToBytes32(t); } catch { continue; }
    push(b32);
  }
  return merged;
}

/**
 * DB 行表达的「应制裁」意图。
 * 链上已有的制裁状态不在这里处理 —— 合并时只取并集（见 _buildBatchPayload）。
 */
function resolveSanctioned(row) {
  if (typeof row.sanctioned === 'boolean') return row.sanctioned;
  if (typeof row.isSanctioned === 'boolean') return row.isSanctioned;
  return String(row.category || '').toUpperCase() === 'BLACKLIST';
}

class BlockchainSyncService {
  constructor() {
    this.db = new DatabaseService();

    // [I] Fix: 强制要求配置 RPC_URL，移除硬编码后备 URL
    const rpcUrl = process.env.RPC_URL;
    if (!rpcUrl) {
      throw new Error('RPC_URL 环境变量未配置');
    }
    this.rpcUrl = rpcUrl;
    this.provider = new ethers.JsonRpcProvider(rpcUrl);

    // 私钥改为从环境变量读取，禁止明文存储
    this.wallet = null;
    this._initWallet();

    // [I] Fix: 验证合约地址格式合法性
    // [FIX 2026-12-09 P1] 部署环境提供的是 RISK_REGISTRY_ADDRESS（workflow / daily-sync.js:73 都用这个），
    // 只认 RISK_REGISTRY_CONTRACT 会让构造函数在真正做任何事之前就抛错。两者都接受，优先级与管道一致。
    const contractAddress = process.env.RISK_REGISTRY_ADDRESS || process.env.RISK_REGISTRY_CONTRACT;
    if (!contractAddress) {
      throw new Error('RISK_REGISTRY_ADDRESS（或 RISK_REGISTRY_CONTRACT）环境变量未配置');
    }
    if (!ethers.isAddress(contractAddress)) {
      throw new Error('环境变量 RISK_REGISTRY_ADDRESS / RISK_REGISTRY_CONTRACT 不是合法的以太坊地址');
    }
    this.contractAddress = contractAddress;

    // 重试队列
    this.retryQueue = [];
    this.isProcessingRetryQueue = false;
    this.isSyncing = false;

    // [High] 优雅停机标志位
    this.isShuttingDown = false;

    // [M] Fix: 注册进程退出时的清理钩子，确保数据库连接正确关闭
    this._registerCleanupHooks();
  }

  /**
   * [High] Fix: 注册进程退出时的数据库清理钩子（支持优雅停机）
   */
  _registerCleanupHooks() {
    const cleanup = async () => {
      // [High] 设置停机标志，通知正在进行的同步操作停止
      this.isShuttingDown = true;
      // [FIX 2026-12-09 P2-21] 旧实现固定以退出码 0 结束：被 Ctrl-C 或被编排系统终止时，
      // 即使当时正处在「批次失败、地址未上链」的状态，进程也以 0 退出，
      // CI / 守护进程据此判断「本次任务成功」。现在按退出前状态决定退出码。
      let exitCode = 0;
      logger.info('正在等待当前批次处理完成以优雅停机...');

      // 等待当前处理中的批次完成（最多等待 10 秒）
      let attempts = 0;
      while ((this.isProcessingRetryQueue || this.isSyncing) && attempts < 20) {
        await new Promise(resolve => setTimeout(resolve, 500));
        attempts++;
      }

      if (this.isProcessingRetryQueue || this.isSyncing) {
        logger.warn('优雅停机超时（10秒），强制关闭。可能存在未完成的交易。');
        // [FIX 2026-12-09 P2-21] 强制关闭 = 本次运行被截断，必须非零退出。
        exitCode = 1;
      }

      // [P0] Fix: 优雅停机时保存重试队列到数据库，防止数据丢失
      // [FIX 2026-12-08 P1] markAsFailedPermanently 此前【不存在】→ 这里抛 TypeError 并被
      // catch 吞掉，整条重试队列在停机时静默丢失。现真正写库，并逐批次容错
      // （单个批次失败不影响其余批次落库）。
      if (this.retryQueue.length > 0) {
        // [FIX 2026-12-09 P2-21] 队列非空 = 本次运行没有把全部批次写上链，编排系统必须看到非零退出码。
        exitCode = 1;
        logger.warn(`[Cleanup] 停机时重试队列中还有 ${this.retryQueue.length} 个批次，正在保存...`);
        let saved = 0;
        let saveFailed = 0;
        for (const item of this.retryQueue) {
          try {
            const result = await this.db.markAsFailedPermanently(
              item.batch,
              new Error('Service shutdown - saved for retry'),
              { status: 'pending', source: 'blockchain_sync_shutdown' }
            );
            saved += (result && result.recorded) || 0;
            saveFailed += (result && result.errors && result.errors.length) || 0;
          } catch (saveErr) {
            saveFailed++;
            logger.error('[Cleanup] 保存重试队列失败:', saveErr);
          }
        }
        logger.info(`[Cleanup] 重试队列已保存到数据库（成功 ${saved} 条，失败 ${saveFailed} 条）`);
        if (saveFailed > 0) {
          logger.error(`[Cleanup] 有 ${saveFailed} 条重试批次未能落库 —— 这些地址存在永久丢失风险`);
        }
      }

      try {
        if (this.db) {
          await this.db.disconnect();
          logger.info('数据库连接已安全关闭。');
        }
      } catch (err) {
        logger.error('数据库清理失败:', err);
      }

      if (exitCode !== 0) {
        logger.error(`[Cleanup] 以退出码 ${exitCode} 结束：本次运行未完整完成（存在未上链批次或死信落库失败）`);
      }
      process.exit(exitCode);
    };

    process.once('SIGINT', cleanup);
    process.once('SIGTERM', cleanup);

    process.once('beforeExit', async () => {
      this.isShuttingDown = true;
      try {
        if (this.db) {
          await this.db.disconnect();
        }
      } catch (err) {
        logger.error('数据库清理失败:', err);
      }
    });
  }

  /**
   * 初始化钱包（从环境变量或KMS）
   * 生产环境强制使用KMS/HSM
   */
  _initWallet() {
    // [FIX 2026-12-08 P1] 与 packages/shared 的明文私钥守卫保持【同一套】判定：
    //   NODE_ENV 只有 development / test 视为「非生产」；未设置 / prod / Production
    //   一律按生产处理（fail-closed）。
    // 旧实现用 `NODE_ENV === 'production'` 单字符串比较 —— 'prod'、'Production'、
    // 甚至【未设置】都会落进「开发环境」分支，随后被 shared 守卫拒绝；而 catch 分支
    // 又把守卫拒绝误报成「私钥格式无效」，运维完全看不出该补哪个环境变量。
    const nodeEnv = (process.env.NODE_ENV || '').trim().toLowerCase();
    const isDevLike = nodeEnv === 'development' || nodeEnv === 'test';
    const isProduction = !isDevLike;

    // [L] Fix: 生产环境强制使用KMS/HSM，违规时抛出异常而非静默 return
    if (isProduction) {
      // [FIX 2026-12-09 P3-10] 旧实现只读 AWS_KMS_KEY_ID，却在错误信息里要求运维设置 KMS_PROVIDER：
      //   - 只设 KMS_PROVIDER=aws（不设 AWS_KMS_KEY_ID）→ 仍然失败，提示把排查方向指偏；
      //   - 用非 AWS 的 provider（KMS_PROVIDER=gcp/azure/vault）→ 会被迫配置一个用不到的 AWS_KMS_KEY_ID。
      // 现在与 packages/shared 的 createSigner 保持同一套判定：先读 KMS_PROVIDER（空串按未设置 → 默认 aws），
      // 再按 provider 要求对应的密钥环境变量，错误信息只点名真正需要的那一个。
      const kmsProvider = (process.env.KMS_PROVIDER || '').trim().toLowerCase() || 'aws';
      const requiredEnvByProvider = {
        aws: 'AWS_KMS_KEY_ID',
        azure: 'AZURE_KEY_VAULT_NAME',
        vault: 'VAULT_ADDR',
        gcp: 'GCP_KMS_KEY_PATH',
      };
      const requiredEnv = requiredEnvByProvider[kmsProvider] || 'AWS_KMS_KEY_ID';
      const hasKms = Boolean(process.env[requiredEnv]);

      if (!hasKms || process.env.SYNC_PRIVATE_KEY || process.env.PRIVATE_KEY) {
        const errMsg = '❌ [Security] 生产环境密钥配置违规！必须使用 HSM/KMS 且禁止明文私钥。' +
                       `请设置 KMS_PROVIDER=${kmsProvider} 和 ${requiredEnv}` +
                       (process.env.SYNC_PRIVATE_KEY || process.env.PRIVATE_KEY
                         ? '，并移除 SYNC_PRIVATE_KEY / PRIVATE_KEY'
                         : '') +
                       `（当前 NODE_ENV="${process.env.NODE_ENV || ''}"）`;
        logger.error(errMsg);
        throw new Error(errMsg);
      }

      logger.info(`🔐 KMS configuration detected (provider=${kmsProvider}), wallet will be initialized lazily on first sync`);
      return;
    }

    // 开发/测试环境：允许使用环境变量私钥（通过 createLocalSigner）
    const privateKey = process.env.SYNC_PRIVATE_KEY || process.env.PRIVATE_KEY;
    if (privateKey) {
      try {
        // [FIX 2026-12-08 P1] shared 的明文私钥守卫是【双重显式 opt-in】：
        //   1) 显式 opt-in：ALLOW_LOCAL_SIGNER=true，或调用方传 allowLocalSigner: true
        //   2) NODE_ENV ∈ {development, test}（上面已判定；shared 侧仍独立再判一次）
        // 这里显式传 allowLocalSigner: true（满足第 1 层）。
        // 第 2 层（NODE_ENV）仍由 shared 守卫自己判定 —— 【守卫未被降级，仍是 fail-closed】。
        this.wallet = createLocalSigner(privateKey, this.provider, { allowLocalSigner: true });
        // [FIX 2026-12-09 P2-19] 与 KMS 路径统一缓存地址来源。
        this._walletAddress = (this.wallet && typeof this.wallet.address === 'string') ? this.wallet.address : null;
        logger.warn('⚠️ [Security] 开发环境使用环境变量私钥（仅限本地测试）');
      } catch (err) {
        throw new Error(this._describeSignerError(err, nodeEnv));
      }
    }
  }

  /**
   * [FIX 2026-12-08 P1] 区分两类失败并给出可操作提示：
   *   1) packages/shared 的守卫【拒绝】明文私钥（缺 NODE_ENV / ALLOW_LOCAL_SIGNER）
   *      —— 旧实现一律报「私钥格式无效」，把配置问题误导成数据问题；
   *   2) 私钥本身格式非法（ethers 解析失败）—— 这才是真正的「格式无效」。
   *
   * @param {Error} err    createLocalSigner 抛出的原始错误
   * @param {string} nodeEnv 归一化后的 NODE_ENV（development/test/其他）
   * @returns {string} 可直接抛出的错误信息
   */
  _describeSignerError(err, nodeEnv) {
    const raw = err && err.message ? err.message : String(err);

    // 1a) 缺显式 opt-in
    if (/requires explicit opt-in/.test(raw)) {
      return '❌ [Security] 明文私钥签名被 packages/shared 守卫拒绝：缺少显式 opt-in。' +
             '请设置 ALLOW_LOCAL_SIGNER=true（或由调用方传 allowLocalSigner: true）。' +
             ` 守卫原文：${raw}`;
    }

    // 1b) NODE_ENV 不在 {development, test}（未设置一律按生产处理）
    if (/forbidden in production|plaintext private keys require NODE_ENV/.test(raw)) {
      return '❌ [Security] 明文私钥签名被 packages/shared 守卫拒绝：当前 NODE_ENV=' +
             `"${process.env.NODE_ENV || ''}"，只有 development / test 才允许明文私钥。` +
             '本地开发请设置 NODE_ENV=development（可再设 ALLOW_LOCAL_SIGNER=true）；' +
             '生产请改用 KMS_PROVIDER=aws + AWS_KMS_KEY_ID，并移除 SYNC_PRIVATE_KEY / PRIVATE_KEY。' +
             ` 守卫原文：${raw}`;
    }

    // 2) 真正的私钥格式问题
    return `私钥格式无效: ${raw}`;
  }

  /**
   * [FIX] Lazy KMS wallet initialization via unified createSigner() factory
   */
  async _ensureWallet() {
    if (this.wallet) return;

    try {
      this.wallet = await createSigner({
        providerInstance: this.provider,
        // [FIX 2026-12-08 P1] createSigner 的默认 provider 已由 'local' 改为 'aws'
        // （明文私钥不再是默认签名方式）。这里的显式 opt-in 只作用于【本地私钥分支】，
        // shared 守卫的 NODE_ENV 层仍独立生效（NODE_ENV 未设置一律按生产拒绝）——
        // 守卫保持 fail-closed，未被降级。
        allowLocalSigner: true,
      });
      // [FIX 2026-12-09 P2-19] 缓存签名者地址：KMS 签名器只暴露 async getAddress()，
      // 没有 `.address` 属性，getStatus() 必须能同步拿到它。
      this._walletAddress = await this.wallet.getAddress();
      logger.info('Wallet initialized via createSigner', { address: this._walletAddress });
    } catch (err) {
      logger.error('Wallet initialization failed', { error: err.message });
      throw new Error(`Wallet initialization failed: ${err.message}`);
    }
  }

  /**
   * [FIX] Minimal AWS KMS wallet adapter using ethers AbstractSigner pattern
   */
  async _initAWSKMSWallet() {
    // [FIX 2026-12-09 P2-16] 本方法与下面三个 _init*KMSWallet 都是死代码：
    //   - `this._kmsConfig` 全文件从未被赋值（只有 4 处读取）→ 一调用就在解构时抛 TypeError；
    //   - 全仓检索确认零调用方；真正生效的是 _ensureWallet() → packages/shared 的 createSigner。
    // 本机安全策略禁止删除命令，因此改为显式 fail-loud：一旦有人按注释把它们接回 _initWallet，
    // 立刻得到可执行的错误信息，而不是一个莫名的 TypeError。
    // [FIX 2026-12-09 P3-11] 顺带移除「打印 KMS Key ID 前 20 字符」的日志行
    // （Key ID 虽非密钥材料，但截断后仍足以定位密钥与账户结构）。
    throw new Error(
      'DEPRECATED: _initAWSKMSWallet() 已废弃且从未接线。' +
      '请使用 _ensureWallet()（packages/shared 的 createSigner，按 KMS_PROVIDER 分派）。'
    );
  }

  /**
   * @deprecated [FIX 2026-12-09 P2-16] 保留原文备查，【不得调用】：
   *   `this._kmsConfig` 在本文件中从未被赋值（只有读取），因此解构必然抛
   *   TypeError: Cannot destructure property of 'this._kmsConfig' as it is undefined。
   *   真正生效的签名路径是 _ensureWallet() → packages/shared 的 createSigner。
   */
  async _legacyInitAWSKMSWallet() {
    const { awsKmsKeyId, awsRegion } = this._kmsConfig;

    try {
      const { KMSClient, GetPublicKeyCommand, SignCommand } = require('@aws-sdk/client-kms');
      const kmsClient = new KMSClient({ region: awsRegion });

      // Fetch public key to derive Ethereum address
      const pubKeyResponse = await kmsClient.send(new GetPublicKeyCommand({ KeyId: awsKmsKeyId }));
      const publicKey = Buffer.from(pubKeyResponse.PublicKey);
      const address = this._deriveAddressFromPublicKey(publicKey);

      // Create a minimal signer wrapper
      const network = await this.provider.getNetwork();
      const chainId = Number(network.chainId);
      this.wallet = new AWSKMSWalletAdapter(kmsClient, awsKmsKeyId, address, this.provider, awsRegion, chainId);
      logger.info('AWS KMS wallet initialized', { address: address.substring(0, 10) + '...' });
    } catch (err) {
      if (err.code === 'MODULE_NOT_FOUND') {
        throw new Error(
          '@aws-sdk/client-kms is not installed. Install it with: npm install @aws-sdk/client-kms'
        );
      }
      throw err;
    }
  }

  /**
   * [STUB] Azure Key Vault wallet initialization
   * Requires: npm install @azure/keyvault-keys @azure/identity
   */
  async _initAzureKMSWallet() {
    // [FIX 2026-12-09 P2-16] 见 _initAWSKMSWallet 的说明：死代码 + _kmsConfig 从未赋值。
    throw new Error(
      'DEPRECATED: _initAzureKMSWallet() 已废弃且从未接线。' +
      '请使用 _ensureWallet()（packages/shared 的 createSigner，按 KMS_PROVIDER 分派）。'
    );
  }

  /**
   * @deprecated [FIX 2026-12-09 P2-16] 保留原文备查，【不得调用】：
   *   `this._kmsConfig` 在本文件中从未被赋值（只有读取），因此解构必然抛
   *   TypeError: Cannot destructure property of 'this._kmsConfig' as it is undefined。
   *   真正生效的签名路径是 _ensureWallet() → packages/shared 的 createSigner。
   */
  async _legacyInitAzureKMSWallet() {
    const { azureKeyVaultName, azureKeyName } = this._kmsConfig;

    try {
      const { CryptographyClient } = require('@azure/keyvault-keys');
      const { DefaultAzureCredential } = require('@azure/identity');
      const credential = new DefaultAzureCredential();
      const cryptoClient = new CryptographyClient(
        `https://${azureKeyVaultName}.vault.azure.net/keys/${azureKeyName}`,
        credential
      );

      // Fetch public key to derive Ethereum address
      const pubKeyResponse = await cryptoClient.getKey();
      const publicKey = Buffer.from(pubKeyResponse.key.x + pubKeyResponse.key.y, 'hex');
      const address = this._deriveAddressFromPublicKey(publicKey);

      this.wallet = new AzureKeyVaultWalletAdapter(
        azureKeyVaultName, azureKeyName, '', address, this.provider
      );
      logger.info('Azure Key Vault wallet initialized', { address: address.substring(0, 10) + '...' });
    } catch (err) {
      if (err.code === 'MODULE_NOT_FOUND') {
        throw new Error(
          '@azure/keyvault-keys or @azure/identity is not installed. ' +
          'Install with: npm install @azure/keyvault-keys @azure/identity'
        );
      }
      throw err;
    }
  }

  /**
   * [STUB] HashiCorp Vault wallet initialization
   * Requires: npm install node-vault
   */
  async _initVaultKMSWallet() {
    // [FIX 2026-12-09 P2-16] 见 _initAWSKMSWallet 的说明：死代码 + _kmsConfig 从未赋值。
    throw new Error(
      'DEPRECATED: _initVaultKMSWallet() 已废弃且从未接线。' +
      '请使用 _ensureWallet()（packages/shared 的 createSigner，按 KMS_PROVIDER 分派）。'
    );
  }

  /**
   * @deprecated [FIX 2026-12-09 P2-16] 保留原文备查，【不得调用】：
   *   `this._kmsConfig` 在本文件中从未被赋值（只有读取），因此解构必然抛
   *   TypeError: Cannot destructure property of 'this._kmsConfig' as it is undefined。
   *   真正生效的签名路径是 _ensureWallet() → packages/shared 的 createSigner。
   */
  async _legacyInitVaultKMSWallet() {
    const { vaultAddr, vaultKeyPath } = this._kmsConfig;

    try {
      const vault = require('node-vault')({ apiVersion: 'v1', endpoint: vaultAddr });
      // Public key retrieval via Vault transit would go here
      // For now, address must be provided via VAULT_EXPECTED_ADDRESS env var
      const address = process.env.VAULT_EXPECTED_ADDRESS;
      if (!address || !ethers.isAddress(address)) {
        throw new Error(
          'VAULT_EXPECTED_ADDRESS env var must be set to the Ethereum address ' +
          'derived from the Vault key (since Vault transit does not expose public key directly).'
        );
      }
      this.wallet = new VaultKMSWalletAdapter(vaultAddr, vault.token, vaultKeyPath, address, this.provider);
      logger.info('Vault KMS wallet initialized', { address: address.substring(0, 10) + '...' });
    } catch (err) {
      if (err.code === 'MODULE_NOT_FOUND') {
        throw new Error(
          'node-vault is not installed. Install with: npm install node-vault'
        );
      }
      throw err;
    }
  }

  /**
   * [STUB] GCP KMS wallet initialization
   * Requires: npm install @google-cloud/kms
   */
  async _initGCPKMSWallet() {
    // [FIX 2026-12-09 P2-16] 见 _initAWSKMSWallet 的说明：死代码 + _kmsConfig 从未赋值。
    throw new Error(
      'DEPRECATED: _initGCPKMSWallet() 已废弃且从未接线。' +
      '请使用 _ensureWallet()（packages/shared 的 createSigner，按 KMS_PROVIDER 分派）。'
    );
  }

  /**
   * @deprecated [FIX 2026-12-09 P2-16] 保留原文备查，【不得调用】：
   *   `this._kmsConfig` 在本文件中从未被赋值（只有读取），因此解构必然抛
   *   TypeError: Cannot destructure property of 'this._kmsConfig' as it is undefined。
   *   真正生效的签名路径是 _ensureWallet() → packages/shared 的 createSigner。
   */
  async _legacyInitGCPKMSWallet() {
    const { gcpKmsKeyPath } = this._kmsConfig;

    try {
      const { KeyManagementServiceClient } = require('@google-cloud/kms');
      const kmsClient = new KeyManagementServiceClient();
      const [publicKey] = await kmsClient.getPublicKey({ name: gcpKmsKeyPath });
      const address = this._deriveAddressFromPublicKey(Buffer.from(publicKey.pem));
      this.wallet = new GCPKMSWalletAdapter(gcpKmsKeyPath, address, this.provider);
      logger.info('GCP KMS wallet initialized', { address: address.substring(0, 10) + '...' });
    } catch (err) {
      if (err.code === 'MODULE_NOT_FOUND') {
        throw new Error(
          '@google-cloud/kms is not installed. Install with: npm install @google-cloud/kms'
        );
      }
      throw err;
    }
  }

  /**
   * Derive Ethereum address from KMS SPKI public key (same as kms-key-manager.ts)
   */
  _deriveAddressFromPublicKey(publicKey) {
    const buf = Buffer.from(publicKey);
    let offset = 0;

    // Parse outer SEQUENCE
    if (buf[offset++] !== 0x30) {
      throw new Error('Invalid SPKI: expected SEQUENCE');
    }
    offset += this._asn1LengthSize(buf, offset);

    // Parse AlgorithmIdentifier SEQUENCE
    if (buf[offset++] !== 0x30) {
      throw new Error('Invalid SPKI: expected AlgorithmIdentifier SEQUENCE');
    }
    const algoLen = this._readAsn1Length(buf, offset);
    offset += this._asn1LengthSize(buf, offset);
    offset += algoLen;

    // Parse subjectPublicKey BIT STRING
    if (buf[offset++] !== 0x03) {
      throw new Error('Invalid SPKI: expected BIT STRING');
    }
    const bitStrLen = this._readAsn1Length(buf, offset);
    offset += this._asn1LengthSize(buf, offset);
    const unusedBits = buf[offset++];
    if (unusedBits !== 0) {
      throw new Error('Invalid SPKI: unused bits in BIT STRING');
    }

    const ecPoint = buf.subarray(offset, offset + bitStrLen - 1);
    if (ecPoint.length !== 65 || ecPoint[0] !== 0x04) {
      throw new Error(`Invalid EC point: expected 65 bytes starting with 0x04, got ${ecPoint.length} bytes`);
    }

    const pubKeyNoPrefix = ecPoint.subarray(1);
    const hash = ethers.keccak256(pubKeyNoPrefix);
    return '0x' + hash.substring(26);
  }

  _readAsn1Length(buf, offset) {
    const firstByte = buf[offset];
    if ((firstByte & 0x80) === 0) return firstByte;
    const numBytes = firstByte & 0x7f;
    let length = 0;
    for (let i = 0; i < numBytes; i++) {
      length = (length << 8) | buf[offset + 1 + i];
    }
    return length;
  }

  _asn1LengthSize(buf, offset) {
    const firstByte = buf[offset];
    if ((firstByte & 0x80) === 0) return 1;
    return 1 + (firstByte & 0x7f);
  }

  /**
   * 计算指数退避延迟
   */
  _calculateRetryDelay(attempt) {
    const exponential = RETRY_CONFIG.baseDelayMs * Math.pow(RETRY_CONFIG.multiplier, attempt);
    const capped = Math.min(exponential, RETRY_CONFIG.maxDelayMs);
    const jitter = capped * 0.3 * (Math.random() * 2 - 1);
    return Math.max(RETRY_CONFIG.baseDelayMs, Math.floor(capped + jitter));
  }

  /**
   * 添加失败批次到重试队列
   */
  _addToRetryQueue(batch, error) {
    const retryItem = {
      batch,
      error: error.message,
      retryCount: 0,
      lastAttempt: Date.now(),
      nextRetryAt: Date.now() + this._calculateRetryDelay(0),
    };
    this.retryQueue.push(retryItem);
    logger.warn(`[RetryQueue] 批次加入重试队列，当前队列长度: ${this.retryQueue.length}`);
  }

  /**
   * 处理重试队列
   */
  async _processRetryQueue(contract) {
    if (this.isProcessingRetryQueue || this.retryQueue.length === 0) {
      return;
    }

    this.isProcessingRetryQueue = true;
    logger.info(`[RetryQueue] 开始处理重试队列，共 ${this.retryQueue.length} 个批次`);

    // [FIX 2026-12-09 P2-17] 置位与复位之间此前没有 try/finally：
    // 循环体内任何未被内层 catch 捕获的异常都会让 isProcessingRetryQueue 永久停在 true，
    // 此后每次调用都在入口直接 return，重试队列再也不会被处理（无自愈路径）。
    try {

    const now = Date.now();
    const toProcess = [];
    const toKeep = [];

    // 筛选出可以重试的批次
    for (const item of this.retryQueue) {
      if (item.retryCount >= RETRY_CONFIG.maxRetries) {
        // [M] Fix: 将彻底失败的批次写入数据库死信记录，防止数据静默丢失
        logger.error(`[RetryQueue] 批次已用尽重试次数: ${item.error}`);
        try {
          // [FIX 2026-12-08 P1] markAsFailedPermanently 此前【不存在】→ 这里抛 TypeError
          // 并被下面的 catch 吞掉，批次从未落过任何死信记录（静默消失）。
          // 现真正写库（SyncFailure / sync_failures 表）。
          const dlqResult = await this.db.markAsFailedPermanently(item.batch, item.error);
          logger.info(`[RetryQueue] 已将失败批次写入数据库死信记录（${dlqResult.recorded} 条）`);
          if (dlqResult.errors && dlqResult.errors.length > 0) {
            logger.error(`[RetryQueue] 部分死信记录写入失败（${dlqResult.errors.length} 条）`);
          }
        } catch (dbErr) {
          logger.error('[RetryQueue] 写入数据库失败:', dbErr);
        }
        continue;
      }

      if (item.nextRetryAt <= now) {
        toProcess.push(item);
      } else {
        toKeep.push(item);
      }
    }

    this.retryQueue = toKeep;

    for (const item of toProcess) {
      // [High] 优雅停机检查
      if (this.isShuttingDown) {
        logger.info('[RetryQueue] 检测到停机信号，将批次放回队列等待下次处理');
        this.retryQueue.push(item);
        break;
      }

      try {
        logger.info(`[RetryQueue] 重试批次 (第 ${item.retryCount + 1}/${RETRY_CONFIG.maxRetries} 次)`);
        const tx = await this._sendBatchWithGasLimit(contract, item.batch);
        logger.info(`   ✅ 重试链上成功: ${tx.hash}`);
        if (tx.skippedAddresses && tx.skippedAddresses.length > 0) {
          // [FIX 2026-12-08 P1] 被合约跳过的地址不得标记已同步
          logger.warn(`   ⏭️ 重试批次中 ${tx.skippedAddresses.length} 个地址被合约跳过（保持未同步）`);
        }

        // [P0] Fix: DB 标记单独处理
        // [FIX 2026-12-08 P1] 只标记真正落链的地址
        try {
          await this.db.markAsSynced(tx.syncedAddresses);
          logger.info(`   ✅ 重试 DB 标记成功`);
        } catch (dbError) {
          logger.error(`   ❌ 重试 DB 标记失败（链上已成功）: ${dbError.message}`);
          // 不重新加入链上重试队列，避免重复支付 Gas
        }
      } catch (error) {
        item.retryCount++;
        item.lastAttempt = Date.now();
        item.nextRetryAt = now + this._calculateRetryDelay(item.retryCount);
        item.error = error.message;
        this.retryQueue.push(item);
        logger.error(`   ❌ 重试失败: ${error.message}`);
      }
    }

      logger.info(`[RetryQueue] 处理完成，剩余 ${this.retryQueue.length} 个批次`);
    } finally {
      this.isProcessingRetryQueue = false;
    }
  }

  /**
   * [Low] 安全包装 RPC 请求，防止 URL 泄露
   */
  async _safeRpcCall(promise) {
    try {
      return await promise;
    } catch (error) {
      // 移除 URL 相关的敏感信息
      if (error.message && this.rpcUrl && error.message.includes(this.rpcUrl)) {
        error.message = error.message.replace(this.rpcUrl, '[REDACTED_RPC_URL]');
      }
      throw error;
    }
  }

  /**
   * 读取地址的链上风险档案现状。
   *
   * [FIX 2026-12-08 P1] 单调递增写入的前提：必须先知道链上现状。
   * 读取失败的地址【不出现在结果里】，调用方必须跳过它们 —— 盲写会清空链上标签，
   * 甚至把已制裁地址从链上制裁名单里摘掉（见 RiskRegistry._updateRiskProfileInternal）。
   *
   * @returns {Promise<{profiles: Map<string, object>, errors: Array<object>}>}
   */
  async _readOnChainProfiles(contract, addresses) {
    const profiles = new Map();
    const errors = [];

    const unique = [];
    const seen = new Set();
    for (const a of addresses || []) {
      if (typeof a !== 'string' || !a) continue;
      const key = a.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      unique.push(key);
    }
    if (unique.length === 0) return { profiles, errors };

    const results = await mapWithConcurrency(unique, ON_CHAIN_READ_CONCURRENCY, async (address) => {
      try {
        return normalizeChainProfile(await contract.getRiskProfile(address));
      } catch (err) {
        errors.push({ address, error: err.message });
        return null;
      }
    });

    results.forEach((p, i) => { if (p) profiles.set(unique[i], p); });
    return { profiles, errors };
  }

  /**
   * 构造链上写入载荷 —— 【单调递增，只升不降】。
   *
   * [FIX 2026-12-08 P1] 旧实现无条件发送 tags: [] 与 category 推导的常量分数/等级/
   * 制裁位，导致：
   *   - 合约 `delete profile.tags` 把链上已有标签全部清空；
   *   - 已制裁地址被送 sanctioned=false → 合约把它从链上制裁名单里移除；
   *   - DB 的 riskScore / tag 完全没上链（riskGrading 的分级与标签词表形同虚设）。
   * 现在：
   *   - 标签 = 链上已有标签 ∪ DB 标签（链上标签优先保留，永不删）；
   *   - 分数 = max(DB 分数, 链上分数)（并夹取到 0-100）；
   *   - 等级 = max(按分数推导的 tier, 链上 tier)（riskGrading 阈值 30/50/80/95）；
   *   - 制裁 = DB 意图 ∪ 链上现状（只升不降，绝不解除已有制裁）。
   *
   * @param {Array<object>} addresses DB 地址行
   * @param {Map<string, object>} chainProfiles 链上现状（key = 小写地址）
   */
  _buildBatchPayload(addresses, chainProfiles) {
    const accounts = [];
    const riskScores = [];
    const tiers = [];
    const isSanctionedList = [];
    const tags = [];
    const rows = [];
    const unresolved = [];

    for (const addr of addresses || []) {
      if (!addr || typeof addr.address !== 'string' || !ethers.isAddress(addr.address)) {
        logger.warn(`   ⚠️ Invalid address skipped: ${addr && addr.address}`);
        unresolved.push({ address: addr && addr.address, reason: 'Invalid address' });
        continue;
      }
      const key = addr.address.toLowerCase();
      const chain = chainProfiles.get(key);
      if (!chain) {
        // 链上现状读不到 → 本轮不写（避免清空标签 / 解除制裁），保持未同步待下轮重试
        unresolved.push({ address: addr.address, reason: 'On-chain state unavailable' });
        continue;
      }

      const dbScore = clampRiskScore(addr.riskScore);
      const dbTier = grade(dbScore).tier;
      const dbTags = resolveDbTags(addr);

      const score = Math.min(100, Math.max(dbScore, chain.riskScore));
      const tier = Math.max(grade(score).tier, dbTier, chain.tier);
      const sanctioned = resolveSanctioned(addr) || chain.sanctioned;
      const mergedTags = mergeTags(chain.tags, dbTags);

      accounts.push(addr.address);
      riskScores.push(score);
      tiers.push(tier);
      isSanctionedList.push(sanctioned);
      tags.push(mergedTags);
      rows.push(addr);
    }

    return { accounts, riskScores, tiers, isSanctionedList, tags, rows, unresolved };
  }

  /**
   * 解析交易回执里的合约事件，判定【哪些地址真正落链】。
   *
   * [FIX 2026-12-08 P1] 合约批量写入会逐条跳过不满足条件的地址（MIN_UPDATE_INTERVAL
   * =1h 频率限制、非法分数/等级、标签过多），但整笔交易仍然 status=1。
   * 只看 status 就会把被跳过的地址永久误标为「已同步」（再也不会被重新选中）。
   * 这里以合约事件为准：
   *   - BatchUpdateSkipped(index, addr, reason) → 该地址未写入
   *   - RiskProfileUpdated(addr, ...)           → 该地址已写入
   *   - BatchUpdateCompleted(count, gasUsed)    → 本批实际写入条数（交叉校验）
   */
  _parseBatchOutcome(contract, receipt, accounts) {
    const skipped = new Map();
    const updatedAddresses = new Set();
    let completedCount = null;

    const logs = (receipt && Array.isArray(receipt.logs)) ? receipt.logs : [];
    for (const entry of logs) {
      if (!entry || !Array.isArray(entry.topics)) continue;
      let parsed = null;
      try {
        parsed = contract.interface.parseLog({ topics: entry.topics, data: entry.data });
      } catch { continue; } // 非本合约的日志
      if (!parsed || !parsed.name) continue;
      try {
        if (parsed.name === 'BatchUpdateSkipped') {
          skipped.set(Number(parsed.args[0]), {
            address: String(parsed.args[1] || ''),
            reason: String(parsed.args[2] || 'Unknown'),
          });
        } else if (parsed.name === 'BatchUpdateCompleted') {
          completedCount = Number(parsed.args[0]);
        } else if (parsed.name === 'RiskProfileUpdated') {
          updatedAddresses.add(String(parsed.args[0] || '').toLowerCase());
        }
      } catch { /* ignore */ }
    }

    const candidates = [];
    for (let i = 0; i < accounts.length; i++) {
      if (!skipped.has(i)) candidates.push(i);
    }
    let written = candidates;
    if (updatedAddresses.size > 0) {
      written = written.filter((i) => updatedAddresses.has(String(accounts[i]).toLowerCase()));
    }
    if (completedCount !== null && Number.isFinite(completedCount) && written.length > completedCount) {
      written = written.slice(0, completedCount);
    }
    return { skipped, updatedAddresses, completedCount, writtenIndices: written };
  }

  /**
   * 发送批次交易（带Gas硬上限）
   * [M] Fix: 返回实际同步成功的地址列表 syncedAddresses
   * [H] Fix: 校验交易回执状态，防止链上 Revert 被误认为成功
   * [FIX 2026-12-08 P1] 单调递增写入 + 以合约事件判定真正落链的地址
   */
  async _sendBatchWithGasLimit(contract, addresses) {
    // [FIX 2026-12-08 P1] 先读链上现状 —— 写入必须单调递增（只升不降）
    const { profiles: chainProfiles, errors: readErrors } = await this._readOnChainProfiles(
      contract,
      (addresses || []).map((a) => (a && a.address))
    );
    if (readErrors.length > 0) {
      logger.warn(
        `   ⚠️ 链上现状读取失败 ${readErrors.length} 个（这些地址本轮不写入，避免清空链上标签/解除制裁）`
      );
    }

    const payload = this._buildBatchPayload(addresses || [], chainProfiles);
    for (const item of payload.unresolved) {
      logger.warn(`   ⏭️ 本轮跳过 ${item.address}: ${item.reason}`);
    }

    const { accounts, riskScores, tiers, isSanctionedList, tags, rows } = payload;

    if (accounts.length === 0) {
      if (readErrors.length > 0) {
        throw new Error(
          `链上现状读取失败（${readErrors.length} 个地址），本批次不写入以避免覆盖链上已有标签/制裁状态`
        );
      }
      throw new Error('No valid addresses in batch');
    }

    const estimatedGas = await this._safeRpcCall(
      contract.batchUpdateRiskProfiles.estimateGas(
        accounts, riskScores, tiers, isSanctionedList, tags
      )
    );

    const maxGasLimitBig = BigInt(GAS_CONFIG.maxGasLimit);
    if (estimatedGas > maxGasLimitBig) {
      throw new GasLimitExceededError(estimatedGas, maxGasLimitBig);
    }

    const bufferedGas = (estimatedGas * 120n) / 100n;
    const finalGasLimit = bufferedGas > maxGasLimitBig ? maxGasLimitBig : bufferedGas;
    const tx = await this._safeRpcCall(
      contract.batchUpdateRiskProfiles(
        accounts, riskScores, tiers, isSanctionedList, tags,
        {
          gasLimit: finalGasLimit,
          maxFeePerGas: GAS_CONFIG.maxFeePerGas,
          maxPriorityFeePerGas: GAS_CONFIG.maxPriorityFeePerGas,
        }
      )
    );

    logger.info(`   📤 交易已发送: ${tx.hash}`);
    logger.info(`   ⛽ Gas Limit: ${finalGasLimit}`);

    // 等待确认
    const receipt = await this._safeRpcCall(tx.wait(1));

    // [High] Fix: 必须检查交易回执状态，防止链上 Revert 被误认为成功
    if (!receipt || receipt.status !== 1) {
      throw new Error(`交易在链上执行失败或丢失: ${tx.hash}`);
    }

    logger.info(`   ✅ 交易已确认: ${tx.hash}`);
    logger.info(`   ⛽ Gas Used: ${receipt.gasUsed}`);

    // [FIX 2026-12-08 P1] 以合约事件判定真正落链的地址（status=1 不代表每条都写进去了）
    const outcome = this._parseBatchOutcome(contract, receipt, accounts);
    const writtenSet = new Set(outcome.writtenIndices);
    const syncedAddresses = [];
    for (const i of outcome.writtenIndices) {
      syncedAddresses.push(rows[i]);
    }

    const skippedAddresses = [];
    for (const [index, info] of outcome.skipped.entries()) {
      skippedAddresses.push({
        index,
        address: info.address || accounts[index] || '',
        reason: info.reason,
      });
    }
    // 既没被合约报告跳过、也没被事件确认写入的地址 → 保守起见不标记已同步
    for (let i = 0; i < accounts.length; i++) {
      if (!writtenSet.has(i) && !outcome.skipped.has(i)) {
        skippedAddresses.push({
          index: i,
          address: accounts[i],
          reason: 'Not confirmed written by contract events',
        });
      }
    }

    if (skippedAddresses.length > 0) {
      logger.warn(`   ⏭️ 合约跳过 ${skippedAddresses.length} 个地址（保持未同步，下轮重试）`);
      for (const s of skippedAddresses.slice(0, 20)) {
        logger.warn(`      - ${s.address}: ${s.reason}`);
      }
    }

    return {
      hash: tx.hash || receipt.transactionHash,
      gasUsed: receipt.gasUsed,
      syncedAddresses,
      skippedAddresses,
      accounts,
      riskScores,
      tiers,
      isSanctioned: isSanctionedList,
      tags,
      updatedCount: syncedAddresses.length,
      skippedCount: skippedAddresses.length,
    };
  }

  /**
   * 创建合约实例
   * [FIX 2026-12-08 P1] 抽成方法，便于测试注入 mock 合约（测试不得发起真实网络调用）
   */
  _createContract() {
    return new ethers.Contract(
      this.contractAddress,
      CONTRACT_ABI,
      this.wallet
    );
  }

  /**
   * [FIX 2026-12-09 P2-20] 统一 syncToChain() 的返回形状。
   * 旧实现三个早退分支 `return;`（undefined），成功分支返回对象 —— 调用方无法区分
   * 「无事可做」「正在同步」和「同步成功」（scripts/syncToChain.js 只能靠 `result === undefined` 猜）。
   * 现在所有分支都返回同构对象，用 skipped / reason 表达早退。
   */
  _skippedResult(reason) {
    return {
      skipped: true,
      reason,
      successCount: 0,
      failedCount: 0,
      retryQueueLength: this.retryQueue.length,
    };
  }

  /**
   * 同步地址到链上
   */
  async syncToChain() {
    // [High] 优雅停机检查
    if (this.isShuttingDown) {
      logger.info('[Sync] 检测到停机信号，跳过本次同步');
      return this._skippedResult('shutting_down');
    }

    if (this.isSyncing) {
      logger.info('[Sync] 已有同步任务在运行');
      return this._skippedResult('already_syncing');
    }

    // [FIX] Lazy wallet initialization for production KMS mode
    if (!this.wallet) {
      try {
        await this._ensureWallet();
      } catch (err) {
        logger.error('[Sync] 钱包初始化失败，无法同步到链上', { error: err.message });
        throw new Error(`钱包初始化失败: ${err.message}`);
      }
    }

    this.isSyncing = true;

    try {
      // 创建合约实例（抽成方法，便于测试注入 mock 合约，避免真实网络调用）
      const contract = this._createContract();

      // 获取未同步的地址
      // [FIX 2026-12-08 P1] 旧实现 getUnsyncedAddresses() 单页上限 100、且没有外层循环
      // → 每次同步最多处理 100 条地址，第 101 条起永远不会被同步。
      // 现按主键游标分页取尽（DatabaseService.getAllUnsyncedAddresses）。
      const unsyncedAddresses = await this.db.getAllUnsyncedAddresses();

      if (!unsyncedAddresses || unsyncedAddresses.length === 0) {
        logger.info('[Sync] 没有需要同步的地址');
        return this._skippedResult('nothing_to_sync');
      }

      logger.info(`[Sync] 开始同步 ${unsyncedAddresses.length} 个地址到链上`);

      // 分批处理
      const batchSize = CHAIN_BATCH_SIZE;
      const batches = [];
      for (let i = 0; i < unsyncedAddresses.length; i += batchSize) {
        batches.push(unsyncedAddresses.slice(i, i + batchSize));
      }

      let totalSuccessCount = 0;
      let totalFailedCount = 0;

      for (let i = 0; i < batches.length; i++) {
        const batch = batches[i];

        // [High] 优雅停机检查
        if (this.isShuttingDown) {
          logger.info('[Sync] 检测到停机信号，将剩余批次放入重试队列');
          for (let j = i; j < batches.length; j++) {
            this._addToRetryQueue(batches[j], new Error('服务正在关闭'));
          }
          break;
        }

        logger.info(`[Sync] 处理批次 ${i + 1}/${batches.length} (${batch.length} 个地址)`);

        try {
          const tx = await this._sendBatchWithGasLimit(contract, batch);
          totalSuccessCount += tx.syncedAddresses.length;
          logger.info(`   ✅ 批次链上成功: ${tx.hash}`);
          if (tx.skippedAddresses && tx.skippedAddresses.length > 0) {
            // [FIX 2026-12-08 P1] 被合约跳过的地址保持未同步 → 下一轮重试
            logger.warn(`   ⚠️ 本批 ${tx.skippedAddresses.length} 个地址未落链（保持未同步，下轮重试）`);
          }

          // [P0] Fix: DB 标记单独 try-catch，DB 失败不重新上链
          // [FIX 2026-12-08 P1] 只标记【真正落链】的地址（tx.syncedAddresses 已按合约事件过滤）
          try {
            await this.db.markAsSynced(tx.syncedAddresses);
            logger.info(`   ✅ DB 标记成功: ${tx.syncedAddresses.length} 个地址`);
          } catch (dbError) {
            logger.error(`   ❌ DB 标记失败（链上已成功）: ${dbError.message}`);
            logger.warn(`   ⚠️ 已记录 tx hash ${tx.hash} 供后续对账，不重新发送链上交易`);
            // 可选：写入死信记录或告警，但不加入链上重试队列
          }
        } catch (error) {
          logger.error(`   ❌ 批次失败: ${error.message}`);

          // [Medium] Fix: 如果是 Gas 超限且批次大小 > 1，拆分批次重试
          // [FIX 2026-12-09 P3-12] 改用 error.code 判定，不再依赖错误文案字符串。
          if (error && error.code === 'GAS_LIMIT_EXCEEDED' && batch.length > 1) {
            logger.warn(`   ⚠️ 触发 Gas 超限降级，正在拆分批次...`);
            const mid = Math.floor(batch.length / 2);
            const leftHalf = batch.slice(0, mid);
            const rightHalf = batch.slice(mid);

            // 分别尝试两个子批次
            for (const subBatch of [leftHalf, rightHalf]) {
              try {
                const subTx = await this._sendBatchWithGasLimit(contract, subBatch);
                totalSuccessCount += subTx.syncedAddresses.length;
                logger.info(`   ✅ 拆分批次链上成功: ${subTx.hash}`);
                if (subTx.skippedAddresses && subTx.skippedAddresses.length > 0) {
                  logger.warn(`   ⚠️ 拆分批次有 ${subTx.skippedAddresses.length} 个地址未落链（保持未同步）`);
                }

                // [P0] Fix: DB 标记单独处理
                try {
                  await this.db.markAsSynced(subTx.syncedAddresses);
                } catch (dbError) {
                  logger.error(`   ❌ 拆分批次 DB 标记失败（链上已成功）: ${dbError.message}`);
                }
              } catch (subError) {
                logger.error(`   ❌ 拆分批次失败: ${subError.message}`);
                totalFailedCount += subBatch.length;
                this._addToRetryQueue(subBatch, subError);
              }
            }
          } else {
            // 其他错误正常加入重试
            totalFailedCount += batch.length;
            this._addToRetryQueue(batch, error);
          }
        }
      }

      // 处理重试队列
      await this._processRetryQueue(contract);

      logger.info(`[Sync] 同步完成: 成功 ${totalSuccessCount}, 失败 ${totalFailedCount}`);

      return {
        // [FIX 2026-12-09 P2-20] 与早退分支同构。
        skipped: false,
        reason: null,
        successCount: totalSuccessCount,
        failedCount: totalFailedCount,
        retryQueueLength: this.retryQueue.length,
      };
    } catch (error) {
      logger.error('[Sync] 同步失败:', error.message);
      throw error;
    } finally {
      this.isSyncing = false;
    }
  }

  /**
   * 获取同步状态
   */
  /**
   * [FIX 2026-12-09 P2-19] 统一取签名者地址。
   * 旧实现 `this.wallet?.address`：只有 ethers 的 Wallet 才有 `.address` 属性；
   * KMS 路径（packages/shared 的 KmsSigner —— 地址存在私有 `_address` 且只暴露 async getAddress()，
   * 以及本文件的 *_KMSWalletAdapter）没有 `.address`，因此生产环境永远返回 null，
   * 运维 / 健康检查无法确认「到底用哪个钱包在签」（地址错了只会表现为交易回滚或签到错误签名者下）。
   * 这里同步返回已缓存地址（_ensureWallet / _initWallet 写入），getStatus() 保持同步签名，
   * 不破坏 scripts/syncToChain.js:26 的 `JSON.stringify(service.getStatus())`。
   */
  _resolveWalletAddress() {
    if (typeof this._walletAddress === 'string' && this._walletAddress) return this._walletAddress;
    if (this.wallet && typeof this.wallet.address === 'string') return this.wallet.address;
    return null;
  }

  getStatus() {
    return {
      isSyncing: this.isSyncing,
      isShuttingDown: this.isShuttingDown,
      isProcessingRetryQueue: this.isProcessingRetryQueue,
      retryQueueLength: this.retryQueue.length,
      contractAddress: this.contractAddress,
      walletAddress: this._resolveWalletAddress(),
      walletInitialized: Boolean(this.wallet),
    };
  }
}

// ─── KMS Adapter Interface & Plugin Registry ─────────────────────────────

/**
 * Abstract KMS adapter interface. All KMS providers must implement this.
 * @abstract
 */
class BaseKMSAdapter {
  /**
   * @param {string} address - Ethereum address derived from the public key
   * @param {ethers.Provider} provider - Ethers provider
   */
  constructor(address, provider) {
    this._address = address;
    this._provider = provider;
  }

  /** @returns {Promise<string>} */
  async getAddress() { return this._address; }

  /**
   * Sign a message (raw hash). Must be implemented by subclasses.
   * @param {string} msgHash - 32-byte hex hash to sign
   * @returns {Promise<string>} - flat signature hex string (r+s+v)
   */
  async _signHash(msgHash) {
    throw new Error('_signHash must be implemented by subclass');
  }

  async signMessage(message) {
    const msgHash = ethers.hashMessage(message);
    return this._signHash(msgHash);
  }

  async signTransaction(tx) {
    const populated = await ethers.Transaction.from(tx).populate();
    const unsignedHash = populated.unsignedHash;
    const flatSig = await this._signHash(unsignedHash);
    const sig = ethers.Signature.from({
      r: flatSig.slice(0, 66),
      s: '0x' + flatSig.slice(66, 130),
      v: parseInt(flatSig.slice(130, 132), 16),
    });
    populated.signature = sig;
    return populated.serialized;
  }

  async signTypedData(domain, types, value) {
    throw new Error('signTypedData not implemented for KMS adapters');
  }

  connect(provider) {
    throw new Error('connect() must be implemented by subclass');
  }
}

/**
 * AWS KMS Wallet Adapter — production-ready implementation
 * Extends ethers.AbstractSigner for full ethers v6 compatibility.
 */
class AWSKMSWalletAdapter extends ethers.AbstractSigner {
  constructor(kmsClient, keyId, address, provider, region, chainId) {
    super(provider);
    this._kmsClient = kmsClient;
    this._keyId = keyId;
    this._address = address;
    this._region = region;
    this._chainId = chainId;
  }

  async getAddress() { return this._address; }

  async signMessage(message) {
    const msgHash = ethers.hashMessage(message);
    return this._kmsSign(msgHash);
  }

  async signTransaction(tx) {
    const populated = await ethers.Transaction.from(tx).populate();
    const unsignedHash = populated.unsignedHash;
    const chainId = populated.chainId ?? this._chainId;
    const flatSig = await this._kmsSign(unsignedHash, chainId);
    const sig = ethers.Signature.from({
      r: flatSig.slice(0, 66),
      s: '0x' + flatSig.slice(66, 130),
      v: parseInt(flatSig.slice(130, 132), 16),
    });
    populated.signature = sig;
    return populated.serialized;
  }

  async signTypedData(domain, types, value) {
    throw new Error('signTypedData not implemented for AWS KMS adapter');
  }

  connect(provider) {
    return new AWSKMSWalletAdapter(this._kmsClient, this._keyId, this._address, provider, this._region, this._chainId);
  }

  async _kmsSign(msgHash, chainId) {
    const { SignCommand } = await import('@aws-sdk/client-kms');
    const response = await this._kmsClient.send(new SignCommand({
      KeyId: this._keyId,
      Message: Buffer.from(msgHash.slice(2), 'hex'),
      MessageType: 'DIGEST',
      SigningAlgorithm: 'ECDSA_SHA_256',
    }));

    if (!response.Signature) {
      throw new Error('KMS signing failed: no signature returned');
    }

    return this._derToRSV(Buffer.from(response.Signature), msgHash, this._address, chainId ?? this._chainId);
  }

  _derToRSV(derSig, msgHash, address, chainId) {
    let offset = 0;
    if (derSig[offset++] !== 0x30) throw new Error('Invalid DER signature: expected SEQUENCE');
    offset += this._readDerLength(derSig, offset);

    if (derSig[offset++] !== 0x02) throw new Error('Invalid DER signature: expected INTEGER for r');
    const rLen = this._readDerLength(derSig, offset);
    offset += this._derLengthSize(derSig, offset);
    let rStart = offset;
    if (derSig[rStart] === 0x00 && rLen > 32) rStart++;
    const r = derSig.subarray(rStart, rStart + Math.min(rLen, 32));
    offset += rLen;

    if (derSig[offset++] !== 0x02) throw new Error('Invalid DER signature: expected INTEGER for s');
    const sLen = this._readDerLength(derSig, offset);
    offset += this._derLengthSize(derSig, offset);
    let sStart = offset;
    if (derSig[sStart] === 0x00 && sLen > 32) sStart++;
    const s = derSig.subarray(sStart, sStart + Math.min(sLen, 32));

    const rHex = '0x' + r.toString('hex').padStart(64, '0');
    const sHex = '0x' + s.toString('hex').padStart(64, '0');
    const halfN = BigInt('0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141') / BigInt(2);
    const sVal = BigInt(sHex);
    const sNormalized = sVal > halfN ? '0x' + (BigInt('0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141') - sVal).toString(16).padStart(64, '0') : sHex;

    const vCandidates = [];
    if (chainId !== undefined && chainId !== 0) {
      const baseV = 35 + chainId * 2;
      vCandidates.push(baseV, baseV + 1);
    }
    vCandidates.push(27, 28);

    for (const v of vCandidates) {
      try {
        const pubKey = ethers.SigningKey.recoverPublicKey(msgHash, { r: rHex, s: sNormalized, v });
        const recovered = '0x' + ethers.keccak256('0x' + pubKey.slice(4)).slice(26);
        if (recovered.toLowerCase() === address.toLowerCase()) {
          return rHex + sNormalized.slice(2) + v.toString(16).padStart(2, '0');
        }
      } catch { /* try next v */ }
    }
    throw new Error('Unable to determine signature recovery ID');
  }

  _readDerLength(buf, offset) {
    const firstByte = buf[offset];
    if ((firstByte & 0x80) === 0) return firstByte;
    const numBytes = firstByte & 0x7f;
    let length = 0;
    for (let i = 0; i < numBytes; i++) {
      length = (length << 8) | buf[offset + 1 + i];
    }
    return length;
  }

  _derLengthSize(buf, offset) {
    const firstByte = buf[offset];
    if ((firstByte & 0x80) === 0) return 1;
    return 1 + (firstByte & 0x7f);
  }
}

/**
 * Azure Key Vault Wallet Adapter — stub with clear integration guide
 * To enable: install @azure/keyvault-keys and @azure/identity, then implement
 * the _signHash method using Azure Key Vault's sign API.
 */
class AzureKeyVaultWalletAdapter extends BaseKMSAdapter {
  constructor(keyVaultName, keyName, keyVersion, address, provider) {
    super(address, provider);
    this._keyVaultName = keyVaultName;
    this._keyName = keyName;
    this._keyVersion = keyVersion;
  }

  connect(provider) {
    return new AzureKeyVaultWalletAdapter(
      this._keyVaultName, this._keyName, this._keyVersion, this._address, provider
    );
  }

  async _signHash(msgHash) {
    throw new Error(
      'Azure Key Vault signing not yet implemented.\n' +
      'To enable:\n' +
      '  1. npm install @azure/keyvault-keys @azure/identity\n' +
      '  2. Implement _signHash using KeyVaultClient.cryptography.sign(\'ES256\', digest)\n' +
      '  3. Convert Azure signature (DER) to flat RSV format (see AWSKMSWalletAdapter._derToRSV)\n' +
      '  4. Return flat signature hex string'
    );
  }
}

/**
 * HashiCorp Vault Wallet Adapter — stub with clear integration guide
 * To enable: install node-vault, then implement the _signHash method
 * using Vault's transit/sign API.
 */
class VaultKMSWalletAdapter extends BaseKMSAdapter {
  constructor(vaultAddr, vaultToken, keyPath, address, provider) {
    super(address, provider);
    this._vaultAddr = vaultAddr;
    this._vaultToken = vaultToken;
    this._keyPath = keyPath;
  }

  connect(provider) {
    return new VaultKMSWalletAdapter(
      this._vaultAddr, this._vaultToken, this._keyPath, this._address, provider
    );
  }

  async _signHash(msgHash) {
    throw new Error(
      'HashiCorp Vault signing not yet implemented.\n' +
      'To enable:\n' +
      '  1. npm install node-vault\n' +
      '  2. Implement _signHash using vault.write(keyPath + \/sign\/sha2-256, { input: digest })\n' +
      '  3. Parse Vault signature (base64-encoded ASN.1 or raw RSV) to flat hex\n' +
      '  4. Return flat signature hex string'
    );
  }
}

/**
 * GCP KMS Wallet Adapter — stub with clear integration guide
 */
class GCPKMSWalletAdapter extends BaseKMSAdapter {
  constructor(keyPath, address, provider) {
    super(address, provider);
    this._keyPath = keyPath;
  }

  connect(provider) {
    return new GCPKMSWalletAdapter(this._keyPath, this._address, provider);
  }

  async _signHash(msgHash) {
    throw new Error(
      'GCP KMS signing not yet implemented.\n' +
      'To enable:\n' +
      '  1. npm install @google-cloud/kms\n' +
      '  2. Implement _signHash using kmsClient.asymmetricSign({ name: keyPath, digest: { sha256: digest } })\n' +
      '  3. Convert GCP signature (ASN.1/DER) to flat RSV format\n' +
      '  4. Return flat signature hex string'
    );
  }
}

module.exports = { BlockchainSyncService, CONTRACT_ABI, GasLimitExceededError };