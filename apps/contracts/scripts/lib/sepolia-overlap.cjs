'use strict';

// Public receipts in finding 89. No signer or transaction methods.
const diamond = '0xdf36a8b16f064308eede21a740fac4e87b724f0e';
const proposals = [
  {
    txHash: '0x43a47eaaefca593348baa31ad3a97849777e065a31ad72e28b5a9feece24787a',
    hash: '0x03b26281650ffea0375de5dd50255e2abfb5c9cdc3e6afbca019407f3bd9ebbe',
  },
  {
    txHash: '0x89c9c756dffbc6e7bc6766e777c1ac262fbd72b83b6dc9ab065045a0d3bfcd45',
    hash: '0xc5e9409ecb368da6b5e8fecd3ad6fa0e07467f1bc85638fc2468e300db2f1115',
  },
];
const getter = 'function diamondCutProposals(bytes32) view returns (uint256 executeAfter,uint8 status)';

function proposalState(after, status) {
  if (typeof after !== 'bigint' || after < 0n || (status !== 0n && status !== 1n)
      || (after === 0n && status !== 0n)) {
    throw new Error('Unexpected DiamondCut proposal state');
  }
  if (after === 0n) return 'absent'; // Execution deletes the record. Absence is not a cancellation.
  return status === 1n ? 'cancelled' : 'pending';
}

function onHold(states) {
  return states.includes('pending') && !states.includes('cancelled');
}

async function assertNoSepoliaOverlap(ethers, target) {
  if (target.toLowerCase() !== diamond) return;
  const provider = ethers.provider;
  const { chainId } = await provider.getNetwork();
  if (chainId === 31337n) return;
  if (chainId !== 11155111n) throw new Error('Expected Sepolia for the recorded Diamond');
  const blockTag = await provider.getBlockNumber();
  if (!Number.isSafeInteger(blockTag) || blockTag <= 0) throw new Error('Invalid Sepolia block');
  const reader = new ethers.Contract(diamond, [getter], provider);
  const states = await Promise.all(proposals.map(async ({ hash }) => {
    const [after, status] = await reader.diamondCutProposals(hash, { blockTag });
    return proposalState(after, status);
  }));
  // Unlock time does not resolve overlap. Also stop if one entry disappeared
  // while the other is pending, since one cut may already have been applied.
  if (onHold(states)) {
    throw new Error(`Sepolia DiamondCut hold at block ${blockTag} (${states.join(', ')}). Review finding 89.`);
  }
}

module.exports = { diamond, proposals, getter, proposalState, onHold, assertNoSepoliaOverlap };
