'use strict';

// Record a run before reading sources. An ambiguous COMMIT must leave the
// attempt reserved. This script never connects to a chain or takes a signer.
const { appendFileSync } = require('node:fs');
const { digest } = require('../src/dailyRelease');
const { transaction } = require('../src/dailyStore');
const { withBackend } = require('./push-to-backend-db');

const repo = 'FintechGuy71/FidesOrigin';
const chain = 'sepolia';
const startMinute = 7 * 60 + 17;
const wakeMinutes = new Map([
  ['17 7 * * *', startMinute],
  ['41 7 * * *', 7 * 60 + 41],
  ['23 8 * * *', 8 * 60 + 23],
]);

function context(env) {
  if (env.GITHUB_EVENT_NAME !== 'schedule' || !wakeMinutes.has(env.DAILY_CRON) ||
      env.GITHUB_REPOSITORY !== repo ||
      env.GITHUB_REF !== 'refs/heads/main' || env.GITHUB_RUN_ATTEMPT !== '1' ||
      env.GITHUB_WORKFLOW_REF !== repo + '/.github/workflows/daily-sanctions-sync.yml@refs/heads/main' ||
      !/^[1-9][0-9]*$/.test(env.GITHUB_RUN_ID) || !/^[0-9a-f]{40}$/.test(env.GITHUB_SHA)) {
    throw Error('Unexpected daily run');
  }
}

function slot(env, stamp) {
  context(env);
  const now = new Date(stamp);
  if (!Number.isFinite(now.getTime())) throw Error('No reliable clock');
  const created = Date.parse(env.CREATED_AT);
  if (!Number.isFinite(created) || created > now.getTime() ||
      new Date(created).toISOString().slice(0, 10) !== now.toISOString().slice(0, 10)) {
    throw Error('Unexpected run creation date');
  }
  // Use database UTC, not a caller-supplied recovery date. A delayed event
  // cannot make up yesterday's slot inside the K8s or weekly write window.
  const day = now.toISOString().slice(0, 10);
  const midnight = Date.parse(day + 'T00:00:00Z');
  const due = midnight + startMinute * 60000;
  // GitHub creation must be at or after this wake. The DB clock already
  // bounds creation from above. All wakes measure lag from the first slot.
  if (created < midnight + wakeMinutes.get(env.DAILY_CRON) * 60000) throw Error('Outside the daily window');
  return { day, lagSeconds: Math.floor((now.getTime() - due) / 1000) };
}

function verifiedRelease(release, runId) {
  return release?.manifest?.run_id === runId && release.manifest.chain === chain &&
    release.version === digest(release.manifest);
}

async function admission(db, env) {
  context(env);
  return transaction(db, chain, async () => {
    const { rows: [row] } = await db.query('SELECT clock_timestamp() AS stamp');
    const timing = slot(env, row.stamp);
    const midnight = timing.day + 'T00:00:00Z';
    const { rows: [access] } = await db.query(`
      SELECT has_table_privilege('daily_sync_attempts', 'SELECT')
        AND has_table_privilege('daily_sync_attempts', 'INSERT')
        AND has_table_privilege('daily_sync_attempts', 'UPDATE')
        AND has_table_privilege('daily_sync_outbox', 'SELECT')
        AND has_table_privilege('daily_sync_releases', 'SELECT') AS writable`);
    if (access?.writable !== true) throw Error('Missing closure privileges');
    // A former manual attempt had a NULL schedule_day. Older publishers
    // could also prepare or activate a release without any attempt row.
    // Both count from UTC midnight, even before the first scheduled wake.
    // Reserve enough time to close before UTC midnight. A previously
    // published wake can still be verified and skipped after the cutoff.
    const cutoff = Date.parse(midnight) + (24 * 60 - 86) * 60000;
    const tooLate = row.stamp.getTime() >= cutoff;
    const { rowCount } = tooLate ? { rowCount: 0 } : await db.query(`
      INSERT INTO daily_sync_attempts (chain, run_id, schedule_day, status, started_at)
      SELECT $1::varchar(50), $2::text, $3::date, 'started', $5::timestamptz
      WHERE NOT EXISTS (
        SELECT FROM daily_sync_attempts
        WHERE chain = $1 AND (schedule_day = $3::date OR started_at >= $4::timestamptz
          OR finished_at >= $4::timestamptz)
      ) AND NOT EXISTS (
        SELECT FROM daily_sync_releases
        WHERE chain = $1 AND (created_at >= $4::timestamptz OR activated_at >= $4::timestamptz)
      ) ON CONFLICT DO NOTHING`, [chain, env.GITHUB_RUN_ID, timing.day, midnight, row.stamp]);
    if (rowCount === 1) return { ...timing, admitted: true };
    if (rowCount === 0) {
      const { rows } = await db.query(`
        SELECT a.run_id, r.manifest, r.version FROM daily_sync_attempts a
        JOIN daily_sync_releases r ON a.chain = r.chain AND a.version = r.version
        JOIN daily_sync_outbox o ON o.chain = r.chain AND o.version = r.version
        WHERE a.chain = $1 AND a.status = 'published'
          AND (a.schedule_day = $2::date OR (a.schedule_day IS NULL AND r.activated_at >= $3::timestamptz))
          AND a.finished_at <= statement_timestamp() AND r.activated_at BETWEEN a.started_at AND a.finished_at
          AND r.manifest->>'run_id' = a.run_id AND r.status IN ('active', 'superseded')`,
      [chain, timing.day, midnight]);
      if (rows.length === 1 && verifiedRelease(rows[0], rows[0].run_id)) return { ...timing, admitted: false };
    }
    if (tooLate) throw Error('Insufficient time before UTC midnight. Do not replay.');
    throw Error('Existing or unresolved attempt. Reconcile without replay.');
  });
}

async function finish(db, env, success) {
  context(env);
  return transaction(db, chain, async () => {
    const status = success ? 'published' : 'failed';
    let version = null;
    if (success) {
      const { rows } = await db.query(`
        SELECT r.manifest, r.version FROM daily_sync_releases r
        JOIN daily_sync_outbox o ON o.chain = r.chain AND o.version = r.version
        WHERE r.chain = $1 AND r.status = 'active' AND r.activated_at IS NOT NULL`, [chain]);
      const release = rows[0];
      if (rows.length !== 1 || !verifiedRelease(release, env.GITHUB_RUN_ID) ||
          release.manifest.commit !== env.GITHUB_SHA) throw Error('Publication not verified');
      version = release.version;
    }
    const { rowCount } = await db.query(`
      UPDATE daily_sync_attempts SET status = $3, version = $4, finished_at = statement_timestamp()
      WHERE chain = $1 AND run_id = $2 AND status = 'started' AND finished_at IS NULL`,
    [chain, env.GITHUB_RUN_ID, status, version]);
    if (rowCount !== 1) throw Error('Ambiguous daily attempt');
    return status;
  });
}

async function main(command, env) {
  context(env);
  if (command === 'reserve') {
    const r = await withBackend(db => admission(db, env));
    appendFileSync(env.GITHUB_OUTPUT, 'admitted=' + r.admitted + '\n');
    const message = !r.admitted ? 'Already published. No signer requested.' :
      'Scheduled UTC day ' + r.day + ', admission lag ' + r.lagSeconds + ' seconds.';
    if (r.admitted && r.lagSeconds >= 1800) console.log('::warning::' + message);
    appendFileSync(env.GITHUB_STEP_SUMMARY, '## Daily admission\n\n' + message + '\n');
  } else if (command === 'finish') {
    const status = await withBackend(db => finish(db, env, env.PUBLICATION_VERIFIED === 'true'));
    appendFileSync(env.GITHUB_STEP_SUMMARY, '\nAttempt outcome ' + status + '.\n');
    if (status !== 'published') throw Error('Publication failed');
  } else throw Error('Unexpected command');
}

if (require.main === module) {
  main(process.argv[2], process.env).catch(() => {
    console.error('::error::Daily status unverified. Check the attempt and original hashes. Do not replay.');
    process.exitCode = 1;
  });
}
module.exports = { admission, finish, slot };
