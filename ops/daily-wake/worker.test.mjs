import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import worker, { dispatch, WAKES, WORKER_TRIGGER } from './worker.mjs';

const require = createRequire(import.meta.url);
const { wakes } = require('../../data-sync/src/dailyWakeSchedule.js');

const repository = 'FintechGuy71/FidesOrigin';
const env = { GITHUB_REPOSITORY: repository, GITHUB_TOKEN: 'test-token' };
const afterAllWakes = Date.parse('2026-12-19T14:18:00Z');

function runManual(args, time = '2026-12-21T08:16:59.999Z') {
  // Execute the real CLI with isolated bindings. Capture its outbound JSON at the fetch boundary.
  const setup = `
    Date.now = () => ${Date.parse(time)};
    globalThis.fetch = async (_url, { body }) => {
      console.log(body);
      return { status: 204 };
    };`;
  const cli = fileURLToPath(new URL('./run-wake.mjs', import.meta.url));
  return spawnSync(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(setup), cli, ...args],
    { encoding: 'utf8', env, timeout: 5000 });
}

test('the manual runner rehearses by default, only --live requests a live wake and both identify the source', () => {
  for (const [flags, rehearsal] of [[[], true], [['--live'], false]]) {
    const result = runManual(['17 7 * * *', ...flags]);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout.split(/\r?\n/)[0]), {
      event_type: 'daily-wake',
      client_payload: { cron: '17 7 * * *', scheduled_at: '2026-12-21T07:17:00.000Z', source: 'manual', rehearsal },
    });
  }
});

test('invalid flags and missing, future or closed manual slots exit with a clear error before dispatch', () => {
  for (const [args, time, reason] of [
    [[], undefined, /usage/],
    [['17 7 * * *', 'false'], undefined, /usage/],
    [['17 7 * * *', '--live', '--live'], undefined, /usage/],
    [['53 7 * * *'], undefined, /usage/],
    [['17 7 * * *', '--live'], '2026-12-21T07:16:59Z', /before its nominal minute/],
    [['17 7 * * *', '--live'], '2026-12-21T08:17:00Z', /window/],
    [['17 14 * * *'], '2026-12-21T15:17:00Z', /window/],
  ]) {
    const result = runManual(args, time);
    assert.equal(result.status, 1, args.join(' '));
    assert.equal(result.stdout, '');
    assert.match(result.stderr, reason);
    assert.doesNotMatch(result.stderr, /test-token/);
  }
});

const intelligenceCron = '6,21,36,51 * * * *';
const intelligenceUrl = 'https://api.fidesorigin.com/v1/public/intelligence';
const intelligenceTime = Date.parse('2026-12-26T08:21:00Z');
const manifest = {
  schema: 1, transaction_authorized: false, stale: false,
  generated: '2026-12-26T07:41:01Z', sha256: 'a'.repeat(64),
};

test('deployment binds only the intended repository and five Cron Triggers, with no public endpoint', () => {
  const config = JSON.parse(readFileSync(new URL('./wrangler.jsonc', import.meta.url), 'utf8'));
  assert.deepEqual(config.vars, { GITHUB_REPOSITORY: repository });
  assert.deepEqual(config.triggers.crons, ['18 7-14 * * *', '53 7 * * *', '47 8 * * *', '17 9 * * *', intelligenceCron]);
  assert.equal(config.workers_dev, false);
  assert.equal(Object.hasOwn(config, 'observability'), false);
  assert.equal(config.preview_urls, false);
  assert.equal(config.routes, undefined);
  assert.equal(config.route, undefined);
  assert.equal(worker.fetch, undefined);
});

test('fresh intelligence only needs an anonymous, fixed-origin check', async t => {
  t.mock.method(Date, 'now', () => intelligenceTime);
  const probe = t.mock.method(globalThis, 'fetch', async () => Response.json(manifest));
  await worker.scheduled({ cron: intelligenceCron, scheduledTime: intelligenceTime }, env);
  assert.equal(probe.mock.callCount(), 1);
  const [url, init] = probe.mock.calls[0].arguments;
  assert.equal(url, intelligenceUrl);
  assert.equal(init.method, 'GET');
  assert.equal(init.redirect, 'manual');
  assert.equal(new Headers(init.headers).has('authorization'), false);
  assert.equal(init.body, undefined);
  assert.doesNotMatch(JSON.stringify(init), /test-token/);
  assert.ok(init.signal instanceof AbortSignal);
});

test('at 40 minutes, on invalid data or on outage, only intelligence is woken', async t => {
  let respond;
  t.mock.method(Date, 'now', () => intelligenceTime);
  t.mock.method(console, 'log', line => assert.doesNotMatch(line, /test-token|sensitive/));
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    requests.push({ url, init });
    return url === intelligenceUrl ? respond() : new Response(null, { status: 204 });
  });
  for (respond of [
    () => Response.json({ ...manifest, generated: '2026-12-26T07:41:00Z' }),
    () => Response.json({ ...manifest, generated: '2026-12-26T08:22:00Z' }),
    () => Response.json({ ...manifest, stale: true }),
    () => Response.json({ ...manifest, transaction_authorized: true }),
    () => Response.json({ ...manifest, sha256: 'invalid' }),
    () => Response.json({ ...manifest, padding: 'x'.repeat(128 * 1024) }),
    () => Response.json(manifest, { headers: { 'content-length': '150000' } }),
    () => new Response('{', { headers: { 'content-type': 'application/json' } }),
    () => new Response(null, { status: 503 }),
    () => Response.redirect('https://example.invalid', 302),
    () => { throw new Error('sensitive transport detail'); },
  ]) {
    requests.length = 0;
    await worker.scheduled({ cron: intelligenceCron, scheduledTime: intelligenceTime }, env);
    assert.deepEqual(requests.map(r => r.url), [intelligenceUrl, 'https://api.github.com/repos/' + repository + '/dispatches']);
    const post = requests[1].init;
    assert.equal(post.method, 'POST');
    assert.equal(post.redirect, 'manual');
    assert.equal(post.headers.authorization, 'Bearer test-token');
    assert.deepEqual(JSON.parse(post.body), {
      event_type: 'intelligence-wake',
      client_payload: { cron: intelligenceCron, scheduled_at: '2026-12-26T08:21:00.000Z', source: 'cloudflare-worker' },
    });
  }
});

test('a timed-out probe can only dispatch one intelligence wake and never follows a GitHub redirect', async t => {
  t.mock.method(Date, 'now', () => intelligenceTime);
  let stop, budget;
  t.mock.method(globalThis, 'setTimeout', (callback, delay) => {
    stop = callback;
    budget = delay;
  });
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    requests.push({ url, init });
    if (url !== intelligenceUrl) return Response.redirect('https://example.invalid', 307);
    return new Promise((resolve, reject) => {
      init.signal.addEventListener('abort', () => reject(new Error('timeout')), { once: true });
      stop();
    });
  });
  await assert.rejects(worker.scheduled({ cron: intelligenceCron, scheduledTime: intelligenceTime }, env),
    /github returned HTTP 307/);
  assert.equal(budget, 8000);
  assert.deepEqual(requests.map(r => r.url), [intelligenceUrl, 'https://api.github.com/repos/' + repository + '/dispatches']);
  assert.equal(JSON.parse(requests[1].init.body).event_type, 'intelligence-wake');
});

test('the quarter-hour intelligence window is enforced before the probe and again before dispatch', async t => {
  let now, latency = 0;
  t.mock.method(Date, 'now', () => now);
  t.mock.method(console, 'log', () => {});
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    requests.push({ url, init });
    if (url === intelligenceUrl) {
      now += latency;
      return new Response(null, { status: 503 });
    }
    return new Response(null, { status: 204 });
  });
  const run = scheduledTime => worker.scheduled({ cron: intelligenceCron, scheduledTime }, env);
  now = intelligenceTime;
  for (const time of [NaN, String(now), now - 60000, now + 60000, now - 900000, now + 1001, now - 86400000]) {
    await assert.rejects(run(time));
  }
  now = Date.parse('2026-12-27T00:00:01Z');
  await assert.rejects(run(Date.parse('2026-12-26T23:51:00Z')));
  assert.equal(requests.length, 0);
  for (const minute of ['06', '21', '36', '51']) {
    const stamp = '2026-12-26T15:' + minute + ':00.000Z';
    const start = Date.parse(stamp);
    now = start + 899999;
    await run(start + 57123.5);
    assert.equal(JSON.parse(requests.at(-1).init.body).client_payload.scheduled_at, stamp);
  }
  assert.equal(requests.length, 8);
  latency = 500;
  now = intelligenceTime + 899900;
  await assert.rejects(run(intelligenceTime), /window/);
  assert.equal(requests.length, 9);
  assert.equal(requests.at(-1).url, intelligenceUrl);
});

test('the Worker mirrors the eight approved daily wakes behind one range trigger', () => {
  assert.deepEqual(
    [...WAKES.keys()],
    wakes.map((wake) => wake.cron)
  );
  assert.deepEqual(
    [...WAKES.values()],
    wakes.map((wake) => wake.minute)
  );
  assert.equal(WORKER_TRIGGER, '18 7-14 * * *');
});

test('each scheduled trigger sends only its approved nominal wake', async (t) => {
  let scheduledTime;
  t.mock.method(Date, 'now', () => scheduledTime + 2000);
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    requests.push({ url, init });
    return { status: 204 };
  });

  for (const cron of WAKES.keys()) {
    const hour = cron.split(' ')[1].padStart(2, '0');
    const scheduled_at = `2026-12-19T${hour}:18:00.000Z`;
    scheduledTime = Date.parse(scheduled_at);
    await worker.scheduled({ cron: WORKER_TRIGGER, scheduledTime }, env);
    const request = requests.at(-1);
    assert.equal(request.url, `https://api.github.com/repos/${repository}/dispatches`);
    assert.equal(request.init.method, 'POST');
    assert.equal(request.init.redirect, 'manual');
    assert.equal(request.init.headers.authorization, 'Bearer test-token');
    assert.deepEqual(JSON.parse(request.init.body), {
      event_type: 'daily-wake',
      client_payload: { cron, scheduled_at, source: 'cloudflare-worker', rehearsal: false },
    });
  }
  assert.equal(requests.length, 8);
});

test('screening slots send only the original trigger, time and source to the read-only workflows', async (t) => {
  const requests = [];
  let now;
  t.mock.method(Date, 'now', () => now);
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    requests.push(JSON.parse(init.body));
    return { status: 204 };
  });
  for (const [cron, time, event_type] of [
    ['53 7 * * *', '07:53', 'screening-watch'],
    ['47 8 * * *', '08:47', 'screening-watch'],
    ['17 9 * * *', '09:17', 'screening-window-close'],
  ]) {
    const scheduled_at = '2026-12-21T' + time + ':00.000Z';
    const scheduledTime = Date.parse(scheduled_at);
    now = scheduledTime + 30000;
    await worker.scheduled({ cron, scheduledTime }, env);
    assert.deepEqual(requests.at(-1), {
      event_type, client_payload: { cron, scheduled_at, source: 'cloudflare-worker' },
    });
  }
  assert.equal(requests.length, 3);
});

test('a wake cannot be created before its nominal minute', async (t) => {
  t.mock.method(Date, 'now', () => Date.parse('2026-12-19T07:16:59Z'));
  const fetch = t.mock.method(globalThis, 'fetch', async () => ({ status: 204 }));
  await assert.rejects(dispatch(env, '17 7 * * *', false), /before its nominal minute/);
  assert.equal(fetch.mock.callCount(), 0);
});

test('only the original UTC slot can send, including delayed invocations up to its exclusive deadline', async (t) => {
  let now;
  t.mock.method(Date, 'now', () => now);
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    requests.push(JSON.parse(init.body));
    return { status: 204 };
  });

  for (const [cron, start, end] of [
    [WORKER_TRIGGER, '07:18', '08:18'],
    [WORKER_TRIGGER, '14:18', '15:18'],
    ['53 7 * * *', '07:53', '08:47'],
    ['47 8 * * *', '08:47', '09:17'],
    ['17 9 * * *', '09:17', '10:17'],
  ]) {
    const scheduled_at = '2026-12-19T' + start + ':00.000Z';
    const scheduledTime = Date.parse(scheduled_at);
    const deadline = Date.parse('2026-12-19T' + end + ':00Z');
    const event = { cron, scheduledTime };
    for (now of [scheduledTime - 1, deadline, scheduledTime + 86400000]) {
      await assert.rejects(worker.scheduled(event, env), /window/);
    }
    now = deadline - 1;
    await worker.scheduled(event, env);
    assert.equal(requests.at(-1).client_payload.scheduled_at, scheduled_at);
    for (const badTime of [scheduled_at, undefined, null, NaN, scheduledTime - 1, scheduledTime + 60000]) {
      await assert.rejects(worker.scheduled({ cron, scheduledTime: badTime }, env), /unscheduled wake time/);
    }
  }
  assert.equal(requests.length, 5);
});

test('sub-minute jitter stays in its own UTC minute and cannot extend its window', async (t) => {
  let now;
  t.mock.method(Date, 'now', () => now);
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    requests.push(JSON.parse(init.body));
    return { status: 204 };
  });
  for (const [cron, start, end] of [
    [WORKER_TRIGGER, '07:18', '08:18'],
    ['53 7 * * *', '07:53', '08:47'],
    ['47 8 * * *', '08:47', '09:17'],
    ['17 9 * * *', '09:17', '10:17'],
  ]) {
    const scheduledTime = Date.parse('2026-12-21T' + start + ':57.123Z');
    const event = { cron, scheduledTime };
    now = scheduledTime - 1;
    await assert.rejects(worker.scheduled(event, env), /window/);
    now = scheduledTime;
    await worker.scheduled(event, env);
    assert.equal(requests.at(-1).client_payload.scheduled_at, '2026-12-21T' + start + ':00.000Z');
    now = Date.parse('2026-12-21T' + end + ':00Z');
    await assert.rejects(worker.scheduled(event, env), /window/);
    for (const offset of [-60000, 60000]) {
      await assert.rejects(worker.scheduled({ cron, scheduledTime: scheduledTime + offset }, env), /unscheduled/);
    }
  }
  assert.equal(requests.length, 4);
});

test('a valid-looking different repository cannot receive any dispatch', async (t) => {
  t.mock.method(Date, 'now', () => afterAllWakes);
  const fetch = t.mock.method(globalThis, 'fetch', async () => ({ status: 204 }));
  for (const GITHUB_REPOSITORY of ['Acme/FidesOrigin', 'FintechGuy71/Staging', 'fintechguy71/FidesOrigin']) {
    const bindings = { ...env, GITHUB_REPOSITORY };
    await assert.rejects(dispatch(bindings, '17 14 * * *', true), /GITHUB_REPOSITORY/);
    await assert.rejects(worker.scheduled({ cron: WORKER_TRIGGER, scheduledTime: afterAllWakes }, bindings),
      /GITHUB_REPOSITORY/);
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test('unknown triggers, invalid bindings and failed GitHub responses fail closed', async (t) => {
  t.mock.method(Date, 'now', () => afterAllWakes);
  const fetch = t.mock.method(globalThis, 'fetch', async () => ({ status: 403 }));

  await assert.rejects(
    worker.scheduled({ cron: '18 6 * * *', scheduledTime: afterAllWakes }, env),
    /unscheduled cron/
  );
  for (const scheduledTime of [
    Date.parse('2026-12-19T06:18:00Z'),
    Date.parse('2026-12-19T07:17:00Z'),
    Date.parse('2026-12-19T15:18:00Z'),
    'invalid',
  ]) {
    await assert.rejects(
      worker.scheduled({ cron: WORKER_TRIGGER, scheduledTime }, env),
      /unscheduled wake time/
    );
  }
  await assert.rejects(dispatch(env, '41 7 * * *', false), /unknown wake cron/);
  await assert.rejects(dispatch(env, '17 7 * * *', 'false'), /rehearsal must be a boolean/);
  await assert.rejects(
    dispatch({ ...env, GITHUB_REPOSITORY: 'invalid' }, '17 14 * * *', false),
    /invalid GITHUB_REPOSITORY/
  );
  await assert.rejects(
    dispatch({ ...env, GITHUB_TOKEN: '' }, '17 14 * * *', false),
    /missing GITHUB_TOKEN/
  );
  assert.equal(fetch.mock.callCount(), 0);

  await assert.rejects(dispatch(env, '17 14 * * *', true), /github returned HTTP 403/);
  assert.equal(fetch.mock.callCount(), 1);
});

test('ambiguous dispatch failures never retry, disclose credentials or log acceptance', async (t) => {
  t.mock.method(Date, 'now', () => afterAllWakes);
  const log = t.mock.method(console, 'log', () => {});
  const event = { cron: WORKER_TRIGGER, scheduledTime: afterAllWakes };
  let outcome;
  const fetch = t.mock.method(globalThis, 'fetch', async (_url, { headers }) => {
    if (!outcome) throw Error('network error ' + headers.authorization);
    return outcome;
  });
  for (outcome of [null, { status: 200 }, { status: 302 }, { status: 204, redirected: true }]) {
    await assert.rejects(worker.scheduled(event, env), (error) => {
      assert.doesNotMatch(error.stack, /test-token/);
      assert.equal(error.cause, undefined);
      return true;
    });
  }
  assert.equal(fetch.mock.callCount(), 4);
  assert.equal(log.mock.callCount(), 0);
});

test('a fractional epoch is normalized to its real UTC millisecond, never a later slot', async t => {
  const epoch = Date.parse('2026-12-21T07:18:57.160Z');
  t.mock.method(Date, 'now', () => epoch + 10);
  const send = t.mock.method(globalThis, 'fetch', async () => ({ status: 204 }));
  await worker.scheduled({ cron: WORKER_TRIGGER, scheduledTime: epoch + 0.125 }, env);
  const body = JSON.parse(send.mock.calls[0].arguments[1].body);
  assert.equal(body.client_payload.scheduled_at, '2026-12-21T07:18:00.000Z');
  await assert.rejects(worker.scheduled({ cron: WORKER_TRIGGER, scheduledTime: String(epoch) }, env));
  assert.equal(send.mock.callCount(), 1);
});

test('small same-minute clock skew waits once and rechecks without an early dispatch', async t => {
  const epoch = Date.parse('2026-12-21T07:53:57.000Z');
  let now = epoch - 2, waits = 0;
  t.mock.method(Date, 'now', () => now);
  t.mock.method(globalThis, 'setTimeout', (callback, delay) => {
    assert.ok(delay >= 2 && delay <= 1000);
    waits++;
    now += delay;
    callback();
  });
  const send = t.mock.method(globalThis, 'fetch', async () => {
    assert.ok(now >= epoch);
    return { status: 204 };
  });
  const event = { cron: '53 7 * * *', scheduledTime: epoch };
  await worker.scheduled(event, env);
  now = epoch - 1100;
  await assert.rejects(worker.scheduled(event, env), /window/);
  assert.equal(waits, 1);
  assert.equal(send.mock.callCount(), 1);
});

test('the request header trims only surrounding HTTP whitespace and never logs credentials', async t => {
  t.mock.method(Date, 'now', () => afterAllWakes);
  const send = t.mock.method(globalThis, 'fetch', async (_url, init) => {
    assert.equal(init.headers.authorization, 'Bearer test-token');
    return { status: 204 };
  });
  const logger = t.mock.method(console, 'log', msg => assert.doesNotMatch(msg, /test-token/));
  const event = { cron: WORKER_TRIGGER, scheduledTime: afterAllWakes };
  await worker.scheduled(event, { ...env, GITHUB_TOKEN: ' \ttest-token\r\n' });
  for (const GITHUB_TOKEN of [' \r\n', 'x\tbad', 'x\r\ny', 'x\u0000y', '\u00a0test-token', 'x\u007fy']) {
    await assert.rejects(worker.scheduled(event, { ...env, GITHUB_TOKEN }), /missing GITHUB_TOKEN/);
  }
  assert.equal(send.mock.callCount(), 1);
  assert.equal(logger.mock.callCount(), 1);
});

test('every scheduled event is accepted by the pinned Workers runtime without following 3xx responses', async t => {
  const config = JSON.parse(readFileSync(new URL('./wrangler.jsonc', import.meta.url), 'utf8'));
  assert.equal(config.compatibility_date, '2025-01-01');
  let now, status;
  t.mock.method(Date, 'now', () => now);
  const log = t.mock.method(console, 'log', () => {});
  const attempts = [];
  const transport = t.mock.method(globalThis, 'fetch', async (url, init) => {
    // The original runtime rejects redirect:error before sending a request.
    if (init.redirect !== 'manual') throw new TypeError('invalid redirect mode');
    attempts.push(url);
    return new Response(null, { status,
      headers: status === 204 ? {} : { location: 'https://example.invalid/not-github' } });
  });
  for (const [cron, time] of [
    [WORKER_TRIGGER, '08:18'], ['53 7 * * *', '07:53'],
    ['47 8 * * *', '08:47'], ['17 9 * * *', '09:17'],
  ]) {
    now = Date.parse('2026-12-21T' + time + ':55Z');
    const event = { cron, scheduledTime: now };
    status = 204;
    await worker.scheduled(event, env);
    for (status of [301, 302, 303, 307, 308]) {
      await assert.rejects(worker.scheduled(event, env), /github returned HTTP 3/);
    }
  }
  assert.equal(log.mock.callCount(), 4);
  assert.equal(transport.mock.callCount(), 24);
  assert.equal(attempts.length, 24);
  assert.ok(attempts.every(url => url === 'https://api.github.com/repos/' + repository + '/dispatches'));
});
