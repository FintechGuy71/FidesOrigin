'use strict';

// CommonJS facade for the retained operational scripts. The selected network is
// explicit, and only this module creates the connection or upgrades plugin.
const { ethers: ethersLibrary } = require('ethers');

let runtime;
let initializing;
const networkMethods = new Set([
  'getSigner', 'getSigners', 'getImpersonatedSigner', 'getContractFactory',
  'getContractFactoryFromArtifact', 'getContractAt', 'getContractAtFromArtifact',
  'deployContract', 'provider',
]);

const ethers = new Proxy({}, {
  get(_target, property) {
    if (!runtime) {
      if (!networkMethods.has(property)) return ethersLibrary[property];
      throw new Error('Call initializeHardhat() before accessing the blockchain');
    }
    const value = runtime.connection.ethers[property];
    // Binding constructors such as Wallet removes their static methods.
    return typeof value === 'function' && networkMethods.has(property)
      ? value.bind(runtime.connection.ethers) : value;
  },
});
const upgrades = new Proxy({}, {
  get(_target, property) {
    if (!runtime) throw new Error('Call initializeHardhat() before using upgrades');
    const value = runtime.upgrades[property];
    return typeof value === 'function' ? value.bind(runtime.upgrades) : value;
  },
});
const network = new Proxy({}, {
  get(_target, property) {
    if (runtime) return runtime.network[property];
    if (property === 'name') return process.env.HARDHAT_NETWORK ?? 'hardhat';
    throw new Error('Call initializeHardhat() before accessing the network');
  },
});
const hre = new Proxy({}, {
  get(_target, property) {
    if (property === 'initializeHardhat') return initializeHardhat;
    if (property === 'ethers') return ethers;
    if (property === 'upgrades') return upgrades;
    if (property === 'network') return network;
    if (!runtime) throw new Error(`Call initializeHardhat() before accessing hre.${String(property)}`);
    const value = runtime.hre[property];
    return typeof value === 'function' ? value.bind(runtime.hre) : value;
  },
});

async function initializeHardhat() {
  if (runtime) return runtime;
  if (initializing) return initializing;
  initializing = (async () => {
    const hreModule = await import('hardhat');
    const environment = hreModule.default;
    const networkName = environment.globalOptions.network || process.env.HARDHAT_NETWORK || 'hardhat';
    const connection = await environment.network.create(networkName);
    const { upgrades: upgradesFactory } = await import('@openzeppelin/hardhat-upgrades');
    const upgradesApi = await upgradesFactory(environment, connection);
    runtime = {
      hre: environment,
      connection,
      upgrades: upgradesApi,
      network: {
        name: connection.networkName,
        chainId: connection.networkConfig.chainId,
        provider: connection.provider,
      },
    };
    return runtime;
  })();
  try {
    return await initializing;
  } catch (error) {
    initializing = undefined;
    throw error;
  }
}

Object.assign(hre, { initializeHardhat });
module.exports = hre;
module.exports.ethers = ethers;
module.exports.upgrades = upgrades;
module.exports.network = network;
module.exports.initializeHardhat = initializeHardhat;
