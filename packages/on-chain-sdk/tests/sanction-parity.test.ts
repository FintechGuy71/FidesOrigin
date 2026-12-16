import { Interface } from 'ethers';
import { describe, expect, it } from 'vitest';
import { FidesOriginSDK, SEPOLIA_ADDRESSES } from '../src/index';
import { FidesOriginSDK as LegacySDK } from '../../sdk/on-chain/src/index';
import { RISK_REGISTRY_ABI, MERKLE_REGISTRY_ABI } from '../src/abi';
import { MockProvider } from '../src/mock-provider';

const account = '0x1111111111111111111111111111111111111111';
const root = '0x' + 'ab'.repeat(32);
const proof = ['0x' + 'cd'.repeat(32)];
const abi = new Interface([...RISK_REGISTRY_ABI, ...MERKLE_REGISTRY_ABI]);
const chainId = 11155111;
const addresses = { ...SEPOLIA_ADDRESSES, riskOracle: '0x' + '33'.repeat(20) };

function providerFor(overrides: Record<string, unknown> = {}) {
  const replies: Record<string, unknown> = {
    isSanctioned: false,
    getMerkleRoot: root,
    getAddressRiskScore: 0n,
    verifyAddress: false,
    ...overrides,
  };
  return new MockProvider(BigInt(chainId), ({ data }) => {
    const name = abi.parseTransaction({ data })?.name;
    if (!name || !(name in replies)) throw new Error('No fixture for ' + name);
    return abi.encodeFunctionResult(name, [replies[name]]);
  });
}

describe.each([
  ['on-chain-sdk', (provider: MockProvider) => new FidesOriginSDK(addresses, provider)],
  ['sdk/on-chain', (provider: MockProvider) => new LegacySDK(addresses, provider, undefined, { chainId })],
] as const)('%s', (_, create) => {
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
