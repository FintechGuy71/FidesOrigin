// Independent wakes for the FidesOrigin daily sync and public screening checks.
// A range trigger covers eight daily slots. Three separate triggers dispatch
// the two read-only checks and their window close. A fifth checks public
// intelligence separately and never initiates a screening or daily wake.
//
// It only creates the event. It never signs, never claims a UTC day, never
// touches a chain and never reads a repository secret. The workflow keeps the
// one-claim-per-UTC-day guard, the "no re-sign after a failure" rule and the
// requirement that a run may not be created before its nominal wake minute.

// Each daily trigger runs one minute after the corresponding GitHub schedule.
// Keep WAKES aligned with data-sync/src/dailyWakeSchedule.js.
const wakeDefinitions = Array.from({ length: 8 }, (_, index) => {
  const hour = 7 + index;
  return {
    cron: `17 ${hour} * * *`,
    minute: hour * 60 + 17,
  };
});

export const WORKER_TRIGGER = '18 7-14 * * *';
export const REPOSITORY = 'FintechGuy71/FidesOrigin';
export const DAILY_WINDOW_MS = 60 * 60 * 1000;
export const WAKES = new Map(wakeDefinitions.map((wake) => [wake.cron, wake.minute]));
const screeningSlots = new Map([
  ['53 7 * * *', { type: 'screening-watch', start: '07:53', end: '08:47' }],
  ['47 8 * * *', { type: 'screening-watch', start: '08:47', end: '09:17' }],
  ['17 9 * * *', { type: 'screening-window-close', start: '09:17', end: '10:17' }],
]);

// A delayed invocation retains its scheduled instant. Never move an event
// from a different date or a missed slot into a later observation window.
function scheduledDispatch({ cron, scheduledTime }, now) {
  const slot = screeningSlots.get(cron);
  if (!slot && cron !== WORKER_TRIGGER) throw new Error('unscheduled cron');
  if (!Number.isFinite(scheduledTime)) throw new Error('unscheduled wake time');
  const at = new Date(scheduledTime);
  if (!Number.isFinite(at.getTime())) throw new Error('unscheduled wake time');
  const stamp = at.toISOString();
  if (slot) {
    if (stamp.slice(11, 16) !== slot.start) throw new Error('unscheduled wake time');
  } else {
    cron = `17 ${at.getUTCHours()} * * *`;
    if (!WAKES.has(cron) || at.getUTCMinutes() !== 18) throw new Error('unscheduled wake time');
  }
  if (!Number.isFinite(now) || at.getTime() > now ||
      stamp.slice(0, 10) !== new Date(now).toISOString().slice(0, 10)) {
    throw new Error('outside the scheduled UTC window');
  }
  // Cloudflare can report a nonzero second. Keep that minute and its original deadline.
  const start = at.setUTCSeconds(0, 0);
  const deadline = slot ? Date.parse(stamp.slice(0, 11) + slot.end + ':00Z') : start + DAILY_WINDOW_MS;
  if (now >= deadline) throw new Error('outside the scheduled UTC window');
  const payload = { cron, scheduled_at: at.toISOString(), source: 'cloudflare-worker' };
  if (!slot) payload.rehearsal = false;
  return { type: slot?.type ?? 'daily-wake', payload };
}

export async function dispatch(env, cron, rehearsal) {
  if (!WAKES.has(cron)) throw new Error('unknown wake cron: ' + cron);
  if (typeof rehearsal !== 'boolean') throw new Error('rehearsal must be a boolean');
  const now = Date.now();
  const day = new Date(now).toISOString().slice(0, 10);
  const nominal = Date.parse(day + 'T00:00:00Z') + WAKES.get(cron) * 60000;
  if (now < nominal) throw new Error('a wake may not be created before its nominal minute');
  if (now >= nominal + DAILY_WINDOW_MS) throw new Error('manual wake window closed. Choose the current UTC slot');
  return send(env, 'daily-wake', {
    cron, scheduled_at: new Date(nominal).toISOString(), source: 'manual', rehearsal,
  });
}

async function send(env, event_type, client_payload) {
  if (env.GITHUB_REPOSITORY !== REPOSITORY) {
    throw new Error('invalid GITHUB_REPOSITORY');
  }
  // Normalize only the outer whitespace allowed by HTTP header parsing.
  // Reject embedded controls, non-ASCII whitespace and all empty values.
  const token = typeof env.GITHUB_TOKEN === 'string'
    ? env.GITHUB_TOKEN.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, '') : '';
  if (!/^[\x21-\x7e]+$/.test(token)) {
    throw new Error('missing GITHUB_TOKEN');
  }
  let response;
  try {
    response = await fetch('https://api.github.com/repos/' + REPOSITORY + '/dispatches', {
      method: 'POST',
      // This compatibility date rejects redirect: 'error' before any I/O.
      // Never forward the bearer header. Only GitHub's original 204 succeeds.
      redirect: 'manual',
      headers: {
        authorization: 'Bearer ' + token,
        accept: 'application/vnd.github+json',
        'content-type': 'application/json',
        'x-github-api-version': '2022-11-28',
        'user-agent': 'fidesorigin-daily-wake',
      },
      body: JSON.stringify({ event_type, client_payload }),
    });
  } catch {
    // Transport errors can include request headers. Never log them or assume delivery.
    throw new Error('GitHub dispatch unconfirmed. Check existing runs before taking action');
  }
  if (response.redirected) throw new Error('unexpected GitHub redirect');
  if (response.status !== 204) throw new Error('github returned HTTP ' + response.status);
  return { event_type, ...client_payload, at: new Date(Date.now()).toISOString() };
}

const INTELLIGENCE_TRIGGER = '6,21,36,51 * * * *';
const INTELLIGENCE_URL = 'https://api.fidesorigin.com/v1/public/intelligence';
const MANIFEST_LIMIT = 128 * 1024;

function intelligenceSlot(planned, now) {
  const at = new Date(planned);
  if (![6, 21, 36, 51].includes(at.getUTCMinutes())) throw new Error('unscheduled wake time');
  const start = at.setUTCSeconds(0, 0);
  const stamp = at.toISOString();
  if (!Number.isFinite(now) || now < planned || now >= start + 15 * 60000 ||
      stamp.slice(0, 10) !== new Date(now).toISOString().slice(0, 10)) {
    throw new Error('outside the scheduled UTC window');
  }
  return stamp;
}

async function hasFreshIntelligence() {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetch(INTELLIGENCE_URL, {
      method: 'GET', redirect: 'manual', signal: controller.signal,
      headers: { accept: 'application/json' },
    });
    if (response.status !== 200 || response.redirected || !response.body ||
        response.headers.get('content-type')?.split(';')[0] !== 'application/json' ||
        Number(response.headers.get('content-length')) > MANIFEST_LIMIT) return false;
    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let bytes = 0, json = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MANIFEST_LIMIT) return false;
      json += decoder.decode(value, { stream: true });
    }
    const doc = JSON.parse(json + decoder.decode());
    const generated = Date.parse(doc.generated);
    const age = Date.now() - generated;
    return doc.schema === 1 && doc.stale === false && doc.transaction_authorized === false &&
      typeof doc.sha256 === 'string' && /^[a-f0-9]{64}$/.test(doc.sha256) &&
      typeof doc.generated === 'string' && age >= 0 && age < 40 * 60000 &&
      new Date(generated).toISOString().replace('.000Z', 'Z') === doc.generated.replace('.000Z', 'Z');
  } catch {
    // Let the producer check its own release if the public reader is unavailable.
    return false;
  } finally {
    clearTimeout(timeout);
    controller.abort();
  }
}

export default {
  async scheduled(event, env) {
    // A scheduled controller may use fractional epoch milliseconds. Use the
    // same precision as Date, and never dispatch before the controller time.
    const started = Date.now();
    const planned = Number.isFinite(event.scheduledTime) ? Math.trunc(event.scheduledTime) : NaN;
    const lead = planned - started;
    if (lead > 0 && lead <= 1000 && Math.floor(planned / 60000) === Math.floor(started / 60000)) {
      await new Promise(resolve => setTimeout(resolve, lead));
    }
    if (event.cron === INTELLIGENCE_TRIGGER) {
      intelligenceSlot(planned, Date.now());
      if (await hasFreshIntelligence()) return;
      const result = await send(env, 'intelligence-wake', {
        cron: INTELLIGENCE_TRIGGER, scheduled_at: intelligenceSlot(planned, Date.now()), source: 'cloudflare-worker',
      });
      console.log(result.event_type + ' ' + JSON.stringify(result));
      return;
    }
    const { type, payload } = scheduledDispatch(event, Date.now());
    const result = await send(env, type, payload);
    console.log(result.event_type + ' ' + JSON.stringify(result));
  },
};
