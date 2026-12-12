import { MempoolWatcher, type RuleAction } from './watcher';
import { DetectionEngine } from './detector';
import { ethers, Contract, Wallet } from 'ethers';
import { scoreToTier } from './riskTier';

export interface PusherConfig {
  rpcUrl: string;
  privateKey: string;
  guardAddress: string;
  riskRegistryAddress: string;
  highConfidenceThreshold: number;
}

/** RiskRegistry.MAX_TAGS_PER_ADDRESS（RiskRegistry.sol:81）——链上单地址标签上限。 */
const MAX_TAGS_PER_ADDRESS = 10;

/** RiskRegistry.MIN_UPDATE_INTERVAL = 1 hours（RiskRegistry.sol:78 / RiskRegistryV2.sol:107）。 */
const MIN_UPDATE_INTERVAL_SECONDS = 60 * 60;

/** RiskTier.CRITICAL = 4（RiskRegistry.RiskTier 枚举上界）。 */
const MAX_RISK_TIER = 4;

const GUARD_ABI = ['function updateSanctionedCache(address,bool)'];

/**
 * RiskRegistry ABI。
 * getProfile 的 8 个返回值在 V1（RiskRegistry.sol:598）与 V2（RiskRegistryV2.sol:604）
 * 完全一致，故两个部署版本通用：
 *   (riskScore, profileAddr, lastUpdated, riskTier, sourceConfidence, sanctioned, exists, tags)
 * 自定义错误声明进 ABI 后，ethers 能把链上 revert 解码进 error.revert.name，
 * 使「频率限制」可被显式识别（否则只是一个不可区分的通用失败）。
 */
const RISK_REGISTRY_ABI = [
  'function updateRiskProfile(address,uint8,uint8,bytes32[],bool)',
  'function getProfile(address) view returns (uint256,address,uint32,uint8,uint8,bool,bool,bytes32[])',
  'error UpdateTooFrequent(address)',
];

/** UpdateTooFrequent 的两个选择器（V1 带 address 参数 / V2 无参数）。 */
const UPDATE_TOO_FREQUENT_SELECTORS = ['0x192cda0a', '0x53f7a6ee'];

/** 链上当前风险档案快照（RiskRegistry.getProfile 中本模块需要的字段）。 */
export interface OnChainRiskProfile {
  riskScore: number;
  riskTier: number;
  sanctioned: boolean;
  exists: boolean;
  lastUpdated: number;
  tags: string[];
}

/** 合并后写回链上的档案（单调：只升不降）。 */
export interface MergedRiskProfile {
  riskScore: number;
  riskTier: number;
  sanctioned: boolean;
  tags: string[];
}

function clampScore(score: number): number {
  if (!Number.isFinite(score)) return 0;
  return Math.min(100, Math.max(0, Math.trunc(score)));
}

function toNumber(value: unknown): number {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  if (typeof value === 'bigint') return Number(value);
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

/**
 * 合并链上标签与本地标签。
 * 合约 updateRiskProfile 是「替换语义」（delete profile.tags 后重写，
 * RiskRegistry.sol:362-369），因此传 [] 会清空 OFAC 等既有标签。
 * 链上标签必须优先保留，本地标签只做补充；去重后按 MAX_TAGS_PER_ADDRESS 截断。
 */
export function mergeTags(
  onChainTags: readonly string[],
  localTags: readonly string[] = []
): string[] {
  const merged: string[] = [];
  const seen = new Set<string>();
  for (const tag of [...onChainTags, ...localTags]) {
    const value = String(tag);
    const key = value.toLowerCase();
    if (key === '' || seen.has(key)) continue;
    seen.add(key);
    merged.push(value);
    if (merged.length >= MAX_TAGS_PER_ADDRESS) break;
  }
  return merged;
}

/**
 * 单调合并（escalate-only）：启发式命中只能抬高链上风险，绝不降低。
 *
 * [P0 FIX 2026-12-08] 原实现直接以启发式结果覆盖链上档案
 * （heuristicScore / scoreToTier(heuristicScore) / [] / false），
 * 而合约 _updateRiskProfileInternal 是替换语义：
 *   - delete profile.tags → 链上 OFAC 等标签被清空；
 *   - sanctioned=false      → 受制裁地址被摘出 sanctionedAddresses[]，
 *     PreTransactionGuard.assessAddress 由 BLOCK 降级为 WARN；
 *   - riskScore=heuristic  → 链上 100 分被启发式分数覆盖。
 * 即：一次启发式命中即可永久解除制裁。此处改为「只升不降」。
 */
export function mergeRiskProfile(
  current: OnChainRiskProfile,
  heuristicScore: number,
  heuristicTags: readonly string[] = []
): MergedRiskProfile {
  // 分数只升不降：max(链上, 启发式)
  const riskScore = clampScore(Math.max(current.riskScore, heuristicScore));
  // 等级同样只升不降：分数推出的等级与链上已存等级取高者
  const riskTier = Math.min(
    MAX_RISK_TIER,
    Math.max(scoreToTier(riskScore), current.riskTier)
  );
  // 制裁标志只升不降：链上已制裁 → 保持 true；链上未制裁 → 保持 false
  // （启发式命中本身不构成制裁依据，见 R1-015②：发送方只走档案更新 + 人工复核）
  const sanctioned = current.sanctioned === true;
  // 标签只增不删：链上标签优先保留
  const tags = mergeTags(current.tags, heuristicTags);
  return { riskScore, riskTier, sanctioned, tags };
}

/**
 * 识别链上「频率限制」revert。
 * 合约单地址 updateRiskProfile 路径不做预检（只有 batchUpdateRiskProfiles 预检，
 * RiskRegistry.sol:307-313），1 小时内二次写会 revert UpdateTooFrequent
 * （RiskRegistry.sol:344-347）——必须显式识别，否则会伪装成一次普通写失败。
 */
function isUpdateTooFrequentError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const candidate = err as {
    revert?: { name?: string; signature?: string };
    shortMessage?: string;
    message?: string;
    data?: unknown;
    info?: { error?: { message?: string; data?: unknown } };
  };
  if (candidate.revert?.name === 'UpdateTooFrequent') return true;

  const dataValues = [candidate.data, candidate.info?.error?.data].filter(
    (value): value is string => typeof value === 'string'
  );
  if (dataValues.some((data) => UPDATE_TOO_FREQUENT_SELECTORS.includes(data.slice(0, 10).toLowerCase()))) {
    return true;
  }

  const text = [
    candidate.shortMessage,
    candidate.message,
    candidate.revert?.signature,
    candidate.info?.error?.message,
  ]
    .filter((part): part is string => typeof part === 'string')
    .join(' ');
  return /UpdateTooFrequent/i.test(text);
}

export class RiskPusher {
  private provider: ethers.JsonRpcProvider;
  private signer: Wallet;
  private guardContract: Contract;
  private riskRegistryContract: Contract;
  /* [AUDIT FIX 2026-09-17 R1-015③] 推送串行化队列：事件回调并发触发时
     多笔交易同 nonce 竞争会导致部分交易失败静默丢失。链式 Promise 保证
     同一 signer 的链上写操作按序发送。 */
  private queue: Promise<void> = Promise.resolve();

  constructor(private config: PusherConfig) {
    this.provider = new ethers.JsonRpcProvider(config.rpcUrl);
    this.signer = new Wallet(config.privateKey, this.provider);

    this.guardContract = new Contract(
      config.guardAddress,
      GUARD_ABI,
      this.signer
    );

    this.riskRegistryContract = new Contract(
      config.riskRegistryAddress,
      RISK_REGISTRY_ABI,
      this.signer
    );
  }

  async pushHighRisk(
    address: string,
    riskScore: number,
    reason: string,
    /* [AUDIT FIX 2026-09-17 R1-015②] 是否允许直写制裁缓存。
       启发式命中只证明「与风险对象发生过交互」：对 tx.to（接收方/对手方）
       成立时可升级制裁；对 tx.from（发送方）不得仅凭一次命中永久标记——
       发送方一律走低级档案更新 + 人工复核日志。
       注意：该开关只约束 Guard 的 sanctionedCache，与 RiskRegistry 档案写入
       无关——链上档案写入另有单调约束（见 mergeRiskProfile）。 */
    allowSanction: boolean = false,
    /* [P2-5 FIX] 命中规则的处置级别。默认 'WARN' —— 未显式声明 BLOCK 的调用方
       一律不得直写制裁缓存（保守默认，避免外部调用方仅凭分数阈值触发制裁）。 */
    action: RuleAction = 'WARN'
  ): Promise<void> {
    // [R1-015③] 串行化：排队执行，避免并发 nonce 冲突
    const task = this.queue.then(() =>
      this._push(address, riskScore, reason, allowSanction, action)
    );
    this.queue = task.catch(() => {
      /* 单个失败不阻断队列 */
    });
    return task;
  }

  private async _push(
    address: string,
    riskScore: number,
    reason: string,
    allowSanction: boolean,
    action: RuleAction
  ): Promise<void> {
    console.log(`🚨 Pushing high risk: ${address} | Score: ${riskScore} | ${reason}`);

    try {
      /* [P2-5 FIX] 原判定只看分数阈值（riskScore >= 100 && allowSanction），detector
         为每条规则声明的 action 从无读取处 → 高分的 WARN 级规则与低分的 BLOCK 级规则
         在推送侧不可区分。现要求「满分 + BLOCK 级 + 已授权」三者同时成立才直写制裁缓存：
         对当前规则集行为不变（唯一满分规则 tornado_cash_mixer 即 BLOCK），但今后新增的
         WARN 级满分规则不会再被自动制裁。 */
      if (riskScore >= 100 && action === 'BLOCK' && allowSanction) {
        // 制裁地址 → 直接更新 Guard 缓存
        const tx = await this.guardContract.updateSanctionedCache(address, true);
        const receipt = await tx.wait();
        if (!receipt || receipt.status !== 1) throw new Error(`Transaction failed: ${tx.hash}`);
        console.log(`✅ Sanctioned cache updated: ${tx.hash}`);
      } else {
        if (riskScore >= 100 && action === 'BLOCK' && !allowSanction) {
          // [R1-015②] 满分命中但未授权制裁（发送方）：进入待人工复核日志
          console.warn(
            `⚠️ REVIEW REQUIRED: heuristic score=100 hit on sender ${address} — NOT auto-sanctioned (${reason})`
          );
        }

        // [P0 FIX 2026-12-08] 写链前先读链上档案，与启发式结果做单调合并。
        // 没有这一步，一次启发式命中就会清掉链上标签、抹掉制裁标记、
        // 并把链上分数压低（BLOCK → WARN）。
        const current = await this._readOnChainProfile(address);
        const merged = mergeRiskProfile(current, riskScore);

        // 频率限制预检：单地址 updateRiskProfile 路径不预检，1 小时内的二次写
        // 会被合约 revert UpdateTooFrequent。这里与 batchUpdateRiskProfiles 的
        // skip-and-continue 语义对齐（RiskRegistry.sol:307-313），
        // 避免把「频率限制」伪装成一次普通写失败。
        const now = await this._chainTimestamp();
        if (current.exists && now - current.lastUpdated < MIN_UPDATE_INTERVAL_SECONDS) {
          const retryIn = MIN_UPDATE_INTERVAL_SECONDS - (now - current.lastUpdated);
          console.warn(
            `⏭️ SKIP (update too frequent): ${address} | last updated ${current.lastUpdated}, retry in ${retryIn}s`
          );
          return;
        }

        // 高风险 → 更新 RiskRegistry（单调：只升不降）
        const tx = await this.riskRegistryContract.updateRiskProfile(
          address,
          merged.riskScore,
          merged.riskTier,
          merged.tags,
          merged.sanctioned
        );
        const receipt = await tx.wait();
        if (!receipt || receipt.status !== 1) throw new Error(`Transaction failed: ${tx.hash}`);
        console.log(`✅ Risk profile updated: ${tx.hash}`);
      }
    } catch (err) {
      // 频率限制在「读链上档案」与「写链」之间发生竞态时仍可能 revert ——
      // 显式识别并按跳过处理，不当作普通失败抛出。
      if (isUpdateTooFrequentError(err)) {
        console.warn(`⏭️ SKIP (UpdateTooFrequent): ${address} — ${errorMessage(err)}`);
        return;
      }
      console.error(`❌ Failed to push risk for ${address}:`, err);
      throw err;
    }
  }

  /**
   * 读取链上当前风险档案（RiskRegistry.getProfile）。
   * 读失败一律「失败关闭」：无法确认链上状态时无法保证写入单调，
   * 宁可拒绝本次推送，也不能盲写——盲写正是该 P0 缺陷的成因。
   */
  private async _readOnChainProfile(address: string): Promise<OnChainRiskProfile> {
    let raw: unknown;
    let readFailed = false;
    let readError: unknown = null;
    try {
      raw = await this.riskRegistryContract.getProfile(address);
    } catch (err) {
      readFailed = true;
      readError = err;
    }
    if (readFailed) {
      throw new Error(
        `Failed to read on-chain risk profile for ${address}; refusing to write ` +
          `(cannot guarantee a monotonic, escalate-only update): ${errorMessage(readError)}`
      );
    }

    const fields = (raw ?? []) as ArrayLike<unknown>;
    const rawTags = fields[7];
    const tags: string[] = Array.isArray(rawTags)
      ? rawTags.map((tag: unknown) => String(tag))
      : [];
    return {
      riskScore: toNumber(fields[0]),
      riskTier: toNumber(fields[3]),
      sanctioned: fields[5] === true,
      exists: fields[6] === true,
      lastUpdated: toNumber(fields[2]),
      tags,
    };
  }

  /** 当前链上时间（用于 1 小时频率限制的本地预检）；读块失败退回本地时钟。 */
  private async _chainTimestamp(): Promise<number> {
    try {
      const block = await this.provider.getBlock('latest');
      const timestamp = block ? toNumber(block.timestamp) : 0;
      if (timestamp > 0) return timestamp;
    } catch {
      /* 退回本地时钟 */
    }
    return Math.floor(Date.now() / 1000);
  }

  async pushBatch(risks: Array<{ address: string; score: number; reason: string }>): Promise<void> {
    /* [AUDIT FIX 2026-09-17 R1-015①] 注释与实现对齐：当前为单私钥逐条直推
       （经串行队列），不是多签/时间锁执行——原注释是虚假声明。
       [P0 FIX 2026-12-08] 本路径 allowSanction 默认 false，
       过去恒走「覆盖写链」分支；现统一经 _push 的单调合并写链。 */
    console.log(`📦 Batch push: ${risks.length} addresses`);

    for (const risk of risks) {
      await this.pushHighRisk(risk.address, risk.score, risk.reason);
    }
  }

  /**
   * [P2-5 FIX] 推送阈值改为公开只读访问器。
   *
   * 原实现在 startPusher 里用 `pusher['config'].highConfidenceThreshold` 绕过
   * TypeScript 的 private 检查读取本应私有的字段，并带 `?? 80` 死代码
   * （PusherConfig.highConfidenceThreshold 是必填字段，src/index.ts 已校验 0–100）。
   */
  get highConfidenceThreshold(): number {
    return this.config.highConfidenceThreshold;
  }

  /** Wait for accepted writes during graceful shutdown without exposing the queue. */
  async drain(): Promise<void> {
    await this.queue;
  }
}

export async function startPusher(
  watcher: MempoolWatcher,
  detector: DetectionEngine,
  pusher: RiskPusher
): Promise<void> {
  watcher.on('transaction', (tx) => {
    const result = detector.evaluate(tx);

    // [AUDIT FIX 2026-09-18 R3-W5] 原硬编码 80，配置的 highConfidenceThreshold 从未被读取
    // [P2-5 FIX] 改为公开访问器读取，并删除 `?? 80` 死代码。
    if (result.matched && result.riskScore >= pusher.highConfidenceThreshold) {
      // 高置信度 → 立即推送
      /* [AUDIT FIX 2026-09-17 R1-015②] from/to 区分处置：
         to（对手方）允许满分直写制裁缓存；from（发送方）只允许档案更新，
         满分命中转人工复核，不再一次启发式命中即永久标记制裁。
         [P0 FIX 2026-12-08] 发送方（以及任何 allowSanction=false 的推送）写链前
         必须先读链上档案并做单调合并，否则一次启发式命中即可抹掉链上的
         制裁标记与标签，把 PreTransactionGuard 的 BLOCK 降级为 WARN。 */
      if (tx.to) {
        void pusher
          .pushHighRisk(tx.to, result.riskScore, result.reason, true, result.action)
          .catch((error) => console.error(`Failed to push counterparty risk for ${tx.to}:`, error));
      }
      if (tx.from) {
        void pusher
          .pushHighRisk(tx.from, result.riskScore, result.reason, false, result.action)
          .catch((error) => console.error(`Failed to push sender risk for ${tx.from}:`, error));
      }
    }
  });

  console.log('🚀 Risk pusher started');
}
