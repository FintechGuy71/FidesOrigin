require('../hardhat-v3.cjs');
'use strict';

const { expect } = require('chai');
const { Interface, id } = require('ethers');

// RiskRegistry.sol: `error StorageLayoutMismatch(uint256 expected, uint256 actual);`
const MISMATCH_INTERFACE = new Interface([
  'error StorageLayoutMismatch(uint256 expected, uint256 actual)',
]);
const MISMATCH_SELECTOR = id('StorageLayoutMismatch(uint256,uint256)').slice(0, 10);

/**
 * 从 ethers v6 / Hardhat 3 EDR provider 抛出的错误里取出原始 revert payload。
 * 失败交易通常同时把 payload 放在 error.data / error.data.data / error.info.error.data。
 */
function extractRevertData(error) {
  const candidates = [];
  const push = (value) => {
    if (typeof value === 'string') {
      candidates.push(value);
    } else if (value && typeof value === 'object' && typeof value.data === 'string') {
      candidates.push(value.data);
    }
  };
  push(error && error.data);
  push(error && error.error);
  push(error && error.info && error.info.error);
  push(error && error.info && error.info.error && error.info.error.error);
  push(error && error.receipt);
  for (const candidate of candidates) {
    if (/^0x[0-9a-fA-F]{8,}$/.test(candidate)) return candidate;
  }
  return null;
}

/**
 * 断言一笔交易/调用以 RiskRegistry 的自定义错误 StorageLayoutMismatch(expected, actual) 回滚。
 * 直接解码 revert payload，因此参数是逐字节校验的，而不是靠错误文案匹配。
 */
async function expectStorageLayoutMismatch(promise, expected, actual) {
  let error = null;
  try {
    const tx = await promise;
    if (tx && typeof tx.wait === 'function') await tx.wait();
  } catch (e) {
    error = e;
  }

  expect(error, 'expected the call to revert with StorageLayoutMismatch').to.be.an('error');
  const data = extractRevertData(error);
  expect(data, 'the revert payload must be present in the raised error').to.be.a('string');
  expect(
    data.slice(0, 10),
    'the revert must use the StorageLayoutMismatch selector',
  ).to.equal(MISMATCH_SELECTOR);

  const decoded = MISMATCH_INTERFACE.decodeErrorResult('StorageLayoutMismatch', data);
  expect(
    BigInt(decoded.expected),
    'StorageLayoutMismatch(expected) must equal the proxy storageLayoutVersion',
  ).to.equal(BigInt(expected));
  expect(
    BigInt(decoded.actual),
    'StorageLayoutMismatch(actual) must equal the layout version declared by the target',
  ).to.equal(BigInt(actual));

  return error;
}

module.exports = {
  MISMATCH_INTERFACE,
  MISMATCH_SELECTOR,
  extractRevertData,
  expectStorageLayoutMismatch,
};
