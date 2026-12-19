// Independent daily wake for the FidesOrigin sanctions sync.
//
// GitHub's `schedule` trigger has been observed to create runs hours after the
// nominal minute, which puts the 26 hour daily evidence window at risk. This
// Cloudflare Worker runs on its own cron triggers, one minute after each
// nominal wake, and creates a `repository_dispatch` event of type `daily-wake`.
//
// It only creates the event. It never signs, never claims a UTC day, never
// touches a chain and never reads a repository secret. The workflow keeps the
// one-claim-per-UTC-day guard, the "no re-sign after a failure" rule and the
// requirement that a run may not be created before its nominal wake minute.

// The Worker fires one minute after the nominal wake so that the run it creates
// is never earlier than the nominal minute, which the workflow refuses.
export const WAKE_BY_SCHEDULE = new Map([
  ['18 7 * * *', '17 7 * * *'],
  ['42 7 * * *', '41 7 * * *'],
  ['24 8 * * *', '23 8 * * *'],
]);

export const WAKES = new Map([
  ['17 7 * * *', 7 * 60 + 17],
  ['41 7 * * *', 7 * 60 + 41],
  ['23 8 * * *', 8 * 60 + 23],
]);

export async function dispatch(env, cron, rehearsal) {
  if (!WAKES.has(cron)) throw new Error('unknown wake cron: ' + cron);
  if (typeof rehearsal !== 'boolean') throw new Error('rehearsal must be a boolean');
  const now = Date.now();
  const day = new Date(now).toISOString().slice(0, 10);
  const nominal = Date.parse(day + 'T00:00:00Z') + WAKES.get(cron) * 60000;
  if (now < nominal) throw new Error('a wake may not be created before its nominal minute');

  const response = await fetch('https://api.github.com/repos/' + env.GITHUB_REPOSITORY + '/dispatches', {
    method: 'POST',
    headers: {
      authorization: 'Bearer ' + env.GITHUB_TOKEN,
      accept: 'application/vnd.github+json',
      'content-type': 'application/json',
      'x-github-api-version': '2022-11-28',
      'user-agent': 'fidesorigin-daily-wake',
    },
    body: JSON.stringify({
      event_type: 'daily-wake',
      client_payload: { cron, rehearsal },
    }),
  });

  if (response.status !== 204) throw new Error('github returned HTTP ' + response.status);
  return { cron, rehearsal, at: new Date(now).toISOString() };
}

export default {
  async scheduled(event, env) {
    const cron = WAKE_BY_SCHEDULE.get(event.cron);
    if (!cron) throw new Error('unscheduled cron: ' + event.cron);
    const result = await dispatch(env, cron, false);
    console.log('daily-wake ' + JSON.stringify(result));
  },
};
