'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Client } = require('pg');

const {
  CONFIRMATION,
  UNMATCHED_COUNT_SQL,
  removeUnmatchedRows,
} = require('../scripts/remove-unmatched-risk-rows');

// The destructive SQL is exercised against a disposable PostgreSQL database.
// The cleanup workflow provisions it; the ordinary offline data-sync suite
// skips this integration test when no database is configured.
const DATABASE_URL = process.env.TEST_DATABASE_URL;
const integrationTest = DATABASE_URL ? test : test.skip;

async function reset(client) {
  await client.query(`
    DROP TABLE IF EXISTS risk_events;
    DROP TABLE IF EXISTS address_reports;
    DROP TABLE IF EXISTS address_risks;
    DROP TABLE IF EXISTS daily_sync_releases;
    CREATE TABLE daily_sync_releases (
      chain text NOT NULL,
      status text NOT NULL,
      manifest jsonb NOT NULL
    );
    CREATE TABLE address_risks (
      id uuid PRIMARY KEY,
      address text NOT NULL,
      chain text NOT NULL,
      risk_score numeric(5,2),
      risk_level text,
      risk_factors json,
      status text,
      report_count integer,
      tags json,
      first_seen_at timestamptz
    );
    CREATE TABLE address_reports (
      id uuid PRIMARY KEY,
      address text NOT NULL,
      chain text NOT NULL
    );
    CREATE TABLE risk_events (
      id bigserial PRIMARY KEY,
      address text NOT NULL,
      details json
    );
  `);
}

function address(value) {
  return `0x${value.repeat(40).slice(0, 40)}`;
}

async function insertRisk(client, value, overrides = {}) {
  const row = {
    address: address(value),
    chain: 'sepolia',
    risk_score: 0,
    risk_level: 'UNKNOWN',
    risk_factors: [],
    status: 'PENDING',
    report_count: 0,
    tags: [],
    first_seen_at: null,
    ...overrides,
  };
  await client.query(
    `INSERT INTO address_risks
      (id, address, chain, risk_score, risk_level, risk_factors, status, report_count, tags, first_seen_at)
     VALUES (gen_random_uuid(), $1, $2, $3, $4, $5::json, $6, $7, $8::json, $9)`,
    [row.address, row.chain, row.risk_score, row.risk_level, JSON.stringify(row.risk_factors),
      row.status, row.report_count, JSON.stringify(row.tags), row.first_seen_at],
  );
  return row.address;
}

integrationTest('only strict unmatched query rows are removed', async () => {
  const client = new Client({ connectionString: DATABASE_URL });
  await client.connect();
  try {
    await reset(client);
    const protectedMember = address('a');
    const protectedArchive = address('b');
    await client.query(
      `INSERT INTO daily_sync_releases (chain, status, manifest) VALUES ('sepolia', 'active', $1::jsonb)`,
      [JSON.stringify({
        members: { [protectedMember]: { score: 100 } },
        review_candidates: [],
        pending_removals: [],
        risk_only: [protectedArchive],
        community: { excluded: [] },
      })],
    );

    const deletedSepolia = await insertRisk(client, '1');
    const deletedEthereum = await insertRisk(client, '2', { chain: 'ethereum' });
    const kept = [
      await insertRisk(client, 'a'),
      await insertRisk(client, 'b'),
      await insertRisk(client, '3', { tags: ['OFAC_SDN_ADVANCED'] }),
      await insertRisk(client, '4', { risk_factors: [{ name: 'sanctioned_list' }] }),
      await insertRisk(client, '5', { risk_score: 1 }),
      await insertRisk(client, '6', { first_seen_at: new Date() }),
      await insertRisk(client, '7', { status: 'CONFIRMED' }),
    ];
    const withReport = await insertRisk(client, '8');
    await client.query(
      'INSERT INTO address_reports (id, address, chain) VALUES (gen_random_uuid(), $1, $2)',
      [withReport, 'sepolia'],
    );
    const withEvent = await insertRisk(client, '9');
    await client.query('INSERT INTO risk_events (address, details) VALUES ($1, $2::json)',
      [withEvent, JSON.stringify({ chain: 'sepolia' })]);
    kept.push(withReport, withEvent);

    const before = await client.query(UNMATCHED_COUNT_SQL);
    assert.equal(before.rows[0].unmatched_rows, 2);

    const result = await removeUnmatchedRows({
      connectionString: DATABASE_URL,
      confirmation: CONFIRMATION,
    });
    assert.deepEqual(result, { candidates: 2, deleted: 2 });
    const after = await client.query(UNMATCHED_COUNT_SQL);
    assert.equal(after.rows[0].unmatched_rows, 0);

    const remaining = await client.query('SELECT lower(address) AS address FROM address_risks ORDER BY address');
    assert.deepEqual(remaining.rows.map(row => row.address), kept.map(value => value.toLowerCase()).sort());
    assert.ok(!remaining.rows.some(row => [deletedSepolia, deletedEthereum].includes(row.address)));
  } finally {
    await client.end();
  }
});

integrationTest('an explicit confirmation is required and a rejected run deletes nothing', async () => {
  const client = new Client({ connectionString: DATABASE_URL });
  await client.connect();
  try {
    await reset(client);
    await insertRisk(client, '1');
    await assert.rejects(removeUnmatchedRows({
      connectionString: DATABASE_URL,
      confirmation: 'delete',
    }), { code: 'confirmation_required' });
    const remaining = await client.query('SELECT count(*)::integer AS count FROM address_risks');
    assert.equal(remaining.rows[0].count, 1);
  } finally {
    await client.end();
  }
});
