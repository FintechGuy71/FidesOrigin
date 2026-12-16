'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { dailyEvidence, recordEvidence } = require('../src/dailyEvidence');

function complete() {
  return {
    dryRun: false,
    sourceHealth: { ofac: true },
    stats: { merged: 125 },
    backendDb: { status: 'success' },
    chainDiff: { finalStateDiffCount: 0, finalStateReadErrors: 0 },
    runtimeVerification: {
      pass: true,
      checks: ['chain', 'public'].map(name => ({ name, pass: true, skipped: false })),
    },
  };
}

test('records scheduled and manual evidence separately without raw data', () => {
  const input = complete();
  input.backendDb.error = 'not-for-publication';
  const scheduled = dailyEvidence(input, 'schedule');
  assert.equal(scheduled.verified, true);
  assert.match(scheduled.markdown, /Trigger \| scheduled/);
  assert.match(scheduled.markdown, /OFAC primary feed \| online/);
  assert.doesNotMatch(scheduled.markdown, /not-for-publication/);
  const manual = dailyEvidence(input, 'workflow_dispatch');
  assert.match(manual.markdown, /Trigger \| manual/);
  assert.doesNotMatch(manual.markdown, /scheduled/);
});

test('a cached or unknown OFAC feed, skipped database or incomplete readback cannot verify a live run', () => {
  for (const change of [
    r => { r.sourceHealth.ofac = false; },
    r => { delete r.sourceHealth; },
    r => { r.backendDb.status = 'skipped'; },
    r => { r.backendDb.status = 'failed'; },
    r => { r.runtimeVerification.checks[0].skipped = true; },
    r => { r.runtimeVerification.checks.pop(); },
    r => { r.chainDiff.finalStateDiffCount++; },
    r => { r.chainDiff.finalStateReadErrors++; },
    r => { delete r.runtimeVerification; },
    r => { r.dryRun = true; },
  ]) {
    const input = complete();
    change(input);
    assert.equal(dailyEvidence(input, 'schedule').verified, false);
  }
});

function runLive(result, env) {
  return spawnSync(process.execPath, ['-e', `
    const { DailySyncService, main } = require('./scripts/daily-sync');
    DailySyncService.prototype.run = async () => (${JSON.stringify(result)});
    main();
  `], {
    cwd: path.join(__dirname, '..'),
    env,
    encoding: 'utf8',
  });
}

test('a required manual live run exits nonzero if the actual upsert failed after preflight', () => {
  const result = complete();
  result.backendDb.status = 'failed';
  const child = runLive(result, { GITHUB_EVENT_NAME: 'workflow_dispatch', BACKEND_SYNC_REQUIRED: 'true' });
  assert.equal(child.status, 1);
  assert.match(child.stderr, /Daily sync incomplete/);
});

test('a local live run cannot report success without an online OFAC feed', () => {
  const result = complete();
  result.sourceHealth.ofac = false;
  const child = runLive(result, {});
  assert.equal(child.status, 1);
  assert.match(child.stderr, /Daily sync incomplete/);
});

test('appends evidence to the runner summary and leaves an existing entry intact', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-summary-'));
  const file = path.join(dir, 'summary.md');
  t.after(() => { fs.unlinkSync(file); fs.rmdirSync(dir); });
  fs.writeFileSync(file, 'previous step\n');
  assert.equal(recordEvidence(complete(), { GITHUB_STEP_SUMMARY: file, GITHUB_EVENT_NAME: 'schedule' }), true);
  const text = fs.readFileSync(file, 'utf8');
  assert.match(text, /^previous step\n## Daily sync evidence/);
  assert.match(text, /Merged addresses \| 125/);
});
