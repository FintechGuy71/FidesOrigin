'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { stageBatch } = require('../scripts/stage-chainalysis-batch');
const { corroborate } = require('../src/chainalysisCache');
const { planDailyRelease, checkRelease, digest, publicEvidence } = require('../src/dailyRelease');
const { syncReport } = require('../src/dailyEvidence');
const { buildMerkleTree } = require('../src/merkleBuilder');

// Only synthetic rows, in an isolated per-test directory. Neither delivery
// nor screening consults the real process environment or the default cache.
function fixture(t, size, isPositive) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'fo-capacity-'));
  const directory = path.join(root, 'fidesorigin-chainalysis');
  const file = path.join(directory, 'chainalysis-sanctions.json');
  t.after(() => {
    if (fs.existsSync(file)) fs.unlinkSync(file);
    if (fs.existsSync(directory)) fs.rmdirSync(directory);
    fs.rmdirSync(root);
  });
  const addresses = Array.from({ length: size }, (_, i) => '0x' + (i + 1).toString(16).padStart(40, '0'));
  const fetchedAt = new Date(Date.now() - 1000).toISOString();
  const results = addresses.map((address, i) => ({ address, isSanctioned: isPositive(i) }));
  const raw = Buffer.from(JSON.stringify({ source: 'Chainalysis', complete: true, fetchedAt, results }));
  const expectedSha256 = createHash('sha256').update(raw).digest('hex');
  const env = {
    GITHUB_ACTIONS: 'true', GITHUB_EVENT_NAME: 'schedule', GITHUB_RUN_ATTEMPT: '1',
    GITHUB_REPOSITORY: 'FintechGuy71/FidesOrigin', GITHUB_REF: 'refs/heads/main',
    GITHUB_WORKFLOW_REF: 'FintechGuy71/FidesOrigin/.github/workflows/daily-sanctions-sync.yml@refs/heads/main',
    GITHUB_SHA: 'a'.repeat(40), GITHUB_RUN_ID: '123456', DAILY_CRON: '17 7 * * *',
    RUNNER_TEMP: root, DRY_RUN: 'false', BATCH_ADMITTED: 'true',
    CHAINALYSIS_CACHE_SHA256: expectedSha256, CHAINALYSIS_BATCH_BASE64: raw.toString('base64'),
  };
  const entries = addresses.map((address, i) => {
    const source = i % 2 ? 'HMT_OFSI' : 'OFAC_SDN_ADVANCED';
    return {
      address, sources: [source], tags: [source, 'sanctioned'], riskScore: 100, tier: 4,
      provenance: { authority: 'official', category: 'sanction', degraded: false, fetchedAt },
    };
  });
  return { env, entries, addresses, file, raw };
}

function releaseInput(env, entries) {
  return {
    entries, root: buildMerkleTree(entries).root, evidenceAt: new Date().toISOString(),
    runId: env.GITHUB_RUN_ID, commit: env.GITHUB_SHA, initialProfiles: new Map(),
    review: ['0x' + 'f'.repeat(40)], removed: [], pending: [], riskOnly: [],
    online: { ofac: true, hmt: true, openSanctions: true },
  };
}

test('144 synthetic results survive delivery, coverage, private evidence and redacted reporting', t => {
  const { env, entries, addresses, file } = fixture(t, 144, i => i % 3 === 0);
  const baseline = releaseInput(env, entries);
  const original = planDailyRelease(baseline);
  assert.equal(stageBatch(env), 'staged');
  const { matches, summary } = corroborate([entries], file, { expectedSha256: env.CHAINALYSIS_CACHE_SHA256 });
  const hits = matches.map(row => row.address);
  assert.deepEqual(hits, addresses.filter((_, i) => i % 3 === 0));
  const release = planDailyRelease({ ...baseline, corroboration: summary, corroborationMatches: hits });
  checkRelease(release);
  const receipt = release.manifest.corroboration;
  assert.equal(receipt.eligible, 144);
  assert.equal(receipt.coverageComplete, true);
  assert.equal(receipt.documentSha256, env.CHAINALYSIS_CACHE_SHA256);
  assert.equal(receipt.scopeSha256, digest(addresses));
  assert.equal(receipt.matchedSha256, digest(hits));
  assert.deepEqual(release.manifest.members, original.manifest.members);
  assert.equal(release.manifest.root, original.manifest.root);
  const report = syncReport({
    timestamp: baseline.evidenceAt, stats: { merged: 144, chainalysis: hits.length },
    sourceHealth: { chainalysis: true }, chainalysisCache: summary,
  });
  assert.equal(report.chainalysisCache.gap, false);
  assert.equal(report.stats.chainalysis, 48);
  const published = JSON.stringify([publicEvidence(release), report]);
  for (const privateValue of [receipt.documentSha256, receipt.scopeSha256, receipt.matchedSha256,
    env.CHAINALYSIS_BATCH_BASE64, ...addresses]) {
    assert.ok(!published.includes(privateValue), 'private batch material in the public report');
  }
});

test('460 explicit negatives fit the handoff but cannot become a positive verification', t => {
  const { env, entries, file, raw } = fixture(t, 460, () => false);
  assert.equal(raw.length, 35971);
  assert.equal(env.CHAINALYSIS_BATCH_BASE64.length, 47964);
  assert.equal(stageBatch(env), 'staged');
  assert.ok(fs.readFileSync(file).equals(raw));
  const { matches, summary } = corroborate([entries], file, { expectedSha256: env.CHAINALYSIS_CACHE_SHA256 });
  assert.deepEqual(matches, []);
  assert.equal(summary.coverageComplete, true);
  assert.equal(summary.covered, 460);
  assert.equal(summary.status, 'no-match');
  assert.equal(summary.gap, true);
  const release = planDailyRelease({
    ...releaseInput(env, entries), corroboration: summary, corroborationMatches: [],
  });
  checkRelease(release);
  assert.equal(release.manifest.corroboration.status, 'no-match');
  assert.equal(release.manifest.corroboration.matchedSha256, digest([]));
  const report = syncReport({
    timestamp: new Date().toISOString(), stats: { merged: 460, chainalysis: 0 },
    sourceHealth: { chainalysis: true }, chainalysisCache: summary,
  });
  assert.equal(report.sourceHealth.chainalysis, false);
  assert.equal(report.chainalysisCache.coverageComplete, true);
  assert.equal(report.chainalysisCache.matched, 0);
  // A delivered batch can never stand in for a larger scope.
  const extra = { ...entries[0], address: '0x' + 'e'.repeat(40) };
  const partial = corroborate([[...entries, extra]], file, { expectedSha256: env.CHAINALYSIS_CACHE_SHA256 });
  assert.equal(partial.summary.status, 'partial-coverage');
  assert.equal(partial.summary.missing, 1);
  assert.equal(partial.summary.coverageComplete, false);
});

test('466 compact positives fit because each boolean is one byte shorter', t => {
  const { env, entries, addresses, file, raw } = fixture(t, 466, () => true);
  assert.equal(raw.length, 35973);
  assert.equal(stageBatch(env), 'staged');
  const { summary, matches } = corroborate([entries], file, { expectedSha256: env.CHAINALYSIS_CACHE_SHA256 });
  assert.equal(summary.coverageComplete, true);
  assert.equal(summary.gap, false);
  assert.equal(summary.matchedSha256, digest(addresses));
  assert.deepEqual(matches.map(row => row.address), addresses);
});

test('oversized compact batches are rejected in full without a truncated file', t => {
  for (const [size, positive] of [[461, false], [467, true]]) {
    const { env, file, raw } = fixture(t, size, () => positive);
    assert.ok(raw.length > 36000 && env.CHAINALYSIS_BATCH_BASE64.length > 48000);
    assert.equal(stageBatch(env), 'invalid');
    assert.equal(fs.existsSync(path.dirname(file)), false);
  }
});

test('an in-range batch cannot bypass the scheduled claim or the separate trusted digest', t => {
  const { env, entries, file } = fixture(t, 144, () => true);
  for (const [change, expected] of [
    [{ BATCH_ADMITTED: 'false' }, 'invalid'],
    [{ GITHUB_EVENT_NAME: 'workflow_dispatch' }, 'invalid'],
    [{ DRY_RUN: 'true' }, 'invalid'],
    [{ CHAINALYSIS_BATCH_BASE64: undefined }, 'missing'],
    [{ CHAINALYSIS_CACHE_SHA256: undefined }, 'unverified'],
    [{ CHAINALYSIS_CACHE_SHA256: 'f'.repeat(64) }, 'digest-mismatch'],
  ]) {
    assert.equal(stageBatch({ ...env, ...change }), expected);
    assert.equal(fs.existsSync(path.dirname(file)), false);
  }
  assert.equal(stageBatch(env), 'staged');
  for (const [input, sha256, status] of [
    [null, env.CHAINALYSIS_CACHE_SHA256, 'missing'],
    [file, undefined, 'unverified'],
    [file, 'f'.repeat(64), 'digest-mismatch'],
  ]) {
    const { summary, matches } = corroborate([entries], input, { expectedSha256: sha256 });
    assert.equal(summary.status, status);
    assert.equal(summary.digestVerified, false);
    assert.equal(summary.coverageComplete, false);
    assert.equal(summary.gap, true);
    assert.deepEqual(matches, []);
  }
});
