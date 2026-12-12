import { ethers, Contract, JsonRpcProvider } from 'ethers';

/**
 * [P0-1 FIX] 链上 Action 枚举（IPreTransactionGuard.Action：ALLOW / WARN / BLOCK）。
 *
 * 刻意使用 const object 而非 TS `enum`：
 * - 运行时取值与原 string enum 完全一致（'ALLOW' / 'WARN' / 'BLOCK'），`Action.BLOCK` 等用法不变；
 * - `export enum` 属于 non-erasable syntax，Node 的 type stripping 无法直接加载本 .ts 文件，
 *   而 examples/demo.js 需要直接 import 本 TS 源文件；
 * - 保留同名 type alias，`Action` 仍可直接作为类型使用。
 */
export const Action = {
  ALLOW: 'ALLOW',
  WARN: 'WARN',
  BLOCK: 'BLOCK',
} as const;
export type Action = (typeof Action)[keyof typeof Action];

/**
 * [P0-1 FIX] 对外风险评估结构，与链上 IPreTransactionGuard.RiskAssessment 逐字段对应：
 * action / riskScore / confidence / reason / assessmentTime / sanctioned（共 6 个字段）。
 *
 * 原 SDK 声明的 category / tags / merkleRoot 在链上并不存在（且 category 占了链上 confidence 的字位），
 * 已全部删除；链上的 sanctioned 此前在 SDK 侧没有任何承载，现已补上。
 */
export interface RiskAssessment {
  action: Action;
  riskScore: number;
  confidence: number;
  reason: string;
  assessmentTime: number;
  sanctioned: boolean;
}

export interface TransactionRequest {
  from: string;
  to: string;
  value?: string;
  token?: string;
  data?: string;
  chainId?: number;
}

interface CacheEntry {
  assessment: RiskAssessment;
  timestamp: number;
}

type NumericValue = bigint | number | string;

/** 链上 RiskAssessment 的原始解码形态（6 字段，顺序与合约一致）。 */
interface OnchainRiskAssessment {
  action: NumericValue;
  riskScore: NumericValue;
  confidence: NumericValue;
  reason: string;
  assessmentTime: NumericValue;
  sanctioned: boolean;
}

/**
 * [P0-1 FIX] 规范 ABI —— 逐字对应 IPreTransactionGuard.sol / PreTransactionGuard.sol。
 *
 * 原先声明的是 8 分量 tuple（action/riskScore/category/tags/confidence/reason/merkleRoot/assessmentTime），
 * 而链上只返回 6 分量 struct：解码必然抛 BUFFER_OVERRUN，assessAddress/checkTransaction/intercept 100% 失败。
 */
const RISK_ASSESSMENT_COMPONENTS = [
  { name: 'action', type: 'uint8' },
  { name: 'riskScore', type: 'uint256' },
  { name: 'confidence', type: 'uint256' },
  { name: 'reason', type: 'string' },
  { name: 'assessmentTime', type: 'uint256' },
  { name: 'sanctioned', type: 'bool' },
] as const;

const TRANSACTION_INTENT_COMPONENTS = [
  { name: 'from', type: 'address' },
  { name: 'to', type: 'address' },
  { name: 'value', type: 'uint256' },
  { name: 'token', type: 'address' },
  { name: 'data', type: 'bytes' },
  { name: 'chainId', type: 'uint256' },
] as const;

export const GUARD_ABI = [
  {
    inputs: [{ name: 'addr', type: 'address' }],
    name: 'assessAddress',
    outputs: [{ components: RISK_ASSESSMENT_COMPONENTS, name: '', type: 'tuple' }],
    stateMutability: 'view',
    type: 'function',
  },
  {
    inputs: [{ components: TRANSACTION_INTENT_COMPONENTS, name: 'intent', type: 'tuple' }],
    name: 'assessTransaction',
    outputs: [{ components: RISK_ASSESSMENT_COMPONENTS, name: '', type: 'tuple' }],
    stateMutability: 'view',
    type: 'function',
  },
  {
    inputs: [{ name: 'addrs', type: 'address[]' }],
    name: 'assessBatch',
    outputs: [{ components: RISK_ASSESSMENT_COMPONENTS, name: 'results', type: 'tuple[]' }],
    stateMutability: 'view',
    type: 'function',
  },
  {
    inputs: [],
    name: 'currentMerkleRoot',
    outputs: [{ name: '', type: 'bytes32' }],
    stateMutability: 'pure',
    type: 'function',
  },
  {
    inputs: [{ name: '', type: 'address' }],
    name: 'sanctionedCache',
    outputs: [{ name: '', type: 'bool' }],
    stateMutability: 'view',
    type: 'function',
  },
  {
    inputs: [{ name: 'addr', type: 'address' }, { name: 'sanctioned', type: 'bool' }],
    name: 'updateSanctionedCache',
    outputs: [],
    stateMutability: 'nonpayable',
    type: 'function',
  },
  {
    inputs: [],
    name: 'blockThreshold',
    outputs: [{ name: '', type: 'uint256' }],
    stateMutability: 'view',
    type: 'function',
  },
  {
    inputs: [],
    name: 'warnThreshold',
    outputs: [{ name: '', type: 'uint256' }],
    stateMutability: 'view',
    type: 'function',
  },
  {
    inputs: [{ name: 't', type: 'uint256' }],
    name: 'setBlockThreshold',
    outputs: [],
    stateMutability: 'nonpayable',
    type: 'function',
  },
  {
    inputs: [{ name: 't', type: 'uint256' }],
    name: 'setWarnThreshold',
    outputs: [],
    stateMutability: 'nonpayable',
    type: 'function',
  },
] as const;

/** 旧入口 src/index.js 导出的 ABI 名称，保留向后兼容。 */
export const FIDES_GUARD_ABI = GUARD_ABI;

/**
 * [P3-4 FIX] PreTransactionGuard 的各网络部署地址。
 *
 * 原 `hardhat` 值 `0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512` **不是** Guard 合约：
 * 在 `apps/contracts/deployments/hardhat-latest.json` 中它是 **RiskRegistry 的 UUPS 代理
 * 地址**。以该地址调用 `assessAddress` 必然 revert（该地址上没有此函数），而原注释
 * 「Hardhat local / Sepolia testnet addresses」使它看起来像一个可用的 Guard 地址。
 *
 * PreTransactionGuard 在本仓库**没有任何部署记录**（见 findings/25 的 P0-E），
 * 因此两个网络都置 null —— 不编造地址。集成方必须显式传入真实 Guard 地址。
 * 注意：这是公开 API 的类型加宽（`hardhat: string` → `string | null`），
 * 读取方需补空值判断；但旧值本身是错的，任何依赖它的调用方原本就必然 revert。
 */
export const GUARD_ADDRESSES: { hardhat: string | null; sepolia: string | null } = {
  hardhat: null,
  sepolia: '0xf91Aa2Cf580deCee5e17c456a447b62BD5fe7977',
};

const CACHE_TTL = 60 * 60 * 1000; // 1 hour

export class FidesGuardError extends Error {
  // [P0-3 FIX] 原实现用了 TS 参数属性（constructor(public assessment: ...)），
  // 属于 non-erasable syntax —— Node 的 type stripping 无法加载本文件，
  // 而 examples/demo.js 需要直接 import 本 TS 源文件。改为显式字段，语义完全一致。
  assessment: RiskAssessment;

  constructor(assessment: RiskAssessment) {
    super(`Transaction blocked: ${assessment.reason} (score: ${assessment.riskScore})`);
    this.name = 'FidesGuardError';
    this.assessment = assessment;
  }
}

export class FidesGuard {
  private provider: JsonRpcProvider;
  private guardContract: Contract;
  private localCache: Map<string, CacheEntry> = new Map();
  private cacheEnabled: boolean;

  constructor(rpcUrl: string, guardAddress: string, options: { cacheEnabled?: boolean } = {}) {
    this.provider = new JsonRpcProvider(rpcUrl);
    this.guardContract = new Contract(guardAddress, GUARD_ABI, this.provider);
    this.cacheEnabled = options.cacheEnabled !== false;
  }

  /**
   * 评估单一地址风险
   */
  async assessAddress(addr: string): Promise<RiskAssessment> {
    // 本地缓存检查
    if (this.cacheEnabled) {
      const cached = this.localCache.get(addr.toLowerCase());
      if (cached && Date.now() - cached.timestamp < CACHE_TTL) {
        return cached.assessment;
      }
    }

    const result = await this.guardContract.assessAddress.staticCall(addr);
    const assessment = this._parseAssessment(result);

    // 更新缓存
    if (this.cacheEnabled) {
      this.localCache.set(addr.toLowerCase(), {
        assessment,
        timestamp: Date.now(),
      });
    }

    return assessment;
  }

  /**
   * 评估交易风险
   * @dev [H-6 FIX] 缓存键修复：原实现 cacheKey = to_token，忽略 from 与金额——
   *      同一收款方 1 小时内复用首次评估：不同发送方（含受制裁地址）共享结论，
   *      且 maxTxAmount 等金额相关规则完全失效（$10 交易缓存 ALLOW 后，
   *      $10M 同地址交易直接复用）。现键入 from+to+token+value 四要素。
   */
  async checkTransaction(tx: TransactionRequest): Promise<RiskAssessment> {
    const intent = {
      from: tx.from,
      to: tx.to,
      value: tx.value || '0',
      token: tx.token || ethers.ZeroAddress,
      data: tx.data || '0x',
      chainId: tx.chainId || 1,
    };

    // [H-6 FIX] 缓存键包含 from 与金额
    const cacheKey = [
      tx.from?.toLowerCase() ?? '',
      tx.to?.toLowerCase() ?? '',
      tx.token?.toLowerCase() ?? '',
      tx.value ?? '0',
    ].join('_');
    if (this.cacheEnabled && tx.to) {
      const cached = this.localCache.get(cacheKey);
      if (cached && Date.now() - cached.timestamp < CACHE_TTL) {
        return cached.assessment;
      }
    }

    const result = await this.guardContract.assessTransaction.staticCall(intent);
    const assessment = this._parseAssessment(result);

    if (this.cacheEnabled && tx.to) {
      this.localCache.set(cacheKey, {
        assessment,
        timestamp: Date.now(),
      });
    }

    return assessment;
  }

  /**
   * 拦截模式 — BLOCK时抛异常，WARN时返回确认要求
   */
  async intercept(tx: TransactionRequest): Promise<TransactionRequest | null> {
    const assessment = await this.checkTransaction(tx);

    if (assessment.action === Action.BLOCK) {
      throw new FidesGuardError(assessment);
    }

    if (assessment.action === Action.WARN) {
      // 在浏览器环境中，这里可以触发确认对话框
      // Node环境中，返回特殊标记
      console.warn(`⚠️ FidesOrigin Warning: ${assessment.reason} (score: ${assessment.riskScore})`);
    }

    return tx;
  }

  /**
   * 批量评估
   */
  async assessBatch(addresses: string[]): Promise<RiskAssessment[]> {
    return Promise.all(addresses.map((addr) => this.assessAddress(addr)));
  }

  /**
   * 清除缓存
   */
  clearCache(): void {
    this.localCache.clear();
  }

  /**
   * 获取缓存统计
   */
  getCacheStats(): { size: number; keys: string[] } {
    return {
      size: this.localCache.size,
      keys: Array.from(this.localCache.keys()),
    };
  }

  private _parseAssessment(result: OnchainRiskAssessment): RiskAssessment {
    // [L-23 FIX] 枚举越界防御：未知 action 值兜底为 WARN，
    // 不再返回 undefined（原实现 actionMap[3+] 为 undefined 透传给调用方）
    const actionMap = ['ALLOW', 'WARN', 'BLOCK'] as const;
    const actionIdx = Number(result.action);

    return {
      action: actionMap[actionIdx] ?? 'WARN',
      riskScore: Number(result.riskScore),
      confidence: Number(result.confidence),
      reason: result.reason,
      assessmentTime: Number(result.assessmentTime),
      sanctioned: Boolean(result.sanctioned),
    };
  }
}

// 默认导出
export default FidesGuard;
