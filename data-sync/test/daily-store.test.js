'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readHistory, prepare, appendRecord, activate } = require('../src/dailyStore');
const { digest } = require('../src/dailyRelease');

const manifest = {
  schema: 'fidesorigin.daily.v1', chain: 'sepolia', chain_id: 11155111,
  evidence_at: new Date().toISOString(), expires_at: new Date(Date.now() + 3600000).toISOString(),
  members: {}, pending_removals: [], removed: [], review_candidates: [], repair: [], recovered: [],
  previous_version: null, storage: 'postgres',
};
const release = { version: digest(manifest), manifest, storage: 'postgres' };
const snapshot = { block_number: 45, block_hash: '0x' + 'a'.repeat(64) };

test('only a completely unmigrated database may use the explicit compatibility mode', async () => {
  const db = rows => ({ query: async () => ({ rows }) });
  assert.equal((await readHistory(db([{ releases: false, outbox: false }]))).storage, 'compatibility');
  await assert.rejects(readHistory(db([{ releases: true, outbox: false }])), /incomplete/);
  await assert.rejects(readHistory(db([])), /incomplete/);
  await assert.rejects(readHistory({ query: async () => { throw Error('offline'); } }), /offline/);
});

test('no successful intent or hash acknowledgement without the expected durable row', async () => {
  const db = { query: async () => ({ rowCount: 0 }) };
  await assert.rejects(prepare(db, release), /prepare/);
  await assert.rejects(appendRecord(db, release, [], { phase: 'intent' }), /journal/);
});

test('a different journal or active version blocks the activation transaction', async () => {
  const prepared = { ...release, journal: [], status: 'prepared' };
  const db = rows => ({ query: async () => ({ rows, rowCount: rows.length }) });
  await assert.rejects(activate(db([{ ...prepared, journal: [{ phase: 'intent' }] }]),
    release, [], { snapshot }), /journal/);
  await assert.rejects(activate(db([prepared, { version: 'other', status: 'active' }]),
    release, [], { snapshot }), /version/);
});

test('a migrated but read-only database cannot approve a daily signing plan', async () => {
  const db = { query: async () => ({ rows: [{ releases: true, outbox: true, writable: false }] }) };
  await assert.rejects(readHistory(db), /journal privileges/);
});


test('activation retains the finalized proof and actual row counts with the release', async () => {
  const prepared = { ...release, journal: [], status: 'prepared' };
  const proof = { snapshot, verified: [], journal_digest: digest([]) };
  const receipt = { upserted: 51, delisted: 1 };
  let record;
  const db = {
    async query(sql, params) {
      if (sql.includes('FOR UPDATE')) return { rows: [prepared] };
      if (sql.includes("SET status = 'superseded'")) return { rowCount: 0 };
      if (sql.includes("SET status = 'active'")) record = params[3];
      return { rowCount: 1 };
    },
  };
  await activate(db, release, [], proof, receipt);
  assert.deepEqual(JSON.parse(record), [{ phase: 'activated', proof, database: receipt }]);
});
