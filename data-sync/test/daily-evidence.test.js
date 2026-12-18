'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { dailyEvidence, recordEvidence, writeSyncReport, syncReport } = require('../src/dailyEvidence');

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

test('the per-run archive contains independent check verdicts and counts only', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'daily-acceptance-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const address = '0x' + 'a'.repeat(40);
  const privateDetail = 'postgresql://sensitive.invalid/' + address;
  const summary = {
    ...complete(), timestamp: '2026-12-17T07:17:00.000Z',
    sources: { ofac: 5, hmt: 6, openSanctions: 8, scamSniffer: 13, secret: privateDetail },
    stats: { ofac: 5, merged: 14, unique: 14, secret: privateDetail },
    provenance: { ofac: { input: 6, accepted: 5, rejected: 1, rejectedSamples: [address] } },
    sourceHealth: { ofac: true, hmt: true, openSanctions: true, chainalysis: false, scamSniffer: false },
    chainalysisCache: { status: 'no-match', screened: 14, positive: 3, matched: 0, addresses: [address] },
    delist: { delisted: 2, addresses: [address], rateLimited: [{ address }], results: [privateDetail] },
    chainDiff: {
      candidateCount: 5, actualUpdated: 5, contractSkipped: 0, readErrors: 0, failedBatches: 0,
      postWriteDiffCount: 0, postWriteReadErrors: 0, finalStateDiffCount: 0, finalStateReadErrors: 0,
      details: [{ address }],
    },
    backendDb: { status: 'success', results: [{ upserted: 24, delisted: 1, error: privateDetail }] },
    runtimeVerification: { pass: false, checks: [
      { name: 'chain', pass: true, skipped: false, details: { remainingDiff: 0, readErrors: [] } },
      { name: 'public', pass: false, skipped: false, error: privateDetail, details: { address } },
      { name: privateDetail, pass: true },
    ] },
  };
  writeSyncReport(summary, { GITHUB_RUN_ID: '12345' }, dir);
  const text = fs.readFileSync(path.join(dir, 'sync-12345.json'), 'utf8');
  const report = JSON.parse(text);
  assert.equal(report.dryRun, false);
  assert.equal(report.sourceHealth.scamSniffer, false);
  assert.equal(report.sources.openSanctions, 8);
  assert.equal(report.stats.unique, 14);
  assert.equal(report.provenance.ofac.input, 6);
  assert.equal(report.chainalysisCache.gap, true);
  assert.equal(report.chainalysisCache.status, 'invalid');
  assert.equal(report.chainalysisCache.screened, 14);
  assert.equal(report.chainalysisCache.positive, 3);
  assert.equal(report.chainalysisCache.matched, 0);
  assert.equal(report.delist.rateLimited, 1);
  assert.equal(report.delist.confirmed, 1);
  assert.deepEqual(report.backendDb.results, [{ upserted: 24, delisted: 1 }]);
  for (const [key, value] of Object.entries(summary.chainDiff)) {
    if (key !== 'details') assert.equal(report.chainDiff[key], value);
  }
  assert.equal(report.runtimeVerification.pass, false);
  assert.equal(report.runtimeVerification.checks[0].remainingDiff, 0);
  assert.equal(report.runtimeVerification.checks[0].readErrors, 0);
  assert.deepEqual(syncReport(report), report, 'a sealed summary must survive another phase without losing counts');
  assert.deepEqual(report.runtimeVerification.checks.map(c => [c.name, c.pass, c.skipped]),
    [['chain', true, false], ['public', false, false], ['local', null, true]]);
  assert.doesNotMatch(text, /0x[a-f0-9]{40}|sensitive|postgresql|rejectedSamples|addresses|secret/);
  assert.throws(() => writeSyncReport(summary, { GITHUB_RUN_ID: '../bad' }, dir), /run id/);
});

test('the public report does not infer complete screening from a positive or expose private commitments', () => {
  const cache = {
    status: 'ok', fetchedAt: '2026-12-17T07:00:00.000Z', digestVerified: true,
    screened: 2, positive: 1, matched: 1, eligible: 2, covered: 2, missing: 0, extra: 0,
    coverageComplete: true, gap: false, documentSha256: 'a'.repeat(64), scopeSha256: 'b'.repeat(64),
    matchedSha256: 'c'.repeat(64), addresses: ['0x' + 'd'.repeat(40)],
  };
  const input = {
    timestamp: '2026-12-17T07:17:00.000Z', stats: { merged: 2, chainalysis: 1 },
    chainalysisCache: cache, sourceHealth: { chainalysis: true },
  };
  const report = syncReport(input);
  assert.deepEqual(report.chainalysisCache, {
    status: 'ok', fetchedAt: cache.fetchedAt, digestVerified: true, screened: 2, positive: 1, matched: 1,
    eligible: 2, covered: 2, missing: 0, extra: 0, coverageComplete: true, gap: false,
  });
  assert.equal(report.sourceHealth.chainalysis, true);
  assert.deepEqual(syncReport(report), report);
  assert.doesNotMatch(JSON.stringify(report), /Sha256|[a-f0-9]{64}|0x[a-f0-9]{40}/);
  for (const changed of [
    { coverageComplete: undefined }, { digestVerified: false }, { gap: true }, { gap: 'false' },
    { missing: 1 }, { covered: 1 },
    { eligible: 0 }, { extra: 1 }, { screened: 1 }, { positive: 2 }, { positive: -1 }, { matched: 2 },
    { fetchedAt: null }, { fetchedAt: '2026-12-18T07:00:00.000Z' }, { fetchedAt: '2026-12-15T07:00:00.000Z' },
  ]) {
    const rejected = syncReport({ ...input, chainalysisCache: { ...cache, ...changed } });
    assert.equal(rejected.chainalysisCache.gap, true);
    assert.equal(rejected.sourceHealth.chainalysis, false);
    assert.deepEqual(syncReport(rejected), rejected);
  }
  assert.equal(syncReport({ ...input, stats: { merged: 2, chainalysis: 0 } }).chainalysisCache.gap, true);
  for (const [update, status] of [
    [{ stats: { merged: 3, chainalysis: 1 } }, 'scope-mismatch'],
    [{ timestamp: '2026-12-19T07:00:00.001Z' }, 'stale'],
    [{ timestamp: '2026-12-17T06:59:59.999Z' }, 'future'],
  ]) {
    const invalid = syncReport({ ...input, ...update });
    assert.equal(invalid.chainalysisCache.status, status);
    assert.equal(invalid.chainalysisCache.coverageComplete, false);
    assert.equal(invalid.chainalysisCache.matched, 0);
    assert.equal(invalid.stats.chainalysis, 0);
    assert.equal(invalid.sourceHealth.chainalysis, false);
    assert.deepEqual(syncReport(invalid), invalid);
  }
  for (const status of ['no-eligible', 'scope-mismatch', 'partial-coverage', 'no-match']) {
    const result = syncReport({ ...input, sourceHealth: { chainalysis: false }, stats: { merged: 2, chainalysis: 0 },
      chainalysisCache: { ...cache, status, matched: 0, positive: 0, gap: true } });
    assert.equal(result.chainalysisCache.status, status);
    assert.equal(result.chainalysisCache.gap, true);
    assert.equal(result.chainalysisCache.coverageComplete, status === 'no-match');
  }
});

test('a preview, missing cache and absent checks are explicitly unverified', () => {
  const report = syncReport({
    dryRun: true, chainalysisCache: { status: 'missing' }, backendDb: { status: 'not_run' },
    delist: { delisted: 1, addresses: ['candidate'] },
  });
  assert.equal(report.chainalysisCache.gap, true);
  assert.equal(report.chainalysisCache.screened, null);
  assert.equal(report.runtimeVerification.pass, null);
  assert.equal(report.runtimeVerification.checks.every(c => c.skipped && c.pass === null), true);
  assert.equal(report.delist.confirmed, null);
  assert.equal(report.backendDb.status, 'not_run');
  assert.equal(report.chainDiff.finalStateReadErrors, null);
  assert.equal(syncReport({ chainalysisCache: { status: 'database password' } }).chainalysisCache.status, 'unknown');
});

test('previews distinguish the file revision from the check time and export no addresses', () => {
  const { pinned } = require('../src/adapters/scamSniffer');
  const checked_at = '2026-12-17T14:24:30.648Z';
  const summary = {
    timestamp: checked_at, dryRun: true, sourceHealth: { scamSniffer: true },
    sources: { scamSniffer: pinned.address_count },
    archive: { ...pinned, checked_at, private: 'omit' },
  };
  const report = syncReport(summary);
  assert.equal(report.archive.scope, 'historical_only');
  assert.equal(report.archive.checked_at, checked_at);
  assert.equal(report.archive.updated_at, '2024-02-28T16:32:49.000Z');
  assert.equal(report.archive.sha256, pinned.sha256);
  assert.equal(report.archive.private, undefined);
  assert.deepEqual(syncReport(report).archive, report.archive);
  for (const bad of [{ document_sha256: 'redacted' }, { checked_at: '2027-01-01T00:00:00.000Z' },
    { updated_at: 'later' }, { address_count: 5 }, { commit: 'malformed' }]) {
    assert.equal(syncReport({ ...summary, archive: { ...summary.archive, ...bad } }).archive, null);
  }
  assert.equal(syncReport({ ...summary, sourceHealth: { scamSniffer: false } }).archive, null);
});
