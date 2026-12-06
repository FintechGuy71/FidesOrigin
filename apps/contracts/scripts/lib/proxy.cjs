'use strict';

const { ethers } = require('ethers');

// ethers.id returns a hexadecimal string, so this calculation does not depend on
// ethereumjs-util's legacy Buffer-return behavior under ethereum-cryptography 2.x.
const IMPLEMENTATION_SLOT = ethers.toBeHex(
  ethers.toBigInt(ethers.id('eip1967.proxy.implementation')) - 1n,
  32,
);

async function readImplementationAddress(provider, proxyAddress) {
  if (!ethers.isAddress(proxyAddress) || proxyAddress === ethers.ZeroAddress) {
    throw new Error('A valid, non-zero proxy address is required');
  }
  if (await provider.getCode(proxyAddress) === '0x') {
    throw new Error(`Proxy has no deployed code: ${proxyAddress}`);
  }
  const storage = await provider.getStorage(proxyAddress, IMPLEMENTATION_SLOT);
  if (!/^0x[0-9a-fA-F]{64}$/.test(storage)) {
    throw new Error('The RPC returned an invalid ERC-1967 storage word');
  }
  if (!/^0x0{24}[0-9a-fA-F]{40}$/.test(storage) || BigInt(storage) === 0n) {
    throw new Error(`The ERC-1967 slot does not contain an implementation address: ${proxyAddress}`);
  }
  const implementation = ethers.getAddress(ethers.dataSlice(storage, 12));
  if (await provider.getCode(implementation) === '0x') {
    throw new Error(`Implementation has no deployed code: ${implementation}`);
  }
  return implementation;
}

module.exports = { IMPLEMENTATION_SLOT, readImplementationAddress };
