import { describe, it, expect, vi, afterEach } from 'vitest';
import { AbstractProvider, Interface, JsonRpcProvider, id } from 'ethers';
import { Action, FidesGuard, GUARD_ABI } from './index.ts';
import * as JS_ENTRY from './index.js';

/**
 * 回归测试：SDK ABI 必须与链上 IPreTransactionGuard 逐字一致。
 *
 * 链上真相（apps/contracts/contracts/interfaces/IPreTransactionGuard.sol）：
 *   struct RiskAssessment { Action action; uint256 riskScore; uint256 confidence;
 *                           string reason; uint256 assessmentTime; bool sanctioned; }   // 6 字段
 *   struct TransactionIntent { address from; address to; uint256 value; address token;
 *                              bytes data; uint256 chainId; }                        // 6 字段
 *
 * 修复前 SDK 声明的是 8 分量 tuple（含链上不存在的 category / tags / merkleRoot），
 * 解码链上真实返回值必然抛错；旧 src/index.js 的 assessTransaction 选择器更是与链上不符（调用必然 revert）。
 */

// ── 规范 ABI（独立于 SDK 手写，逐字抄自合约）────────────────────────────────
const CANONICAL_RISK_ASSESSMENT = [
  { name: 'action', type: 'uint8' },
  { name: 'riskScore', type: 'uint256' },
  { name: 'confidence', type: 'uint256' },
  { name: 'reason', type: 'string' },
  { name: 'assessmentTime', type: 'uint256' },
  { name: 'sanctioned', type: 'bool' },
];

// 修复前 SDK 声明的 8 分量版本（链上不存在），仅用于回归断言
const LEGACY_RISK_ASSESSMENT = [
  { name: 'action', type: 'uint8' },
  { name: 'riskScore', type: 'uint256' },
  { name: 'category', type: 'uint8' },
  { name: 'tags', type: 'bytes32[]' },
  { name: 'confidence', type: 'uint256' },
  { name: 'reason', type: 'string' },
  { name: 'merkleRoot', type: 'bytes32' },
  { name: 'assessmentTime', type: 'uint256' },
];

const contractIface = new Interface([
  {
    type: 'function',
    name: 'assessAddress',
    stateMutability: 'view',
    inputs: [{ name: 'addr', type: 'address' }],
    outputs: [{ name: '', type: 'tuple', components: CANONICAL_RISK_ASSESSMENT }],
  },
]);

const legacyIface = new Interface([
  {
    type: 'function',
    name: 'assessAddress',
    stateMutability: 'view',
    inputs: [{ name: 'addr', type: 'address' }],
    outputs: [{ name: '', type: 'tuple', components: LEGACY_RISK_ASSESSMENT }],
  },
]);

/** 链上真实返回值：受制裁地址 → BLOCK / 100 / 100 / "Sanctioned" / ts / sanctioned=true */
const SANCTIONED_RETURN = contractIface.encodeFunctionResult('assessAddress', [
  [2, 100, 100, 'Sanctioned', 1796740000, true],
]);

/** 修复前 8 分量版本的返回值（链上不可能产生） */
const LEGACY_RETURN = legacyIface.encodeFunctionResult('assessAddress', [
  [
    2,
    100,
    3,
    [new Uint8Array(32)],
    100,
    'Sanctioned',
    new Uint8Array(32),
    1796740000,
  ],
]);

const GUARD_ADDRESS = '0x1111111111111111111111111111111111111111';
const RPC_URL = 'http://127.0.0.1:8545';
const ADDR_A = '0x2222222222222222222222222222222222222222';
const ADDR_B = '0x3333333333333333333333333333333333333333';

interface CapturedCall {
  data: string;
}

/**
 * 用假 provider 拦截 eth_call：不发任何网络请求。
 * 直接拦截 provider.call(tx) —— 它正是 Contract.staticCall 的入口，
 * tx.data 里带的就是发往链上的 calldata（含选择器）。
 */
function mockRpc(returnData: string): CapturedCall[] {
  const captured: CapturedCall[] = [];
  const impl = async (tx: { data?: string }) => {
    captured.push({ data: tx?.data ?? '' });
    return returnData;
  };
  vi.spyOn(AbstractProvider.prototype, 'call').mockImplementation(impl as never);
  if (Object.prototype.hasOwnProperty.call(JsonRpcProvider.prototype, 'call')) {
    vi.spyOn(JsonRpcProvider.prototype, 'call').mockImplementation(impl as never);
  }
  return captured;
}

/** 取 tuple 输出的分量名（tuple[] 需要下钻 arrayChildren）。 */
function tupleComponentNames(output: { baseType: string; components: unknown; arrayChildren: unknown }) {
  const target =
    output.baseType === 'array'
      ? (output.arrayChildren as { components: Array<{ name: string }> })
      : (output as { components: Array<{ name: string }> });
  return target.components.map((c) => c.name);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('SDK ABI 与链上 IPreTransactionGuard 一致', () => {
  const iface = new Interface(GUARD_ABI);

  it('assessTransaction 选择器等于链上规范签名算出的选择器', () => {
    const canonical = id('assessTransaction((address,address,uint256,address,bytes,uint256))').slice(0, 10);
    const fromSdk = iface.getFunction('assessTransaction')!.selector;
    expect(fromSdk).toBe(canonical);
    expect(fromSdk).toBe('0xaedda22e');
  });

  it('全部函数选择器都与链上规范签名一致', () => {
    const canonical: Record<string, string> = {
      assessAddress: id('assessAddress(address)'),
      assessTransaction: id('assessTransaction((address,address,uint256,address,bytes,uint256))'),
      assessBatch: id('assessBatch(address[])'),
      currentMerkleRoot: id('currentMerkleRoot()'),
      sanctionedCache: id('sanctionedCache(address)'),
      updateSanctionedCache: id('updateSanctionedCache(address,bool)'),
      blockThreshold: id('blockThreshold()'),
      warnThreshold: id('warnThreshold()'),
      setBlockThreshold: id('setBlockThreshold(uint256)'),
      setWarnThreshold: id('setWarnThreshold(uint256)'),
    };
    for (const [name, hash] of Object.entries(canonical)) {
      expect(iface.getFunction(name)!.selector, name).toBe(hash.slice(0, 10));
    }
  });

  it('assessAddress / assessTransaction / assessBatch 都返回 6 分量 RiskAssessment', () => {
    for (const name of ['assessAddress', 'assessTransaction', 'assessBatch']) {
      const fn = iface.getFunction(name)!;
      const output = fn.outputs[0];
      expect(output.type, name).toBe(name === 'assessBatch' ? 'tuple[]' : 'tuple');
      expect(tupleComponentNames(output as never)).toEqual([
        'action',
        'riskScore',
        'confidence',
        'reason',
        'assessmentTime',
        'sanctioned',
      ]);
    }
  });
});

describe('RiskAssessment 解码', () => {
  const iface = new Interface(GUARD_ABI);

  it('6 字段返回值能通过 SDK 的 ABI 解码且不抛错', () => {
    const decoded = iface.decodeFunctionResult('assessAddress', SANCTIONED_RETURN);
    expect(decoded.length).toBe(1);
    const ra = decoded[0];
    expect(ra.action).toBe(2n);
    expect(ra.riskScore).toBe(100n);
    expect(ra.confidence).toBe(100n);
    expect(ra.reason).toBe('Sanctioned');
    expect(ra.assessmentTime).toBe(1796740000n);
    expect(ra.sanctioned).toBe(true);
  });

  it('旧 8 字段 ABI 无法解码链上真实返回值（修复前 100% 失败的根因）', () => {
    expect(() => legacyIface.decodeFunctionResult('assessAddress', SANCTIONED_RETURN)).toThrow();
  });

  it('旧 8 字段编码与链上格式不兼容，不会被当成同一份结论', () => {
    const legacyDecoded = iface.decodeFunctionResult('assessAddress', LEGACY_RETURN)[0];
    expect(legacyDecoded.confidence).not.toBe(100n);
    expect(legacyDecoded.reason).not.toBe('Sanctioned');
    expect(legacyDecoded.assessmentTime).not.toBe(1796740000n);
  });
});

describe('FidesGuard 端到端（假 provider，无网络请求）', () => {
  it('assessAddress 解出 BLOCK + sanctioned=true', async () => {
    mockRpc(SANCTIONED_RETURN);
    const guard = new FidesGuard(RPC_URL, GUARD_ADDRESS);

    const assessment = await guard.assessAddress(ADDR_A);

    expect(assessment.action).toBe(Action.BLOCK);
    expect(assessment.sanctioned).toBe(true);
    expect(assessment.riskScore).toBe(100);
    expect(assessment.confidence).toBe(100);
    expect(assessment.reason).toBe('Sanctioned');
    expect(assessment.assessmentTime).toBe(1796740000);
  });

  it('发往链上的 calldata 带正确的选择器', async () => {
    const calls = mockRpc(SANCTIONED_RETURN);
    const guard = new FidesGuard(RPC_URL, GUARD_ADDRESS);
    await guard.assessAddress(ADDR_A);

    const expected = new Interface(GUARD_ABI).getFunction('assessAddress')!.selector;
    expect(calls[0].data.startsWith(expected)).toBe(true);
  });

  it('checkTransaction 走链上 assessTransaction（选择器为链上规范签名）', async () => {
    const calls = mockRpc(SANCTIONED_RETURN);
    const guard = new FidesGuard(RPC_URL, GUARD_ADDRESS);

    const assessment = await guard.checkTransaction({ from: ADDR_A, to: ADDR_B, value: '1000' });

    expect(assessment.action).toBe(Action.BLOCK);
    expect(assessment.sanctioned).toBe(true);

    const expected = id('assessTransaction((address,address,uint256,address,bytes,uint256))').slice(0, 10);
    expect(calls[0].data.startsWith(expected)).toBe(true);
  });

  it('intercept 对 BLOCK 抛 FidesGuardError（而不是解码异常）', async () => {
    mockRpc(SANCTIONED_RETURN);
    const guard = new FidesGuard(RPC_URL, GUARD_ADDRESS);

    await expect(guard.intercept({ from: ADDR_A, to: ADDR_B })).rejects.toThrow(
      /Transaction blocked: Sanctioned/
    );
  });

  it('链上返回旧 8 字段结构时不会得到与链上一致的结论', async () => {
    mockRpc(LEGACY_RETURN);
    const guard = new FidesGuard(RPC_URL, GUARD_ADDRESS);

    const assessment = await guard.assessAddress(ADDR_A);
    expect(assessment.confidence).not.toBe(100);
  });

  it('[H-6 FIX] 缓存键含 from：不同发送方不会复用同一结论', async () => {
    const calls = mockRpc(SANCTIONED_RETURN);
    const guard = new FidesGuard(RPC_URL, GUARD_ADDRESS);

    await guard.checkTransaction({ from: ADDR_A, to: ADDR_B, value: '1' });
    expect(calls.length).toBe(1);

    // 完全相同的请求命中缓存
    await guard.checkTransaction({ from: ADDR_A, to: ADDR_B, value: '1' });
    expect(calls.length).toBe(1);

    // 仅 from 不同 —— 必须重新向链上取值
    await guard.checkTransaction({ from: ADDR_B, to: ADDR_B, value: '1' });
    expect(calls.length).toBe(2);
  });
});

describe('旧 JS 入口 src/index.js', () => {
  it('指向的确实是已废弃的转发层', () => {
    expect(JS_ENTRY.DEPRECATED_JS_ENTRY).toBe(true);
  });

  it('导出的 ABI 与 TS 入口的选择器完全一致', () => {
    const jsIface = new Interface(JS_ENTRY.FIDES_GUARD_ABI);
    const tsIface = new Interface(GUARD_ABI);

    const names = [
      'assessAddress',
      'assessTransaction',
      'assessBatch',
      'currentMerkleRoot',
      'sanctionedCache',
      'updateSanctionedCache',
      'blockThreshold',
      'warnThreshold',
      'setBlockThreshold',
      'setWarnThreshold',
    ];
    for (const name of names) {
      expect(jsIface.getFunction(name)!.selector, name).toBe(tsIface.getFunction(name)!.selector);
    }
    expect(jsIface.getFunction('assessTransaction')!.selector).toBe(
      id('assessTransaction((address,address,uint256,address,bytes,uint256))').slice(0, 10)
    );
  });

  it('导出的 RiskAssessment 结构与链上一致（含 sanctioned）', () => {
    const iface = new Interface(JS_ENTRY.FIDES_GUARD_ABI);
    expect(tupleComponentNames(iface.getFunction('assessAddress')!.outputs[0] as never)).toEqual([
      'action',
      'riskScore',
      'confidence',
      'reason',
      'assessmentTime',
      'sanctioned',
    ]);
  });
});
