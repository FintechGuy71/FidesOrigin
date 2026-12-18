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

// Supersede the old scored projection in the activation transaction. The
// journal retains membership and deltas, including any inactive source.
// Never change a separate report, an operator decision or another score.
async function retireCommunity(client, prior, current) {
  if (!prior?.risk_only?.length || !current.community.healthy) return 0;
  const keep = new Set([...current.pending_removals, ...current.removed, ...Object.keys(current.members)]);
  const stale = prior.risk_only.filter(address => !keep.has(address));
  if (!stale.length) return 0;
  const { rows: [result] } = await client.query(`
    WITH affected AS (
      SELECT address, chain, tags::jsonb - 'SCAM_SNIFFER' - 'scam' AS remaining,
        risk_score = 75 AND status = 'CONFIRMED' AND COALESCE(report_count, 0) = 0
        AND (risk_factors IS NULL OR risk_factors::jsonb IN ('null'::jsonb, '[]'::jsonb)
          OR (jsonb_typeof(risk_factors::jsonb) = 'array' AND risk_factors::jsonb->0->>'name' = 'scam_list'
              AND risk_factors::jsonb->1 IS NULL)) AS managed
      FROM address_risks
      WHERE chain = $1 AND lower(address) = ANY($2::text[]) AND status = 'CONFIRMED'
        AND jsonb_typeof(tags::jsonb) = 'array' AND tags::jsonb ? 'SCAM_SNIFFER'
      ORDER BY address FOR UPDATE
    ), retired AS (
      UPDATE address_risks AS p SET
        tags = a.remaining,
        risk_score = CASE WHEN a.managed AND a.remaining = '[]'::jsonb THEN 0 ELSE p.risk_score END,
        risk_level = CASE WHEN a.managed AND a.remaining = '[]'::jsonb THEN 'UNKNOWN' ELSE p.risk_level END,
        risk_factors = CASE WHEN a.managed AND a.remaining = '[]'::jsonb THEN '[]'::json ELSE p.risk_factors END,
        last_updated_at = clock_timestamp()
      FROM affected AS a WHERE p.chain = a.chain AND p.address = a.address
      RETURNING p.tags::jsonb = a.remaining AND
        (NOT a.managed OR a.remaining <> '[]'::jsonb OR
          (p.risk_score = 0 AND p.risk_level = 'UNKNOWN' AND p.risk_factors::jsonb = '[]'::jsonb)) AS clean
    )
    SELECT (SELECT count(*)::int FROM affected) AS expected, count(*)::int AS retired,
      count(*) FILTER (WHERE clean IS NOT TRUE) = 0 AS clean FROM retired`, [current.chain, stale]);
  requireState(result?.clean === true && Number.isSafeInteger(result.retired) &&
    result.retired === result.expected, 'community retirement failed');
  return result.retired;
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

  if (previous.length) {
    requireState(digest(previous[0].manifest) === m.previous_version, 'invalid previous version');
    const communityRetired = await retireCommunity(client, previous[0].manifest, m);
    if (communityRetired) database = { ...database, communityRetired };
  }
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
