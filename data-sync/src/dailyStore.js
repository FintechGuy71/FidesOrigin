'use strict';

const { checkRelease, digest } = require('./dailyRelease');

function requireState(ok, reason) {
  if (!ok) throw Error('Daily publication refused: ' + reason);
}

async function writeRows(client, count, operation, sql, params) {
  const result = await client.query(sql, params);
  requireState(result.rowCount === count, operation + ' row count mismatch');
  return result;
}

// The API takes the shared form of this key before it rechecks the active
// version. Never hold this transaction open across an RPC or a signature.
async function transaction(client, chain, operation) {
  await client.query('BEGIN');
  try {
    await client.query('SET LOCAL synchronous_commit = on');
    if (chain) await client.query(
      "SELECT pg_advisory_xact_lock(hashtext('fidesorigin.daily.release'), hashtext($1))", [chain]);
    const result = await operation();
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  }
}

async function journalStorage(client) {
  const { rows: [schema] } = await client.query(`
    SELECT to_regclass('daily_sync_releases') IS NOT NULL AS releases,
           to_regclass('daily_sync_outbox') IS NOT NULL AS outbox,
           current_setting('transaction_read_only') = 'off'
             AND has_table_privilege(to_regclass('daily_sync_releases'), 'SELECT')
             AND has_table_privilege(to_regclass('daily_sync_releases'), 'INSERT')
             AND has_table_privilege(to_regclass('daily_sync_releases'), 'UPDATE')
             AND has_table_privilege(to_regclass('daily_sync_outbox'), 'INSERT')
             AND has_table_privilege(to_regclass('address_risks'), 'SELECT')
             AND has_table_privilege(to_regclass('address_risks'), 'INSERT')
             AND has_table_privilege(to_regclass('address_risks'), 'UPDATE') AS writable`);
  if (schema?.releases === false && schema.outbox === false) return 'compatibility';
  requireState(schema?.releases === true && schema.outbox === true, 'incomplete journal schema');
  requireState(schema.writable === true, 'missing publication or journal privileges');
  return 'postgres';
}

// Older installations can be identified for read-only diagnostics. Both
// preflight and the live preparation step require migrated, writable tables.
async function readHistory(client) {
  const storage = await journalStorage(client);
  if (storage !== 'postgres') return { storage, previous: null, prepared: [] };
  const { rows } = await client.query(`
    SELECT version, status, manifest, journal, block_number, block_hash FROM daily_sync_releases
    WHERE chain = 'sepolia' AND status IN ('active', 'prepared') ORDER BY version`);
  for (const row of rows) {
    requireState(row.version === digest(row.manifest) && row.manifest.chain === 'sepolia' &&
      Array.isArray(row.journal), 'invalid stored manifest');
  }
  const active = rows.filter(row => row.status === 'active');
  requireState(active.length <= 1, 'ambiguous active version');
  return {
    storage: 'postgres', previous: active[0] ?? null,
    prepared: rows.filter(row => row.status === 'prepared'),
  };
}

async function prepare(client, release) {
  checkRelease(release);
  const { version, manifest: m } = release;
  await transaction(client, m.chain, () => writeRows(client, 1, 'prepare', `
    INSERT INTO daily_sync_releases (chain, version, previous_version, status, manifest)
    SELECT 'sepolia', $1, $2, 'prepared', $3::jsonb
    WHERE (SELECT version FROM daily_sync_releases WHERE chain = 'sepolia' AND status = 'active')
          IS NOT DISTINCT FROM $2
      AND NOT EXISTS (SELECT FROM daily_sync_releases WHERE chain = 'sepolia'
        AND status = 'prepared' AND NOT (version = ANY($4::text[])))`,
  [version, m.previous_version, JSON.stringify(m), m.recovered.map(row => row.version)]));
}

// Each append is its own acknowledged commit before the next irreversible step.
// Compare the full prefix to prevent accidental forks of the same journal.
async function appendRecord(client, release, prefix, row) {
  await transaction(client, null, async () => {
    const { rows } = await writeRows(client, 1, 'journal', `
      UPDATE daily_sync_releases SET journal = journal || $1::jsonb
      WHERE chain = 'sepolia' AND version = $2 AND status = 'prepared' AND journal = $3::jsonb
      RETURNING journal`, [JSON.stringify([row]), release.version, JSON.stringify(prefix)]);
    requireState(Array.isArray(rows?.[0]?.journal) &&
      digest(rows[0].journal) === digest([...prefix, row]), 'journal acknowledgement mismatch');
  });
}

function recoveryRef(row) {
  return { version: row.version, journal: digest(row.journal) };
}

// Called on the same connection and transaction as all address_risks writes.
async function activate(client, release, journal, proof, database) {
  checkRelease(release);
  const { snapshot } = proof;
  const { version, manifest: m } = release;
  const { rows } = await client.query(`
    SELECT version, status, manifest, journal FROM daily_sync_releases
    WHERE chain = 'sepolia' AND status IN ('active', 'prepared') ORDER BY version FOR UPDATE`);
  const previous = rows.filter(row => row.status === 'active');
  requireState(previous.length <= 1 && (previous[0]?.version ?? null) === m.previous_version,
    'active version changed');
  const current = rows.find(row => row.version === version && row.status === 'prepared');
  requireState(current && digest(current.manifest) === version && digest(current.journal) === digest(journal),
    'prepared plan or journal changed');
  const abandoned = rows.filter(row => row.status === 'prepared' && row.version !== version);
  requireState(digest(abandoned.map(recoveryRef)) === digest(m.recovered), 'recovery version changed');

  await writeRows(client, previous.length, 'supersede', `
    UPDATE daily_sync_releases SET status = 'superseded'
    WHERE chain = 'sepolia' AND status = 'active' AND version = $1`, [m.previous_version]);
  if (abandoned.length) {
    await writeRows(client, abandoned.length, 'recover', `
      UPDATE daily_sync_releases SET status = 'abandoned'
      WHERE chain = 'sepolia' AND status = 'prepared' AND version = ANY($1::text[])`,
    [abandoned.map(row => row.version)]);
  }
  await writeRows(client, 1, 'activate', `
    UPDATE daily_sync_releases SET status = 'active', activated_at = clock_timestamp(),
      block_number = $2, block_hash = $3, journal = journal || $4::jsonb
    WHERE chain = 'sepolia' AND version = $1 AND status = 'prepared'`,
  [version, snapshot.block_number, snapshot.block_hash, JSON.stringify([{ phase: 'activated', proof, database }])]);
  await writeRows(client, 1, 'outbox', `
    INSERT INTO daily_sync_outbox (chain, version) VALUES ('sepolia', $1)`, [version]);
}

module.exports = { transaction, journalStorage, readHistory, prepare, appendRecord, activate, recoveryRef };
