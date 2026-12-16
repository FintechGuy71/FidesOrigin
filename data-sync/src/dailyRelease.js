'use strict';

const { createHash } = require('node:crypto');
const { ZeroAddress } = require('ethers');
const { normalizeTarget, tagToBytes32, fingerprint } = require('./chainProfileSync');
const { TAG_BY_STRING } = require('./riskGrading');
const { buildMerkleTree } = require('./merkleBuilder');

const sources = {
  ofac: { tag: 'OFAC_SDN_ADVANCED', authority: 'official' },
  hmt: { tag: 'HMT_OFSI', authority: 'official' },
  openSanctions: { tag: 'OPEN_SANCTIONS', authority: 'aggregator' },
};

// Manifest keys are ASCII. Values are strings, booleans, safe integers and null.
// Sorting recursively makes this independent of JSONB's object key order.
function digest(value) {
  const json = JSON.stringify(value, (_, item) => {
    if (typeof item === 'number' && !Number.isSafeInteger(item)) throw Error('Invalid manifest number');
    return item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item;
  });
  return createHash('sha256').update(json, 'utf8').digest('hex');
}

function insist(ok, message) {
  if (!ok) throw Error('Daily release refused: ' + message);
}

function addresses(values) {
  const result = values.map(address => address.toLowerCase()).sort();
  insist(result.every(a => /^0x[0-9a-f]{40}$/.test(a) && a !== ZeroAddress)
    && new Set(result).size === result.length, 'invalid or duplicate address');
  return result;
}

function sourceIds(row) {
  return Object.keys(sources).filter(id => row.sources.includes(sources[id].tag));
}

function needsReview(row) {
  return row.tags.includes('low_confidence') ||
    !sourceIds(row).some(id => sources[id].authority === 'official');
}

// A new aggregation-only discovery is not authority to sign. Keep previously
// active restrictions until review so a lagging aggregate cannot clear them.
function partitionListings(entries, sanctioned) {
  const current = new Set(addresses(sanctioned));
  const listings = [], review = [];
  for (const row of entries) {
    if (needsReview(row) && !current.has(row.address)) review.push(row.address);
    else listings.push(row);
  }
  return { listings, review: addresses(review) };
}

// Reconcile both directions. If a previous transaction already cleared an
// account, verify the tombstone now and again at finality. Never sign it twice.
async function planRemovals(contract, entries, sanctioned, prior, now) {
  const current = new Set(entries.map(row => row.address));
  const live = new Set(addresses(sanctioned));
  const removed = [], pending = [], repair = [];
  for (const address of [...new Set([...live, ...prior])].sort()) {
    if (current.has(address)) continue;
    const [score, tier, tags, updated, listed] = await contract.getRiskProfile(address);
    insist(listed === live.has(address) && Number(updated) > 0, 'removal state changed');
    if (!listed) {
      insist(Number(score) === 0 && Number(tier) === 0 && tags.length === 0, 'unclear removal');
      repair.push(address);
    } else if (now - Number(updated) < 3600) {
      pending.push(address);
      continue;
    }
    removed.push(address);
  }
  return { removed, pending, repair };
}

function planDailyRelease(input) {
  const {
    entries, root, evidenceAt, runId, commit, initialProfiles, review,
    removed, pending, repair = [], riskOnly, online, previous, documents = {}, facts = {},
  } = input;
  if (previous) insist(previous.version === digest(previous.manifest), 'previous version changed');
  insist(entries.length && buildMerkleTree(entries).root === root, 'root does not match members');
  const members = {};
  const changed = [];
  addresses([...entries.map(row => row.address), ...removed, ...pending, ...review]);
  for (const row of entries) {
    const target = normalizeTarget(row, { initialProfiles });
    const current = initialProfiles.get(row.address.toLowerCase());
    if (!current || fingerprint(current) !== fingerprint(target)) changed.push(row.address);
    const ids = sourceIds(row);
    insist(ids.length && target.sanctioned && row.sources.every(s =>
      s === 'Chainalysis' || ids.some(id => sources[id].tag === s)), 'unverified source');
    members[row.address.toLowerCase()] = {
      sources: ids, score: target.riskScore, tier: target.tier,
      tags: target.tags.filter(tag => !tag.startsWith('entity:')),
      tag_digest: digest(target.tags.map(tagToBytes32).sort()),
      review: needsReview(row),
    };
  }
  const sourceEvidence = {};
  let oldest = Date.parse(evidenceAt);
  for (const [id, source] of Object.entries(sources)) {
    const current = Object.keys(members).filter(a => members[a].sources.includes(id));
    if (id === 'openSanctions') current.push(...review);
    current.sort();
    insist(online[id] === true && current.length > 0, 'missing live ' + id);
    const observed = input.observed?.[id] ?? evidenceAt;
    if (input.observed) {
      insist(/^[a-f0-9]{64}$/.test(documents[id]) && input.observed[id] &&
        Date.parse(observed) <= Date.parse(evidenceAt) &&
        digest(Object.keys(facts[id] ?? {}).sort()) === digest(current) &&
        current.every(a => facts[id][a].length > 0), 'missing or inconsistent source evidence');
      oldest = Math.min(oldest, Date.parse(observed));
    }
    const prior = previous?.manifest;
    const last = prior ? Object.keys(prior.members).filter(a => prior.members[a].sources.includes(id)) : [];
    if (prior && id === 'openSanctions') last.push(...prior.review_candidates);
    // Runner caches are best-effort. A cold or lost cache cannot erase the
    // last activated source baseline when the database has one.
    insist(current.length * 2 > last.length, 'source count dropped by at least 50%: ' + id);
    const before = new Set(last), after = new Set(current);
    sourceEvidence[id] = {
      authority: source.authority, count: current.length, digest: digest(current), healthy: true,
      document_sha256: documents[id] ?? null, observed_at: observed,
      added: current.filter(a => !before.has(a)), withdrawn: last.filter(a => !after.has(a)).sort(),
    };
  }
  const manifest = {
    schema: 'fidesorigin.daily.v1', chain: 'sepolia', chain_id: 11155111,
    storage: input.storage ?? 'postgres',
    run_id: runId, commit, previous_version: previous?.version ?? null,
    evidence_at: evidenceAt, expires_at: new Date(oldest + 26 * 3600000).toISOString(),
    root, sources: sourceEvidence, members, facts, review_candidates: addresses(review),
    changed: addresses(changed), removed: addresses(removed),
    pending_removals: addresses(pending), complete: pending.length === 0,
    repair: addresses(repair), recovered: input.recovered ?? [],
    risk_only: addresses(riskOnly.filter(a => !members[a] && !pending.includes(a))),
  };
  return { manifest, version: digest(manifest), storage: manifest.storage };
}

function checkRelease(release, now = Date.now()) {
  const { version, manifest: m } = release;
  insist(m.schema === 'fidesorigin.daily.v1' && m.chain === 'sepolia' && m.chain_id === 11155111 &&
    ['postgres', 'compatibility'].includes(release.storage) && release.storage === m.storage &&
    version === digest(m), 'invalid manifest digest or scope');
  insist(Date.parse(m.evidence_at) <= now && now < Date.parse(m.expires_at), 'future or expired release');
  insist(m.repair.every(a => m.removed.includes(a)), 'unexpected removal repair');
  addresses([...Object.keys(m.members), ...m.removed, ...m.pending_removals, ...m.review_candidates]);
}

function validateFinality(release, journal, proof, now) {
  checkRelease(release, now);
  const { manifest: m } = release;
  const s = proof.snapshot;
  const signed = journal.filter(row => row.phase === 'signed');
  if (m.calls) {
    insist(m.calls.length === signed.length && m.calls.every((call, i) =>
      signed[i].kind === call.kind && signed[i].dataHash === call.dataHash &&
      signed[i].nonce === call.nonce), 'incomplete planned calls at finality');
  }
  insist(proof.version === release.version && proof.chainId === m.chain_id &&
    proof.journal_digest === digest(journal) && Array.isArray(proof.verified) &&
    proof.verified.length === signed.length && proof.verified.every((row, i) =>
      row.finalized === true && row.hash === signed[i].hash && row.kind === signed[i].kind &&
      row.block <= s?.block_number) &&
    s?.readers?.length === 2 && new Set(s.readers).size === 2 &&
    Number.isSafeInteger(s.block_number) && s.block_number > 0 &&
    /^0x[0-9a-f]{64}$/.test(s.block_hash) && /^[0-9a-f]{64}$/.test(s.profile_digest) &&
    s.verified_profiles === Object.keys(m.members).length + m.pending_removals.length + m.removed.length,
  'invalid finality proof');
}

function databaseChanges(manifest) {
  const entries = Object.entries(manifest.members).map(([address, row]) => ({
    address, riskScore: row.score, tier: row.tier,
    tags: row.tags.filter(tag => Object.hasOwn(TAG_BY_STRING, tag)),
  }));
  const risk = new Set(manifest.risk_only);
  for (const address of risk) {
    entries.push({ address, riskScore: 75, tags: ['SCAM_SNIFFER', 'scam'] });
  }
  return { entries, removed: manifest.removed.filter(address => !risk.has(address)) };
}

// Public artifacts are a digest and counts only, never the underlying lists,
// raw evidence, profile tags, signer inputs or database connection details.
function publicEvidence({ version, manifest: m }, status) {
  return {
    schema: m.schema, chain_id: m.chain_id, run_id: m.run_id, commit: m.commit,
    version, previous_version: m.previous_version, root: m.root, status,
    evidence_at: m.evidence_at, expires_at: m.expires_at, complete: m.complete,
    sources: Object.fromEntries(Object.entries(m.sources).map(([id, s]) => [id, {
      digest: s.digest, document_sha256: s.document_sha256, count: s.count, observed_at: s.observed_at,
      added: s.added.length, withdrawn: s.withdrawn.length, healthy: s.healthy,
    }])),
    changed: m.changed.length, removed: m.removed.length, repaired: m.repair.length,
    planned_calls: m.calls?.length ?? null,
    pending_removals: m.pending_removals.length, review_candidates: m.review_candidates.length,
  };
}

module.exports = {
  planDailyRelease, planRemovals, partitionListings, digest, checkRelease, validateFinality,
  databaseChanges, publicEvidence,
};
