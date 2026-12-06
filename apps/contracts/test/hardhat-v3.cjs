// Test-only bridge for the existing CommonJS Mocha suite on Hardhat 3.
// No deployment script relies on this module loader bridge.
const Module = require('node:module');
const { ethers: ethersLibrary } = require('ethers');

let connection;
let upgradesApi;
let hre;
const networkMethods = new Set([
  'getSigner', 'getSigners', 'getImpersonatedSigner', 'getContractFactory',
  'getContractFactoryFromArtifact', 'getContractAt', 'getContractAtFromArtifact',
  'deployContract', 'provider',
]);
const ethers = new Proxy({}, {
  get(_target, property) {
    if (!connection && !networkMethods.has(property)) return ethersLibrary[property];
    const value = connection.ethers[property];
    // Binding constructors such as Wallet removes their static methods.
    return typeof value === 'function' && networkMethods.has(property)
      ? value.bind(connection.ethers) : value;
  },
});
const upgrades = new Proxy({}, {
  get(_target, property) {
    const value = upgradesApi[property];
    return typeof value === 'function' ? value.bind(upgradesApi) : value;
  },
});
const network = new Proxy({}, {
  get(_target, property) {
    if (property === 'provider') return connection.provider;
    if (property === 'name') return connection.networkName;
    return connection.networkConfig[property];
  },
});
const artifacts = new Proxy({}, {
  get(_target, property) {
    const value = hre.artifacts[property];
    return typeof value === 'function' ? value.bind(hre.artifacts) : value;
  },
});

before(async function () {
  hre = (await import('hardhat')).default;
  connection = await hre.network.create(hre.globalOptions.network || 'hardhat');
  const { upgrades: upgradesFactory } = await import('@openzeppelin/hardhat-upgrades');
  upgradesApi = await upgradesFactory(hre, connection);
});

const time = new Proxy(function () {}, {
  get(_target, property) { return connection.networkHelpers.time[property]; },
  apply(_target, _thisArg, args) { return connection.networkHelpers.time(...args); },
});

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'hardhat' && parent?.filename && /[\\/]test[\\/]/.test(parent.filename)) {
    return { ethers, upgrades, network, artifacts };
  }
  if (request === '@nomicfoundation/hardhat-network-helpers' && parent?.filename && /[\\/]test[\\/]/.test(parent.filename)) {
    return { time };
  }
  return originalLoad.call(this, request, parent, isMain);
};
