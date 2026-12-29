import { expect, it } from 'vitest';
import { Interface, getAddress } from 'ethers';
import { Decision, ENGINE_CHECK_SKIPPED_REASON, FidesOriginSDK, InvalidAddressError, SEPOLIA_ADDRESSES } from './index';
import { STABLE_COIN_ABI } from './abi';
import { MockProvider } from './mock-provider';

const ALICE = '0x1111111111111111111111111111111111111111';
const BOB = '0x2222222222222222222222222222222222222222';
const COIN_IFACE = new Interface([...STABLE_COIN_ABI]);

it.each([
  [false, 4],
  [true, 255],
  [false, Decision.ALLOW],
  [false, Decision.FLAG],
] as const)('rejects ambiguous simulated results (success=%s, decision=%i)', async (success, decision) => {
  const provider = new MockProvider(11155111n, () =>
    COIN_IFACE.encodeFunctionResult('simulateTransfer', [
      success, decision, decision === 255 ? ENGINE_CHECK_SKIPPED_REASON : 'Unexpected result',
    ])
  );
  const sdk = new FidesOriginSDK(SEPOLIA_ADDRESSES, provider);
  await expect(sdk.simulateStableCoinTransfer(ALICE, BOB, 1n))
    .rejects.toMatchObject({ code: 'INVALID_SIMULATION_RESULT' });
});

it('keeps concurrent simulations for two different coins independent', async () => {
  const other = '0x3333333333333333333333333333333333333333';
  const provider = new MockProvider(11155111n, ({ to }) =>
    COIN_IFACE.encodeFunctionResult('simulateTransfer', to === other
      ? [true, Decision.FLAG, 'Flagged']
      : [false, Decision.BLOCK, 'Restricted'])
  );
  const sdk = new FidesOriginSDK(SEPOLIA_ADDRESSES, provider);
  const [override, fallback] = await Promise.all([
    sdk.simulateStableCoinTransfer(ALICE, BOB, 1n, other),
    sdk.simulateStableCoinTransfer(ALICE, BOB, 1n),
  ]);
  expect(override).toMatchObject({ decision: Decision.FLAG, wouldSucceed: true });
  expect(fallback).toMatchObject({ decision: Decision.BLOCK, wouldSucceed: false });
});

it('uses the requested coin for each simulation and falls back to the configured coin', async () => {
  const other = '0x3333333333333333333333333333333333333333';
  const provider = new MockProvider(11155111n, ({ to }) =>
    COIN_IFACE.encodeFunctionResult('simulateTransfer', to === other
      ? [false, Decision.BLOCK, 'Restricted']
      : [true, Decision.ALLOW, 'Allowed'])
  );
  const sdk = new FidesOriginSDK(SEPOLIA_ADDRESSES, provider);
  const first = await sdk.simulateStableCoinTransfer(ALICE, BOB, 1n);
  const second = await sdk.simulateStableCoinTransfer(ALICE, BOB, 2n, other);
  const third = await sdk.simulateStableCoinTransfer(ALICE, BOB, 3n);
  expect([first.outcome, second.outcome, third.outcome]).toEqual(['allowed', 'blocked', 'allowed']);
  expect(provider.calls.map(({ to }) => getAddress(to))).toEqual([
    getAddress(SEPOLIA_ADDRESSES.compliantStableCoin), other, getAddress(SEPOLIA_ADDRESSES.compliantStableCoin),
  ]);
  await expect(sdk.simulateStableCoinTransfer(ALICE, BOB, 4n, '0x' + '0'.repeat(40)))
    .rejects.toBeInstanceOf(InvalidAddressError);
  expect(provider.calls).toHaveLength(3);
});
