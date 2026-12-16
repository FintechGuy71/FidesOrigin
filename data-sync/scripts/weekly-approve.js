'use strict';

// The keyless step attests to this GitHub run and its immutable, double-collected plan.
const fs = require('node:fs');
const path = require('node:path');
const { authorize } = require('../src/weeklySchedule');
const { seal, authorizeCalls, sha } = require('../src/weeklyRelease');
const { checkStage } = require('./weekly-state');

const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
function loadSnapshot(temp) {
  return {
    input: read(path.join(temp, 'weekly-input.json')),
    before: read(path.join(temp, 'weekly-before.json')),
    report: read('logs/weekly-preview.json'),
  };
}

async function main() {
  const env = process.env;
  const temp = env.RUNNER_TEMP;
  const snapshot = loadSnapshot(temp);
  const second = read(path.join(temp, 'weekly-second.json'));
  const permit = await authorize(env);
  const approval = seal(snapshot, second, permit);
  const calls = authorizeCalls(snapshot, approval, env);
  await checkStage(snapshot.input, snapshot.before, calls, []);
  authorizeCalls(snapshot, approval, env);
  fs.writeFileSync(path.join(temp, 'weekly-permit.json'), JSON.stringify(approval), {
    mode: 0o600,
    flag: 'wx',
  });
  fs.writeFileSync('logs/weekly-approval.json', JSON.stringify(approval, null, 2), { flag: 'wx' });
  fs.appendFileSync(env.GITHUB_OUTPUT, 'commitment=' + sha(approval) + '\n');
}

if (require.main === module)
  main().catch(() => {
    console.error(
      'Could not verify the unique schedule, repeated sources or current Sepolia plan.'
    );
    process.exitCode = 1;
  });

module.exports = { loadSnapshot };
