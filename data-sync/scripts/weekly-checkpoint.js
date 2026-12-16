'use strict';

// Only the normalized public issue and commitments survive into the next run.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { authorize, checkSchedule, githubReader } = require('../src/weeklySchedule');
const { previous } = require('../src/weeklyHistory');
const { verifyContinuity } = require('../src/weeklyIssue');
const { sha, rebuild } = require('../src/weeklyRelease');

const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
function loadSnapshot(temp) {
  return {
    input: read(path.join(temp, 'weekly-input.json')),
    before: read(path.join(temp, 'weekly-before.json')),
    report: read('logs/weekly-preview.json'),
  };
}

function checkpoint(snapshot, location, prior, env, now = Date.now()) {
  const { permit, reference } = location;
  checkSchedule(env, permit, now);
  assert.equal(sha(location), env.WEEKLY_LOCATOR_HASH);
  rebuild(snapshot, now);
  if (reference) {
    assert(prior && prior.runId === reference.runId && prior.sha === reference.sha);
    assert(prior.week < permit.week && prior.verification);
  } else {
    assert.equal(prior, null);
  }
  verifyContinuity(prior?.verification, snapshot.input.verification);
  return {
    runId: permit.runId,
    sha: permit.sha,
    week: permit.week,
    verification: snapshot.input.verification,
    previous: reference,
    plan: sha(snapshot),
  };
}

function requireCheckpoint(snapshot, env) {
  const saved = read('logs/weekly-checkpoint.json');
  assert.equal(sha(saved), env.WEEKLY_CHECKPOINT_HASH);
  assert.equal(saved.runId, env.GITHUB_RUN_ID);
  assert.equal(saved.sha, env.GITHUB_SHA);
  assert.equal(saved.plan, sha(snapshot));
}

async function main() {
  const env = process.env;
  const temp = env.RUNNER_TEMP;
  const pointer = path.join(temp, 'weekly-location.json');
  const output = (name, value) => fs.appendFileSync(env.GITHUB_OUTPUT, name + '=' + value + '\n');
  if (process.argv[2] === 'locate') {
    const permit = await authorize(env);
    const reference = await previous(permit, githubReader(env));
    const location = { permit, reference };
    fs.writeFileSync(pointer, JSON.stringify(location), { flag: 'wx', mode: 0o600 });
    if (reference) output('previous', reference.runId);
    output('locator', sha(location));
    return;
  }
  assert.equal(process.argv[2], 'compare');
  const location = read(pointer);
  const prior = location.reference
    ? read(path.join(temp, 'weekly-prior', 'weekly-checkpoint.json'))
    : null;
  const current = checkpoint(loadSnapshot(temp), location, prior, env);
  fs.writeFileSync('logs/weekly-checkpoint.json', JSON.stringify(current, null, 2), { flag: 'wx' });
  output('checkpoint', sha(current));
}

if (require.main === module)
  main().catch(() => {
    console.error(
      'Weekly continuity failed. Check earlier submissions, verified editions and the original scheduled run.'
    );
    process.exitCode = 1;
  });

module.exports = { loadSnapshot, checkpoint, requireCheckpoint };
