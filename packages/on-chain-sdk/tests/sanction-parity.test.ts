import { Interface } from 'ethers';
import { describe, expect, it } from 'vitest';
import { FidesOriginSDK, SEPOLIA_ADDRESSES } from '../src/index';
import { FidesOriginSDK as LegacySDK } from '../../sdk/on-chain/src/index';
import { RISK_REGISTRY_ABI, MERKLE_REGISTRY_ABI } from '../src/abi';
import { MockProvider } from '../src/mock-provider';

const account = '0x1111111111111111111111111111111111111111';
// data-sync/src/merkleBuilder.js vector: 0x11…11 100/4, 0x22…22 95/4, 0x33…33 60/2.
const root = '0x133061873ea7d68ec6b522e895139ff55737558db1485b68931ab76a731d2260';
const proof = [
  '0xc4602958f2bd1e4c36b3d138912359a5b0496ce00a429f859fd53e8e5612c99b',
  '0xd9f1fada40c3351406454b10569fc45933e9a7bf42aafaf2f0a9eb3e5657c7fd',
];
const abi = new Interface([...RISK_REGISTRY_ABI, ...MERKLE_REGISTRY_ABI]);
const chainId = 11155111;
const addresses = { ...SEPOLIA_ADDRESSES, riskOracle: '0x' + '33'.repeat(20) };

function providerFor(overrides: Record<string, unknown> = {}, blockHash?: (tag: string) => string) {
  const replies: Record<string, unknown> = {
    isSanctioned: false,
    getProfile: [0n, '0x' + '00'.repeat(20), 0, 0, 0, false, false, []],
    getMerkleRoot: root,
    getAddressRiskScore: 0n,
    verifyAddress: false,
    ...overrides,
  };
  return new MockProvider(
    BigInt(chainId),
    ({ data }) => {
      const name = abi.parseTransaction({ data })?.name;
      if (!name || !(name in replies)) throw new Error('No fixture for ' + name);
      return abi.encodeFunctionResult(
        name,
        name === 'getProfile' ? (replies[name] as unknown[]) : [replies[name]]
      );
    },
    blockHash
  );
}

describe.each([
  ['on-chain-sdk', (provider: MockProvider) => new FidesOriginSDK(addresses, provider)],
  [
    'sdk/on-chain',
    (provider: MockProvider) => new LegacySDK(addresses, provider, undefined, { chainId }),
  ],
] as const)('%s', (_, create) => {
  it('rejects stale or malformed proof inputs without falling back to a false boolean', async () => {
    const sdk = create(providerFor({ verifyAddress: true }));
    await expect(
      sdk.getSanctionStatus(account, { proof, expectedRoot: '0x' + 'bb'.repeat(32) })
    ).resolves.toMatchObject({
      status: 'unknown',
      quality: 'conflict',
      reasonCode: 'root_changed',
    });
    await expect(sdk.getSanctionStatus(account, { proof: ['bad'] })).resolves.toMatchObject({
      status: 'unknown',
      merkleVerified: false,
      reasonCode: 'proof_invalid',
    });
    await expect(sdk.isSanctioned(account, { proof: ['bad'] })).rejects.toMatchObject({
      code: 'SANCTION_STATUS_UNKNOWN',
    });
  });

  it('reports RPC failure without returning an empty profile or hiding it as a negative', async () => {
    const sdk = create(
      new MockProvider(BigInt(chainId), () => {
        throw new Error('offline');
      })
    );
    await expect(sdk.getSanctionStatus(account)).resolves.toMatchObject({
      status: 'unknown',
      sanctioned: null,
      quality: 'unavailable',
      reasonCode: 'rpc_unavailable',
      profileExists: null,
      registrySanctioned: null,
      evidenceAt: null,
    });
    await expect(sdk.isSanctioned(account)).rejects.toMatchObject({
      code: 'SANCTION_STATUS_UNKNOWN',
    });
  });

  it('discards a valid match if the pinned block hash changes before return', async () => {
    const provider = providerFor(
      { verifyAddress: true },
      (tag) => '0x' + (tag === 'latest' ? '11' : '22').repeat(32)
    );
    await expect(create(provider).getSanctionStatus(account, { proof })).resolves.toMatchObject({
      status: 'unknown',
      sanctioned: null,
      quality: 'conflict',
      reasonCode: 'block_changed',
    });
  });

  it('only an independently reconstructed complete set can prove absence at this root', async () => {
    const completeSet = {
      chainId,
      registry: addresses.merkleRiskRegistry,
      root,
      entries: [
        { address: '0x' + '33'.repeat(20), riskScore: 60, tier: 2 },
        { address: account, riskScore: 100, tier: 4 },
        { address: '0x' + '22'.repeat(20), riskScore: 95, tier: 4 },
      ],
    };
    const other = '0x' + '44'.repeat(20);
    const sdk = create(providerFor());
    const result = await sdk.getSanctionStatus(other, { completeSet });
    expect(result).toMatchObject({
      status: 'clear',
      scope: 'merkle-root',
      sanctioned: false,
      merkleVerified: null,
      reasonCode: 'complete_set_absent',
      transactionAuthorized: false,
    });
    await expect(sdk.isSanctioned(other, { completeSet })).resolves.toBe(false);
    for (const mismatch of [
      { ...completeSet, entries: completeSet.entries.slice(1) },
      {
        ...completeSet,
        entries: [...completeSet.entries.slice(1), { address: other, riskScore: 60, tier: 2 }],
      },
      { ...completeSet, chainId: 1 },
      { ...completeSet, registry: other },
      { ...completeSet, root: '0x' + '55'.repeat(32) },
    ]) {
      await expect(sdk.getSanctionStatus(other, { completeSet: mismatch })).resolves.toMatchObject({
        status: 'unknown',
        quality: 'conflict',
      });
    }
  });

  it('refuses a positive RPC proof from a different root and reports no profile', async () => {
    const provider = providerFor({ verifyAddress: true, getMerkleRoot: '0x' + 'aa'.repeat(32) });
    const check = await create(provider).getSanctionStatus(account, { proof });
    expect(check).toMatchObject({
      status: 'unknown',
      sanctioned: null,
      profileExists: false,
      evidenceAt: null,
      merkleVerified: false,
      quality: 'conflict',
      reasonCode: 'proof_conflict',
    });
    expect(provider.calls.every((c) => c.blockTag === '0x1')).toBe(true);
  });

  it('binds a registry hit to one chain and block, retaining the older profile time', async () => {
    const provider = providerFor({
      isSanctioned: true,
      getProfile: [97n, account, 1699999000, 4, 86, true, true, []],
    });
    const check = await create(provider).getSanctionStatus(account);
    expect(check).toMatchObject({
      chainId,
      blockNumber: 1,
      blockHash: '0x' + '11'.repeat(32),
      blockTimestamp: 1700000000,
      evidenceAt: 1699999000,
      profileExists: true,
      profileRiskScore: 97,
      sourceConfidence: 86,
      status: 'sanctioned',
      scope: 'risk-registry',
      transactionAuthorized: false,
    });
    expect(provider.calls.map((c) => c.blockTag)).toEqual(['0x1']);
  });

  it('verified 100/4 membership identifies only the committed set, even with a score', async () => {
    const sdk = create(providerFor({ getAddressRiskScore: 100n, verifyAddress: true }));
    const check = await sdk.getSanctionStatus(account, { proof });
    expect(check).toMatchObject({
      status: 'sanctioned',
      sanctioned: true,
      scope: 'merkle-root',
      merkleRoot: root,
      merkleVerified: true,
    });
    expect(check.reason).not.toMatch(/OFAC/);
    await expect(sdk.isSanctioned(account, { proof })).resolves.toBe(true);
  });

  it('score 100 alone is high risk and cannot establish membership', async () => {
    const sdk = create(providerFor({ getAddressRiskScore: 100n }));
    await expect(sdk.getSanctionStatus(account)).resolves.toMatchObject({
      status: 'unknown',
      sanctioned: null,
      merkleRiskScore: 100,
      merkleVerified: null,
      reason: expect.stringContaining('高风险'),
    });
    await expect(sdk.isSanctioned(account)).rejects.toMatchObject({
      code: 'SANCTION_STATUS_UNKNOWN',
    });
  });

  it('invalid membership proof leaves the decision unknown', async () => {
    const sdk = create(providerFor());
    await expect(sdk.getSanctionStatus(account, { proof })).resolves.toMatchObject({
      status: 'unknown',
      sanctioned: null,
      merkleVerified: false,
    });
    await expect(sdk.isSanctioned(account, { proof })).rejects.toMatchObject({
      code: 'SANCTION_STATUS_UNKNOWN',
    });
  });
});
