'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { buildMerkleTree } = require('../src/merkleBuilder');
const { planDailyRelease, partitionListings, digest, publicEvidence } = require('../src/dailyRelease');

const address = n => '0x' + String(n).repeat(40);
const [a, b, c, d, e] = [1, 2, 3, 4, 5].map(address);
const ofac = 'OFAC_SDN_ADVANCED';
const hmt = 'HMT_OFSI';
const open = 'OPEN_SANCTIONS';
const row = (address, ...sources) => ({
  address, riskScore: 100, tier: 4, sources, tags: [...sources, 'sanctioned'].sort(),
});

test('aggregate-only discoveries await review without clearing historical restrictions', () => {
  const entries = [row(a, ofac, open), row(b, hmt), row(c, open), row(d, open)];
  const { listings, review } = partitionListings(entries, [d]);
  assert.deepEqual(listings.map(r => r.address), [a, b, d]);
  assert.deepEqual(review, [c]);
});

const observedAt = '2026-12-16T10:00:00.000Z';
const { membershipHash } = require('../src/adapters/scamSniffer');
function proof(list, date = 1) {
  return {
    address_count: list.length, sha256: membershipHash(list),
    commit: String(date).repeat(40), document_sha256: String(date).repeat(64),
    blob: String(date).repeat(40), updated_at: '2026-01-0' + date + 'T00:00:00Z',
  };
}
function plan(entries, options = {}) {
  return planDailyRelease({
    entries, root: buildMerkleTree(entries).root,
    evidenceAt: observedAt, runId: '1234', commit: 'a'.repeat(40),
    changed: [], initialProfiles: new Map(), review: [], removed: [], pending: [],
    riskOnly: [], communityObservedAt: observedAt, archive: proof(options.riskOnly ?? [], options.previous ? 2 : 1),
    online: { ofac: true, hmt: true, openSanctions: true, scamSniffer: true }, ...options,
  });
}

test('publisher evidence stays bound to the document, observation and last activated version', () => {
  const entries = [row(a, ofac), row(b, hmt, open)];
  const hash = 'f'.repeat(64);
  const base = {
    endpoint: 'publisher', document_sha256: hash, observed_at: observedAt, bytes: 1000, records: 5,
    private: 'do-not-print',
  };
  const sourceIntegrity = {
    ofac: { ...base, http_sha256_verified: true, issued_on: '2026-12-10', modified_at: '2026-12-10T01:00:00.000Z' },
    hmt: { ...base, length_checked: true, reported_on: '2026-12-15' },
    openSanctions: {
      ...base, version: '20261216090500-abc', published_at: '2026-12-16T09:05:00.000Z',
      upstream_checksum: 'e'.repeat(40), index_sha256: 'd'.repeat(64),
    },
  };
  const documents = { ofac: hash, hmt: hash, openSanctions: hash };
  const previous = plan(entries, { documents, sourceIntegrity });
  assert.equal(previous.manifest.sources.openSanctions.integrity.version, sourceIntegrity.openSanctions.version);
  assert.equal(previous.manifest.sources.ofac.integrity.issued_on, sourceIntegrity.ofac.issued_on);
  assert.equal(publicEvidence(previous).sources.hmt.integrity.upstream_checksum, null);
  assert.ok(!JSON.stringify(previous).includes('do-not-print'));
  plan(entries, { documents, sourceIntegrity, previous });
  assert.throws(() => plan(entries, { documents, previous }), /publication/);
  for (const [id, change] of [
    ['ofac', { http_sha256_verified: false }], ['ofac', { modified_at: '2026-12-09T00:00:00.000Z' }],
    ['ofac', { issued_on: '2026-12-09' }], ['ofac', { issued_on: '2026-12-17' }],
    ['hmt', { reported_on: '2026-12-12' }], ['hmt', { endpoint: 'mirror' }],
    ['hmt', { observed_at: '2026-12-16T09:10:00.000Z' }], ['hmt', { document_sha256: 'c'.repeat(64) }],
    ['openSanctions', { upstream_checksum: 'a'.repeat(40) }],
    ['openSanctions', { version: '20261215090500-xyz' }],
    ['openSanctions', { published_at: '2026-12-15T09:05:00.000Z' }],
  ]) {
    const input = { ...sourceIntegrity, [id]: { ...sourceIntegrity[id], ...change } };
    assert.throws(() => plan(entries, { documents, previous, sourceIntegrity: input }), /publication/, id);
  }
});

test('equal counts still reveal per-source withdrawals, introductions and relisting', () => {
  const yesterday = plan([row(a, ofac, hmt), row(b, ofac), row(c, hmt), row(d, open)]);
  const today = plan([row(a, hmt), row(b, ofac), row(c, hmt, ofac), row(d, open)], { previous: yesterday });
  const sameRoot = yesterday.manifest.root;
  assert.equal(today.manifest.root, sameRoot);
  assert.notEqual(today.version, yesterday.version);
  assert.equal(today.manifest.previous_version, yesterday.version);
  assert.deepEqual(today.manifest.sources.ofac.added, [c]);
  assert.deepEqual(today.manifest.sources.ofac.withdrawn, [a]);
  assert.deepEqual(today.manifest.members[a].sources, ['hmt']);
  assert.equal(today.manifest.members[d].review, true);
  assert.equal(today.manifest.members[b].review, false);
  assert.equal(today.manifest.complete, true);
  assert.deepEqual(today.manifest.removed, []);
  assert.equal(today.version, digest(today.manifest));
  assert.equal(digest({ z: [{ b: 2, a: 1 }] }), digest({ z: [{ a: 1, b: 2 }] }));
  const tomorrow = plan([row(a, ofac, hmt), row(b, ofac), row(c, hmt), row(d, open)], { previous: today });
  assert.deepEqual(tomorrow.manifest.sources.ofac.added, [a]);
});

const { planRemovals, databaseChanges, checkRelease } = require('../src/dailyRelease');

test('a verified on-chain removal missing in the database is repaired without another transaction', async () => {
  const now = Date.parse(observedAt) / 1000;
  const entries = [row(a, ofac), row(b, hmt, open)];
  const contract = { getRiskProfile: async address => address === d
    ? [100, 4, [], now - 60, true] : [0, 0, [], now - 7200, false] };
  const result = await planRemovals(contract, entries, [a, b, d], [c, d], now);
  assert.deepEqual(result, { removed: [c], pending: [d], repair: [c] });
  const release = plan(entries, { ...result, riskOnly: [d, e] });
  assert.equal(release.manifest.complete, false);
  assert.deepEqual(release.manifest.pending_removals, [d]);
  const db = databaseChanges(release.manifest);
  assert.deepEqual(db.removed, [c]);
  assert.deepEqual(db.entries.map(r => r.address), [a, b]);
  assert.deepEqual(release.manifest.community.excluded, [d]);
  const relisted = await planRemovals(contract, [...entries, row(c, ofac)], [a, b], [c], now);
  assert.deepEqual(relisted, { removed: [], pending: [], repair: [] });
});

test('a missing source, a stale release or a conflicting list cannot activate', () => {
  const entries = [row(a, ofac), row(b, hmt, open)];
  assert.throws(() => plan(entries, { online: { ofac: true, hmt: true } }), /missing live/);
  assert.throws(() => plan(entries, { pending: [a] }), /duplicate/);
  const release = plan(entries);
  checkRelease(release, Date.parse(observedAt));
  assert.throws(() => checkRelease(release, Date.parse(release.manifest.expires_at)), /expired/);
  const bad = structuredClone(release);
  bad.manifest.members[a].tags = [];
  assert.throws(() => checkRelease(bad, Date.parse(observedAt)), /digest/);
  const report = publicEvidence(release, 'prepared');
  assert.equal(report.version, release.version);
  assert.equal(report.status, 'prepared');
  assert.ok(!JSON.stringify(report).includes(a));
});

test('a finalized snapshot can activate only its original run, signed journal and complete membership', () => {
  const { validateFinality } = require('../src/dailyRelease');
  const release = plan([row(a, ofac), row(b, hmt, open)]);
  const proof = {
    version: release.version, chainId: 11155111, verified: [], journal_digest: digest([]),
    snapshot: { readers: ['one', 'two'], block_number: 123, block_hash: '0x' + 'a'.repeat(64),
      verified_profiles: 2, profile_digest: '1'.repeat(64) },
  };
  const at = Date.parse(observedAt);
  validateFinality(release, [], proof, at);
  const signed = [{ phase: 'signed', hash: '0x' + 'd'.repeat(64), kind: 'profiles' }];
  assert.throws(() => validateFinality(release, signed, {
    ...proof, journal_digest: digest(signed),
    verified: [{ ...signed[0], block: 122, finalized: true, skipped: 1, recovery_only: true }],
  }, at), /finality/);
  for (const change of [
    p => { p.version = 'f'.repeat(64); },
    p => { p.chainId = 1; },
    p => { p.snapshot.verified_profiles--; },
    p => { p.snapshot.readers = ['one', 'one']; },
    p => { p.snapshot.block_hash = null; },
    p => { p.journal_digest = 'a'.repeat(64); },
  ]) {
    const bad = structuredClone(proof);
    change(bad);
    assert.throws(() => validateFinality(release, [], bad, at), /finality/);
  }
});

test('a changed on-chain removal set stops before submitting an unplanned transaction', async () => {
  const { DailySyncService } = require('../scripts/daily-sync');
  const service = new DailySyncService();
  service.primarySourceOk = service.hmtSourceOk = service.openSanctionsOk = true;
  service.wallet = {};
  service.publication = { release: { manifest: { removed: [b], repair: [], pending_removals: [] } } };
  let sent = 0;
  service.contract = {
    getSanctionedAddresses: async () => [a, c],
    getRiskProfile: async () => [100, 4, [], 1, true],
    updateRiskProfile: async () => { sent++; throw Error('unexpected transaction'); },
  };
  await assert.rejects(service.syncDelisted([row(a, ofac)], false), /removal set/);
  assert.equal(sent, 0);
});

test('validated document hashes and observation times must cover each source membership', () => {
  const entries = [row(a, ofac, open), row(b, hmt)];
  const documents = { ofac: 'a'.repeat(64), hmt: 'b'.repeat(64), openSanctions: 'c'.repeat(64) };
  const facts = { ofac: { [a]: [{}] }, hmt: { [b]: [{}] }, openSanctions: { [a]: [{}] } };
  const observed = { ofac: '2026-12-16T09:57:00.000Z', hmt: observedAt, openSanctions: observedAt };
  const release = plan(entries, { documents, facts, observed });
  assert.equal(release.manifest.sources.ofac.observed_at, observed.ofac);
  assert.equal(release.manifest.expires_at, '2026-12-17T11:57:00.000Z');
  const changed = structuredClone(facts);
  changed.ofac = { [b]: [{}] };
  assert.throws(() => plan(entries, { documents, facts: changed, observed }), /evidence/);
  assert.throws(() => plan(entries, { documents: {}, facts, observed }), /evidence/);
  assert.throws(() => plan(entries, { documents, facts, observed: { ...observed, hmt: '2099-01-01' } }), /evidence/);
});

test('an active version still guards against source collapse without a runner cache', () => {
  const previous = plan([row(a, ofac), row(b, ofac), row(c, hmt, open)]);
  assert.throws(() => plan([row(a, ofac), row(c, hmt, open)], { previous }), /drop.*ofac/);
});

test('community failures, empty batches and sudden drops cannot erase or refresh prior risk evidence', () => {
  const entries = [row(a, ofac), row(b, hmt, open)];
  const previous = plan(entries, { riskOnly: [d, c] });
  assert.deepEqual(previous.manifest.community, {
    healthy: true, count: 2, digest: digest([c, d]), observed_at: observedAt,
    scope: 'historical_only', archive: proof([c, d]), excluded: [], added: null, withdrawn: null,
  });
  const next = '2026-12-17T10:00:00.000Z';
  for (const invalid of [
    { online: { ofac: true, hmt: true, openSanctions: true, scamSniffer: false } },
    { riskOnly: [] }, { riskOnly: [e] }, { communityObservedAt: null },
    { communityObservedAt: '2026-12-18T10:00:00Z' }, { communityObservedAt: '2026-12-12T10:00:00Z' },
  ]) {
    const release = plan(entries, {
      previous, evidenceAt: next, communityObservedAt: next, riskOnly: [c, e], ...invalid,
    });
    assert.equal(release.manifest.complete, true, 'official coverage remains independent');
    assert.deepEqual(release.manifest.risk_only, [c, d]);
    assert.deepEqual(release.manifest.community, { ...previous.manifest.community, healthy: false });
    assert.deepEqual(databaseChanges(release.manifest).entries.map(r => r.address), [a, b]);
    assert.equal(publicEvidence(release, 'active').community.healthy, false);
  }
  const outage = plan(entries, { riskOnly: [] });
  assert.equal(outage.manifest.community.healthy, false);
  assert.equal(outage.manifest.community.count, 0);
  const recovered = plan(entries, {
    previous, evidenceAt: next, communityObservedAt: '2026-12-17T09:55:00.000Z', riskOnly: [e, d],
  });
  assert.equal(recovered.manifest.community.healthy, true);
  assert.equal(recovered.manifest.expires_at, '2026-12-18T11:55:00.000Z');
  assert.deepEqual(recovered.manifest.risk_only, [d, e]);
});

test('a community outage cannot supersede sanctions or pending removals', () => {
  const entries = [row(a, ofac), row(b, hmt, open)];
  const previous = plan(entries, { riskOnly: [c, d, e] });
  const release = plan([...entries, row(c, ofac)], { previous, pending: [d], riskOnly: [] });
  assert.deepEqual(release.manifest.risk_only, [e]);
  assert.equal(release.manifest.community.healthy, false);
  assert.equal(release.manifest.complete, false);
  const bad = structuredClone(release);
  bad.manifest.community.digest = digest([]);
  bad.version = digest(bad.manifest);
  assert.throws(() => checkRelease(bad, Date.parse(observedAt)), /community/);
});

test('full archive deltas are independent from registry overlap, reviews and overall size', () => {
  const entries = [row(a, ofac), row(b, hmt, open)];
  const list = [a, c, d, ...Array.from({ length: 2527 }, (_, i) => '0x' + (i + 1).toString(16).padStart(40, '0'))];
  const previous = plan(entries, { riskOnly: list, review: [c] });
  assert.ok(previous.manifest.risk_only.includes(c));
  assert.ok(!previous.manifest.risk_only.includes(a));
  const changed = list.map(x => x === d ? e : x);
  for (const [riskOnly, added, withdrawn] of [
    [list, [], []], [changed, [e], [d]], [list.concat(e), [e], []], [list.slice(1), [], [a]],
  ]) {
    const next = plan(entries, { previous, review: [c], riskOnly });
    const { community } = next.manifest;
    assert.equal(community.healthy, true);
    assert.deepEqual(community.added, added);
    assert.deepEqual(community.withdrawn, withdrawn);
    assert.deepEqual(databaseChanges(next.manifest).entries.map(r => r.address), [a, b]);
    const report = publicEvidence(next, 'active').community;
    assert.equal(report.scope, 'historical_only');
    assert.equal(report.archive.sha256, membershipHash(riskOnly));
    assert.equal(report.added, added.length);
    assert.equal(report.withdrawn, withdrawn.length);
    assert.equal(JSON.stringify(report).includes(e), false);
    checkRelease(next, Date.parse(observedAt));
  }
  for (const opts of [
    {riskOnly: list.slice(1239)},
    {riskOnly: list.map(x => '0xff' + x.slice(4))},
    {riskOnly: changed, archive: proof(list, 2)},
    {riskOnly: changed, archive: proof(changed, 1)},
    {riskOnly: changed, archive: undefined},
    {riskOnly: changed, archive: {...proof(changed, 2), updated_at: '2027-01-01T00:00:00Z'}},
  ]) {
    const next = plan(entries, { previous, review: [c], ...opts });
    assert.equal(next.manifest.community.healthy, false);
    assert.deepEqual(next.manifest.risk_only, previous.manifest.risk_only);
    assert.deepEqual(next.manifest.community.archive, previous.manifest.community.archive);
    assert.equal(next.manifest.community.added, null);
    assert.equal(next.manifest.community.withdrawn, null);
  }
});
