'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  DEFAULT_EXPECTED_CHAIN_ID,
  assertExpectedChain,
  assertContractCode,
  assertContractSelectors,
  functionSelector,
  loadAddressRegistry,
  resolveRegistryAddress,
} = require('./ops.js');

function fakeProvider(chainId, code) {
  return {
    getNetwork: async () => ({ chainId: chainId, name: 'fake' }),
    getCode: async () => code,
  };
}

test('default chain is Sepolia', async () => {
  assert.equal(DEFAULT_EXPECTED_CHAIN_ID, 11155111n);
  delete process.env.EXPECTED_CHAIN_ID;
  const r = await assertExpectedChain(fakeProvider(11155111n, '0x60'));
  assert.equal(r.chainId, 11155111n);
  assert.equal(r.expected, 11155111n);
  assert.equal(r.source, 'default');
});

test('a different chain is rejected before any write', async () => {
  delete process.env.EXPECTED_CHAIN_ID;
  await assert.rejects(
    () => assertExpectedChain(fakeProvider(1n, '0x60')),
    /Refusing to run: connected chainId 1 does not match the expected chainId 11155111/
  );
});

test('an explicit expected chain id wins', async () => {
  const r = await assertExpectedChain(fakeProvider(31337n, '0x60'), { expected: 31337 });
  assert.equal(r.chainId, 31337n);
  assert.equal(r.source, 'options');
});

test('the EXPECTED_CHAIN_ID env var is honoured', async () => {
  process.env.EXPECTED_CHAIN_ID = '1';
  try {
    const r = await assertExpectedChain(fakeProvider(1n, '0x60'));
    assert.equal(r.expected, 1n);
    assert.equal(r.source, 'env:EXPECTED_CHAIN_ID');
  } finally {
    delete process.env.EXPECTED_CHAIN_ID;
  }
});

test('a non-numeric expected chain id fails loudly', async () => {
  await assert.rejects(
    () => assertExpectedChain(fakeProvider(1n, '0x60'), { expected: 'mainnet' }),
    /Invalid expected chain id/
  );
});

test('a non-positive expected chain id is refused', async () => {
  await assert.rejects(
    () => assertExpectedChain(fakeProvider(1n, '0x60'), { expected: 0 }),
    /non-positive expected chain id/
  );
});

test('deployed bytecode is accepted', async () => {
  const code = await assertContractCode(fakeProvider(1n, '0x60806040'), '0xabc', 'Vault');
  assert.equal(code, '0x60806040');
});

test('an empty account is rejected', async () => {
  await assert.rejects(
    () => assertContractCode(fakeProvider(1n, '0x'), '0xabc', 'Vault'),
    /no contract code at Vault 0xabc/
  );
});

test('the registry resolves the current QuarantineVault', () => {
  const { registry } = loadAddressRegistry();
  const expected = registry.networks.sepolia.current.QuarantineVault;
  const r = resolveRegistryAddress('QuarantineVault');
  assert.equal(r.address, expected);
  assert.equal(r.source, 'registry:networks.sepolia.current.QuarantineVault');
  assert.equal(r.deprecatedKey, null);
});

test('an env override wins over the registry', () => {
  process.env.TEST_VAULT_ADDRESS = '0x1111111111111111111111111111111111111111';
  try {
    const r = resolveRegistryAddress('QuarantineVault', { env: 'TEST_VAULT_ADDRESS' });
    assert.equal(r.address, '0x1111111111111111111111111111111111111111');
    assert.equal(r.source, 'env:TEST_VAULT_ADDRESS');
    assert.equal(r.deprecatedKey, null);
  } finally {
    delete process.env.TEST_VAULT_ADDRESS;
  }
});

test('a deprecated address is refused', () => {
  const { registry } = loadAddressRegistry();
  const deprecated = registry.networks.sepolia.deprecated['QuarantineVault_v2.1'];
  process.env.TEST_VAULT_ADDRESS = deprecated;
  delete process.env.ALLOW_DEPRECATED_ADDRESS;
  try {
    assert.throws(
      () => resolveRegistryAddress('QuarantineVault', { env: 'TEST_VAULT_ADDRESS' }),
      /deprecated\.QuarantineVault_v2\.1/
    );
  } finally {
    delete process.env.TEST_VAULT_ADDRESS;
  }
});

test('a deprecated address can be allowed deliberately', () => {
  const { registry } = loadAddressRegistry();
  const deprecated = registry.networks.sepolia.deprecated['QuarantineVault_v2.1'];
  process.env.TEST_VAULT_ADDRESS = deprecated;
  process.env.ALLOW_DEPRECATED_ADDRESS = '1';
  try {
    const r = resolveRegistryAddress('QuarantineVault', { env: 'TEST_VAULT_ADDRESS' });
    assert.equal(r.address, deprecated);
    assert.equal(r.deprecatedKey, 'QuarantineVault_v2.1');
  } finally {
    delete process.env.TEST_VAULT_ADDRESS;
    delete process.env.ALLOW_DEPRECATED_ADDRESS;
  }
});

test('a required env var is not silently defaulted', () => {
  delete process.env.TEST_VAULT_ADDRESS;
  assert.throws(
    () => resolveRegistryAddress('QuarantineVault', { env: 'TEST_VAULT_ADDRESS', required: true }),
    /must be set explicitly for QuarantineVault/
  );
});

test('a required env var is satisfied when provided', () => {
  process.env.TEST_VAULT_ADDRESS = '0x1111111111111111111111111111111111111111';
  try {
    const r = resolveRegistryAddress('QuarantineVault', { env: 'TEST_VAULT_ADDRESS', required: true });
    assert.equal(r.address, '0x1111111111111111111111111111111111111111');
  } finally {
    delete process.env.TEST_VAULT_ADDRESS;
  }
});

test('a contract listed as notDeployed fails loudly', () => {
  assert.throws(() => resolveRegistryAddress('CompliantSmartWallet'), /notDeployed/);
});

test('the active Sepolia guard resolves and no current contract is listed as notDeployed', () => {
  const { registry } = loadAddressRegistry();
  assert.equal(
    resolveRegistryAddress('PreTransactionGuard').source,
    'registry:networks.sepolia.current.PreTransactionGuard'
  );
  for (const [network, { current, notDeployed = {} }] of Object.entries(registry.networks)) {
    const overlap = Object.keys(current).filter(name => name !== '$comment' && Object.hasOwn(notDeployed, name));
    assert.deepEqual(overlap, [], `${network} contracts with conflicting deployment status: ${overlap}`);
  }
});

test('an unknown contract name fails loudly', () => {
  assert.throws(
    () => resolveRegistryAddress('NoSuchContract'),
    /has no networks\.sepolia\.current\.NoSuchContract entry/
  );
});

test('an unknown network fails loudly', () => {
  assert.throws(
    () => resolveRegistryAddress('QuarantineVault', { network: 'mainnet' }),
    /has no network "mainnet"/
  );
});

test('the zero address is refused by the registry resolver', () => {
  process.env.TEST_VAULT_ADDRESS = '0x0000000000000000000000000000000000000000';
  try {
    assert.throws(
      () => resolveRegistryAddress('QuarantineVault', { env: 'TEST_VAULT_ADDRESS' }),
      /zero address/
    );
  } finally {
    delete process.env.TEST_VAULT_ADDRESS;
  }
});

test('all required selectors present is accepted', async () => {
  const code = '0x6080604063ca267f2863fa43a61c63213681cd63c92ee043';
  const r = await assertContractSelectors(fakeProvider(1n, code), '0xabc', [
    { signature: 'getRecordCount()', selector: '0xca267f28' },
    { signature: 'getRecordIdsPaginated(uint256,uint256)', selector: '0xfa43a61c' },
    { signature: 'getRecord(bytes32)', selector: '0x213681cd' },
    { signature: 'releaseFunds(bytes32)', selector: '0xc92ee043' },
  ], 'QuarantineVault');
  assert.equal(r, code);
});

test('a missing selector is reported by name', async () => {
  const code = '0x6080604063ca267f2863213681cd63c92ee043';
  await assert.rejects(
    () => assertContractSelectors(fakeProvider(1n, code), '0xabc', [
      { signature: 'getRecordCount()', selector: '0xca267f28' },
      { signature: 'getRecordIdsPaginated(uint256,uint256)', selector: '0xfa43a61c' },
    ], 'QuarantineVault'),
    /does not implement 1 required function\(s\): getRecordIdsPaginated\(uint256,uint256\) \(0xfa43a61c\)/
  );
});

test('an empty account is rejected before the selector check', async () => {
  await assert.rejects(
    () => assertContractSelectors(fakeProvider(1n, '0x'), '0xabc', [
      { signature: 'x()', selector: '0x12345678' },
    ], 'QuarantineVault'),
    /no contract code at QuarantineVault 0xabc/
  );
});

test('a malformed selector fails loudly', async () => {
  await assert.rejects(
    () => assertContractSelectors(fakeProvider(1n, '0x6080'), '0xabc', [
      { signature: 'x()', selector: '0x123' },
    ], 'QuarantineVault'),
    /Invalid selector/
  );
});

test('signature strings are converted to selectors', async (t) => {
  let selector;
  try {
    selector = functionSelector('getRecordCount()');
  } catch (e) {
    t.skip('ethers is not resolvable in this environment');
    return;
  }
  assert.equal(selector, '0xca267f28');
  const code = '0x6080604063' + selector.slice(2);
  await assertContractSelectors(fakeProvider(1n, code), '0xabc', ['getRecordCount()'], 'QuarantineVault');
});
