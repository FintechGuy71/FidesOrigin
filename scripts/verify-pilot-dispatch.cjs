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
  assert.ok(Number.isSafeInteger(number) && number >= 2 && number <= 100);
  assert.ok(Array.isArray(runs) && count === runs.length && count === number);
  const byNumber = new Map(runs.map(run => [run.run_number, run]));
  assert.match(env.PILOT_START_NONCE, /^(0|[1-9][0-9]{0,8})$/);
  for (let n = 1; n < number; n++) {
    assert.match(byNumber.get(n)?.display_title, /^Frozen Sepolia pilot \/ PLAN \/ (0|[1-9][0-9]{0,8})$/);
  }
  const preview = byNumber.get(number - 1);
  assert.ok(preview.head_branch === 'main' && preview.head_sha === env.GITHUB_SHA &&
    preview.event === 'workflow_dispatch' && preview.run_attempt === 1 && preview.conclusion === 'success' &&
    preview.display_title === title + 'PLAN / ' + env.PILOT_START_NONCE);
  const current = byNumber.get(number);
  assert.ok(current && current.id === Number(env.GITHUB_RUN_ID) &&
    current.head_branch === 'main' && current.head_sha === env.GITHUB_SHA &&
    current.event === 'workflow_dispatch' && current.run_attempt === 1 &&
    current.display_title === title + 'CREATE_FROZEN_PILOT / ' + env.PILOT_START_NONCE);
  return true;
}

function compareFinality(left, right) {
  for (const observed of [left, right]) {
    assert.equal(observed.chainId, 11155111);
    assert.equal(observed.finality, 'finalized');
    assert.equal(observed.status, 'verified-frozen');
    assert.equal(observed.frozen, true);
    assert.equal(observed.transfers, 0);
    assert.equal(observed.payerBalance, '1000');
    assert.equal(observed.remaining, '120');
    assert.deepEqual(observed.denials, { expired: 'Inactive', unsigned: 'Inactive' });
    assert.ok(BigInt(observed.paidWei) > 0n && BigInt(observed.paidWei) <= 8750000000000000n);
    assert.deepEqual(observed.contracts.map(c => c.name), ['PilotEligibility', 'PilotAsset']);
    for (const row of observed.contracts) {
      assert.equal(row.signatureVerified, true);
      assert.match(row.address, /^0x[0-9a-f]{40}$/i);
      assert.ok(BigInt(row.block) > 0n);
      for (const key of ['hash', 'blockHash', 'codeHash']) assert.match(row[key], /^0x[0-9a-f]{64}$/i);
    }
  }
  // Observer heads can be different. Both must contain identical finalized receipts.
  assert.deepEqual(left.contracts, right.contracts);
  assert.equal(left.paidWei, right.paidWei);
}

module.exports = { firstSubmission, compareFinality };
if (require.main === module && process.argv[2] === '--compare') {
  const { readFileSync } = require('node:fs');
  const load = path => JSON.parse(readFileSync(path, 'utf8'));
  compareFinality(load(process.argv[3]), load(process.argv[4]));
  console.log('Finalized pilot identities, receipts and paid amounts agree.');
} else if (require.main === module) {
  firstSubmission(process.env).catch(() => {
    console.error('Cannot establish unused pilot deployment authorization. Check original receipts.');
    process.exitCode = 1;
  });
}
