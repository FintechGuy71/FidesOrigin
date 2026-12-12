import { MempoolTx, DetectionResult, RuleAction } from './watcher';
import { ethers } from 'ethers';

// 已知风险地址/合约
/* [AUDIT FIX 2026-09-17 R1-013] 第二个地址原含非法字符 'V'
   （...053324V31a），非十六进制 → 该混币池地址永远匹配不到，
   tornado_cash_mixer 规则对其失效。已更正为 ...053324c31a，
   并增加启动自检（非法地址直接抛错，避免静默失效）。 */
const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

function validatedAddresses(list: string[], label: string): string[] {
  for (const a of list) {
    if (!ADDRESS_RE.test(a)) {
      throw new Error(`[detector] ${label} 含非法地址: ${a}`);
    }
  }
  return list.map((a) => a.toLowerCase());
}

const TORNADO_CASH_ADDRESSES = validatedAddresses(
  ['0x722122dF12D4e14e13Ac3b6895a86e84145b6967', '0xd90e2f925DA726b50C4Ed8D0Fb90Ad053324c31a'],
  'TORNADO_CASH_ADDRESSES'
);

const KNOWN_LENDING_POOLS = validatedAddresses(
  [
    '0x87870Bca3F3fD6335C3F4ce8392D69350B4fA4E2', // Aave V3
    '0x7d2768dE32b0b80b7a3454c06BdAc94A69DDc7A9', // Aave V2
  ],
  'KNOWN_LENDING_POOLS'
);

/**
 * [P2-1 FIX] 闪电贷入口选择器集合（calldata 前 4 字节，小写含 0x）。
 *
 * 原实现用 `tx.data.toLowerCase().includes('flashloan')` 做明文子串匹配：
 * calldata 是十六进制串，而 'l' / 'o' / 'a' / 'n' 都不是十六进制字符 →
 * 该分支**恒为 false**，整条规则实际只剩 `0xab9c4b5d` 一条选择器判断在起作用。
 *
 * 现改为对 `tx.data.slice(0, 10)` 做集合匹配。集合内容已用 keccak256 逐条核实：
 *   0xab9c4b5d = flashLoan(address,address[],uint256[],uint256[],address,bytes,uint16)
 *                —— Aave V2 / V3 Pool.flashLoan
 *   0x42b0b77c = flashLoanSimple(address,address,uint256,bytes,uint16)
 *                —— Aave V2 / V3 Pool.flashLoanSimple
 * 审查报告称「0xab9c4b5d 未核实属于任何已部署合约」——本次已核实其确为 Aave
 * 闪电贷入口选择器；未核实的签名一律不加入本集合。
 */
const FLASH_LOAN_SELECTORS = new Set(['0xab9c4b5d', '0x42b0b77c']);

function selectorOf(data: string): string {
  return typeof data === 'string' ? data.slice(0, 10).toLowerCase() : '';
}

type RuleFn = (tx: MempoolTx) => boolean;

interface RuleDef {
  name: string;
  indicators: RuleFn[];
  riskScore: number;
  action: RuleAction;
}

/** [P2-1 FIX] 判定为「命中」的最低分；低于此分的部分命中只影响 confidence。 */
const MATCH_THRESHOLD = 50;

/** [P2-2 FIX] 行为分析跟踪的地址数上限。 */
const MAX_TRACKED_ADDRESSES = 100000;

export const RULES: RuleDef[] = [
  {
    name: 'flash_loan_attack',
    indicators: [
      (tx) => tx.value === BigInt(0) && tx.data.length > 500,
      // [P2-1 FIX] 明文子串匹配恒为 false → 改为 4 字节选择器集合匹配。
      (tx) => FLASH_LOAN_SELECTORS.has(selectorOf(tx.data)),
      (tx) => KNOWN_LENDING_POOLS.some((p) => tx.to?.toLowerCase() === p),
    ],
    riskScore: 95,
    action: 'BLOCK',
  },
  {
    name: 'tornado_cash_mixer',
    // [AUDIT FIX 2026-09-18 R3-W6] 原要求「命中地址 AND value>1ETH」双条件 →
    // 0.1 ETH 档小额存款全部漏检。命中受制裁混币器地址本身即高危。
    indicators: [(tx) => TORNADO_CASH_ADDRESSES.some((a) => tx.to?.toLowerCase() === a)],
    riskScore: 100,
    action: 'BLOCK',
  },
  {
    name: 'suspicious_contract_creation',
    indicators: [
      (tx) => tx.to === null, // 合约创建
      (tx) => tx.data.length < 200, // 极小合约
    ],
    riskScore: 70,
    action: 'WARN',
  },
  {
    name: 'high_gas_price',
    indicators: [(tx) => tx.gasPrice > ethers.parseUnits('500', 'gwei')],
    riskScore: 60,
    action: 'WARN',
  },
];

export class DetectionEngine {
  private txHistory: Map<string, { entries: { t: number; value: bigint }[] }> = new Map();

  evaluate(tx: MempoolTx): DetectionResult {
    const matchedPatterns: string[] = [];
    let maxScore = 0;
    let maxConfidence = 0;
    let action: RuleAction = 'WARN';

    for (const rule of RULES) {
      let matchCount = 0;
      for (const fn of rule.indicators) {
        try {
          if (fn(tx)) matchCount += 1;
        } catch (err) {
          /* [P2-1 FIX] 原实现 `catch { return false; }` 把指标异常静默当作「未命中」，
             规则失效不留任何痕迹。改为记录后按未命中处理：判定不变，但可观测。 */
          console.warn(
            `[detector] indicator error in rule ${rule.name}: ` +
              (err instanceof Error ? err.message : String(err))
          );
        }
      }

      if (matchCount === 0) continue;

      const fullyMatched = matchCount === rule.indicators.length;
      /* [P2-1 FIX] 原实现用 `matchCount === rule.indicators.length` 判定命中：
         多指标规则要求**全部命中**才给分 —— flash_loan_attack 需要「value==0 且
         data>500 字节」「选择器匹配」「对手方是 Aave 池」三者同时成立，任意一项不满足
         整条规则即失效。现改为按命中比例加权；全部命中才取规则满分。 */
      const score = fullyMatched
        ? rule.riskScore
        : Math.round((rule.riskScore * matchCount) / rule.indicators.length);
      // 部分命中一律降级为 WARN：只有完整命中才允许 BLOCK 级处置。
      const ruleAction: RuleAction = fullyMatched ? rule.action : 'WARN';
      const confidence = fullyMatched ? 100 : (matchCount / rule.indicators.length) * 50;

      if (score > maxScore) {
        maxScore = score;
        action = ruleAction;
      } else if (score === maxScore && ruleAction === 'BLOCK') {
        action = 'BLOCK';
      }
      if (confidence > maxConfidence) maxConfidence = confidence;
      // 只有达到判定阈值的规则才计入 patterns，保证 patterns 非空 ⟺ matched。
      if (score >= MATCH_THRESHOLD) matchedPatterns.push(rule.name);
    }

    // 行为分析: 快速资金转移
    const behaviorResult = this._checkBehavior(tx);
    if (behaviorResult.score > maxScore) {
      maxScore = behaviorResult.score;
      // 行为分析不是规则命中，没有 BLOCK 语义 → 保守取 WARN。
      action = 'WARN';
      matchedPatterns.push(...behaviorResult.patterns);
    }

    return {
      matched: maxScore >= MATCH_THRESHOLD,
      confidence: maxConfidence,
      riskScore: maxScore,
      patterns: matchedPatterns,
      reason:
        matchedPatterns.length > 0
          ? `Matched: ${matchedPatterns.join(', ')}`
          : 'No patterns matched',
      action,
    };
  }

  /** 行为分析当前跟踪的地址数（可观测性；供测试与运维指标使用）。 */
  getTrackedAddressCount(): number {
    return this.txHistory.size;
  }

  private _checkBehavior(tx: MempoolTx): { score: number; patterns: string[] } {
    const from = tx.from.toLowerCase();
    const now = Date.now();
    const WINDOW_MS = 3600000; // 1 小时滑动窗口

    /* [AUDIT FIX 2026-09-18 R3-W4] 只交易一次的地址条目永久驻留（空桶清理只在
       同地址再次 evaluate 时发生）→ 长跑内存缓涨。容量上限 + 最老键淘汰。
       [P2-2 FIX] 原实现是「一次调用只删一个键」，而每次 evaluate 至少新增一个键 →
       上限永远被顶住、淘汰永远滞后。改为 while 循环，并保证调用后 size <= 上限。 */
    while (this.txHistory.size >= MAX_TRACKED_ADDRESSES) {
      const oldest = this.txHistory.keys().next().value;
      if (oldest === undefined) break;
      this.txHistory.delete(oldest);
    }

    /* [P2-2 FIX] 空桶清理移到 push 之前。原实现在 push 之后过滤，而刚 push 的 entry
       时间戳就是 now → 过滤器必然保留它 → `entries.length === 0` 恒为 false，
       该删除分支不可达。先对已过期桶做过滤并回收，再决定是否新建。 */
    const existing = this.txHistory.get(from);
    if (existing) {
      existing.entries = existing.entries.filter((e) => now - e.t < WINDOW_MS);
      if (existing.entries.length === 0) {
        this.txHistory.delete(from); // 防内存无界增长
      }
    }
    if (!this.txHistory.has(from)) {
      this.txHistory.set(from, { entries: [] });
    }

    const history = this.txHistory.get(from) as { entries: { t: number; value: bigint }[] };
    // [R1-014] 时间戳与金额同窗口过期；窗口内量额实时重算
    history.entries.push({ t: now, value: tx.value });

    const windowVolume = history.entries.reduce((sum, e) => sum + e.value, BigInt(0));

    const patterns: string[] = [];
    let score = 0;

    // 每小时超过10笔交易
    if (history.entries.length > 10) {
      patterns.push('rapid_transactions');
      score = Math.max(score, 75);
    }

    // 每小时（滑动窗口）超过100ETH交易量
    if (windowVolume > ethers.parseEther('100')) {
      patterns.push('high_volume');
      score = Math.max(score, 70);
    }

    return { score, patterns };
  }
}
