'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { DailySyncService } = require('../scripts/daily-sync');
const { SOURCE_REGISTRY } = require('../src/provenance');
const { buildMerkleTree } = require('../src/merkleBuilder');
const { digest, planDailyRelease, checkRelease, publicEvidence } = require('../src/dailyRelease');
const { syncReport } = require('../src/dailyEvidence');

const [a, b, c] = ['1','2','3'].map(n => '0x' + n.repeat(40));
const ofac = 'OFAC_SDN_ADVANCED', uk = 'HMT_OFSI', open = 'OPEN_SANCTIONS';
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fo-aux-'));
  const file = path.join(dir, 'fidesorigin-chainalysis', 'chainalysis-sanctions.json');
  fs.mkdirSync(path.dirname(file));
  const original = process.env;
  process.env = { ...original, GITHUB_ACTIONS: 'false', RUNNER_TEMP: dir, CHAINALYSIS_BATCH_FILE: file };
  t.after(() => { process.env = original; fs.rmSync(dir, { recursive:true, force:true }); });
  const service = new DailySyncService();
  const fetchedAt = new Date(Date.now() - 10000).toISOString();
  function write(addresses, positive) {
    const results = addresses.map(address => ({ address, isSanctioned: positive.includes(address) }));
    const bytes = JSON.stringify({ source: 'Chainalysis', fetchedAt, results, complete: true });
    fs.writeFileSync(file, bytes);
    process.env.CHAINALYSIS_CACHE_SHA256 = createHash('sha256').update(bytes).digest('hex');
  }
  const alerts = t.mock.method(require('../src/alertManager'), 'sendAlert', async () => {});
  t.after(() => assert.equal(alerts.mock.callCount(), 0, 'preview must not send alerts'));
  const inputs = { ofac: [[a, ofac]], hmt: [[b, uk]], openSanctions: [[a, open], [c, open]] };
  for (const source of SOURCE_REGISTRY) {
    service[source.method] = async () => (inputs[source.id] || []).map(([address, name]) => ({
      address, sources: [name], riskScore: 100,
      provenance: { category:'sanction', authority:source.authority, degraded:false, fetchedAt },
    }));
  }
  Object.assign(service, {
    init: async () => {}, primarySourceOk:true, hmtSourceOk:true, openSanctionsOk:true, scamSnifferOk:true,
    contract: { getSanctionedAddresses: async () => [], getRiskProfile: async () => [0n,0n,[],0n,false] },
    validateSource: (_, rows) => rows, saveDatabase() {}, writeLog() {},
    buildMerkleTree(rows) { this.list = rows; return buildMerkleTree(rows); },
  });
  return { service, write, fetchedAt };
}

test('auxiliary screening runs on the post-review scope and cannot add a tag, score, or leaf', async t => {
  const { service, write } = fixture(t);
  write([a, b], [a]);
  const result = await service.run(true);
  assert.equal(result.reviewCandidates, 1);
  assert.equal(result.sourceHealth.chainalysis, true);
  assert.equal(result.chainalysisCache.eligible, 2);
  assert.equal(result.chainalysisCache.covered, 2);
  assert.equal(result.chainalysisCache.gap, false);
  assert.equal(result.stats.chainalysis, 1);
  assert.equal(JSON.stringify(result).includes(process.env.CHAINALYSIS_CACHE_SHA256), false);
  assert.equal(JSON.stringify(service.list).includes('Chainalysis'), false);
  const confirmed = service.list;
  write([a, b, c], [c]);
  const wrongScope = await service.run(true);
  assert.equal(wrongScope.sourceHealth.chainalysis, false);
  assert.equal(wrongScope.chainalysisCache.status, 'scope-mismatch');
  assert.deepEqual(service.list, confirmed);
  assert.equal(wrongScope.merkle.root, result.merkle.root);
  write([a], [a]);
  assert.equal((await service.run(true)).chainalysisCache.status, 'partial-coverage');
  write([a,b], []);
  const negative = await service.run(true);
  assert.equal(negative.chainalysisCache.status,'no-match');
  assert.equal(negative.chainalysisCache.coverageComplete,true);
  assert.equal(negative.chainalysisCache.gap,true);
  assert.equal(negative.sourceHealth.chainalysis,false);
  assert.deepEqual(service.list, confirmed);
});

test('a degraded preview or missing handoff cannot borrow a staged file or a prior healthy result', async t => {
  const { service, write } = fixture(t);
  write([a, b], [a]);
  process.env.GITHUB_ACTIONS = 'true';
  process.env.CHAINALYSIS_BATCH_STATUS = 'staged';
  const preview = await service.run(true);
  assert.equal(preview.sourceHealth.chainalysis, false);
  assert.equal(preview.chainalysisCache.gap, true);
  process.env.GITHUB_ACTIONS = 'false';
  service.contract.getSanctionedAddresses = async () => { throw Error('offline'); };
  write([a,b,c], [a]);
  const offline = await service.run(true);
  assert.equal(offline.sourceHealth.chainalysis,false);
  assert.equal(offline.chainalysisCache.gap,true);
  assert.equal(offline.reviewCandidates,null);
});

test('an admitted handoff survives exact-byte revalidation only in its own scheduled run', t => {
  const { stageBatch } = require('../scripts/stage-chainalysis-batch');
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'fo-stage-scope-'));
  const prev = process.env;
  t.after(() => { process.env = prev; fs.rmSync(dir, { recursive: true, force: true }); });
  const raw = JSON.stringify({
    source: 'Chainalysis', fetchedAt: new Date().toISOString(), complete: true,
    results: [{ address: a, isSanctioned: true }, { address: b, isSanctioned: false }],
  });
  const file = path.join(dir, 'fidesorigin-chainalysis', 'chainalysis-sanctions.json');
  const env = {
    GITHUB_ACTIONS: 'true', GITHUB_EVENT_NAME: 'schedule', GITHUB_RUN_ATTEMPT: '1',
    GITHUB_REPOSITORY: 'FintechGuy71/FidesOrigin', GITHUB_REF: 'refs/heads/main',
    GITHUB_WORKFLOW_REF: 'FintechGuy71/FidesOrigin/.github/workflows/daily-sanctions-sync.yml@refs/heads/main',
    GITHUB_SHA: 'b'.repeat(40), GITHUB_RUN_ID: '123456', DAILY_CRON: '17 8 * * *',
    RUNNER_TEMP: dir, DRY_RUN: 'false', CHAINALYSIS_CACHE_SHA256: createHash('sha256').update(raw).digest('hex'),
  };
  const status = stageBatch({ ...env, BATCH_ADMITTED: 'true', CHAINALYSIS_BATCH_BASE64: Buffer.from(raw).toString('base64') });
  assert.equal(status, 'staged');
  const staged = { ...env, CHAINALYSIS_BATCH_FILE: file, CHAINALYSIS_BATCH_STATUS: status };
  const service = new DailySyncService();
  service.permissions = {};
  const rows = [a,b].map(address => ({ address, source: ofac, riskScore: 100,
    provenance: { authority: 'official', category: 'sanction', degraded: false } }));
  const read = (extra = {}) => {
    process.env = { ...prev, ...staged, ...extra };
    return service.corroborateListings([rows], rows, false).length;
  };
  assert.equal(read(), 1);
  assert.equal(read({ GITHUB_RUN_ATTEMPT: '2' }), 0);
  assert.equal(read({ GITHUB_EVENT_NAME: 'workflow_dispatch' }), 0);
  assert.equal(read({ CHAINALYSIS_BATCH_STATUS: 'digest-mismatch' }), 0);
  assert.equal(service.chainalysisCache.status, 'digest-mismatch');
  assert.equal(read({ CHAINALYSIS_BATCH_FILE: file + '.other' }), 0);
  fs.appendFileSync(file, '\n');
  assert.equal(read(), 0);
  assert.equal(service.chainalysisCache.status, 'digest-mismatch');
});

test('the private receipt binds the exact admitted addresses without changing authoritative sources', async t => {
  const { service, write } = fixture(t);
  write([a,b], [b]);
  await service.run(true);
  const make = (receipt, entries = service.list, matches = [b]) => planDailyRelease({
    entries, root: buildMerkleTree(entries).root, evidenceAt: new Date().toISOString(),
    runId: '1', commit: 'a'.repeat(40), initialProfiles: new Map(), review:[c],
    removed:[], pending:[], riskOnly:[], online:{ ofac:true, hmt:true, openSanctions:true },
    corroboration: receipt, corroborationMatches: matches,
  });
  const receipt = service.chainalysisCache;
  const release = make(receipt);
  checkRelease(release);
  assert.equal(release.manifest.corroboration.scopeSha256, digest([a,b]));
  assert.equal(release.manifest.corroboration.matchedSha256, digest([b]));
  assert.equal(release.manifest.corroboration.documentSha256,process.env.CHAINALYSIS_CACHE_SHA256);
  assert.deepEqual(Object.keys(release.manifest.sources),['ofac','hmt','openSanctions']);
  // The UK source digest independently covers [b] too. Compare the entire
  // public release with the same evidence without auxiliary screening.
  const without = structuredClone(release);
  delete without.manifest.corroboration;
  assert.deepEqual(publicEvidence(release), publicEvidence(without));
  const visible = JSON.stringify(syncReport({ chainalysisCache: receipt }));
  for (const key of ['documentSha256', 'scopeSha256', 'matchedSha256']) {
    assert.ok(!visible.includes(receipt[key]));
  }
  assert.throws(() => make({ ...receipt, scopeSha256:digest([a,c]) }), /corroboration/);
  for (const matches of [[], [c], [a], [b,b]]) {
    assert.throws(() => make(receipt, service.list, matches), /corroboration|duplicate/);
  }
  assert.throws(() => make({ ...receipt, matchedSha256: digest([c]) }, service.list, [c]), /corroboration/);
  for (const impossible of [digest([]), digest([a,b])]) {
    const invalid = structuredClone(release);
    invalid.manifest.corroboration.matchedSha256 = impossible;
    invalid.version = digest(invalid.manifest);
    assert.throws(() => checkRelease(invalid), /corroboration/);
  }
  const tampered = structuredClone(release);
  tampered.manifest.corroboration.covered = 1;
  tampered.version = digest(tampered.manifest);
  assert.throws(() => checkRelease(tampered),/corroboration/);
  const altered = structuredClone(service.list);
  altered[0].sources.push('Chainalysis');
  assert.throws(() => make(receipt,altered),/source/);
  altered[0].sources.pop();
  altered[0].tags.push('Chainalysis');
  assert.throws(() => make(receipt,altered),/source/);
});
