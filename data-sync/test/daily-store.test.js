'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readHistory, prepare, appendRecord, activate } = require('../src/dailyStore');
const { digest } = require('../src/dailyRelease');

const observedAt = new Date().toISOString();
const manifest = {
  schema: 'fidesorigin.daily.v1', chain: 'sepolia', chain_id: 11155111,
  evidence_at: observedAt, expires_at: new Date(Date.now() + 3600000).toISOString(),
  members: {}, pending_removals: [], removed: [], review_candidates: [], repair: [], recovered: [],
  previous_version: null, storage: 'postgres',
  risk_only: [], community: { healthy: false, count: 0, digest: digest([]), observed_at: observedAt },
};
const release = { version: digest(manifest), manifest, storage: 'postgres' };
const snapshot = { block_number: 45, block_hash: '0x' + 'a'.repeat(64) };

test('only a completely unmigrated database may use the read-only history fallback', async () => {
  const db = rows => ({ query: async () => ({ rows }) });
  assert.equal((await readHistory(db([{ releases: false, outbox: false }]))).storage, 'compatibility');
  await assert.rejects(readHistory(db([{ releases: true, outbox: false }])), /incomplete/);
  await assert.rejects(readHistory(db([])), /incomplete/);
  await assert.rejects(readHistory({ query: async () => { throw Error('offline'); } }), /offline/);
});

test('missing migration 009 cannot prepare a real daily plan, even with zero chain changes', async t => {
  const { prepareDaily } = require('../scripts/prepare-daily');
  const { Client } = require('pg');
  t.mock.property(process, 'env', { BACKEND_DATABASE_URL: 'postgresql://localhost/unused' });
  t.mock.method(Client.prototype, 'connect', async () => {});
  t.mock.method(Client.prototype, 'end', async () => {});
  t.mock.method(Client.prototype, 'query', async () => ({ rows: [{ releases: false, outbox: false }] }));
  await assert.rejects(prepareDaily({ entries: [], sanctioned: [] }), /009/);
  const legacy = { ...manifest, storage: 'compatibility' };
  const { checkRelease } = require('../src/dailyRelease');
  assert.throws(() => checkRelease({ version: digest(legacy), storage: legacy.storage, manifest: legacy }), /scope/);
});

test('planning takes the projection lock and commits before returning to the signer', async () => {
  const calls = [];
  const db = { async query(sql, params) {
    if (sql.includes('pg_advisory_xact_lock(')) {
      assert.match(sql, /hashtext\('fidesorigin\.daily\.release'\)/);
      assert.deepEqual(params, ['sepolia']);
      calls.push('LOCK');
    } else calls.push(sql.trim().split(/\s+/)[0]);
    return { rowCount: 1 };
  } };
  await prepare(db, release);
  assert.deepEqual(calls, ['BEGIN', 'SET', 'LOCK', 'INSERT', 'COMMIT']);
});

test('journal acknowledgement requires an exact persisted prefix and a successful commit', async () => {
  const intent = { phase: 'intent', nonce: 5 };
  const signed = { ...intent, phase: 'signed', hash: '0x' + '1'.repeat(64) };
  for (const mode of ['wrong journal', 'commit failure', 'ok']) {
    const calls = [];
    const db = { async query(sql) {
      const op = sql.trim().split(/\s+/)[0];
      calls.push(op);
      if (op === 'COMMIT' && mode === 'commit failure') throw Error('commit unavailable');
      return { rowCount: 1, rows: [{ journal: mode === 'wrong journal' ? [intent] : [intent, signed] }] };
    } };
    const record = appendRecord(db, release, [intent], signed);
    if (mode === 'ok') {
      await record;
      assert.deepEqual(calls, ['BEGIN', 'SET', 'UPDATE', 'COMMIT']);
    } else {
      await assert.rejects(record, /journal|commit/);
      assert.equal(calls.at(-1), 'ROLLBACK');
    }
  }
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

test('retire the old scored projection once, never accept a skipped cleanup or write on outage', async () => {
  const [old, retained, added, listed, cooling, removed] = [1, 2, 3, 4, 5, 6].map(i => '0x' + String(i).repeat(40));
  const priorRisk = [old, retained, listed, cooling, removed];
  const prior = { ...manifest, risk_only: priorRisk,
    community: { ...manifest.community, healthy: true, count: priorRisk.length, digest: digest(priorRisk) } };
  for (const mode of ['replacement', 'failure', 'skipped', 'outage']) {
    const risk = mode === 'outage' ? [old, retained] : [retained, added];
    const m = { ...manifest, previous_version: digest(prior), members: { [listed]: {} },
      removed: [removed], pending_removals: [cooling], risk_only: risk,
      community: { ...manifest.community, healthy: mode !== 'outage', count: risk.length, digest: digest(risk) } };
    const next = { version: digest(m), manifest: m, storage: 'postgres' };
    const events = [];
    const db = { async query(sql, params) {
      if (sql.includes('SELECT version, status, manifest')) return { rows: [
        { ...next, journal: [], status: 'prepared' }, { version: digest(prior), manifest: prior, status: 'active' },
      ] };
      if (sql.includes('UPDATE address_risks')) {
        events.push('retire');
        assert.deepEqual(params, ['sepolia', [old, retained]]);
        assert.match(sql, /SCAM_SNIFFER/);
        assert.match(sql, /report_count/);
        assert.match(sql, /risk_factors/);
        assert.match(sql, /lower\(address\)/);
        return { rowCount: 1, rows: [{ expected: 2, retired: mode === 'skipped' ? 0 : 2,
          clean: mode !== 'failure' }] };
      }
      if (sql.includes("SET status = 'active'")) {
        events.push('activate');
        assert.equal(JSON.parse(params[3])[0].database.communityRetired ?? 0, mode === 'outage' ? 0 : 2);
      }
      return { rowCount: 1 };
    } };
    const result = activate(db, next, [], { snapshot }, { upserted: 3, delisted: 1 });
    if (mode === 'failure' || mode === 'skipped') {
      await assert.rejects(result, /community/);
      assert.deepEqual(events, ['retire']);
    } else {
      await result;
      assert.deepEqual(events, mode === 'outage' ? ['activate'] : ['retire', 'activate']);
    }
  }
});
