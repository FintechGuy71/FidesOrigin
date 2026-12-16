'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { authorize, checkSchedule } = require('../src/weeklySchedule');

const env = {
  GITHUB_ACTOR: 'FintechGuy71',
  GITHUB_REPOSITORY: 'FintechGuy71/FidesOrigin',
  GITHUB_EVENT_NAME: 'schedule',
  GITHUB_REF: 'refs/heads/main',
  GITHUB_WORKFLOW_REF: 'FintechGuy71/FidesOrigin/.github/workflows/weekly-fatf.yml@refs/heads/main',
  GITHUB_SHA: 'f'.repeat(40),
  GITHUB_RUN_ID: '49826000001',
  GITHUB_RUN_ATTEMPT: '1',
  WEEKLY_CRON: '17 3 * * 1',
};
const permit = {
  runId: '49826000001',
  sha: 'f'.repeat(40),
  week: '2026-12-21',
  checkedAt: '2026-12-21T05:48:00.000Z',
};
const now = Date.parse(permit.checkedAt);

test('a signing step needs the same scheduled main run, without any API token', () => {
  assert.doesNotThrow(() => checkSchedule(env, permit, now));
  for (const [key, value] of Object.entries({
    GITHUB_ACTOR: 'not-owner',
    GITHUB_REPOSITORY: 'fork/FidesOrigin',
    GITHUB_EVENT_NAME: 'workflow_dispatch',
    GITHUB_REF: 'refs/heads/release',
    GITHUB_WORKFLOW_REF:
      'FintechGuy71/FidesOrigin/.github/workflows/daily-sanctions-sync.yml@refs/heads/main',
    GITHUB_SHA: 'e'.repeat(40),
    GITHUB_RUN_ID: '49826000002',
    GITHUB_RUN_ATTEMPT: '2',
    WEEKLY_CRON: '17 3 * * *',
  })) {
    assert.throws(() => checkSchedule({ ...env, [key]: value }, permit, now), key);
  }
});

test('matching but malformed run IDs and commit hashes cannot authorize a signature', () => {
  for (const runId of [undefined, 123, '', '0', '01', '1.0', '9007199254740993']) {
    assert.throws(() => checkSchedule({ ...env, GITHUB_RUN_ID: runId }, { ...permit, runId }, now));
  }
  for (const sha of [undefined, '', '1234567', 'z'.repeat(40), '0'.repeat(40)]) {
    assert.throws(() => checkSchedule({ ...env, GITHUB_SHA: sha }, { ...permit, sha }, now));
  }
});

test('permits expire at 30 minutes or a change of UTC week', () => {
  assert.doesNotThrow(() => checkSchedule(env, permit, now + 1_799_999));
  for (const time of [now - 1, now + 1_800_000, NaN]) {
    assert.throws(() => checkSchedule(env, permit, time));
  }
  for (const patch of [
    { week: '2026-12-14' },
    { checkedAt: 'invalid' },
    { checkedAt: undefined },
  ]) {
    assert.throws(() => checkSchedule(env, { ...permit, ...patch }, now));
  }
  function verify(checkedAt, at = checkedAt) {
    const week = checkedAt.slice(0, 10);
    checkSchedule(env, { ...permit, week, checkedAt }, Date.parse(at));
  }
  verify('2026-12-21T03:17:00.000Z');
  verify('2027-01-04T23:56:00.000Z');
  assert.throws(() => verify('2026-12-14T03:20:00.000Z'));
  assert.throws(() => verify('2026-12-21T03:16:59.999Z', '2026-12-21T03:17:00.000Z'));
  verify('2026-12-21T23:59:00.000Z', '2026-12-22T00:00:00.000Z');
  const nearBoundary = { ...permit, checkedAt: '2026-12-27T23:59:00.000Z' };
  checkSchedule(env, nearBoundary, Date.parse(nearBoundary.checkedAt));
  assert.throws(() => checkSchedule(env, nearBoundary, Date.parse('2026-12-28T00:00:00Z')));
  assert.throws(() => verify('2026-12-22T03:17:00.000Z'));
});

const run = {
  actor: { login: 'FintechGuy71' },
  id: 49826000001,
  head_branch: 'main',
  head_sha: 'f'.repeat(40),
  path: '.github/workflows/weekly-fatf.yml',
  event: 'schedule',
  run_attempt: 1,
  status: 'in_progress',
  repository: { full_name: 'FintechGuy71/FidesOrigin' },
  created_at: '2026-12-21T05:25:00Z',
};
const main = {
  ref: 'refs/heads/main',
  object: { type: 'commit', sha: 'f'.repeat(40) },
};
const auth = { ...env, GH_TOKEN: 'mock-read-only' };
const base = 'https://api.github.com/repos/FintechGuy71/FidesOrigin';

function github(runs = [run], head = main, total = runs.length, dates = '2026-12-21..2026-12-27') {
  return async (url) => {
    if (url === base + '/git/ref/heads/main') return Response.json(head);
    const { origin, pathname, searchParams } = new URL(url);
    if (
      origin + pathname === base + '/actions/workflows/weekly-fatf.yml/runs' &&
      searchParams.size === 3 &&
      searchParams.get('event') === 'schedule' &&
      searchParams.get('created') === dates &&
      searchParams.get('per_page') === '2'
    ) {
      return Response.json({ total_count: total, workflow_runs: runs });
    }
    throw Error('Unexpected GitHub endpoint or filters');
  };
}

test('a delayed Monday schedule on current main receives a portable, credential-free permit', async () => {
  const result = await authorize(auth, now, github());
  assert.deepEqual(result, permit);
  checkSchedule(env, JSON.parse(JSON.stringify(result)), now);
});

test('a delayed GitHub cron is still counted against Monday without creating a new budget', async () => {
  const created_at = '2026-12-22T02:55:03Z';
  const at = Date.parse('2026-12-22T02:57:03Z');
  const result = await authorize(auth, at, github([{ ...run, created_at }]));
  assert.equal(result.week, '2026-12-21');
  checkSchedule(env, result, at);
});

test('the UTC week query spans December and January without carrying over an earlier permit', async () => {
  const next = { ...run, id: 49990000001, created_at: '2026-12-28T03:19:09Z' };
  const context = { ...auth, GITHUB_RUN_ID: '49990000001' };
  const at = Date.parse('2026-12-28T03:20:00Z');
  const result = await authorize(context, at, github([next], main, 1, '2026-12-28..2027-01-03'));
  assert.equal(result.week, '2026-12-28');
  assert.throws(() => checkSchedule(context, permit, at));
});

test('a second schedule cannot reset the week after a cancelled or partial run', async () => {
  const previous = {
    ...run,
    id: 49826000000,
    head_sha: 'a'.repeat(40),
    status: 'completed',
    conclusion: 'cancelled',
  };
  for (const lookup of [
    github([run, previous]),
    github([]),
    github([run], main, 2),
    github([run, previous], main, 1),
  ]) {
    await assert.rejects(authorize(auth, now, lookup), /unique/);
  }
});

test('the unique GitHub result must identify this live schedule on the same repository and commit', async () => {
  for (const patch of [
    { id: 49826000002 },
    { id: '49826000001' },
    { repository: { full_name: 'fork/FidesOrigin' } },
    { actor: { login: 'not-owner' } },
    { head_branch: 'other' },
    { head_sha: 'a'.repeat(40) },
    { path: '.github/workflows/daily-sanctions-sync.yml' },
    { path: '.github/workflows/weekly-fatf.yml@release' },
    { event: 'workflow_dispatch' },
    { run_attempt: 2 },
    { status: 'completed' },
    { created_at: '2026-12-14T05:25:00Z' },
    { created_at: '2026-12-21T06:25:00Z' },
    { created_at: null },
  ]) {
    await assert.rejects(
      authorize(auth, now, github([{ ...run, ...patch }])),
      JSON.stringify(patch)
    );
  }
  const qualified = { ...run, path: '.github/workflows/weekly-fatf.yml@main' };
  assert.deepEqual(await authorize(auth, now, github([qualified])), permit);
});

test('a changed main head or a different git ref blocks a queued release', async () => {
  for (const head of [
    { ...main, object: { type: 'commit', sha: 'a'.repeat(40) } },
    { ...main, object: { type: 'tag', sha: env.GITHUB_SHA } },
    { ...main, ref: 'refs/heads/other' },
    {},
  ]) {
    await assert.rejects(authorize(auth, now, github([run], head)), /main/);
  }
});

test('only the two fixed read endpoints may receive the token and neither follows redirects', async () => {
  const access = [];
  const lookup = github();
  const request = async (url, options) => {
    access.push({ url, options });
    return lookup(url);
  };
  await authorize({ ...auth, GITHUB_API_URL: 'https://untrusted.invalid' }, now, request);
  assert.equal(access.length, 2);
  for (const { url, options } of access) {
    assert.equal(new URL(url).origin, 'https://api.github.com');
    assert.equal(options.method, 'GET');
    assert.equal(options.redirect, 'error');
    assert.equal(new Headers(options.headers).get('authorization'), 'Bearer mock-read-only');
    assert.ok(options.signal instanceof AbortSignal);
  }
});

test('invalid context or unavailable token stops before making an API request', async () => {
  let accessed = false;
  for (const invalid of [
    env,
    { ...auth, GH_TOKEN: '  ' },
    { ...auth, GITHUB_EVENT_NAME: 'push' },
  ]) {
    await assert.rejects(
      authorize(invalid, now, async () => {
        accessed = true;
      })
    );
  }
  assert.equal(accessed, false);
});

test('failed, redirected and malformed GitHub responses stop without forwarding sensitive details', async () => {
  const body = { total_count: 1, workflow_runs: [run] };
  for (const failure of [
    async () => Response.json(body, { status: 403 }),
    async () => ({ status: 200, redirected: true, json: async () => body }),
    async () => new Response(auth.GH_TOKEN),
    async () => {
      throw new Error('request failed with Bearer ' + auth.GH_TOKEN);
    },
  ]) {
    const request = (url) =>
      url.endsWith('/git/ref/heads/main') ? Response.json(main) : failure();
    await assert.rejects(authorize(auth, now, request), (error) => {
      assert.doesNotMatch(error.stack, /mock-read-only/);
      assert.equal(error.cause, undefined);
      return true;
    });
  }
});
