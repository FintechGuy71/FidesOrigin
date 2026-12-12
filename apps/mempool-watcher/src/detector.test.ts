import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DetectionEngine, RULES } from './detector';
import type { MempoolTx } from './watcher';

const AAVE_V3 = '0x87870Bca3F3fD6335C3F4ce8392D69350B4fA4E2';
const AAVE_V2 = '0x7d2768dE32b0b80b7a3454c06BdAc94A69DDc7A9';
const TORNADO = '0x722122dF12D4e14e13Ac3b6895a86e84145b6967';
const RANDOM = '0x' + 'cc'.repeat(20);

function tx(overrides: Partial<MempoolTx> = {}): MempoolTx {
  return {
    hash: '0x' + '11'.repeat(32),
    from: '0x' + 'aa'.repeat(20),
    to: RANDOM,
    value: BigInt(0),
    gasPrice: BigInt(1_000_000_000),
    gasLimit: BigInt(21000),
    data: '0x',
    nonce: 0,
    chainId: 1,
    timestamp: Date.now(),
    ...overrides,
  };
}

/** 4 字节选择器 + 足够长的 calldata（> 500 字符）。 */
function longCalldata(selector: string): string {
  return selector + '00'.repeat(300);
}

describe('DetectionEngine — flash_loan_attack 选择器匹配（P2-1）', () => {
  it('Aave flashLoan 选择器 + 借贷池 + value==0 + 长 calldata → 完整命中 95 / BLOCK', () => {
    const engine = new DetectionEngine();
    const r = engine.evaluate(
      tx({ to: AAVE_V3, data: longCalldata('0xab9c4b5d'), value: BigInt(0) })
    );
    expect(r.matched).toBe(true);
    expect(r.riskScore).toBe(95);
    expect(r.confidence).toBe(100);
    expect(r.action).toBe('BLOCK');
    expect(r.patterns).toEqual(['flash_loan_attack']);
  });

  it('flashLoanSimple 选择器（0x42b0b77c）同样命中', () => {
    const engine = new DetectionEngine();
    const r = engine.evaluate(
      tx({ to: AAVE_V2, data: longCalldata('0x42b0b77c'), value: BigInt(0) })
    );
    expect(r.riskScore).toBe(95);
    expect(r.action).toBe('BLOCK');
  });

  it('回归：明文子串匹配已彻底移除（ASCII "flashloan" 不得再被当作命中）', () => {
    // 原实现 `tx.data.toLowerCase().includes('flashloan')` 对本输入为 true；
    // 十六进制 calldata 里永远不可能出现 'l'/'o'/'a'/'n'，故该分支在真实数据上恒为 false。
    // 现在只认 4 字节选择器 → 本输入只满足 2/3 指标。
    const engine = new DetectionEngine();
    const ascii = '0x' + 'flashloan'.repeat(80);
    const r = engine.evaluate(tx({ to: AAVE_V3, data: ascii, value: BigInt(0) }));
    expect(r.riskScore).toBe(63);
    expect(r.action).toBe('WARN');
    expect(r.confidence).toBeCloseTo((2 / 3) * 50, 5);
  });

  it('部分命中按比例加权，且降级为 WARN（2/3 → 63）', () => {
    const engine = new DetectionEngine();
    const r = engine.evaluate(
      tx({ to: RANDOM, data: longCalldata('0xab9c4b5d'), value: BigInt(0) })
    );
    expect(r.matched).toBe(true);
    expect(r.riskScore).toBe(63);
    expect(r.action).toBe('WARN');
    expect(r.confidence).toBeCloseTo((2 / 3) * 50, 5);
  });

  it('低于判定阈值的部分命中不计入 patterns（1/3 → 32，matched=false）', () => {
    const engine = new DetectionEngine();
    const r = engine.evaluate(
      // data 长度取 210：> 200（不触发 suspicious_contract_creation 的「极小合约」指标）
      // 且 < 500（不触发 flash_loan 的「长 calldata」指标），以隔离出 1/3 命中。
      tx({ to: RANDOM, data: '0xab9c4b5d' + '00'.repeat(100), value: BigInt(1) })
    );
    expect(r.matched).toBe(false);
    expect(r.riskScore).toBe(32);
    expect(r.patterns).toEqual([]);
    expect(r.reason).toBe('No patterns matched');
  });
});

describe('DetectionEngine — 其余规则与 action 语义（P2-1 / P2-5）', () => {
  it('tornado_cash_mixer 完整命中 → 100 / BLOCK', () => {
    const engine = new DetectionEngine();
    const r = engine.evaluate(tx({ to: TORNADO, value: BigInt(5) }));
    expect(r.riskScore).toBe(100);
    expect(r.action).toBe('BLOCK');
    expect(r.patterns).toEqual(['tornado_cash_mixer']);
  });

  it('suspicious_contract_creation 完整命中 → 70 / WARN', () => {
    const engine = new DetectionEngine();
    const r = engine.evaluate(tx({ to: null, data: '0x' + '00'.repeat(50) }));
    expect(r.riskScore).toBe(70);
    expect(r.action).toBe('WARN');
    expect(r.patterns).toEqual(['suspicious_contract_creation']);
  });

  it('suspicious_contract_creation 仅 to==null → 35，不判定命中', () => {
    const engine = new DetectionEngine();
    const r = engine.evaluate(tx({ to: null, data: longCalldata('0xdeadbeef') }));
    expect(r.matched).toBe(false);
    expect(r.riskScore).toBe(35);
    expect(r.patterns).toEqual([]);
  });

  it('high_gas_price → 60 / WARN', () => {
    const engine = new DetectionEngine();
    const r = engine.evaluate(tx({ gasPrice: BigInt(600_000_000_000) }));
    expect(r.riskScore).toBe(60);
    expect(r.action).toBe('WARN');
  });

  it('指标抛错时记录告警而不是静默当作未命中（P2-1）', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const savedLength = RULES.length;
    RULES.push({
      name: 'throwing_rule',
      indicators: [
        () => {
          throw new Error('boom');
        },
      ],
      riskScore: 90,
      action: 'BLOCK',
    });
    try {
      const engine = new DetectionEngine();
      const r = engine.evaluate(tx());
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('indicator error in rule throwing_rule: boom')
      );
      // 异常按未命中处理，判定不变。
      expect(r.matched).toBe(false);
    } finally {
      RULES.length = savedLength;
      warnSpy.mockRestore();
    }
  });
});

describe('DetectionEngine — 行为分析容量与窗口（P2-2）', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('窗口内 11 笔触发 rapid_transactions；窗口过期后重新计数', () => {
    const engine = new DetectionEngine();
    const from = '0x' + 'dd'.repeat(20);
    let last = engine.evaluate(tx({ from }));
    for (let i = 0; i < 10; i++) last = engine.evaluate(tx({ from }));
    expect(last.patterns).toContain('rapid_transactions');
    expect(last.riskScore).toBe(75);
    // 行为分析没有 BLOCK 语义 → 保守取 WARN。
    expect(last.action).toBe('WARN');

    // 推进 2 小时（窗口 1 小时）后再评估：过期条目必须被清掉，不得累加。
    vi.setSystemTime(new Date('2026-01-01T02:00:00Z'));
    const after = engine.evaluate(tx({ from }));
    expect(after.patterns).not.toContain('rapid_transactions');
  });

  it('容量上限以 while 淘汰生效：跟踪地址数不超过 100000', () => {
    const engine = new DetectionEngine();
    for (let i = 0; i < 100_010; i++) {
      const addr = '0x' + i.toString(16).padStart(40, '0');
      engine.evaluate(tx({ from: addr }));
    }
    // 原实现是「一次调用只删一个键」→ 上限被顶在 100001；while 版本严格 <= 100000。
    expect(engine.getTrackedAddressCount()).toBeLessThanOrEqual(100_000);
  }, 120_000);
});
