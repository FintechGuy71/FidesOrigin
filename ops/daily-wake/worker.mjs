// Independent daily wake for the FidesOrigin sanctions sync.
//
// GitHub's `schedule` trigger has been observed to create runs hours after the
// nominal minute, which puts the 26 hour daily evidence window at risk. This
// Cloudflare Worker runs on its own cron trigger, one minute after each
// nominal wake, and creates a `repository_dispatch` event of type `daily-wake`.
//
// It only creates the event. It never signs, never claims a UTC day, never
// touches a chain and never reads a repository secret. The workflow keeps the
// one-claim-per-UTC-day guard, the "no re-sign after a failure" rule and the
// requirement that a run may not be created before its nominal wake minute.

// The Worker fires one minute after each nominal wake so that the run it
// creates is never earlier than the nominal minute, which the workflow
// refuses. One range trigger covers all eight wakes and stays within the
// Workers Free limit of five Cron Triggers per account. Keep WAKES aligned
// with data-sync/src/dailyWakeSchedule.js.
const wakeDefinitions = Array.from({ length: 8 }, (_, index) => {
  const hour = 7 + index;
  return {
    cron: `17 ${hour} * * *`,
    minute: hour * 60 + 17,
  };
});

export const WORKER_TRIGGER = '18 7-14 * * *';
export const WAKES = new Map(wakeDefinitions.map((wake) => [wake.cron, wake.minute]));

function nominalCron(scheduledTime) {
  const at = new Date(scheduledTime);
  let hour = at.getUTCHours();
  // Cloudflare normally reports the nominal trigger time. If a delayed
  // invocation instead reports its fire time, select the latest wake whose
  // trigger minute has already passed instead of losing that hour.
  if (Number.isFinite(at.getTime()) && at.getUTCMinutes() < 18) hour -= 1;
  if (!Number.isFinite(at.getTime()) || hour < 7 || hour > 14) {
    throw new Error('unscheduled wake time');
  }
  return `17 ${hour} * * *`;
}

export async function dispatch(env, cron, rehearsal) {
  if (!WAKES.has(cron)) throw new Error('unknown wake cron: ' + cron);
  if (typeof rehearsal !== 'boolean') throw new Error('rehearsal must be a boolean');
  if (!/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(env.GITHUB_REPOSITORY || '')) {
    throw new Error('invalid GITHUB_REPOSITORY');
  }
  if (typeof env.GITHUB_TOKEN !== 'string' || env.GITHUB_TOKEN.length === 0) {
    throw new Error('missing GITHUB_TOKEN');
  }
  const now = Date.now();
  const day = new Date(now).toISOString().slice(0, 10);
  const nominal = Date.parse(day + 'T00:00:00Z') + WAKES.get(cron) * 60000;
  if (now < nominal) throw new Error('a wake may not be created before its nominal minute');

  const response = await fetch(
    'https://api.github.com/repos/' + env.GITHUB_REPOSITORY + '/dispatches',
    {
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
    }
  );

  if (response.status !== 204) throw new Error('github returned HTTP ' + response.status);
  return { cron, rehearsal, at: new Date(now).toISOString() };
}

export default {
  async scheduled(event, env) {
    if (event.cron !== WORKER_TRIGGER) throw new Error('unscheduled cron: ' + event.cron);
    const cron = nominalCron(event.scheduledTime);
    const result = await dispatch(env, cron, false);
    console.log('daily-wake ' + JSON.stringify(result));
  },
};
