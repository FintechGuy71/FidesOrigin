'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const workflow = name => readFileSync(join(__dirname, '..', '.github', 'workflows', name + '.yml'), 'utf8');

for (const [name, pkg, prefix] of [
  ['publish-sdk', 'sdk', 'v'],
  ['publish-onchain-sdk', 'on-chain-sdk', 'onchain-v'],
]) {
  test(name + ' verifies the exact version and Git commit inside the GPG step', () => {
    const content = workflow(name);
    const verify = content.split('- name: Verify cryptographic tag signature')[1].split('- name:')[0];
    assert.ok(verify.includes('TAG_NAME="${GITHUB_REF#refs/tags/}"'));
    assert.ok(verify.includes('packages/' + pkg + '/package.json'));
    assert.ok(verify.includes('"' + prefix + '${VERSION}"'));
    assert.match(verify, /git rev-parse .*\^\{commit\}.*GITHUB_SHA/);
    assert.match(verify, /git verify-tag "refs\/tags\/\$TAG_NAME"/);
    assert.ok(content.indexOf('git verify-tag') < content.indexOf('npm publish --access restricted'));
    assert.doesNotMatch(verify, /continue-on-error|\|\| true/);
  });
}

test('joint CI rehearses a local transaction and independently verifies its evidence', () => {
  const ci = workflow('ci');
  assert.match(ci, /node scripts\/rehearse-pilot\.js/);
  assert.match(ci, /node packages\/on-chain-sdk\/scripts\/verify-pilot\.mjs/);
  assert.doesNotMatch(ci, /FIDES_PILOT_VECTOR.*secrets\./);
});

test('Sepolia deployment has no automatic trigger and only the bounded creation step sees the signer', () => {
  const w = workflow('deploy-pilot-sepolia');
  const submit = w.split('- name: Create two frozen pilot contracts')[1].split('- name:')[0];
  assert.doesNotMatch(w, /^  (?:push|schedule|pull_request|workflow_run|pull_request_target):/m);
  assert.match(w, /workflow_dispatch:/);
  assert.match(w, /github\.ref == 'refs\/heads\/main'/);
  assert.match(w, /github\.run_attempt == '1'/);
  assert.match(w, /inputs\.revision == github\.sha/);
  assert.match(w, /group: fidesorigin-daily-sanctions-sync/);
  assert.match(w, /environment: sepolia/);
  assert.equal(w.match(/secrets\.DEPLOYER_PRIVATE_KEY/g)?.length, 1);
  assert.ok(submit.includes('secrets.DEPLOYER_PRIVATE_KEY'));
  assert.ok(submit.includes("inputs.confirm == 'CREATE_FROZEN_PILOT'"));
  assert.ok(submit.includes('node scripts/deploy-pilot-sepolia.js --submit'));
  assert.doesNotMatch(w, /deploy-full|npm publish|contents: write/);
  assert.ok(w.indexOf('--plan') < w.indexOf('--submit'));
  assert.ok(w.indexOf('--recover') > w.indexOf('--submit'));
});

test('a second frozen deployment cannot be dispatched by choosing a fresh nonce', async () => {
  const { firstSubmission } = require('./verify-pilot-dispatch.cjs');
  const previous = { id: 19, display_title: 'Frozen Sepolia pilot / PLAN / 42', run_number: 1,
    head_branch: 'main', head_sha: 'a'.repeat(40), conclusion: 'success', run_attempt: 1, event: 'workflow_dispatch' };
  const current = { id: 20, display_title: 'Frozen Sepolia pilot / CREATE_FROZEN_PILOT / 42',
    run_number: 2, head_sha: 'a'.repeat(40), run_attempt: 1, head_branch: 'main', event: 'workflow_dispatch' };
  const env = { GITHUB_RUN_ID: '20', GITHUB_RUN_NUMBER: '2', GITHUB_SHA: current.head_sha, PILOT_START_NONCE: '42' };
  const probe = (runs, total = runs.length) => firstSubmission(env, async () =>
    Response.json({ workflow_runs: runs, total_count: total }));
  assert.equal(await probe([current, previous]), true);
  for (const change of [
    { display_title: 'Frozen Sepolia pilot / PLAN / 41' }, { head_sha: 'b'.repeat(40) },
    { head_branch: 'other' }, { conclusion: 'skipped' }, { conclusion: 'failure' }, { run_attempt: 2 },
  ]) await assert.rejects(probe([current, { ...previous, ...change }]));
  await assert.rejects(firstSubmission({ ...env, GITHUB_RUN_NUMBER: '1' }, async () =>
    Response.json({ workflow_runs: [{...current, run_number: 1}], total_count: 1 })));
  await assert.rejects(probe([current, { ...previous, display_title: current.display_title }]));
  await assert.rejects(probe([current]));
  await assert.rejects(probe([current, previous], 3));
  await assert.rejects(probe([{ ...current, head_sha: 'b'.repeat(40) }, previous]));
  await assert.rejects(probe([{ ...current, run_attempt: 2 }, previous]));
});

test('both future signed releases install the exact published tarball in a clean consumer', () => {
  for (const [workflowName, pkg] of [['publish-sdk', 'sdk'], ['publish-onchain-sdk', 'on-chain-sdk']]) {
    const yaml = workflow(workflowName);
    const step = yaml.indexOf('bash scripts/check-published-sdk.sh ' + pkg);
    assert.ok(step > yaml.indexOf('npm publish --access restricted'));
  }
});

test('a lost broadcast response still archives public hashes and retries reads only', () => {
  const yaml = workflow('deploy-pilot-sepolia');
  const archive = yaml.indexOf('name: Preserve only the public creation journal');
  assert.ok(archive > yaml.indexOf('--submit') && archive < yaml.indexOf('--recover'));
  const tail = yaml.slice(archive);
  assert.ok(tail.includes("if: always() && inputs.confirm == 'CREATE_FROZEN_PILOT'"));
  assert.ok(tail.includes('sepolia.gateway.tenderly.co'));
  assert.ok(yaml.slice(0, archive).includes('sepolia.drpc.org'));
  assert.ok(yaml.includes('inputs.confirm }} / ${{ inputs.start_nonce }}'));
  assert.ok(tail.includes('ethereum-sepolia-rpc.publicnode.com'));
  assert.doesNotMatch(tail, /--submit|PRIVATE_KEY|secrets\./);
});

test('independent observers reject differing receipt blocks, fees and incomplete evidence', () => {
  const { compareFinality } = require('./verify-pilot-dispatch.cjs');
  const data = {
    chainId: 11155111, status: 'verified-frozen', finality: 'finalized', paidWei: '4321',
    frozen: true, payerBalance: '1000', remaining: '120', transfers: 0,
    denials: { expired: 'Inactive', unsigned: 'Inactive' },
    contracts: ['a', 'b'].map(id => ({
      name: id === 'a' ? 'PilotEligibility' : 'PilotAsset',
      signatureVerified: true,
      hash: '0x' + id.repeat(64), address: '0x' + id.repeat(40), block: '0x123',
      blockHash: '0x' + 'e'.repeat(64), codeHash: '0x' + id.repeat(64),
    })),
  };
  assert.doesNotThrow(() => compareFinality(data, structuredClone(data)));
  for (const change of [
    { frozen: false }, { transfers: 1 }, { paidWei: '0' }, { paidWei: '10000000000000001' }, { status: 'incomplete' },
    { contracts: data.contracts.map(c => ({ ...c, blockHash: '0x' + 'f'.repeat(64) })) },
  ]) assert.throws(() => compareFinality(data, { ...data, ...change }));
});
