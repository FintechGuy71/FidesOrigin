'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { spawnSync } = require('node:child_process');

function workflow(name) {
  return readFileSync(path.join(__dirname, '..', '.github', 'workflows', name + '.yml'), 'utf8')
    .replaceAll('\r\n', '\n');
}

test('every main PR runs the full sync, wake, screening and acceptance checks without production credentials', () => {
  const ci = workflow('ci');
  assert.match(ci, /^  pull_request:\n    branches: \[main\]\n(?!    )/m);
  const job = ci.split('\n  data-sync-test:\n')[1]?.split(/^  [\w-]+:\n/m)[0];
  assert.ok(job, 'data-sync-test must be a standalone check');
  assert.doesNotMatch(job, /^    (?:if|needs):|continue-on-error:|secrets\.|TEST_DATABASE_URL:/m);
  assert.match(job, /working-directory: data-sync\n[\s\S]+DATABASE_URL: file:.+\n\s+run: npm test\n/);
  for (const suite of [
    'ops/daily-wake/worker.test.mjs',
    'scripts/verify-screening-release.test.cjs',
    'scripts/acceptance-ledger.test.cjs',
    'scripts/redis-runner.test.cjs',
    'scripts/data-sync-ci.test.cjs',
  ]) {
    assert.ok(job.split('\n').some(line => line.includes('node --test ') && line.split(/\s+/).includes(suite)), suite);
  }
});

test('the required test job rejects failed, skipped, cancelled or missing prerequisites', () => {
  const job = workflow('ci').split('\n  test:\n')[1]?.split(/^  [\w-]+:\n/m)[0];
  assert.ok(job);
  assert.match(job, /^    needs: \[lint-and-typecheck, data-sync-test\]\n    if: always\(\)$/m);
  assert.doesNotMatch(job, /continue-on-error:/);
  const gate = job.split('    steps:\n')[1].split('\n      - ')[0];
  assert.match(gate, /LINT_RESULT: \${{ needs\.lint-and-typecheck\.result }}/);
  assert.match(gate, /SYNC_RESULT: \${{ needs\.data-sync-test\.result }}/);
  assert.doesNotMatch(gate, /^\s*if:/m);
  const script = gate.match(/^\s+run: node -e "([^"]+)"$/m)?.[1];
  assert.ok(script, 'check the actual command before checkout');
  for (const [lint, sync] of [
    ['success', 'success'], ['failure', 'success'], ['success', 'failure'],
    ['success', 'skipped'], ['success', 'cancelled'], ['success', undefined],
    [undefined, 'success'], ['skipped', 'skipped'],
  ]) {
    const env = { ...process.env, LINT_RESULT: lint, SYNC_RESULT: sync };
    const r = spawnSync(process.execPath, ['-e', script], { env, timeout: 5000, encoding: 'utf8' });
    assert.ifError(r.error);
    assert.equal(r.status, lint === 'success' && sync === 'success' ? 0 : 1, JSON.stringify([lint, sync]));
  }
});
