'use strict';

const assert = require('node:assert/strict');

const title = 'Frozen Sepolia pilot / ';
const workflow = 'https://api.github.com/repos/FintechGuy71/FidesOrigin/actions/workflows/deploy-pilot-sepolia.yml/runs?per_page=100';

// Bind this one-off authorization to the first confirmed workflow run, not
// merely to a nonce. Missing/deleted history cannot establish a fresh budget.
async function firstSubmission(env, request = fetch) {
  const response = await request(workflow, {
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: 'Bearer ' + env.GH_TOKEN,
    },
  });
  assert.equal(response.status, 200);
  const { workflow_runs: runs, total_count: count } = await response.json();
  const number = Number(env.GITHUB_RUN_NUMBER);
  assert.ok(Number.isSafeInteger(number) && number > 0 && number <= 100);
  assert.ok(Array.isArray(runs) && count === runs.length && count === number);
  const byNumber = new Map(runs.map(run => [run.run_number, run]));
  for (let n = 1; n < number; n++) assert.equal(byNumber.get(n)?.display_title, title + 'PLAN');
  const current = byNumber.get(number);
  assert.ok(current && current.id === Number(env.GITHUB_RUN_ID) &&
    current.head_branch === 'main' && current.head_sha === env.GITHUB_SHA &&
    current.event === 'workflow_dispatch' && current.run_attempt === 1 &&
    current.display_title === title + 'CREATE_FROZEN_PILOT');
  return true;
}

module.exports = { firstSubmission };
if (require.main === module) {
  firstSubmission(process.env).catch(() => {
    console.error('Cannot establish unused pilot deployment authorization. Check original receipts.');
    process.exitCode = 1;
  });
}
