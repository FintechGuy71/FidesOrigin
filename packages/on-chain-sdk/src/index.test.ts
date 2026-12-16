import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Interface, getAddress, id } from 'ethers';
import {
  FidesOriginSDK,
  Decision,
  RiskTier,
  SEPOLIA_ADDRESSES,
  ChainMismatchError,
  InvalidAddressError,
  SanctionStatusUnknownError,
  UnauthorizedCallerError,
  deriveSanctionAdded,
  ENGINE_CHECK_SKIPPED_REASON,
} from '../src/index';
import {
  COMPLIANCE_ENGINE_ABI,
  MERKLE_REGISTRY_ABI,
  RISK_REGISTRY_ABI,
  STABLE_COIN_ABI,
} from '../src/abi';
import { MockProvider } from '../src/mock-provider';

const REGISTRY_IFACE = new Interface([...RISK_REGISTRY_ABI]);
const ENGINE_IFACE = new Interface([...COMPLIANCE_ENGINE_ABI]);
const MERKLE_IFACE = new Interface([...MERKLE_REGISTRY_ABI]);
const COIN_IFACE = new Interface([...STABLE_COIN_ABI]);

function sel(iface: Interface, name: string): string {
  const fragment = iface.getFunction(name);
  if (!fragment) throw new Error(`ABI 中没有函数 ${name}`);
  return fragment.selector;
}

type Routes = Record<string, () => string>;

function makeProvider(chainId: bigint, routes: Routes): MockProvider {
  return new MockProvider(chainId, ({ data }) => {
    const selector = data.slice(0, 10).toLowerCase();
    const route = routes[selector];
    if (!route) {
      throw new Error(`mock: no route for selector ${selector}`);
    }
    return route();
  });
}

const ALICE = '0x1111111111111111111111111111111111111111';
const BOB = '0x2222222222222222222222222222222222222222';
// Two-leaf fixture shared with data-sync/src/merkleBuilder.js (ALICE 100/4, BOB 95/4).
const MERKLE_ROOT = '0x1adf692de79c81a749f66bf1e82a746116ef7f27dd3b82f447dc55e92c52f90e';

/* 构造一个只含指定路由的 mock provider */
function sdkWith(
  chainId: bigint,
  routes: Routes,
  addresses: Partial<typeof SEPOLIA_ADDRESSES> = {},
  options?: ConstructorParameters<typeof FidesOriginSDK>[2]
): FidesOriginSDK {
  return new FidesOriginSDK(
    {
      complianceEngine: SEPOLIA_ADDRESSES.complianceEngine,
      riskRegistry: SEPOLIA_ADDRESSES.riskRegistry,
      ...addresses,
    } as never,
    makeProvider(chainId, routes),
    options
  );
}

describe('on-chain-sdk', () => {
  it('导出 Decision / RiskTier 枚举', () => {
    expect(Decision.ALLOW).toBe(0);
    expect(Decision.BLOCK).toBe(1);
    expect(Decision.FLAG).toBe(2);
    expect(Decision.HOLD).toBe(3);
    expect(RiskTier.UNKNOWN).toBe(0);
    expect(RiskTier.CRITICAL).toBe(4);
  });

  it('SEPOLIA_ADDRESSES 含已部署合约', () => {
    expect(SEPOLIA_ADDRESSES.complianceEngine).toMatch(/^0x[0-9a-fA-F]{40}$/);
    expect(SEPOLIA_ADDRESSES.riskRegistry).toMatch(/^0x[0-9a-fA-F]{40}$/);
    // 独立 MerkleRiskRegistry（DEPLOYED.md）
    expect(SEPOLIA_ADDRESSES.merkleRiskRegistry).toMatch(/^0x[0-9a-fA-F]{40}$/);
    expect(SEPOLIA_ADDRESSES.compliantStableCoin).toMatch(/^0x[0-9a-fA-F]{40}$/);
  });

  it('构造参数缺失时抛出', () => {
    const provider = makeProvider(11155111n, {});
    expect(
      () => new FidesOriginSDK({ complianceEngine: '', riskRegistry: '0x0' } as never, provider)
    ).toThrow();
    expect(
      () => new FidesOriginSDK({ complianceEngine: '0x0', riskRegistry: '' } as never, provider)
    ).toThrow();
    expect(
      () => new FidesOriginSDK({ complianceEngine: '0x0', riskRegistry: '0x0' }, null as never)
    ).toThrow();
  });

  it('[P2] 零地址 / 非法 checksum 的地址在构造期被拒绝', () => {
    const provider = makeProvider(11155111n, {});
    const zero = '0x0000000000000000000000000000000000000000';
    expect(
      () =>
        new FidesOriginSDK(
          { complianceEngine: zero, riskRegistry: SEPOLIA_ADDRESSES.riskRegistry },
          provider
        )
    ).toThrow(InvalidAddressError);

    const good = SEPOLIA_ADDRESSES.complianceEngine;
    expect(() => getAddress(good)).not.toThrow();
    const last = good.slice(-1);
    const flipped = good.slice(0, -1) + (last === last.toLowerCase() ? last.toUpperCase() : last.toLowerCase());
    expect(
      () =>
        new FidesOriginSDK(
          { complianceEngine: flipped, riskRegistry: SEPOLIA_ADDRESSES.riskRegistry },
          provider
        )
    ).toThrow(InvalidAddressError);
  });

  it('正常构造（不发链上请求）', () => {
    const provider = makeProvider(11155111n, {});
    const sdk = new FidesOriginSDK(
      {
        complianceEngine: SEPOLIA_ADDRESSES.complianceEngine,
        riskRegistry: SEPOLIA_ADDRESSES.riskRegistry,
      },
      provider
    );
    expect(sdk).toBeInstanceOf(FidesOriginSDK);
    expect(typeof sdk.validateTransfer).toBe('function');
    expect(typeof sdk.wouldTransferSucceed).toBe('function');
    expect(typeof sdk.precheckTransfer).toBe('function');
    expect(typeof sdk.getRiskProfile).toBe('function');
    expect(typeof sdk.getAddressRisk).toBe('function');
    expect(typeof sdk.getIssuerPolicy).toBe('function');
    expect(typeof sdk.isSanctioned).toBe('function');
    expect(typeof sdk.getSanctionStatus).toBe('function');
    expect(typeof sdk.getRiskTier).toBe('function');
    expect(typeof sdk.getTags).toBe('function');
    expect(typeof sdk.simulateStableCoinTransfer).toBe('function');
    expect(typeof sdk.getQuarantineRecord).toBe('function');
    expect(typeof sdk.onTransferValidated).toBe('function');
    expect(typeof sdk.onSanctionAdded).toBe('function');
    expect(typeof sdk.onRiskProfileUpdated).toBe('function');
    expect(typeof sdk.removeAllListeners).toBe('function');
  });

  /* ── P0-1：getRiskProfile 字段顺序 ─────────────────────────────────────── */
  it('[P0-1] getRiskProfile 按合约字段顺序解码：未制裁地址 isSanctioned === false', async () => {
    // RiskRegistry.sol → getRiskProfile 返回
    //   (uint8 riskScore, uint8 tier, bytes32[] tags, uint256 lastUpdated, bool sanctioned)
    const routes: Routes = {
      [sel(REGISTRY_IFACE, 'getRiskProfile')]: () =>
        REGISTRY_IFACE.encodeFunctionResult('getRiskProfile', [
          10, // riskScore
          1, // tier = LOW
          [], // tags
          1700000000, // lastUpdated
          false, // sanctioned
        ]),
    };
    const sdk = sdkWith(11155111n, routes);
    const profile = await sdk.getRiskProfile(ALICE);

    // 对调 isSanctioned / lastUpdated 的旧实现会得到 isSanctioned = 1700000000（真值）
    expect(profile.isSanctioned).toBe(false);
    expect(profile.lastUpdated).toBe(1700000000);
    expect(profile.riskScore).toBe(10);
    expect(profile.tier).toBe(RiskTier.LOW);
    expect(profile.tags).toEqual([]);
  });

  it('[P0-1] getRiskProfile 对已制裁地址读出 isSanctioned === true', async () => {
    const routes: Routes = {
      [sel(REGISTRY_IFACE, 'getRiskProfile')]: () =>
        REGISTRY_IFACE.encodeFunctionResult('getRiskProfile', [
          100, 4, [], 1700000001, true,
        ]),
    };
    const sdk = sdkWith(11155111n, routes);
    const profile = await sdk.getRiskProfile(ALICE);
    expect(profile.isSanctioned).toBe(true);
    expect(profile.tier).toBe(RiskTier.CRITICAL);
    expect(profile.lastUpdated).toBe(1700000001);
  });

  /* ── P0-2：simulateStableCoinTransfer ──────────────────────────────────── */
  it('[P0-2] simulateStableCoinTransfer 把 HOLD 报告为不可执行', async () => {
    const routes: Routes = {
      [sel(COIN_IFACE, 'simulateTransfer')]: () =>
        COIN_IFACE.encodeFunctionResult('simulateTransfer', [
          true, // 合约的 fail-open 布尔值：HOLD 也给 true
          Decision.HOLD,
          'Cooldown',
        ]),
    };
    const sdk = sdkWith(11155111n, routes);
    const sim = await sdk.simulateStableCoinTransfer(
      ALICE,
      BOB,
      1n,
      SEPOLIA_ADDRESSES.compliantStableCoin
    );
    expect(sim.contractWouldSucceed).toBe(true); // 合约原始值
    expect(sim.wouldSucceed).toBe(false); // SDK 纠正
    expect(sim.outcome).toBe('held');
    expect(sim.decision).toBe(Decision.HOLD);
  });

  it('[P0-2] simulateStableCoinTransfer 把引擎失败报告为不可执行', async () => {
    const routes: Routes = {
      [sel(COIN_IFACE, 'simulateTransfer')]: () =>
        COIN_IFACE.encodeFunctionResult('simulateTransfer', [
          true,
          Decision.ALLOW,
          ENGINE_CHECK_SKIPPED_REASON,
        ]),
    };
    const sdk = sdkWith(11155111n, routes);
    const sim = await sdk.simulateStableCoinTransfer(
      ALICE,
      BOB,
      1n,
      SEPOLIA_ADDRESSES.compliantStableCoin
    );
    expect(sim.wouldSucceed).toBe(false);
    expect(sim.outcome).toBe('engine-unavailable');
    expect(sim.reason).toBe(ENGINE_CHECK_SKIPPED_REASON);
  });

  it('[P0-2] simulateStableCoinTransfer 对 ALLOW / BLOCK 给出正确结论', async () => {
    const allowRoutes: Routes = {
      [sel(COIN_IFACE, 'simulateTransfer')]: () =>
        COIN_IFACE.encodeFunctionResult('simulateTransfer', [true, Decision.ALLOW, 'Transfer allowed']),
    };
    const allowed = await sdkWith(11155111n, allowRoutes).simulateStableCoinTransfer(
      ALICE,
      BOB,
      1n,
      SEPOLIA_ADDRESSES.compliantStableCoin
    );
    expect(allowed.wouldSucceed).toBe(true);
    expect(allowed.outcome).toBe('allowed');

    const blockRoutes: Routes = {
      [sel(COIN_IFACE, 'simulateTransfer')]: () =>
        COIN_IFACE.encodeFunctionResult('simulateTransfer', [false, Decision.BLOCK, 'Sanctioned']),
    };
    const blocked = await sdkWith(11155111n, blockRoutes).simulateStableCoinTransfer(
      ALICE,
      BOB,
      1n,
      SEPOLIA_ADDRESSES.compliantStableCoin
    );
    expect(blocked.wouldSucceed).toBe(false);
    expect(blocked.outcome).toBe('blocked');
  });

  it('[P0-2] simulateStableCoinTransfer 可使用构造参数里的稳定币地址', async () => {
    const routes: Routes = {
      [sel(COIN_IFACE, 'simulateTransfer')]: () =>
        COIN_IFACE.encodeFunctionResult('simulateTransfer', [true, Decision.ALLOW, 'Transfer allowed']),
    };
    const sdk = sdkWith(11155111n, routes, {
      compliantStableCoin: SEPOLIA_ADDRESSES.compliantStableCoin,
    });
    const sim = await sdk.simulateStableCoinTransfer(ALICE, BOB, 1n);
    expect(sim.wouldSucceed).toBe(true);
    expect(sim.outcome).toBe('allowed');
  });

  /* ── P1-8：制裁 fail-closed ────────────────────────────────────────────── */
  it('[P1-8] 未配置 MerkleRiskRegistry 时制裁状态为 unknown，isSanctioned 抛错而非返回 false', async () => {
    const routes: Routes = {
      [sel(REGISTRY_IFACE, 'getProfile')]: () =>
        REGISTRY_IFACE.encodeFunctionResult('getProfile', [0n, ALICE, 1699999999, 0, 0, false, true, []]),
    };
    const sdk = sdkWith(11155111n, routes);
    const check = await sdk.getSanctionStatus(ALICE);
    expect(check.status).toBe('unknown');
    expect(check.sanctioned).toBeNull();
    await expect(sdk.isSanctioned(ALICE)).rejects.toThrow(SanctionStatusUnknownError);
  });

  it('[P1-8] 有 Merkle proof 时可链上核验当前集合成员资格', async () => {
    const routes: Routes = {
      [sel(REGISTRY_IFACE, 'getProfile')]: () =>
        REGISTRY_IFACE.encodeFunctionResult('getProfile', [0n, ALICE, 1699999999, 0, 0, false, true, []]),
      [sel(MERKLE_IFACE, 'getMerkleRoot')]: () =>
        MERKLE_IFACE.encodeFunctionResult('getMerkleRoot', [MERKLE_ROOT]),
      [sel(MERKLE_IFACE, 'getAddressRiskScore')]: () =>
        MERKLE_IFACE.encodeFunctionResult('getAddressRiskScore', [0n]),
      [sel(MERKLE_IFACE, 'verifyAddress')]: () =>
        MERKLE_IFACE.encodeFunctionResult('verifyAddress', [true]),
    };
    const sdk = sdkWith(11155111n, routes, { merkleRiskRegistry: SEPOLIA_ADDRESSES.merkleRiskRegistry });

    const proof = ['0xc4602958f2bd1e4c36b3d138912359a5b0496ce00a429f859fd53e8e5612c99b'];
    const sanctioned = await sdk.getSanctionStatus(ALICE, { proof });
    expect(sanctioned.status).toBe('sanctioned');
    expect(sanctioned.sanctioned).toBe(true);
    expect(sanctioned.merkleVerified).toBe(true);
    expect(sanctioned.merkleRoot).toBe(MERKLE_ROOT);
    await expect(sdk.isSanctioned(ALICE, { proof })).resolves.toBe(true);
  });

  it('[P1-8] 无效成员证明不能证明非成员，布尔兼容层拒绝返回 false', async () => {
    const routes: Routes = {
      [sel(REGISTRY_IFACE, 'getProfile')]: () =>
        REGISTRY_IFACE.encodeFunctionResult('getProfile', [0n, ALICE, 1699999999, 0, 0, false, true, []]),
      [sel(MERKLE_IFACE, 'getMerkleRoot')]: () =>
        MERKLE_IFACE.encodeFunctionResult('getMerkleRoot', [MERKLE_ROOT]),
      [sel(MERKLE_IFACE, 'getAddressRiskScore')]: () =>
        MERKLE_IFACE.encodeFunctionResult('getAddressRiskScore', [0n]),
      [sel(MERKLE_IFACE, 'verifyAddress')]: () =>
        MERKLE_IFACE.encodeFunctionResult('verifyAddress', [false]),
    };
    const sdk = sdkWith(11155111n, routes, { merkleRiskRegistry: SEPOLIA_ADDRESSES.merkleRiskRegistry });
    const proof = ['0x' + 'cd'.repeat(32)];
    const check = await sdk.getSanctionStatus(ALICE, { proof });
    expect(check.status).toBe('unknown');
    expect(check.sanctioned).toBeNull();
    expect(check.merkleVerified).toBe(false);
    await expect(sdk.isSanctioned(ALICE, { proof })).rejects.toThrow(SanctionStatusUnknownError);
  });

  it('[P1-8] RiskRegistry 标记为制裁时直接判定 sanctioned', async () => {
    const routes: Routes = {
      [sel(REGISTRY_IFACE, 'getProfile')]: () =>
        REGISTRY_IFACE.encodeFunctionResult('getProfile', [0n, ALICE, 1699999999, 0, 0, true, true, []]),
    };
    const sdk = sdkWith(11155111n, routes);
    const check = await sdk.getSanctionStatus(ALICE);
    expect(check.status).toBe('sanctioned');
    expect(check.sanctioned).toBe(true);
  });

  /* ── P1-9：chain-id 校验 ──────────────────────────────────────────────── */
  it('[P1-9] provider chainId 与期望链不符时所有读路径报错', async () => {
    const routes: Routes = {
      [sel(REGISTRY_IFACE, 'getRiskProfile')]: () =>
        REGISTRY_IFACE.encodeFunctionResult('getRiskProfile', [0, 0, [], 0, false]),
      [sel(REGISTRY_IFACE, 'getProfile')]: () =>
        REGISTRY_IFACE.encodeFunctionResult('getProfile', [0n, ALICE, 1699999999, 0, 0, false, true, []]),
      [sel(REGISTRY_IFACE, 'getRiskTier')]: () =>
        REGISTRY_IFACE.encodeFunctionResult('getRiskTier', [0]),
      [sel(REGISTRY_IFACE, 'getTags')]: () =>
        REGISTRY_IFACE.encodeFunctionResult('getTags', [[]]),
    };
    // 主网 provider 指向 Sepolia 地址 —— 必须报错，不能静默返回「未制裁」
    const sdk = sdkWith(1n, routes);
    await expect(sdk.getRiskProfile(ALICE)).rejects.toThrow(ChainMismatchError);
    await expect(sdk.isSanctioned(ALICE)).rejects.toThrow(ChainMismatchError);
    await expect(sdk.getRiskTier(ALICE)).rejects.toThrow(ChainMismatchError);
    await expect(sdk.getTags(ALICE)).rejects.toThrow(ChainMismatchError);
    await expect(sdk.getSanctionStatus(ALICE)).rejects.toThrow(ChainMismatchError);
  });

  it('[P1-9] 链一致时读路径正常', async () => {
    const routes: Routes = {
      [sel(REGISTRY_IFACE, 'getRiskTier')]: () =>
        REGISTRY_IFACE.encodeFunctionResult('getRiskTier', [4]),
    };
    const sdk = sdkWith(11155111n, routes);
    await expect(sdk.getRiskTier(ALICE)).resolves.toBe(RiskTier.CRITICAL);
  });

  it('[P1-9] 未知部署地址必须显式声明 chainId', () => {
    const provider = makeProvider(1n, {});
    expect(
      () =>
        new FidesOriginSDK(
          {
            complianceEngine: '0x1111111111111111111111111111111111111111',
            riskRegistry: '0x2222222222222222222222222222222222222222',
          },
          provider
        )
    ).toThrow(/chainId/);
    // 显式声明后可以构造
    expect(
      () =>
        new FidesOriginSDK(
          {
            complianceEngine: '0x1111111111111111111111111111111111111111',
            riskRegistry: '0x2222222222222222222222222222222222222222',
          },
          provider,
          { chainId: 1 }
        )
    ).not.toThrow();
  });

  /* ── P1-3：validateTransfer 对第三方调用方 ─────────────────────────────── */
  it('[P1-3] validateTransfer 对非发送方调用方给出可操作的 UnauthorizedCaller 错误', async () => {
    const selector = id('UnauthorizedCaller(address)').slice(0, 10);
    const data = selector + '00'.repeat(12) + ALICE.slice(2);
    const provider = new MockProvider(11155111n, () => {
      const error: Error & { code?: string; data?: string } = new Error('execution reverted');
      error.code = 'CALL_EXCEPTION';
      error.data = data;
      throw error;
    });
    const sdk = new FidesOriginSDK(
      {
        complianceEngine: SEPOLIA_ADDRESSES.complianceEngine,
        riskRegistry: SEPOLIA_ADDRESSES.riskRegistry,
      },
      provider
    );
    await expect(sdk.validateTransfer(ALICE, BOB, 1n, ALICE)).rejects.toThrow(
      UnauthorizedCallerError
    );
  });

  it('[P1-3] precheckTransfer 走免鉴权路径，第三方可用', async () => {
    const routes: Routes = {
      [sel(ENGINE_IFACE, 'riskRegistry')]: () =>
        ENGINE_IFACE.encodeFunctionResult('riskRegistry', [SEPOLIA_ADDRESSES.riskRegistry]),
      [sel(REGISTRY_IFACE, 'getProfile')]: () =>
        REGISTRY_IFACE.encodeFunctionResult('getProfile', [
          10n,
          ALICE,
          1700000000,
          1,
          100,
          false,
          true,
          [],
        ]),
      [sel(ENGINE_IFACE, 'getIssuerPolicy')]: () =>
        ENGINE_IFACE.encodeFunctionResult('getIssuerPolicy', [
          {
            maxTxAmount: 1000n,
            dailyLimit: 5000n,
            allowMediumRisk: true,
            allowHighRisk: false,
            blockMixer: true,
            requireDestinationKYC: false,
            cooldownPeriod: 0n,
            blockedTokens: [],
          },
        ]),
      [sel(ENGINE_IFACE, 'getDailySpent')]: () =>
        ENGINE_IFACE.encodeFunctionResult('getDailySpent', [0n]),
      [sel(ENGINE_IFACE, 'lastTransferTime')]: () =>
        ENGINE_IFACE.encodeFunctionResult('lastTransferTime', [0n]),
    };
    const sdk = sdkWith(11155111n, routes);
    const precheck = await sdk.precheckTransfer(ALICE, BOB, 100n, ALICE);
    expect(precheck.decision).toBe(Decision.ALLOW);
    expect(precheck.wouldSucceed).toBe(true);
    expect(precheck.policyHooksEvaluated).toBe(false);
  });

  /* ── P1-4 / P1-5：struct 返回解码 ──────────────────────────────────────── */
  it('[P1-4] getIssuerPolicy 正确解码 8 字段 struct（含动态数组）', async () => {
    const routes: Routes = {
      [sel(ENGINE_IFACE, 'getIssuerPolicy')]: () =>
        ENGINE_IFACE.encodeFunctionResult('getIssuerPolicy', [
          {
            maxTxAmount: 1000n,
            dailyLimit: 5000n,
            allowMediumRisk: true,
            allowHighRisk: false,
            blockMixer: true,
            requireDestinationKYC: false,
            cooldownPeriod: 60n,
            blockedTokens: [BOB],
          },
        ]),
    };
    const sdk = sdkWith(11155111n, routes);
    const policy = await sdk.getIssuerPolicy(ALICE);
    expect(policy.maxTxAmount).toBe(1000n);
    expect(policy.dailyLimit).toBe(5000n);
    expect(policy.allowMediumRisk).toBe(true);
    expect(policy.allowHighRisk).toBe(false);
    expect(policy.blockMixer).toBe(true);
    expect(policy.requireDestinationKYC).toBe(false);
    expect(policy.cooldownPeriod).toBe(60n);
    expect(policy.blockedTokens).toEqual([getAddress(BOB)]);
  });

  it('[P1-5] getAddressRisk 正确解码 RiskProfile struct', async () => {
    const routes: Routes = {
      [sel(ENGINE_IFACE, 'getAddressRisk')]: () =>
        ENGINE_IFACE.encodeFunctionResult('getAddressRisk', [
          {
            riskScore: 100,
            tier: 4,
            tags: [],
            lastUpdated: 1700000000,
            isSanctioned: true,
          },
        ]),
    };
    const sdk = sdkWith(11155111n, routes);
    const profile = await sdk.getAddressRisk(ALICE);
    expect(profile.riskScore).toBe(100);
    expect(profile.tier).toBe(RiskTier.CRITICAL);
    expect(profile.lastUpdated).toBe(1700000000);
    expect(profile.isSanctioned).toBe(true);
  });

  /* ── P1-6：隔离（hold）真实 API ────────────────────────────────────────── */
  it('[P1-6] 隔离记录按真实 8 字段 struct 解码', async () => {
    const routes: Routes = {
      [sel(ENGINE_IFACE, 'getQuarantineRecord')]: () =>
        ENGINE_IFACE.encodeFunctionResult('getQuarantineRecord', [
          {
            from: ALICE,
            to: BOB,
            amount: 42n,
            token: ALICE,
            timestamp: 1700000000,
            released: false,
            operator: ALICE,
            reason: 'Cooldown',
          },
        ]),
      [sel(ENGINE_IFACE, 'getQuarantineListPaginated')]: () =>
        ENGINE_IFACE.encodeFunctionResult('getQuarantineListPaginated', [
          ['0x' + '11'.repeat(32)],
        ]),
    };
    const sdk = sdkWith(11155111n, routes);
    const record = await sdk.getQuarantineRecord('0x' + '00'.repeat(32));
    expect(record.from).toBe(ALICE);
    expect(record.amount).toBe(42n);
    expect(record.released).toBe(false);
    expect(record.reason).toBe('Cooldown');
    const ids = await sdk.getQuarantineListPaginated(0, 10);
    expect(ids).toHaveLength(1);
  });

  /* ── P1-7：SanctionAdded 事件 ──────────────────────────────────────────── */
  it('[P1-7] ABI 不再声明已部署合约不存在的 SanctionAdded 事件', () => {
    const eventNames = RISK_REGISTRY_ABI.filter((f) => f.startsWith('event ')).map((f) => {
      const match = /^event ([A-Za-z0-9_]+)/.exec(f);
      return match ? match[1] : '';
    });
    expect(eventNames).not.toContain('SanctionAdded');
    expect(eventNames).toContain('RiskProfileUpdated');
    // ethers 能解析真实事件
    expect(() => REGISTRY_IFACE.getEvent('RiskProfileUpdated')).not.toThrow();
    expect(REGISTRY_IFACE.getEvent('SanctionAdded')).toBeFalsy();
  });

  it('[P1-7] deriveSanctionAdded 只在 isSanctioned 为 true 时产出通知', () => {
    expect(
      deriveSanctionAdded({ account: ALICE, riskScore: 100, tier: 4, isSanctioned: true })
    ).not.toBeNull();
    expect(
      deriveSanctionAdded({ account: ALICE, riskScore: 10, tier: 1, isSanctioned: false })
    ).toBeNull();
  });

  /* ── P1-11：发布形态 ───────────────────────────────────────────────────── */
  it('[P1-11] package.json 的 main/module/types/exports 与 tsup 产物一致', () => {
    const pkg = JSON.parse(
      readFileSync(resolve(process.cwd(), 'package.json'), 'utf8')
    ) as {
      main: string;
      module: string;
      types: string;
      exports: Record<string, any>;
    };
    expect(pkg.main).toBe('dist/index.js');
    expect(pkg.module).toBe('dist/index.mjs');
    expect(pkg.types).toBe('dist/index.d.ts');
    expect(pkg.exports['.'].require.default).toBe('./dist/index.js');
    expect(pkg.exports['.'].require.types).toBe('./dist/index.d.ts');
    expect(pkg.exports['.'].import.default).toBe('./dist/index.mjs');
    // ESM 产物的类型声明是 .d.mts，不能指向 CJS 的 .d.ts
    expect(pkg.exports['.'].import.types).toBe('./dist/index.d.mts');
  });

  /* ── [AUDIT 2026-12-07] TransferValidated 从未 emit ───────────────────── */
  it('[AUDIT 2026-12-07] ABI 声明真实发出的 TransferRecorded，并提供监听方法', () => {
    // TransferValidated 仍保留声明（接口里有），但引擎实际只 emit TransferRecorded
    expect(ENGINE_IFACE.getEvent('TransferValidated')).toBeTruthy();
    const recorded = ENGINE_IFACE.getEvent('TransferRecorded');
    expect(recorded).toBeTruthy();
    // topic0 必须等于 AssetComplianceFacet.sol:135 真实 emit 的签名
    expect(recorded!.topicHash).toBe(id('TransferRecorded(address,address,address,uint256,bool)'));
    const sdk = new FidesOriginSDK(
      {
        complianceEngine: SEPOLIA_ADDRESSES.complianceEngine,
        riskRegistry: SEPOLIA_ADDRESSES.riskRegistry,
      },
      makeProvider(11155111n, {})
    );
    // 与本文件既有约定一致：只断言方法存在，不实际订阅 ——
    // MockProvider 未实现 getBlockNumber，ethers 的轮询订阅会抛未处理拒绝。
    expect(typeof sdk.onTransferRecorded).toBe('function');
  });
});
