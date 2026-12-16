'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { pushToBackendDb } = require('../scripts/push-to-backend-db');

const entry = n => ({
  address: '0x' + n.toString(16).padStart(40, '0'),
  riskScore: 100,
  tags: ['OFAC_SDN_ADVANCED', 'sanctioned'],
});

function database(t, respond) {
  const events = [];
  const client = {
    async connect() {},
    async end() { events.push('end'); },
    async query(sql, params) {
      const command = sql.trim().split(/\s+/)[0];
      if (sql.includes('pg_advisory_xact_lock(')) {
        assert.match(sql, /hashtext\('fidesorigin\.daily\.release'\)/);
        assert.deepEqual(params, ['sepolia']);
        events.push('LOCK');
      } else events.push(command);
      if (command === 'INSERT' || command === 'UPDATE') return respond(command, params, sql);
      return { rows: [], rowCount: null };
    },
  };
  t.mock.property(process, 'env', { BACKEND_DATABASE_URL: 'postgresql://localhost/unused' });
  t.mock.method(require('pg').Client.prototype, 'connect', client.connect);
  t.mock.method(require('pg').Client.prototype, 'query', client.query);
  t.mock.method(require('pg').Client.prototype, 'end', client.end);
  return events;
}

test('a delisting that updated zero backend rows rolls back the entire publication', async t => {
  const events = database(t, () => ({ rowCount: 0, rows: [] }));
  await assert.rejects(pushToBackendDb([], [entry(1).address]), /delist/i);
  assert.deepEqual(events, ['BEGIN', 'SET', 'LOCK', 'UPDATE', 'ROLLBACK', 'end']);
});

const listed = Array.from({ length: 51 }, (_, i) => entry(i + 1));
const returned = entries => ({
  rowCount: entries.length,
  rows: entries.map(({ address, tags }) => ({
    address, chain: 'sepolia', risk_score: '100.00', risk_level: 'CRITICAL', tags, status: 'CONFIRMED',
  })),
});

test('a short or incorrect second batch cannot make the first 25 rows visible', async t => {
  for (const change of [
    result => { result.rowCount--; },
    result => { result.rows[0].address = entry(999).address; },
    result => { result.rows[0].tags = []; },
    result => { result.rows[0].risk_score = 0; },
    () => { throw new Error('connection lost'); },
  ]) {
    await t.test(change.toString(), async t => {
      let batch = 0;
      const events = database(t, () => {
        const result = returned(listed.slice(25 * batch, 25 * (batch + 1)));
        if (++batch === 2) change(result);
        return result;
      });
      await assert.rejects(pushToBackendDb(listed), /upsert|connection/i);
      assert.deepEqual(events, ['BEGIN', 'SET', 'LOCK', 'INSERT', 'INSERT', 'ROLLBACK', 'end']);
    });
  }
});

test('upserts initialize a new profile without erasing existing independent reports', async t => {
  const events = database(t, (_command, params, sql) => {
    assert.equal(params[7], 0);
    assert.doesNotMatch(sql.split('DO UPDATE SET')[1], /report_count\s*=/i);
    return returned([entry(1)]);
  });
  assert.equal((await pushToBackendDb([entry(1)])).upserted, 1);
  assert.deepEqual(events, ['BEGIN', 'SET', 'LOCK', 'INSERT', 'COMMIT', 'end']);
});
