import { Interface, ZeroAddress, id } from 'ethers';
import { describe, expect, it } from 'vitest';
import { FidesOriginSDK, SEPOLIA_ADDRESSES } from '../src/index';
import { FidesOriginSDK as LegacySDK } from '../../sdk/on-chain/src/index';
import { MERKLE_REGISTRY_ABI, RISK_REGISTRY_ABI } from '../src/abi';
import { MockProvider } from '../src/mock-provider';

const account = '0x' + '44'.repeat(20);
const chainId = 11155111;
const root = id('scenario-04:active-root');
const addresses = { ...SEPOLIA_ADDRESSES, riskOracle: '0x' + '33'.repeat(20) };
const abi = new Interface([...RISK_REGISTRY_ABI, ...MERKLE_REGISTRY_ABI]);

describe.each([
  ['on-chain-sdk', (provider: MockProvider) => new FidesOriginSDK(addresses, provider)],
  [
    'sdk/on-chain',
    (provider: MockProvider) => new LegacySDK(addresses, provider, undefined, { chainId }),
  ],
] as const)('%s', (_, create) => {
  it('04: a zero score without a profile or proof leaves membership unknown', async () => {
    const provider = new MockProvider(BigInt(chainId), ({ data }) => {
      switch (abi.parseTransaction({ data })?.name) {
        case 'getProfile':
          return abi.encodeFunctionResult('getProfile', [
            0n,
            ZeroAddress,
            0,
            0,
            0,
            false,
            false,
            [],
          ]);
        case 'getMerkleRoot':
          return abi.encodeFunctionResult('getMerkleRoot', [root]);
        case 'getAddressRiskScore':
          return abi.encodeFunctionResult('getAddressRiskScore', [0n]);
        default:
          throw new Error('No membership proof is available');
      }
    });
    const sdk = create(provider);
    await expect(sdk.getSanctionStatus(account)).resolves.toMatchObject({
      address: account,
      chainId,
      status: 'unknown',
      sanctioned: null,
      profileExists: false,
      profileRiskScore: null,
      evidenceAt: null,
      merkleRoot: root,
      merkleRiskScore: 0,
      merkleVerified: null,
      reasonCode: 'proof_missing',
      transactionAuthorized: false,
    });
    await expect(sdk.isSanctioned(account)).rejects.toMatchObject({
      code: 'SANCTION_STATUS_UNKNOWN',
    });
  });
});
