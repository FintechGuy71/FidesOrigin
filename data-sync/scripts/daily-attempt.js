'use strict';

// Record a run before reading sources. An ambiguous COMMIT must leave the
// attempt reserved. This script never connects to a chain or takes a signer.
const { appendFileSync } = require('node:fs');
const { digest } = require('../src/dailyRelease');
const { transaction } = require('../src/dailyStore');
const { withBackend } = require('./push-to-backend-db');

const repo = 'FintechGuy71/FidesOrigin';
const crons = new Set(['17 7 * * *']);
const chain = 'sepolia';
const startMinute = 7 * 60 + 17;

function context(env) {
  const scheduled = env.GITHUB_EVENT_NAME === 'schedule' && crons.has(env.DAILY_CRON);
  const manual = env.GITHUB_EVENT_NAME === 'workflow_dispatch' &&
    env.MANUAL_LIVE === 'true' && !env.DAILY_CRON;
  if (!(scheduled || manual) || env.GITHUB_REPOSITORY !== repo ||
      env.GITHUB_REF !== 'refs/heads/main' || env.GITHUB_RUN_ATTEMPT !== '1' ||
      env.GITHUB_WORKFLOW_REF !== repo + '/.github/workflows/daily-sanctions-sync.yml@refs/heads/main' ||
      !/^[1-9][0-9]*$/.test(env.GITHUB_RUN_ID) || !/^[0-9a-f]{40}$/.test(env.GITHUB_SHA)) {
    throw Error('Unexpected daily run');
  }
  return scheduled;
}

function slot(env, stamp) {
  const scheduled = context(env);
  const now = new Date(stamp);
  if (!Number.isFinite(now.getTime())) throw Error('No reliable clock');
  const created = Date.parse(env.CREATED_AT);
  if (!Number.isFinite(created) || created > now.getTime() ||
      new Date(created).toISOString().slice(0, 10) !== now.toISOString().slice(0, 10)) {
    throw Error('Unexpected run creation date');
  }
  if (!scheduled) return { day: null, lagSeconds: null };
  // Use database UTC, not a caller-supplied recovery date. A delayed event
  // cannot make up yesterday's slot inside the K8s or weekly write window.
  const day = now.toISOString().slice(0, 10);
  const due = Date.parse(day + 'T00:00:00Z') + startMinute * 60000;
  if (created < due || now.getTime() < due) throw Error('Outside the daily window');
  return { day, lagSeconds: Math.floor((now.getTime() - due) / 1000) };
}

async function admission(db, env) {
  return transaction(db, chain, async () => {
    const { rows: [row] } = await db.query('SELECT clock_timestamp() AS stamp');
    const timing = slot(env, row.stamp);
    const cycle = new Date(row.stamp.getTime() - startMinute * 60000).toISOString().slice(0, 10);
    const { rows: [access] } = await db.query(`
      SELECT has_table_privilege('daily_sync_attempts', 'SELECT')
        AND has_table_privilege('daily_sync_attempts', 'INSERT')
        AND has_table_privilege('daily_sync_attempts', 'UPDATE')
        AND has_table_privilege('daily_sync_outbox', 'SELECT')
        AND has_table_privilege('daily_sync_releases', 'SELECT') AS writable`);
    if (access?.writable !== true) throw Error('Missing closure privileges');
    // A manual publication must not occupy the slot of a late automatic run.
    // Previews do not enter this function. Only one unambiguous published
    // scheduled batch can be the base for a supplemental live operation.
    if (!timing.day) {
      const { rows } = await db.query(`
        SELECT a.run_id FROM daily_sync_attempts a
        JOIN daily_sync_releases r ON r.chain = a.chain AND r.version = a.version
        JOIN daily_sync_outbox o ON o.chain = a.chain AND o.version = a.version
        WHERE a.chain = $1 AND a.schedule_day = $2::date AND a.status = 'published'
          AND r.manifest->>'run_id' = a.run_id AND r.status IN ('active', 'superseded')
          AND r.activated_at BETWEEN a.started_at AND a.finished_at`, [chain, cycle]);
      if (rows.length !== 1) throw Error('Natural publication unresolved; use the preview');
    }
    // A version published by the former workflow during rollout must also
    // consume this slot, even though it has no row in the attempts table.
    const { rowCount } = await db.query(`
      INSERT INTO daily_sync_attempts (chain, run_id, schedule_day, status, started_at)
      SELECT $1::varchar(50), $2::text, $3::date, 'started', $5::timestamptz
      WHERE NOT EXISTS (
        SELECT FROM daily_sync_attempts
        WHERE chain = $1 AND status IN ('started', 'failed')
          AND (schedule_day = $4::date OR (schedule_day IS NULL
            AND started_at >= (($4::date + TIME '07:17') AT TIME ZONE 'UTC')))
      ) AND ($3::date IS NULL OR NOT EXISTS (
        SELECT FROM daily_sync_releases live
        WHERE live.chain = $1 AND live.status = 'active'
        AND live.activated_at >= (($3::date + TIME '07:17') AT TIME ZONE 'UTC')
        AND NOT EXISTS (
          SELECT FROM daily_sync_attempts prior
          JOIN daily_sync_outbox o ON prior.chain = o.chain AND prior.version = o.version
          WHERE prior.chain = live.chain AND prior.version = live.version
            AND prior.schedule_day IS NULL AND prior.status = 'published'
            AND prior.started_at < (($3::date + TIME '07:17') AT TIME ZONE 'UTC')
            AND live.manifest->>'run_id' = prior.run_id
            AND live.activated_at BETWEEN prior.started_at AND prior.finished_at
        )
      )) ON CONFLICT DO NOTHING`, [chain, env.GITHUB_RUN_ID, timing.day, cycle, row.stamp]);
    if (rowCount === 1) return { ...timing, admitted: true };
    if (timing.day && rowCount === 0) {
      const { rows } = await db.query(`
        SELECT a.status FROM daily_sync_attempts a
        JOIN daily_sync_releases r ON a.chain = r.chain AND a.version = r.version
        JOIN daily_sync_outbox o ON o.chain = r.chain AND o.version = r.version
        WHERE a.chain = $1 AND a.schedule_day = $2::date AND a.status = 'published'
          AND a.finished_at >= a.started_at AND r.activated_at BETWEEN a.started_at AND a.finished_at
          AND r.manifest->>'run_id' = a.run_id AND r.status IN ('active', 'superseded')`,
      [chain, timing.day]);
      if (rows.length === 1 && rows[0].status === 'published') return { ...timing, admitted: false };
    }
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
      if (rows.length !== 1 || release.manifest?.run_id !== env.GITHUB_RUN_ID ||
          release.manifest.commit !== env.GITHUB_SHA || release.manifest.chain !== chain ||
          release.version !== digest(release.manifest)) throw Error('Publication not verified');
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
      r.day ? 'Scheduled UTC day ' + r.day + ', admission lag ' + r.lagSeconds + ' seconds.' :
        'Manual publication attempt reserved.';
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
