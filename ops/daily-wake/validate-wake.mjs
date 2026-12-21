// Run on the GitHub runner before either a rehearsal or the database claim.
// Validate the original JSON event as GitHub expressions can coerce values.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import admission from '../../data-sync/src/dailyAdmission.js';
import schedule from '../../data-sync/src/dailyWakeSchedule.js';
import { DAILY_WINDOW_MS } from './worker.mjs';

function dispatchPayload(event, env) {
  const payload = event?.client_payload;
  if (event?.action !== env.DAILY_WAKE_ACTION || event?.repository?.full_name !== env.GITHUB_REPOSITORY ||
      !payload || typeof payload !== 'object' || Array.isArray(payload) || Object.keys(payload).length !== 4 ||
      payload.cron !== env.DAILY_CRON || typeof payload.scheduled_at !== 'string' ||
      !['cloudflare-worker', 'manual'].includes(payload.source) ||
      typeof payload.rehearsal !== 'boolean' || (payload.source === 'cloudflare-worker' && payload.rehearsal) ||
      env.WAKE_REHEARSAL !== String(payload.rehearsal) || env.WAKE_LIVE !== String(!payload.rehearsal)) {
    throw Error('Unexpected daily dispatch');
  }
  return payload;
}

export function validateWake(event, env, now = Date.now()) {
  if (!admission.isDailySchedule(env)) throw Error('Unexpected daily run');
  const created = Date.parse(env.CREATED_AT);
  if (!Number.isFinite(created) || !Number.isFinite(now) || created > now ||
      new Date(created).toISOString().slice(0, 19) + 'Z' !== env.CREATED_AT) {
    throw Error('Unexpected daily run creation time');
  }
  const today = new Date(now).toISOString().slice(0, 10);
  const nominal = Date.parse(today + 'T00:00:00Z') + schedule.wakeMinutes.get(env.DAILY_CRON) * 60000;
  if (env.GITHUB_EVENT_NAME === 'schedule') {
    // A native GitHub schedule can be created hours late. Database admission
    // still enforces UTC-day ownership and the end-of-day cutoff.
    if (event?.schedule !== env.DAILY_CRON || created < nominal ||
        env.WAKE_LIVE !== 'true' || env.WAKE_REHEARSAL !== 'false') {
      throw Error('Unexpected daily schedule');
    }
    return { source: 'github-schedule', scheduled_at: new Date(nominal).toISOString() };
  }
  const { source, scheduled_at } = dispatchPayload(event, env);
  const start = nominal + (source === 'cloudflare-worker' ? 60000 : 0);
  if (scheduled_at !== new Date(start).toISOString() || created < start || now >= start + DAILY_WINDOW_MS) {
    throw Error('Unexpected daily dispatch time');
  }
  return { source, scheduled_at };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const event = JSON.parse(readFileSync(0, 'utf8'));
    const { source, scheduled_at } = validateWake(event, process.env);
    process.stdout.write('source=' + source + '\nscheduled_at=' + scheduled_at + '\n');
  } catch {
    // Neither JSON parser errors nor untrusted payload fields belong in logs.
    console.error('::error::Daily wake refused. Check the event, UTC slot and run creation time.');
    process.exitCode = 1;
  }
}
