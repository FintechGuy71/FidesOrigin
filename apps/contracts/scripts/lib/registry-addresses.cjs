'use strict';

const { isAddress, ZeroAddress } = require('ethers');

function registryAddresses(current) {
  const contracts = Object.entries(current).filter(([name]) => name !== '$comment');
  if (!contracts.length) throw new Error('No current deployments');
  for (const [name, address] of contracts) {
    if (!isAddress(address) || address.toLowerCase() === ZeroAddress) {
      throw new Error(`Invalid deployment address for ${name}`);
    }
  }
  return contracts;
}

module.exports = { registryAddresses };
