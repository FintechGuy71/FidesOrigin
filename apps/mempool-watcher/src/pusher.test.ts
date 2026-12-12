import { EventEmitter } from 'events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RiskPusher, startPusher, mergeRiskProfile, mergeTags } from './pusher';
import type { OnChainRiskProfile } from './pusher';

interface ChainProfile {
  riskScore: number;
  riskTier: number;
  sanctioned: boolean;
  exists: boolean;
  lastUpdated: number;
  tags: string[];
}

interface RecordedUpdate {
  address: string;
  riskScore: number;
  riskTier: number;
  tags: string[];
  sanctioned: boolean;
}

/**
 * 链上状态桩（无网络调用）。
 * profiles 模拟 RiskRegistry.getProfile 的 8 个返回值，
 * updates 记录 updateRiskProfile 的实际入参。
 */
const chain = vi.hoisted(() => ({
  profiles: new Map<string, ChainProfile>(),
  updates: [] as RecordedUpdate[],
  guardUpdates: [] as Array<{ address: string; sanctioned: boolean }>,
  getProfileError: null as Error | null,
  updateError: null as Error | null,
  now: 1_800_000_000,
}));

vi.mock('ethers', () => {
  class MockJsonRpcProvider {
    async getBlock(): Promise<{ timestamp: number }> {
      return { timestamp: chain.now };
    }
    destroy(): void {}
  }

  class MockWallet {
    constructor(
      public privateKey: string,
      public provider: unknown
    ) {}
  }

  class MockContract {
    constructor(
      public address: string,
      public abi: readonly string[],
      public runner: unknown
    ) {}

    async getProfile(addr: string): Promise<unknown> {
      if (chain.getProfileError) throw chain.getProfileError;
      const profile = chain.profiles.get(addr.toLowerCase());
      return [
        profile?.riskScore ?? 0,
        addr,
        profile?.lastUpdated ?? 0,
        profile?.riskTier ?? 0,
        100,
        profile?.sanctioned ?? false,
        profile?.exists ?? false,
        profile?.tags ?? [],
      ];
    }

    async updateRiskProfile(
      addr: string,
      riskScore: number,
      riskTier: number,
      tags: string[],
      sanctioned: boolean
    ): Promise<{ hash: string; wait: () => Promise<{ status: number }> }> {
      if (chain.updateError) throw chain.updateError;
      chain.updates.push({ address: addr, riskScore, riskTier, tags, sanctioned });
      return { hash: '0xupdate', wait: async () => ({ status: 1 }) };
    }

    async updateSanctionedCache(
      addr: string,
      sanctioned: boolean
    ): Promise<{ hash: string; wait: () => Promise<{ status: number }> }> {
      chain.guardUpdates.push({ address: addr, sanctioned });
      return { hash: '0xguard', wait: async () => ({ status: 1 }) };
    }
  }

  class MockWebSocketProvider {}

  return {
    ethers: {
      JsonRpcProvider: MockJsonRpcProvider,
      Contract: MockContract,
      Wallet: MockWallet,
      WebSocketProvider: MockWebSocketProvider,
      parseUnits: () => BigInt(0),
      parseEther: () => BigInt(0),
      ZeroAddress: '0x0000000000000000000000000000000000000000',
      isAddress: () => true,
    },
    Contract: MockContract,
    Wallet: MockWallet,
    WebSocketProvider: MockWebSocketProvider,
  };
});

const REGISTRY_ADDRESS = '0x1111111111111111111111111111111111111111';
const GUARD_ADDRESS = '0x2222222222222222222222222222222222222222';
const SANCTIONED = '0xAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const SENDER = '0xBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB';

const OFAC_TAG = '0x4f4641435f53444e5f414456414e434544';
const SANCTIONED_TAG = '0x73616e6374696f6e6564';
const SCAM_TAG = '0x7363616d';

function makePusher(highConfidenceThreshold = 50): RiskPusher {
  return new RiskPusher({
    rpcUrl: 'http://127.0.0.1:8545',
    privateKey: '0x' + '11'.repeat(32),
    guardAddress: GUARD_ADDRESS,
    riskRegistryAddress: REGISTRY_ADDRESS,
    highConfidenceThreshold,
  });
}

function setProfile(address: string, profile: Partial<ChainProfile>): void {
  chain.profiles.set(address.toLowerCase(), {
    riskScore: 0,
    riskTier: 0,
    sanctioned: false,
    exists: true,
    lastUpdated: chain.now - 7200,
    tags: [],
    ...profile,
  });
}

/** 构造一个 ethers v6 风格的自定义错误 revert（error.revert.name）。 */
function customRevert(name: string, args: unknown[] = []): Error {
  const err = new Error(`execution reverted: ${name}`);
  (err as unknown as { revert: unknown }).revert = { name, signature: name, args };
  return err;
}

describe('RiskPusher — monotonic (escalate-only) RiskRegistry writes', () => {
  let warnSpy: ReturnType<typeof vi.spyOn>;
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    chain.profiles.clear();
    chain.updates.length = 0;
    chain.guardUpdates.length = 0;
    chain.getProfileError = null;
    chain.updateError = null;
    chain.now = 1_800_000_000;
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('does not un-sanction a sanctioned address and does not wipe its tags', async () => {
    setProfile(SANCTIONED, {
      riskScore: 100,
      riskTier: 4,
      sanctioned: true,
      exists: true,
      tags: [OFAC_TAG, SANCTIONED_TAG],
    });
    const pusher = makePusher();

    await pusher.pushHighRisk(SANCTIONED, 70, 'heuristic hit', false);

    expect(chain.updates).toHaveLength(1);
    const write = chain.updates[0];
    expect(write.address).toBe(SANCTIONED);
    // 不得抹掉制裁标记（否则 PreTransactionGuard 由 BLOCK 降级为 WARN）
    expect(write.sanctioned).toBe(true);
    // 不得用启发式分数覆盖链上分数
    expect(write.riskScore).toBe(100);
    expect(write.riskTier).toBe(4);
    // 不得清空链上标签
    expect(write.tags).toEqual([OFAC_TAG, SANCTIONED_TAG]);
  });

  it('does not lower an on-chain score that is higher than the heuristic score', async () => {
    setProfile(SENDER, {
      riskScore: 95,
      riskTier: 4,
      sanctioned: false,
      exists: true,
      tags: [SCAM_TAG],
    });
    const pusher = makePusher();

    await pusher.pushHighRisk(SENDER, 50, 'weak heuristic hit', false);

    expect(chain.updates).toHaveLength(1);
    const write = chain.updates[0];
    expect(write.riskScore).toBe(95);
    expect(write.riskTier).toBe(4);
    expect(write.sanctioned).toBe(false);
    expect(write.tags).toEqual([SCAM_TAG]);
  });

  it('keeps the previous write shape for an address with no on-chain profile', async () => {
    const pusher = makePusher();

    await pusher.pushHighRisk(SENDER, 60, 'fresh hit', false);

    expect(chain.updates).toHaveLength(1);
    expect(chain.updates[0]).toMatchObject({
      address: SENDER,
      riskScore: 60,
      riskTier: 2,
      tags: [],
      sanctioned: false,
    });
  });

  it('skips the write when the profile was updated within MIN_UPDATE_INTERVAL', async () => {
    setProfile(SENDER, {
      riskScore: 40,
      riskTier: 1,
      exists: true,
      lastUpdated: chain.now - 60,
    });
    const pusher = makePusher();

    await expect(pusher.pushHighRisk(SENDER, 70, 'repeat hit', false)).resolves.toBeUndefined();

    expect(chain.updates).toHaveLength(0);
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('too frequent'));
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it('treats an on-chain UpdateTooFrequent revert as an explicit skip, not a generic failure', async () => {
    setProfile(SENDER, {
      riskScore: 40,
      riskTier: 1,
      exists: true,
      lastUpdated: chain.now - 7200,
    });
    chain.updateError = customRevert('UpdateTooFrequent', [SENDER]);
    const pusher = makePusher();

    await expect(pusher.pushHighRisk(SENDER, 70, 'racing hit', false)).resolves.toBeUndefined();

    expect(chain.updates).toHaveLength(0);
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('UpdateTooFrequent'));
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it('detects the UpdateTooFrequent revert from raw revert data alone', async () => {
    setProfile(SENDER, {
      riskScore: 40,
      riskTier: 1,
      exists: true,
      lastUpdated: chain.now - 7200,
    });
    const raw = new Error('execution reverted (unknown custom error)');
    (raw as unknown as { data: string }).data = '0x192cda0a';
    chain.updateError = raw;
    const pusher = makePusher();

    await expect(pusher.pushHighRisk(SENDER, 70, 'racing hit', false)).resolves.toBeUndefined();

    expect(chain.updates).toHaveLength(0);
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('UpdateTooFrequent'));
  });

  it('refuses to write when the on-chain profile cannot be read (fail closed)', async () => {
    chain.getProfileError = new Error('rpc down');
    const pusher = makePusher();

    await expect(pusher.pushHighRisk(SENDER, 70, 'hit', false)).rejects.toThrow(
      /refusing to write/
    );

    expect(chain.updates).toHaveLength(0);
  });

  it('applies the same monotonic merge on the pushBatch path', async () => {
    setProfile(SANCTIONED, {
      riskScore: 100,
      riskTier: 4,
      sanctioned: true,
      exists: true,
      tags: [OFAC_TAG, SANCTIONED_TAG],
    });
    const pusher = makePusher();

    await pusher.pushBatch([{ address: SANCTIONED, score: 70, reason: 'batch hit' }]);

    expect(chain.updates).toHaveLength(1);
    expect(chain.updates[0].sanctioned).toBe(true);
    expect(chain.updates[0].riskScore).toBe(100);
    expect(chain.updates[0].tags).toEqual([OFAC_TAG, SANCTIONED_TAG]);
  });

  it('closes the attack chain: a sender hit cannot strip a sanctioned profile', async () => {
    setProfile(SANCTIONED, {
      riskScore: 100,
      riskTier: 4,
      sanctioned: true,
      exists: true,
      tags: [OFAC_TAG, SANCTIONED_TAG],
    });
    const pusher = makePusher();
    const watcher = new EventEmitter();
    const detector = {
      evaluate: () => ({
        matched: true,
        confidence: 100,
        riskScore: 70,
        patterns: ['suspicious_contract_creation'],
        reason: 'Matched: suspicious_contract_creation',
      }),
    };

    await startPusher(
      watcher as unknown as Parameters<typeof startPusher>[0],
      detector as unknown as Parameters<typeof startPusher>[1],
      pusher
    );

    watcher.emit('transaction', {
      hash: '0xhash',
      from: SANCTIONED,
      to: null,
      value: BigInt(0),
      gasPrice: BigInt(0),
      gasLimit: BigInt(0),
      data: '0x',
      nonce: 0,
      chainId: 1,
      timestamp: Date.now(),
    });
    await pusher.drain();

    expect(chain.updates).toHaveLength(1);
    expect(chain.updates[0]).toMatchObject({
      address: SANCTIONED,
      riskScore: 100,
      riskTier: 4,
      sanctioned: true,
    });
    expect(chain.updates[0].tags).toEqual([OFAC_TAG, SANCTIONED_TAG]);
  });

  /* [P2-5 FIX] 直写制裁缓存的闸门此前没有任何测试：chain.guardUpdates 在整个套件里
     从未被断言过。现钉住「满分 + BLOCK 级 + 已授权」三者同时成立才制裁。 */
  it('直写制裁缓存要求 满分 + BLOCK 级 + 已授权 三者同时成立（P2-5）', async () => {
    const pusher = makePusher();

    await pusher.pushHighRisk(SANCTIONED, 100, 'full block hit', true, 'BLOCK');

    expect(chain.guardUpdates).toEqual([{ address: SANCTIONED, sanctioned: true }]);
    expect(chain.updates).toHaveLength(0);
  });

  it('WARN 级满分命中不直写制裁缓存，只更新档案（P2-5）', async () => {
    const pusher = makePusher();

    await pusher.pushHighRisk(SANCTIONED, 100, 'warn hit', true, 'WARN');

    expect(chain.guardUpdates).toHaveLength(0);
    expect(chain.updates).toHaveLength(1);
  });

  it('未显式声明 action 的调用方默认 WARN，不得直写制裁缓存（P2-5）', async () => {
    const pusher = makePusher();

    await pusher.pushHighRisk(SANCTIONED, 100, 'legacy caller', true);

    expect(chain.guardUpdates).toHaveLength(0);
    expect(chain.updates).toHaveLength(1);
  });

  it('满分 BLOCK 但未授权制裁时转人工复核，不直写缓存（P2-5）', async () => {
    const pusher = makePusher();

    await pusher.pushHighRisk(SANCTIONED, 100, 'sender hit', false, 'BLOCK');

    expect(chain.guardUpdates).toHaveLength(0);
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('REVIEW REQUIRED'));
  });

  it('drain() still waits for queued writes', async () => {
    const pusher = makePusher();
    const pending = pusher.pushHighRisk(SENDER, 60, 'hit', false);

    await pusher.drain();
    await pending;

    expect(chain.updates).toHaveLength(1);
  });
});

describe('mergeRiskProfile / mergeTags', () => {
  const current: OnChainRiskProfile = {
    riskScore: 100,
    riskTier: 4,
    sanctioned: true,
    exists: true,
    lastUpdated: 0,
    tags: [OFAC_TAG, SANCTIONED_TAG],
  };

  it('never downgrades score, tier or the sanctioned flag', () => {
    const merged = mergeRiskProfile(current, 70);
    expect(merged).toEqual({
      riskScore: 100,
      riskTier: 4,
      sanctioned: true,
      tags: [OFAC_TAG, SANCTIONED_TAG],
    });
  });

  it('escalates a weaker on-chain profile with the heuristic score', () => {
    const merged = mergeRiskProfile(
      { ...current, riskScore: 10, riskTier: 0, sanctioned: false },
      95
    );
    expect(merged.riskScore).toBe(95);
    expect(merged.riskTier).toBe(4);
    expect(merged.sanctioned).toBe(false);
  });

  it('merges local tags with the on-chain tags instead of replacing them', () => {
    const merged = mergeRiskProfile({ ...current, tags: [OFAC_TAG] }, 70, [SCAM_TAG]);
    expect(merged.tags).toEqual([OFAC_TAG, SCAM_TAG]);
  });

  it('dedupes tags and caps them at the on-chain limit of 10', () => {
    const many = Array.from({ length: 15 }, (_, i) => `0x${String(i).padStart(2, '0')}`);
    const merged = mergeTags(many, [many[0]]);
    expect(merged).toHaveLength(10);
    expect(merged[0]).toBe(many[0]);
    expect(new Set(merged).size).toBe(10);
  });
});
