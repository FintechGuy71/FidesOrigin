'use strict';

const assert = require('node:assert/strict');

const repo = 'FintechGuy71/FidesOrigin';
const main = 'refs/heads/main';
const workflowFile = 'weekly-fatf.yml';
const workflow = '.github/workflows/' + workflowFile;

function checkContext(env, now) {
  const { GITHUB_RUN_ID: runId, GITHUB_SHA: sha } = env;
  assert(
    env.GITHUB_REPOSITORY === repo &&
      env.GITHUB_ACTOR === 'FintechGuy71' &&
      env.GITHUB_EVENT_NAME === 'schedule' &&
      env.GITHUB_REF === main &&
      env.GITHUB_WORKFLOW_REF === repo + '/' + workflow + '@' + main &&
      env.GITHUB_RUN_ATTEMPT === '1' &&
      typeof runId === 'string' &&
      /^[1-9]\d*$/.test(runId) &&
      Number.isSafeInteger(Number(runId)) &&
      typeof sha === 'string' &&
      /^[0-9a-f]{40}$/.test(sha) &&
      sha !== '0'.repeat(40) &&
      env.WEEKLY_CRON === '17 3 * * 1',
    'Expected the first scheduled weekly FATF run on main'
  );
  // GitHub may deliver a Monday cron after midnight. Attribute it to the
  // same UTC Monday and never bring a run from an earlier week forward.
  const date = new Date(now);
  const monday = new Date(now - ((date.getUTCDay() + 6) % 7) * 86_400_000);
  assert(monday.getTime() >= Date.parse('2026-12-21T00:00:00Z'), 'First budget already consumed');
  const week = monday.toISOString().slice(0, 10);
  const scheduledAt = Date.parse(week + 'T03:17:00Z');
  assert(now >= scheduledAt, 'Weekly FATF schedule has not started');
  return { week, scheduledAt };
}

function checkSchedule(env, permit, now = Date.now()) {
  const { week, scheduledAt } = checkContext(env, now);
  assert(permit?.runId === env.GITHUB_RUN_ID && permit.sha === env.GITHUB_SHA, 'Wrong weekly run');
  const checked = Date.parse(permit.checkedAt);
  assert(
    permit.week === week &&
      checked >= scheduledAt &&
      checked <= now &&
      now - checked < 30 * 60_000 &&
      permit.checkedAt === new Date(checked).toISOString(),
    'Stale weekly FATF permit'
  );
}

function githubReader(env, request = fetch) {
  const base = 'https://api.github.com/repos/' + repo;
  assert(
    typeof env.GH_TOKEN === 'string' && /^\S+$/.test(env.GH_TOKEN),
    'Missing GitHub API token'
  );

  return async function read(path) {
    try {
      const response = await request(base + path, {
        method: 'GET',
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: 'Bearer ' + env.GH_TOKEN,
          'X-GitHub-Api-Version': '2026-03-10',
        },
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
      });
      assert(response.status === 200 && !response.redirected);
      return await response.json();
    } catch {
      // Never relay an authenticated request's headers, error or response body.
      throw new Error('GitHub could not verify the weekly FATF schedule');
    }
  };
}

async function authorize(env, now = Date.now(), request = fetch) {
  const { week, scheduledAt } = checkContext(env, now);
  const sunday = new Date(scheduledAt + 6 * 86_400_000).toISOString().slice(0, 10);
  const read = githubReader(env, request);
  // Include failed, cancelled and earlier-revision runs. Any one of them
  // may already have spent this week's allowance before its last checkpoint.
  const query = '?event=schedule&created=' + week + '..' + sunday + '&per_page=2';
  const { total_count, workflow_runs: runs } = await read(
    '/actions/workflows/' + workflowFile + '/runs' + query
  );
  assert(
    total_count === 1 && Array.isArray(runs) && runs.length === 1,
    'Expected a unique weekly run'
  );
  const [run] = runs;
  const created = Date.parse(run.created_at);
  assert(
    Number.isSafeInteger(run.id) &&
      run.actor?.login === env.GITHUB_ACTOR &&
      run.repository?.full_name === repo &&
      run.head_branch === 'main' &&
      [workflow, workflow + '@main', workflow + '@' + main].includes(run.path) &&
      run.event === 'schedule' &&
      run.run_attempt === 1 &&
      run.status === 'in_progress' &&
      created >= scheduledAt &&
      created <= now,
    'Unexpected scheduled FATF run'
  );
  const permit = {
    runId: String(run.id),
    sha: run.head_sha,
    week,
    checkedAt: new Date(now).toISOString(),
  };
  checkSchedule(env, permit, now);
  const head = await read('/git/ref/heads/main');
  assert(
    head.ref === main && head.object?.type === 'commit' && head.object.sha === permit.sha,
    'Scheduled commit is no longer on the tip of main'
  );
  return permit;
}

module.exports = { authorize, checkSchedule, githubReader };
