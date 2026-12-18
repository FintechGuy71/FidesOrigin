'use strict';

// Exercise the CLI's public entry point without a network, signer or disk state.
jest.mock('../dist/src/config', () => ({ config: { fatf: {}, publisher: { dryRun: false, batchSize: 100 } } }));
jest.mock('../dist/src/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));
jest.mock('../dist/src/kms-key-manager', () => ({
  createKeyManager: async () => ({ getSigner: async () => ({}), getAddress: async () => 'mock-oracle' }),
}));
jest.mock('ethers', () => ({
  ethers: { ...jest.requireActual('ethers').ethers, JsonRpcProvider: jest.fn(), Contract: jest.fn() },
}));
jest.mock('axios', () => ({ get: jest.fn() }));
jest.mock('fs', () => ({
  existsSync: file => file.endsWith('synced-addresses.json'),
  readFileSync: jest.fn(), writeFileSync: jest.fn(), copyFileSync: jest.fn(),
  chmodSync: jest.fn(), renameSync: jest.fn(),
}));

const fs = require('fs');
const axios = require('axios');
const { ethers } = require('ethers');
const { publishBatches, runBatchSync } = require('../dist/src/batch-collector');

test('retrying a batch keeps old Scam Sniffer state read-only and publishes only the OFAC update', async () => {
  const ofac = '0x' + '10'.repeat(20);
  const retired = { count: 1, addresses: ['0x' + '20'.repeat(20)], failed: ['0x' + '30'.repeat(20)] };
  fs.readFileSync.mockReturnValue(JSON.stringify({ sources: { scamsniffer: retired } }));
  axios.get.mockImplementation(async url => ({
    status: 200,
    data: url.includes('us_ofac_sdn')
      ? JSON.stringify([{ id: 'ofac', schema: 'CryptoWallet', properties: { address: [ofac] } }])
      : [...retired.failed, '0x' + '40'.repeat(20)],
  }));
  const published = [];
  const publish = async (_addresses, scores) => {
    published.push(...scores);
    return { hash: 'mock-hash', wait: async () => ({ status: 1, blockNumber: 42 }) };
  };
  publish.estimateGas = async () => 100000n;
  ethers.JsonRpcProvider.mockImplementation(() => ({ getBlock: async () => ({ timestamp: 100 }) }));
  ethers.Contract.mockImplementation(() => ({
    hasRole: async () => true,
    batchUpdateRiskProfiles: publish,
    getRiskProfile: async () => [100, 4, [], 100, true],
  }));

  const result = await runBatchSync({ retryFailed: true });

  expect(published).toEqual([100]);
  expect(axios.get.mock.calls.map(([url]) => url)).toEqual([expect.stringContaining('us_ofac_sdn')]);
  expect(result).toEqual({ totalNew: 1, published: 1, failed: 0, sources: { 'ofac-sdn': 1, scamsniffer: 0 } });
  const saved = fs.writeFileSync.mock.calls.filter(([file]) => file.includes('.json.tmp.')).at(-1);
  expect(JSON.parse(saved[1]).sources.scamsniffer).toEqual(retired);
});

test.each(['scamsniffer-phishing', 'SCAM_SNIFFER', 'SCAM_SNIFFER_STATIC', 'scamsniffer'])(
  'a manually replayed batch containing %s is rejected before any registry call',
  async tag => {
    const send = jest.fn();
    send.estimateGas = jest.fn().mockRejectedValue(new Error('Unexpected registry call'));
    const batch = {
      addresses: ['0x' + '10'.repeat(20), '0x' + '20'.repeat(20)],
      riskScores: [100, 75],
      tiers: [4, 2],
      sanctioned: [true, false],
      tags: [['ofac-sdn'], [tag, 'scam']],
    };
    await expect(publishBatches({}, { batchUpdateRiskProfiles: send }, batch, false))
      .rejects.toThrow(/historical Scam Sniffer/i);
    expect(send.estimateGas).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  }
);
