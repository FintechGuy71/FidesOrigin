'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { RiskDataSyncService } = require('../src/syncService');

const rows = ['a', 'b'].map(c => ({ address: '0x' + c.repeat(40) }));
const complete = { newCount: 1, updatedCount: 1, errors: 0 };

function syncService(saveAddresses) {
  const fetch = async () => rows;
  const service = Object.create(RiskDataSyncService.prototype);
  service.adapters = {
    ofac: { fetchSanctions: fetch },
    chainalysis: { isAvailable: () => true, fetchSanctions: fetch },
    opensource: { fetchAllRiskAddresses: fetch },
    etherscan: { fetchKnownRiskAddresses: fetch },
  };
  service.db = { saveAddresses, getStats: async () => ({}), disconnect: async () => {} };
  return service;
}

for (const source of ['OFAC_SDN', 'Chainalysis', 'OpenSource']) {
  test(`historical import fails if ${source} reports a write error or incomplete totals`, async t => {
    t.mock.method(console, 'error', () => {});
    for (const result of [{ ...complete, errors: 1 }, { ...complete, newCount: 0 }]) {
      const service = syncService(async (_, name) => name === source ? result : complete);
      const disconnected = t.mock.method(service.db, 'disconnect');
      const outcome = await service.runHistoricalImport();
      assert.equal(outcome.success, false);
      assert.ok(outcome.errorId);
      assert.equal(disconnected.mock.callCount(), 1);
    }
  });
}

test('single-source imports reject failed writes and missing or inconsistent counts', async () => {
  for (const result of [
    { ...complete, errors: 1 }, { ...complete, updatedCount: 0 }, { ...complete, updatedCount: 2 },
    { ...complete, updatedCount: -1, newCount: 3 }, { ...complete, newCount: '1' }, {}, null,
  ]) {
    const service = syncService(async () => result);
    await assert.rejects(service.syncSingleSource('chainalysis'), /incomplete database write/i);
  }
});

test('valid new and updated row counts succeed for all sources', async () => {
  const service = syncService(async () => complete);
  assert.equal((await service.runHistoricalImport()).success, true);
  for (const name of Object.keys(service.adapters)) {
    assert.deepEqual(await service.syncSingleSource(name), { success: true, ...complete });
  }
});
