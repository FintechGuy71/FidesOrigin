import { expect, it } from 'vitest';
import { Interface, getAddress } from 'ethers';
import { Decision, FidesOriginSDK, InvalidAddressError, SEPOLIA_ADDRESSES } from './index';
import { STABLE_COIN_ABI } from './abi';
import { MockProvider } from './mock-provider';

const ALICE = '0x1111111111111111111111111111111111111111';
const BOB = '0x2222222222222222222222222222222222222222';
const COIN_IFACE = new Interface([...STABLE_COIN_ABI]);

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
