'use strict';

const { isWakeTrigger } = require('./dailyWake');

const repo = 'FintechGuy71/FidesOrigin';
const main = 'refs/heads/main';
const { approved } = require('./dailyWakeSchedule');
const connectionFailures = new Set(['ECONNRESET', 'EPIPE', 'ETIMEDOUT', '08006']);
const retryRead = Symbol('connection interrupted during admission read');

// Shared with handoff and finality. Only the signing step receives CREATED_AT.
function isDailySchedule(env) {
  return env.GITHUB_ACTIONS === 'true' && env.GITHUB_REPOSITORY === repo &&
    env.GITHUB_REF === main &&
    env.GITHUB_WORKFLOW_REF === repo + '/.github/workflows/daily-sanctions-sync.yml@' + main &&
    isWakeTrigger(env) && env.GITHUB_RUN_ATTEMPT === '1' &&
    approved.has(env.DAILY_CRON);
}

async function readClaim(run) {
  const { withBackend } = require('../scripts/push-to-backend-db');
  const text = `
    SELECT chain, run_id, to_char(schedule_day, 'YYYY-MM-DD') AS day,
           started_at, status, finished_at, version, clock_timestamp() AS stamp
    FROM daily_sync_attempts WHERE chain = $1 AND run_id = $2
  `;
  const values = ['sepolia', run];
  // Only the SELECT can signal a reconnect. The wrapper sanitizes errors
  // from opening or closing a connection, which are never safe to classify.
  const result = await withBackend(async (db, acknowledgeReadError) => {
    try {
      return await db.query(text, values);
    } catch (error) {
      if (connectionFailures.has(error?.code)) {
        acknowledgeReadError?.(error);
        return retryRead;
      }
      throw error;
    }
  });
  if (result !== retryRead) return result;
  return withBackend(db => db.query({ text, values, query_timeout: 5000 }));
}

// Reuse the claimant's UTC boundaries. A failed lookup never creates a
// reservation, repairs a previous attempt or infers permission from a run ID.
async function assertDailyAdmission(env = process.env) {
  const denied = () => { throw Error('No current daily signing admission'); };
  if (!isDailySchedule(env) || env.DRY_RUN !== 'false' || env.MANUAL_LIVE === 'true' ||
      typeof env.CREATED_AT !== 'string' ||
      !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(env.CREATED_AT)) denied();
  const created = new Date(env.CREATED_AT);
  if (!Number.isFinite(created.getTime()) || created.toISOString() !== env.CREATED_AT.slice(0, -1) + '.000Z') denied();

  // Load only in the live path. Handoff and finality require neither this
  // database connection nor a second copy of the GitHub creation timestamp.
  const { slot } = require('../scripts/daily-attempt');
  const run = env.GITHUB_RUN_ID;
  const expected = slot(env, created);
  if (!expected.day) denied();
  const rows = (await readClaim(run))?.rows;
  if (!Array.isArray(rows) || rows.length !== 1 || !rows[0]) denied();
  const row = rows[0];
  const admitted = row.chain === 'sepolia' && row.run_id === run && row.day === expected.day &&
    row.status === 'started' && row.finished_at === null && row.version === null &&
    row.started_at instanceof Date && row.stamp instanceof Date &&
    created <= row.started_at && row.started_at <= row.stamp &&
    slot(env, row.stamp).day === row.day;
  if (admitted !== true) denied();
}

module.exports = { isDailySchedule, assertDailyAdmission };
