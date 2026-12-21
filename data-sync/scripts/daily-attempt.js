'use strict';

// Record a run before reading sources. An ambiguous COMMIT must leave the
// attempt reserved. This script never connects to a chain or takes a signer.
const { appendFileSync } = require('node:fs');
const { digest } = require('../src/dailyRelease');
const { transaction } = require('../src/dailyStore');
const { isWakeTrigger } = require('../src/dailyWake');
const { withBackend } = require('./push-to-backend-db');
const { targetMinute, wakeMinutes } = require('../src/dailyWakeSchedule');

const repo = 'FintechGuy71/FidesOrigin';
const chain = 'sepolia';
const externalWindowMs = 60 * 60 * 1000;

function context(env) {
  if (!isWakeTrigger(env) || !wakeMinutes.has(env.DAILY_CRON) ||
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
  const due = midnight + targetMinute * 60000;
  // GitHub creation must be at or after this wake. The DB clock already
  // bounds creation from above. All wakes measure lag from the first slot.
  if (created < midnight + wakeMinutes.get(env.DAILY_CRON) * 60000) throw Error('Outside the daily window');
  return { day, lagSeconds: Math.floor((now.getTime() - due) / 1000) };
}

// A rehearsal proves that the live path would accept this wake, without a
// claim, a signer, a database connection or a workflow output. It is the only
// command that never touches the backend.
function verifyContext(env, now = new Date()) {
  const timing = slot(env, new Date(now).toISOString());
  return { day: timing.day, lagSeconds: timing.lagSeconds };
}

function verifiedRelease(release, runId) {
  return release?.manifest?.run_id === runId && release.manifest.chain === chain &&
    release.version === digest(release.manifest);
}

// Count the same evidence that blocks admission, including legacy manual
// attempts, unclaimed preparations and work that crossed UTC midnight.
const dayAttempts = `
  SELECT chain, run_id, schedule_day, status, started_at, finished_at, version
  FROM daily_sync_attempts WHERE chain = $1
    AND (schedule_day = $2::date OR started_at >= $3::timestamptz OR finished_at >= $3::timestamptz)`;
const dayReleases = `
  SELECT chain, version, status, manifest, created_at, activated_at
  FROM daily_sync_releases WHERE chain = $1
    AND (created_at >= $3::timestamptz OR activated_at >= $3::timestamptz)`;

// A skip needs a finished receipt. Closing a run needs its own unclosed
// reservation. Both must account for the entire day's publication history.
async function solePublication(db, day, runId = null) {
  const { rows } = await db.query(`
    WITH attempts AS (${dayAttempts}), releases AS (${dayReleases})
    SELECT a.run_id, r.manifest, r.version FROM attempts a
    JOIN releases r ON a.chain = r.chain AND r.manifest->>'run_id' = a.run_id
    JOIN daily_sync_outbox o ON o.chain = r.chain AND o.version = r.version
    WHERE (SELECT count(*) FROM attempts) = 1 AND (SELECT count(*) FROM releases) = 1
      AND r.status = 'active' AND (statement_timestamp() AT TIME ZONE 'UTC')::date = $2::date
      AND a.started_at >= $3::timestamptz AND r.created_at BETWEEN a.started_at AND r.activated_at
      AND r.activated_at <= statement_timestamp()
      AND (
        ($4::text IS NULL AND a.status = 'published' AND a.version = r.version
          AND (a.schedule_day = $2::date OR a.schedule_day IS NULL)
          AND a.finished_at BETWEEN r.activated_at AND statement_timestamp())
        OR (a.run_id = $4 AND a.status = 'started' AND a.schedule_day = $2::date
          AND a.version IS NULL AND a.finished_at IS NULL)
      )`, [chain, day, day + 'T00:00:00Z', runId]);
  return rows.length === 1 && verifiedRelease(rows[0], runId ?? rows[0].run_id) ? rows[0] : null;
}

// Inspection is a hint only. Re-evaluate the slot and the receipt under
// the publication lock before acknowledging a duplicate or reserving a day.
async function wakeTime(db, env) {
  const { rows: [{ stamp }] } = await db.query('SELECT clock_timestamp() AS stamp');
  const timing = slot(env, stamp);
  const midnight = timing.day + 'T00:00:00Z';
  if (env.GITHUB_EVENT_NAME === 'repository_dispatch') {
    const offset = env.WAKE_SOURCE === 'cloudflare-worker' ? 1 : 0;
    const start = Date.parse(midnight) + (wakeMinutes.get(env.DAILY_CRON) + offset) * 60000;
    if (!['cloudflare-worker', 'manual'].includes(env.WAKE_SOURCE) ||
        env.SCHEDULED_AT !== new Date(start).toISOString() || Date.parse(env.CREATED_AT) < start ||
        stamp.getTime() >= start + externalWindowMs) {
      throw Error('Invalid or expired external wake');
    }
  }
  return { timing, midnight, stamp };
}

function priorReceipt(runId, version) {
  if (typeof runId !== 'string' || !/^[1-9]\d*$/.test(runId) || !Number.isSafeInteger(Number(runId)) ||
      typeof version !== 'string' || !/^[0-9a-f]{64}$/.test(version)) throw Error('Invalid prior receipt');
  return { runId, version };
}

async function inspectPublication(db, env) {
  context(env);
  return transaction(db, null, async () => {
    await db.query('SET TRANSACTION READ ONLY');
    await db.query("SET LOCAL statement_timeout = '10s'");
    const { timing } = await wakeTime(db, env);
    const release = await solePublication(db, timing.day);
    if (!release) return null;
    if (release.run_id === env.GITHUB_RUN_ID) throw Error('Current attempt cannot confirm itself');
    return priorReceipt(release.run_id, release.version);
  });
}

// Without a new lock service this run is restricted to verifying the
// previously completed publication. Missing step outputs never grant a claim.
function verifiedPreparation(env) {
  if (env.PRECHECK !== 'success') throw Error('Missing publication check');
  if (env.FOUND === 'true' && env.REDIS === 'skipped' &&
      env.REDIS_CONTAINER === '' && env.REDIS_PORT === '') {
    return priorReceipt(env.PRIOR_RUN_ID, env.PRIOR_VERSION);
  }
  if (env.FOUND === 'false' && env.PRIOR_RUN_ID === '' && env.PRIOR_VERSION === '' &&
      env.REDIS === 'success' && /^[a-f0-9]{64}$/.test(env.REDIS_CONTAINER) &&
      /^[1-9]\d{3,4}$/.test(env.REDIS_PORT) && Number(env.REDIS_PORT) >= 1024 && Number(env.REDIS_PORT) <= 65535) {
    return null;
  }
  throw Error('Unverified daily preparation');
}

async function admission(db, env, prior = null) {
  context(env);
  return transaction(db, chain, async () => {
    const { timing, midnight, stamp } = await wakeTime(db, env);
    const { rows: [access] } = await db.query(`
      SELECT has_table_privilege('daily_sync_attempts', 'SELECT')
        AND has_table_privilege('daily_sync_attempts', 'INSERT')
        AND has_table_privilege('daily_sync_attempts', 'UPDATE')
        AND has_table_privilege('daily_sync_outbox', 'SELECT')
        AND has_table_privilege('daily_sync_releases', 'SELECT') AS writable`);
    if (access?.writable !== true) throw Error('Missing closure privileges');
    if (prior !== null) {
      const release = await solePublication(db, timing.day);
      if (!release || release.run_id === env.GITHUB_RUN_ID ||
          release.run_id !== prior.runId || release.version !== prior.version) {
        throw Error('Prior publication changed. Reconcile without replay.');
      }
      return { ...timing, admitted: false };
    }
    // A former manual attempt had a NULL schedule_day. Older publishers
    // could also prepare or activate a release without any attempt row.
    // Both count from UTC midnight, even before the first scheduled wake.
    // Reserve enough time to close before UTC midnight. A previously
    // published wake can still be verified and skipped after the cutoff.
    const cutoff = Date.parse(midnight) + (24 * 60 - 86) * 60000;
    const tooLate = stamp.getTime() >= cutoff;
    const { rowCount } = tooLate ? { rowCount: 0 } : await db.query(`
      INSERT INTO daily_sync_attempts (chain, run_id, schedule_day, status, started_at)
      SELECT $1::varchar(50), $4::text, $2::date, 'started', $5::timestamptz
      WHERE NOT EXISTS (${dayAttempts}) AND NOT EXISTS (${dayReleases})
      ON CONFLICT DO NOTHING`, [chain, timing.day, midnight, env.GITHUB_RUN_ID, stamp]);
    if (rowCount === 1) return { ...timing, admitted: true };
    if (rowCount === 0 && await solePublication(db, timing.day)) return { ...timing, admitted: false };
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
      const { rows: [row] } = await db.query('SELECT clock_timestamp() AS stamp');
      const release = await solePublication(db, row.stamp.toISOString().slice(0, 10), env.GITHUB_RUN_ID);
      if (!release || release.manifest.commit !== env.GITHUB_SHA) throw Error('Publication not verified');
      version = release.version;
    }
    const { rowCount } = await db.query(`
      UPDATE daily_sync_attempts SET status = $3, version = $4, finished_at = statement_timestamp()
      WHERE chain = $1 AND run_id = $2 AND status = 'started' AND finished_at IS NULL
        AND ($3 <> 'published' OR schedule_day = (statement_timestamp() AT TIME ZONE 'UTC')::date)`,
    [chain, env.GITHUB_RUN_ID, status, version]);
    if (rowCount !== 1) throw Error('Ambiguous daily attempt');
    return status;
  });
}

async function reserveWithReceipt(db, env, prior, write = appendFileSync) {
  // Only a confirmed COMMIT can reach the reporting code. A lost database
  // reply must remain unresolved, with no attempt to change or replay it.
  const r = await admission(db, env, prior);
  try {
    write(env.GITHUB_OUTPUT, 'admitted=' + r.admitted + '\n');
    const message = !r.admitted ? 'Already published. No signer requested.' :
      'Scheduled UTC day ' + r.day + ', admission lag ' + r.lagSeconds + ' seconds.';
    if (r.admitted && r.lagSeconds >= 1800) console.log('::warning::' + message);
    write(env.GITHUB_STEP_SUMMARY, '## Daily admission\n\n' + message + '\n');
  } catch (error) {
    // A failed claim step cannot pass the receipt gate or reach the normal
    // finish step. Close only this run's acknowledged, unsigned reservation.
    if (r.admitted) await finish(db, env, false);
    throw error;
  }
}

async function main(command, env) {
  context(env);
  if (command === 'inspect') {
    const prior = await withBackend(db => inspectPublication(db, env));
    const receipt = prior ? 'run_id=' + prior.runId + '\nversion=' + prior.version + '\n' : '';
    appendFileSync(env.GITHUB_OUTPUT, 'found=' + Boolean(prior) + '\n' + receipt);
  } else if (command === 'reserve') {
    const prior = verifiedPreparation(env);
    await withBackend(db => reserveWithReceipt(db, env, prior));
  } else if (command === 'finish') {
    const status = await withBackend(db => finish(db, env, env.PUBLICATION_VERIFIED === 'true'));
    appendFileSync(env.GITHUB_STEP_SUMMARY, '\nAttempt outcome ' + status + '.\n');
    if (status !== 'published') throw Error('Publication failed');
  } else if (command === 'verify-context') {
    const timing = verifyContext(env);
    console.log('Wake context verified for UTC day ' + timing.day + ' (lag ' +
      timing.lagSeconds + ' seconds). No claim, signer or database was used.');
  } else throw Error('Unexpected command');
}

if (require.main === module) {
  const command = process.argv[2];
  main(command, process.env).catch(() => {
    console.error(command === 'verify-context'
      ? '::error::Wake context refused. Nothing was claimed, signed or written.'
      : '::error::Daily status unverified. Check the attempt and original hashes. Do not replay.');
    process.exitCode = 1;
  });
}
module.exports = { admission, finish, inspectPublication, reserveWithReceipt, verifiedPreparation, slot, verifyContext };
