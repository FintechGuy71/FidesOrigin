'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const workflow = fs.readFileSync(
  path.resolve(__dirname, '../../.github/workflows/weekly-fatf.yml'),
  'utf8'
);
const steps = workflow.split(/^\s{6}- (?:name|uses):/m);
function find(script) {
  const step = steps.filter((s) => s.includes('node scripts/weekly-' + script + '.js'));
  assert.equal(step.length, 1);
  return step[0];
}

test('the only credentialed step requires a nonempty first Monday schedule and approved digest', () => {
  const publish = find('publish');
  assert.equal(workflow.match(/secrets\.DEPLOYER_PRIVATE_KEY/g)?.length, 1);
  assert(publish.includes('secrets.DEPLOYER_PRIVATE_KEY'));
  for (const step of [find('approve'), publish]) {
    const condition = step
      .split('if:')[1]
      .split(/(?:working-directory:|env:|run:|timeout-minutes:)/)[0];
    for (const guard of [
      "github.event_name == 'schedule'",
      "github.ref == 'refs/heads/main'",
      "github.event.schedule == '17 3 * * 1'",
      "github.run_attempt == '1'",
      'steps.preview.outputs.changed > 0',
    ])
      assert(condition.includes(guard), guard);
    assert(!condition.includes('||'));
  }
  assert.match(publish, /steps\.approve\.outputs\.commitment != ''/);
  assert.match(workflow, /fidesorigin-daily-sanctions-sync/);
  assert.match(workflow, /cancel-in-progress: false/);
  assert.equal(workflow.match(/node dist\/scripts\/weekly-input.js/g)?.length, 2);
  assert(!workflow.includes('pull_request_target'));
});

test('reconcile original hashes after an ambiguous send and keep only public evidence', () => {
  const final = find('finality');
  assert(
    final.includes('always()') && final.includes("hashFiles('data-sync/logs/weekly-signed.jsonl')")
  );
  assert(!final.includes('secrets.'));
  assert(steps.indexOf(final) > steps.indexOf(find('publish')));
  const uploads = steps.filter((s) => s.includes('actions/upload-artifact@')).join('\n');
  for (const file of ['signed.jsonl', 'mined.jsonl', 'finality.json', 'preview.json'])
    assert(uploads.includes('data-sync/logs/weekly-' + file));
  assert.doesNotMatch(uploads, /RUNNER_TEMP|weekly-(input|before|second)\.json|logs\/\*/);
});

test('archive the next checkpoint only after a clean skip or verified publication', () => {
  const archived = steps.find((s) => s.includes('Archive confirmed weekly checkpoint'));
  assert(archived && archived.includes("steps.finality.outcome == 'success'"));
  assert(archived.includes("steps.publish.outcome == 'success'"));
  assert(archived.includes("steps.preview.outputs.changed == '0'"));
  assert(steps.indexOf(archived) > steps.indexOf(find('finality')));
  for (const step of [find('approve'), find('publish')])
    assert(step.includes('WEEKLY_CHECKPOINT_HASH'));
  assert(workflow.includes('digest-mismatch: error'));
  assert(workflow.includes('run-id: ${{ steps.history.outputs.previous }}'));
});
