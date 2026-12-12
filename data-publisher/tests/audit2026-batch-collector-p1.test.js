'use strict';
/**
 * Regression tests - unit 08 (data-publisher collectors), P1 findings:
 *   - P1-3: one over-long country tag must not destroy a whole batch
 *   - P1-4: stale on-chain state / RPC errors must not be reported as published
 *   - P1-5: a ScamSniffer outage must not be recorded as a successful sync
 *   - P1-7: a batch above the gas cap must be split automatically
 */
process.env.RISK_REGISTRY_ADDRESS = '0x0000000000000000000000000000000000000001';
process.env.FATF_RISK_REGISTRY_ADDRESS = process.env.RISK_REGISTRY_ADDRESS;
process.env.PUBLISHER_PRIVATE_KEY = '0x' + '11'.repeat(32);

const axios = require('axios');
const { ethers } = require('ethers');
const {
  fetchScamSnifferAddresses,
  publishBatches,
  buildCountryTag,
} = require('../dist/src/batch-collector');

const MINED_AT = 1700000000;
const ADDRS = [
  '0x1111111111111111111111111111111111111111',
  '0x2222222222222222222222222222222222222222',
  '0x3333333333333333333333333333333333333333',
  '0x4444444444444444444444444444444444444444',
];

// The contract stores profile.lastUpdated = uint32(block.timestamp), so the
// mined block timestamp is the reference point of a successful write.
const provider = { getBlock: async () => ({ timestamp: MINED_AT }) };

function makeRegistry(options) {
  const opts = options || {};
  const gasFor = opts.gasFor || (() => 100000n);
  const profileFor = opts.profileFor || (() => [80, 2, [], MINED_AT, true]);
  const txFn = jest.fn(async () => ({
    hash: '0x' + 'ab'.repeat(32),
    wait: async () => ({ status: 1, blockNumber: 42 }),
  }));
  txFn.estimateGas = jest.fn(async (addresses) => gasFor(addresses.length));
  return {
    batchUpdateRiskProfiles: txFn,
    getRiskProfile: jest.fn(async (addr) => profileFor(addr)),
  };
}

function makeBatch(addresses, tags) {
  return {
    addresses: addresses,
    riskScores: addresses.map(() => 80),
    tiers: addresses.map(() => 3),
    sanctioned: addresses.map(() => true),
    tags: tags || addresses.map(() => ['ofac-sdn', 'sanctioned']),
  };
}

describe('audit2026 P1-3: a single over-long country tag must not destroy the batch', () => {
  it('builds a country tag that fits into bytes32', () => {
    const tag = buildCountryTag('United States Of America And A Very Long Country Name');
    expect(Buffer.byteLength(tag, 'utf8')).toBeLessThanOrEqual(31);
    expect(() => ethers.encodeBytes32String(tag)).not.toThrow();
    expect(tag.indexOf('country:')).toBe(0);
  });

  it('publishes the whole batch although one address carries an over-long tag', async () => {
    const registry = makeRegistry();
    const tags = [
      ['ofac-sdn'],
      ['country:' + 'X'.repeat(200)],
      ['ofac-sdn'],
    ];
    const result = await publishBatches({}, registry, makeBatch(ADDRS.slice(0, 3), tags), false, provider);
    expect(result.failed).toBe(0);
    expect(result.success).toBe(3);
  }, 20000);
});

describe('audit2026 P1-4: only a freshly written profile counts as published', () => {
  it('reports a stale on-chain profile as failed, not as published', async () => {
    const registry = makeRegistry({ profileFor: () => [80, 2, [], MINED_AT - 3600, true] });
    const result = await publishBatches({}, registry, makeBatch(ADDRS.slice(0, 2)), false, provider);
    expect(result.success).toBe(0);
    expect(result.failed).toBe(2);
  }, 20000);

  it('reports an RPC read failure as failed, not as published', async () => {
    const registry = makeRegistry({
      profileFor: () => { throw new Error('RPC unavailable'); },
    });
    const result = await publishBatches({}, registry, makeBatch(ADDRS.slice(0, 2)), false, provider);
    expect(result.success).toBe(0);
    expect(result.failed).toBe(2);
  }, 20000);

  it('reports a freshly written profile as published', async () => {
    const registry = makeRegistry();
    const result = await publishBatches({}, registry, makeBatch(ADDRS.slice(0, 2)), false, provider);
    expect(result.success).toBe(2);
    expect(result.failed).toBe(0);
  }, 20000);
});

describe('audit2026 P1-5: a ScamSniffer outage must not be recorded as a successful sync', () => {
  afterEach(() => jest.restoreAllMocks());

  it('rejects when the upstream answers with a non-array payload', async () => {
    jest.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: { error: 'upstream failure' } });
    await expect(fetchScamSnifferAddresses({ retries: 0 })).rejects.toThrow(/not an array/);
  });

  it('rejects when the upstream answers with HTTP 404', async () => {
    jest.spyOn(axios, 'get').mockRejectedValue(new Error('Request failed with status code 404'));
    await expect(fetchScamSnifferAddresses({ retries: 0 })).rejects.toThrow(/404/);
  });

  it('retries a transient failure and returns the addresses', async () => {
    const spy = jest.spyOn(axios, 'get')
      .mockRejectedValueOnce(new Error('socket hang up'))
      .mockResolvedValueOnce({ status: 200, data: [ADDRS[0]] });
    const result = await fetchScamSnifferAddresses({ retries: 1, retryDelayMs: 1 });
    expect(spy).toHaveBeenCalledTimes(2);
    expect(result).toHaveLength(1);
    expect(result[0].address).toBe(ADDRS[0]);
  });
});

describe('audit2026 P1-7: a batch above the gas cap must be split automatically', () => {
  it('halves the chunk size until the gas cap is met', async () => {
    const registry = makeRegistry({
      gasFor: (size) => (size > 1 ? 10000000n : 100000n),
    });
    const result = await publishBatches({}, registry, makeBatch(ADDRS.slice(0, 2)), false, provider);
    const sizes = registry.batchUpdateRiskProfiles.estimateGas.mock.calls.map((call) => call[0].length);
    expect(sizes).toEqual([2, 1, 1]);
    expect(result.success).toBe(2);
    expect(result.failed).toBe(0);
  }, 20000);
});
