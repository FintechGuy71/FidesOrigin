'use strict';

// Independent daily wake dispatcher.
//
// GitHub's `schedule` trigger has been observed to create runs hours after the
// nominal minute, which puts the 26 hour daily evidence window at risk. This
// process runs on an external scheduler at the same nominal minutes as the
// workflow's own crons and creates a `repository_dispatch` event of type
// `daily-wake`.
//
// It only creates the event. It never signs, never claims a UTC day, never
// touches a chain and never reads a repository secret. The workflow keeps the
// one-claim-per-UTC-day guard, the "no re-sign after a failure" rule and the
// requirement that a run may not be created before its nominal wake time.

const WAKES = new Map([
  ['17 7 * * *', 7 * 60 + 17],
  ['17 8 * * *', 8 * 60 + 17],
  ['17 9 * * *', 9 * 60 + 17],
  ['17 10 * * *', 10 * 60 + 17],
  ['17 11 * * *', 11 * 60 + 17],
  ['17 12 * * *', 12 * 60 + 17],
  ['17 13 * * *', 13 * 60 + 17],
  ['17 14 * * *', 14 * 60 + 17],
]);

// A scheduler may fire a few seconds early. Waiting is correct; dispatching a
// run the workflow will refuse would burn one of the eight daily wakes.
const EARLY_TOLERANCE_MS = 5 * 60 * 1000;

function fail(message) {
  console.error('daily-wake: ' + message);
  process.exit(1);
}

function required(name) {
  const value = process.env[name];
  if (typeof value !== 'string' || value.length === 0) fail('missing ' + name);
  return value;
}

async function main() {
  const repository = required('GITHUB_REPOSITORY');
  const token = required('GITHUB_TOKEN');
  const cron = required('WAKE_CRON');
  const rehearsal = (process.env.WAKE_REHEARSAL || 'false').toLowerCase();

  if (!/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(repository)) fail('invalid GITHUB_REPOSITORY');
  if (!WAKES.has(cron)) fail('unknown WAKE_CRON: ' + cron);
  if (rehearsal !== 'true' && rehearsal !== 'false') fail('WAKE_REHEARSAL must be true or false');

  const now = Date.now();
  const day = new Date(now).toISOString().slice(0, 10);
  const nominal = Date.parse(day + 'T00:00:00Z') + WAKES.get(cron) * 60000;
  if (now < nominal) {
    const wait = nominal - now;
    if (wait > EARLY_TOLERANCE_MS) {
      fail('scheduler fired ' + Math.round(wait / 1000) + 's before ' + cron);
    }
    await new Promise((resolve) => setTimeout(resolve, wait));
  }

  const response = await fetch('https://api.github.com/repos/' + repository + '/dispatches', {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + token,
      Accept: 'application/vnd.github+json',
      'Content-Type': 'application/json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'fidesorigin-daily-wake',
    },
    body: JSON.stringify({
      event_type: 'daily-wake',
      client_payload: { cron, rehearsal: rehearsal === 'true' },
    }),
  });

  if (response.status !== 204) {
    const detail = await response.text().catch(() => '');
    fail('dispatch failed with HTTP ' + response.status + ' ' + detail.slice(0, 200));
  }
  console.log('daily-wake: dispatched ' + cron + ' rehearsal=' + rehearsal +
    ' at ' + new Date().toISOString());
}

main().catch((error) => fail(error && error.message ? error.message : String(error)));
