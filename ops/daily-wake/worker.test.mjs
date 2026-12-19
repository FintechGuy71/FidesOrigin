import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

import worker, { dispatch, WAKES, WORKER_TRIGGER } from './worker.mjs';

const require = createRequire(import.meta.url);
const { wakes } = require('../../data-sync/src/dailyWakeSchedule.js');

const repository = 'FintechGuy71/FidesOrigin';
const env = { GITHUB_REPOSITORY: repository, GITHUB_TOKEN: 'test-token' };
const afterAllWakes = Date.parse('2026-12-19T14:18:00Z');

test('the Worker mirrors the eight approved daily wakes behind one free-plan trigger', () => {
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
  t.mock.method(Date, 'now', () => afterAllWakes);
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    requests.push({ url, init });
    return { status: 204 };
  });

  for (const cron of WAKES.keys()) {
    const hour = cron.split(' ')[1].padStart(2, '0');
    await worker.scheduled(
      { cron: WORKER_TRIGGER, scheduledTime: Date.parse(`2026-12-19T${hour}:18:00Z`) },
      env
    );
    const request = requests.at(-1);
    assert.equal(request.url, `https://api.github.com/repos/${repository}/dispatches`);
    assert.equal(request.init.method, 'POST');
    assert.equal(request.init.headers.authorization, 'Bearer test-token');
    assert.deepEqual(JSON.parse(request.init.body), {
      event_type: 'daily-wake',
      client_payload: { cron, rehearsal: false },
    });
  }
  assert.equal(requests.length, 8);
});

test('a wake cannot be created before its nominal minute', async (t) => {
  t.mock.method(Date, 'now', () => Date.parse('2026-12-19T07:16:59Z'));
  const fetch = t.mock.method(globalThis, 'fetch', async () => ({ status: 204 }));
  await assert.rejects(dispatch(env, '17 7 * * *', false), /before its nominal minute/);
  assert.equal(fetch.mock.callCount(), 0);
});

test('a delayed Worker invocation keeps the latest elapsed nominal wake', async (t) => {
  t.mock.method(Date, 'now', () => Date.parse('2026-12-19T15:01:00Z'));
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    requests.push(JSON.parse(init.body));
    return { status: 204 };
  });

  for (const [scheduledTime, cron] of [
    ['2026-12-19T07:19:00Z', '17 7 * * *'],
    ['2026-12-19T08:01:00Z', '17 7 * * *'],
    ['2026-12-19T15:01:00Z', '17 14 * * *'],
  ]) {
    await worker.scheduled({ cron: WORKER_TRIGGER, scheduledTime }, env);
    assert.equal(requests.at(-1).client_payload.cron, cron);
  }
});

test('unknown triggers, invalid bindings and failed GitHub responses fail closed', async (t) => {
  t.mock.method(Date, 'now', () => afterAllWakes);
  const fetch = t.mock.method(globalThis, 'fetch', async () => ({ status: 403 }));

  await assert.rejects(
    worker.scheduled({ cron: '18 6 * * *', scheduledTime: afterAllWakes }, env),
    /unscheduled cron/
  );
  for (const scheduledTime of [
    '2026-12-19T06:18:00Z',
    '2026-12-19T07:17:00Z',
    '2026-12-19T15:18:00Z',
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
    dispatch({ ...env, GITHUB_REPOSITORY: 'invalid' }, '17 7 * * *', false),
    /invalid GITHUB_REPOSITORY/
  );
  await assert.rejects(
    dispatch({ ...env, GITHUB_TOKEN: '' }, '17 7 * * *', false),
    /missing GITHUB_TOKEN/
  );
  assert.equal(fetch.mock.callCount(), 0);

  await assert.rejects(dispatch(env, '17 7 * * *', true), /github returned HTTP 403/);
  assert.equal(fetch.mock.callCount(), 1);
});
