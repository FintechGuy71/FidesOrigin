'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { stageBatch } = require('../scripts/stage-chainalysis-batch');

const repo = 'FintechGuy71/FidesOrigin';
const address = '0x' + 'a'.repeat(40);
const raw = JSON.stringify({
  source: 'Chainalysis', fetchedAt: '2026-12-18T07:17:00.000Z',
  complete: true, results: [{ address, isSanctioned: true }],
}, null, 2) + '\n';

function payload(text) {
  return {
    CHAINALYSIS_BATCH_BASE64: Buffer.from(text).toString('base64'),
    CHAINALYSIS_CACHE_SHA256: createHash('sha256').update(text).digest('hex'),
  };
}

function fixture(t) {
  const parent = fs.realpathSync(os.tmpdir());
  const root = fs.mkdtempSync(path.join(parent, 'fo-chainalysis-test-'));
  assert.equal(path.dirname(root), parent);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'fidesorigin-chainalysis');
  const env = {
    GITHUB_ACTIONS: 'true', GITHUB_EVENT_NAME: 'schedule', GITHUB_RUN_ATTEMPT: '1',
    GITHUB_REPOSITORY: repo, GITHUB_REF: 'refs/heads/main', GITHUB_RUN_ID: '15555',
    GITHUB_SHA: 'b'.repeat(40),
    GITHUB_WORKFLOW_REF: repo + '/.github/workflows/daily-sanctions-sync.yml@refs/heads/main',
    DAILY_CRON: '17 7 * * *', BATCH_ADMITTED: 'true', DRY_RUN: 'false',
    RUNNER_TEMP: root, ...payload(raw),
  };
  return { env, dir, file: path.join(dir, 'chainalysis-sanctions.json') };
}

test('staging preserves the exact approved bytes in a new private runner directory', t => {
  const { env, dir, file } = fixture(t);
  assert.equal(stageBatch(env), 'staged');
  assert.deepEqual(fs.readFileSync(file), Buffer.from(raw));
  assert.deepEqual(fs.readdirSync(env.RUNNER_TEMP), ['fidesorigin-chainalysis']);
  assert.deepEqual(fs.readdirSync(dir), ['chainalysis-sanctions.json']);
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  }
});

test('only a first admitted schedule on main can inspect a batch, even if a preview passes a payload', t => {
  const { env, dir } = fixture(t);
  for (const overrides of [
    { GITHUB_EVENT_NAME: 'workflow_dispatch' }, { GITHUB_ACTIONS: 'false' },
    { GITHUB_REPOSITORY: 'other/fork' }, { GITHUB_REF: 'refs/heads/other' },
    { GITHUB_RUN_ATTEMPT: '2' }, { GITHUB_WORKFLOW_REF: 'other' },
    { GITHUB_RUN_ID: 'bad' }, { GITHUB_SHA: 'main' },
    { BATCH_ADMITTED: 'false' }, { BATCH_ADMITTED: '' }, { DRY_RUN: 'true' }, { DRY_RUN: '' },
    { DAILY_CRON: '16 7 * * *' }, { DAILY_CRON: '' },
  ]) {
    let read = false;
    const candidate = { ...env, ...overrides, get CHAINALYSIS_BATCH_BASE64() { read = true; return env.CHAINALYSIS_BATCH_BASE64; } };
    assert.equal(stageBatch(candidate), 'invalid');
    assert.equal(read, false);
    assert.equal(fs.existsSync(dir), false);
  }
  for (const cron of ['17 8 * * *', '17 9 * * *', '17 10 * * *', '17 11 * * *',
    '17 12 * * *', '17 13 * * *', '17 14 * * *']) {
    assert.equal(stageBatch({ ...fixture(t).env, DAILY_CRON: cron }), 'staged');
  }
});

test('missing trust, noncanonical Base64, oversize input and changed bytes leave no file', t => {
  const { env, dir } = fixture(t);
  const batch = env.CHAINALYSIS_BATCH_BASE64;
  for (const [overrides, status] of [
    [{ CHAINALYSIS_BATCH_BASE64: undefined }, 'missing'],
    [{ CHAINALYSIS_BATCH_BASE64: '' }, 'missing'],
    [{ CHAINALYSIS_CACHE_SHA256: '' }, 'unverified'],
    [{ CHAINALYSIS_CACHE_SHA256: undefined }, 'unverified'],
    [{ CHAINALYSIS_CACHE_SHA256: 'bad' }, 'invalid'],
    [{ CHAINALYSIS_BATCH_BASE64: batch + '\n' }, 'invalid'],
    [{ CHAINALYSIS_BATCH_BASE64: batch + '=' }, 'invalid'],
    [{ ...payload('{}'), CHAINALYSIS_BATCH_BASE64: 'e30' }, 'invalid'],
    [{ ...payload('{}'), CHAINALYSIS_BATCH_BASE64: 'e31=' }, 'invalid'],
    [{ CHAINALYSIS_BATCH_BASE64: '-_8=' }, 'invalid'],
    [payload(raw.padEnd(36001)), 'invalid'],
    [{ CHAINALYSIS_BATCH_BASE64: payload(raw.trim()).CHAINALYSIS_BATCH_BASE64 }, 'digest-mismatch'],
  ]) {
    assert.equal(stageBatch({ ...env, ...overrides }), status);
    assert.equal(fs.existsSync(dir), false);
  }
  const limit = payload(raw.padEnd(36000));
  assert.equal(limit.CHAINALYSIS_BATCH_BASE64.length, 48000);
  assert.equal(stageBatch({ ...env, ...limit, CHAINALYSIS_CACHE_SHA256: limit.CHAINALYSIS_CACHE_SHA256.toUpperCase() }), 'staged');
});

test('an old directory, a linked temporary root or an unavailable path cannot be reused', t => {
  const { env, dir, file } = fixture(t);
  fs.mkdirSync(dir);
  assert.equal(stageBatch(env), 'invalid');
  fs.writeFileSync(file, 'stale');
  assert.equal(stageBatch(env), 'invalid');
  assert.equal(fs.readFileSync(file, 'utf8'), 'stale');

  const empty = fixture(t);
  const linked = path.join(env.RUNNER_TEMP, 'link');
  fs.symlinkSync(empty.env.RUNNER_TEMP, linked, 'junction');
  assert.equal(stageBatch({ ...env, RUNNER_TEMP: linked }), 'invalid');
  assert.equal(stageBatch({ ...env, RUNNER_TEMP: path.join(env.RUNNER_TEMP, 'missing') }), 'invalid');
  assert.equal(fs.existsSync(empty.dir), false);
});

test('the handoff command emits only one bounded status and no batch, path, digest or error detail', t => {
  const { env } = fixture(t);
  const command = require.resolve('../scripts/stage-chainalysis-batch');
  for (const [overrides, status] of [
    [{ CHAINALYSIS_BATCH_BASE64: '' }, 'missing'],
    [{ CHAINALYSIS_CACHE_SHA256: '' }, 'unverified'],
    [{ CHAINALYSIS_BATCH_BASE64: raw }, 'invalid'],
    [{ CHAINALYSIS_CACHE_SHA256: '0'.repeat(64) }, 'digest-mismatch'],
    [{}, 'staged'],
    [{}, 'invalid'],
  ]) {
    const result = spawnSync(process.execPath, [command], {
      env: { ...env, ...overrides }, encoding: 'utf8', cwd: env.RUNNER_TEMP, timeout: 5000,
    });
    assert.equal(result.status, 0);
    assert.equal(result.stderr, '');
    assert.equal(result.stdout, 'status=' + status + '\n');
  }
});

test('only a successful scheduled claim and preflight can receive a private batch, never a preview or cache', () => {
  const workflow = fs.readFileSync(require.resolve('../../.github/workflows/daily-sanctions-sync.yml'), 'utf8');
  const steps = workflow.split(/^      - name: /m);
  const find = name => steps.find(step => step.startsWith(name));
  const preflight = find('Check live dependencies');
  const stage = find('Stage optional Chainalysis batch');
  const run = find('Run daily sync');
  assert.ok(stage && steps.indexOf(preflight) < steps.indexOf(stage) && steps.indexOf(stage) < steps.indexOf(run));
  assert.match(stage, /id: batch/);
  assert.equal(stage.match(/^        if: (.+)$/m)[1],
    "steps.gate.outputs.live == 'true' && steps.claim.outputs.admitted == 'true' && github.run_attempt == '1' && steps.claim.outcome == 'success' && steps.preflight.outcome == 'success'");
  assert.match(stage, /continue-on-error: true/);
  assert.match(stage, /BATCH_ADMITTED: .*steps\.claim\.outputs\.admitted/);
  assert.match(stage, /CHAINALYSIS_CACHE_SHA256: .*vars\.CHAINALYSIS_CACHE_SHA256/);
  assert.match(stage, /CHAINALYSIS_BATCH_BASE64: .*secrets\.CHAINALYSIS_BATCH_BASE64/);
  assert.deepEqual(stage.match(/secrets\.\w+/g), ['secrets.CHAINALYSIS_BATCH_BASE64']);
  assert.equal(stage.match(/^        run: (.+)$/m)[1], 'node scripts/stage-chainalysis-batch.js >> "$GITHUB_OUTPUT"');
  assert.doesNotMatch(workflow.replace(stage, ''), /CHAINALYSIS_BATCH_BASE64/);
  assert.doesNotMatch(find('Restore/Save data-sync cache') + find('Upload sync logs'),
    /chainalysis|runner\.temp|RUNNER_TEMP|data-sync\/cache\/\*|data-sync\/logs\/\*/i);
  assert.deepEqual(workflow.match(/^  [\w-]+: (?:read|write)$/gm), ['  contents: read', '  actions: write']);
  assert.doesNotMatch(stage, /permissions:|credentials:|github\.token/);
  const ready = "steps.gate.outputs.live == 'true' && steps.claim.outputs.admitted == 'true' && " +
    "steps.batch.outcome == 'success' && steps.batch.outputs.status == 'staged'";
  assert.ok(run.includes("CHAINALYSIS_CACHE_SHA256: ${{ " + ready + " && vars.CHAINALYSIS_CACHE_SHA256 || '' }}"));
  assert.ok(run.includes("CHAINALYSIS_BATCH_FILE: ${{ " + ready +
    " && format('{0}/fidesorigin-chainalysis/chainalysis-sanctions.json', runner.temp) || '' }}"));
  assert.ok(run.includes("CHAINALYSIS_BATCH_STATUS: ${{ steps.gate.outputs.live != 'true' && 'missing' || steps.batch.outcome == 'success' && steps.batch.outputs.status || 'invalid' }}"));
});
