// Test-only bridge for the existing CommonJS Mocha suite on Hardhat 3.
// No deployment script relies on this module loader bridge.
const Module = require('node:module');
const path = require('node:path');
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

// [AUDIT 2026-12-07 05-P2] 原谓词 `/[\\/]test[\\/]/` 会匹配任何名为 test 的目录——包括
// apps/contracts/contracts/test/mocks/。将来在那里新增的辅助合约若 require('hardhat')，会拿到
// 本文件手工构造的代理对象（connection 在 before() 里异步建立，network/artifacts 都是其代理），
// 而不是真实 HRE，且该替换是进程级、从不卸载。
// 收窄为「只匹配本目录树」，并在全部用例结束后把 Module._load 还原。
const TEST_DIR = __dirname;
const originalLoad = Module._load;
const patchedLoad = function (request, parent, isMain) {
  if (parent?.filename && parent.filename.startsWith(TEST_DIR + path.sep)) {
    if (request === 'hardhat') return { ethers, upgrades, network, artifacts };
    if (request === '@nomicfoundation/hardhat-network-helpers') return { time };
  }
  return originalLoad.call(this, request, parent, isMain);
};
Module._load = patchedLoad;

after(function () {
  if (Module._load === patchedLoad) Module._load = originalLoad;
});
