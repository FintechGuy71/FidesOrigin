'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { PrismaClient } = require('@prisma/client');
const { PrismaLibSql } = require('@prisma/adapter-libsql');
const { ChainalysisAdapter } = require('../src/adapters/chainalysisAdapter');
const { ChainalysisDataFetcher } = require('../scripts/fetchChainalysisData');
const { RiskDataSyncService } = require('../src/syncService');

const address = '0x' + 'a'.repeat(40);

test('historical import never attributes its static candidates to an unconfigured vendor', async () => {
  for (const key of [null, '', '   ']) {
    const adapter = new ChainalysisAdapter(key);
    await assert.rejects(adapter.fetchSanctions(), /API key not configured/i);
    assert.equal(adapter.lastRun, null);
  }
});

test('a missing API key is visible to status checks and stops single-source imports', async () => {
  const service = Object.create(RiskDataSyncService.prototype);
  service.adapters = {
    chainalysis: new ChainalysisAdapter(' '),
    ofac: {},
    etherscan: { isAvailable: () => false },
  };
  const { chainalysis, ofac, etherscan } = await service.getDataSourceStatus();
  assert.deepEqual(chainalysis, { available: false, hasApiKey: false });
  assert.deepEqual(ofac, { available: true, hasApiKey: false });
  assert.deepEqual(etherscan, { available: false, hasApiKey: false });
  await assert.rejects(service.syncSingleSource('chainalysis'), /API key not configured/i);
});

test('batch checks cannot drop a failed lookup or report an incomplete import as successful', async t => {
  const adapter = new ChainalysisAdapter('fixture');
  const service = Object.create(RiskDataSyncService.prototype);
  service.adapters = { chainalysis: adapter };
  service.db = { saveAddresses: async () => assert.fail('partial results must not be stored') };
  t.mock.method(adapter.client, 'post', async (_, { address: query }) => {
    if (query === adapter.knownSanctionedAddresses[0]) throw new Error('HTTP 429');
    return { status: 200, data: { sanctions: [{ list: 'OFAC' }] } };
  });
  await assert.rejects(adapter.batchCheck([adapter.knownSanctionedAddresses[0]]), /429/);
  await assert.rejects(service.syncSingleSource('chainalysis'), /incomplete/i);
  assert.equal(adapter.lastRun.failures, 1);
  assert.equal(adapter.lastRun.degraded, true);
});

test('a complete positive batch can create and update a risk address in isolated SQLite', async t => {
  const prisma = new PrismaClient({ adapter: new PrismaLibSql({ url: 'file::memory:' }) });
  t.after(() => prisma.$disconnect());
  const migration = require.resolve('../prisma/migrations/20260401074407_init/migration.sql');
  await prisma.$executeRawUnsafe(fs.readFileSync(migration, 'utf8').split(';')[0]);
  const source = new ChainalysisDataFetcher('fixture', prisma);
  t.mock.method(source.client, 'post', async () => ({
    status: 200, data: { identifications: [{ category: 'sanctions' }] },
  }));
  const { sanctionedAddresses, errors } = await source.screenAddresses([address]);
  assert.deepEqual(errors, []);
  assert.deepEqual(await source.saveToDatabase(sanctionedAddresses),
    { newCount: 1, updatedCount: 0, writeErrors: [] });
  assert.deepEqual(await source.saveToDatabase(sanctionedAddresses),
    { newCount: 0, updatedCount: 1, writeErrors: [] });
});

for (const { name, create, method, field, hit } of [
  { name: 'adapter', create: () => new ChainalysisAdapter('fixture'), method: 'checkAddress',
    field: 'sanctions', hit: { list: 'OFAC' } },
  { name: 'standalone', create: () => new ChainalysisDataFetcher('fixture'), method: 'screenAddress',
    field: 'identifications', hit: { category: 'sanctions' } },
]) {
  test(`${name} distinguishes explicit results from HTTP errors and ambiguous responses`, async t => {
    const source = create();
    let reply;
    t.mock.method(source.client, 'post', async () => {
      if (reply instanceof Error) throw reply;
      return reply;
    });
    const screen = () => source[method](address);
    reply = Object.assign(new Error('HTTP 404'), { response: { status: 404 } });
    await assert.rejects(screen, /404/);
    reply = { status: 202, data: { [field]: [] } };
    await assert.rejects(screen);
    for (const data of [
      null, {}, '<html>login</html>', { [field]: 'invalid' }, { [field]: [null] },
      { [field]: [{}] }, { [field]: [{ category: 'scam' }] }, { [field]: [], error: 'timeout' },
      { [field]: [], complete: false }, { [field]: [], isSanctioned: true },
      { [field]: [hit], address: '0x' + 'b'.repeat(40) },
      { [field]: [hit, { ...hit, address: '0x' + 'b'.repeat(40) }] },
      { [field]: [{ ...hit, error: 'timeout' }] },
      { [field]: [{ ...hit, errors: ['timeout'] }] },
      { [field]: [{ ...hit, success: false }] },
      { [field]: [{ ...hit, complete: false }] },
      { [field]: [{ ...hit, isSanctioned: false }] },
    ]) {
      reply = { status: 200, data };
      await assert.rejects(screen);
    }
    reply = { status: 200, data: { [field]: [] } };
    assert.equal(await screen(), null);
    reply = { status: 200, data: { [field]: [hit, { ...hit, address: address.toUpperCase() }] } };
    const match = await screen();
    assert.equal(match.isSanctioned, true);
    assert.equal(match.address, address);
  });
}
