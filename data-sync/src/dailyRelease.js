'use strict';

const { createHash } = require('node:crypto');
const { ZeroAddress } = require('ethers');
const { normalizeTarget, tagToBytes32, fingerprint } = require('./chainProfileSync');
const { TAG_BY_STRING } = require('./riskGrading');
const { buildMerkleTree } = require('./merkleBuilder');
const { membershipHash, pinned } = require('./adapters/scamSniffer');
const { publicIntegrity, publicationCurrent } = require('./services/sourceIntegrity');
const evidenceWindow = 26 * 3600000;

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

// This optional, private receipt never contributes to a listing, its score,
// the authoritative source set or the lifetime of the primary evidence.
const corroborationFields = [
  'status', 'fetchedAt', 'documentSha256', 'scopeSha256', 'matchedSha256',
  'eligible', 'covered', 'screened', 'missing', 'extra', 'matched', 'positive',
  'coverageComplete', 'digestVerified', 'gap',
];
const corroborationWindow = 48 * 60 * 60 * 1000;

function checkCorroboration(manifest) {
  const r = manifest.corroboration;
  if (r === undefined) return;
  const members = addresses(Object.keys(manifest.members));
  const time = Date.parse(r?.fetchedAt);
  const age = Date.parse(manifest.evidence_at) - time;
  const hex = hash => typeof hash === 'string' && /^[0-9a-f]{64}$/.test(hash) && !/^0+$/.test(hash);
  insist(r && Object.keys(r).length === corroborationFields.length &&
    corroborationFields.every(field => Object.hasOwn(r, field)) &&
    r.digestVerified === true && r.coverageComplete === true &&
    Number.isFinite(time) && new Date(time).toISOString() === r.fetchedAt &&
    age >= 0 && age <= corroborationWindow &&
    members.length && r.eligible === members.length && r.covered === r.eligible &&
    r.screened === r.eligible && r.missing === 0 && r.extra === 0 &&
    Number.isSafeInteger(r.matched) && r.matched >= 0 && r.matched <= r.eligible &&
    r.positive === r.matched && r.gap === (r.matched === 0) &&
    r.status === (r.matched ? 'ok' : 'no-match') &&
    hex(r.documentSha256) && r.scopeSha256 === digest(members) && hex(r.matchedSha256) &&
    (r.matched === 0) === (r.matchedSha256 === digest([])) &&
    (r.matched === r.eligible) === (r.matchedSha256 === r.scopeSha256),
  'invalid corroboration proof');
}

function validArchive(proof, all, observed) {
  if (!proof || !all.length || proof.address_count !== all.length ||
      !/^[0-9a-f]{40}$/.test(proof.commit) || !/^[0-9a-f]{40}$/.test(proof.blob) ||
      !/^[0-9a-f]{64}$/.test(proof.document_sha256) ||
      proof.sha256 !== membershipHash(all) || !(Date.parse(proof.updated_at) <= observed)) return false;
  return Date.parse(proof.updated_at) > Date.parse(pinned.updated_at) || digest(proof) === digest(pinned);
}

function publicArchive(proof) {
  if (!proof) return null;
  const { commit, blob, updated_at, sha256, document_sha256, address_count } = proof;
  return { commit, blob, updated_at, sha256, document_sha256, address_count };
}

// File changes and eligibility changes have different meanings. Retain the
// registry overlap to reconstruct the entire file on the next UTC release.
function planArchive(input, members) {
  const { pending, riskOnly, evidenceAt, online } = input;
  const previous = input.previous?.manifest;
  const prior = previous?.community;
  const before = addresses([...(previous?.risk_only ?? []), ...(prior?.excluded ?? [])]);
  const baseline = prior?.archive ?? (membershipHash(before) === pinned.sha256 ? pinned : null);
  const current = addresses(riskOnly);
  const oldSet = new Set(before), newSet = new Set(current);
  const added = current.filter(a => !oldSet.has(a));
  const withdrawn = before.filter(a => !newSet.has(a));
  // Do not let a same-sized replacement or a large truncation silently
  // replace the archive. Large revisions need an independent source review.
  const bound = Math.max(1, Math.floor(before.length / 10));
  const proof = publicArchive(input.archive);
  const observed = Date.parse(input.communityObservedAt);
  const now = Date.parse(evidenceAt);
  const healthy = online.scamSniffer === true && observed <= now && now < observed + evidenceWindow &&
    validArchive(proof, current, observed) && current.length * 2 > before.length &&
    (!before.length || (added.length <= bound && withdrawn.length <= bound)) &&
    (!baseline || digest(proof) === digest(baseline) ||
      (proof.commit !== baseline.commit && Date.parse(proof.updated_at) > Date.parse(baseline.updated_at)));
  const all = healthy ? current : before;
  const eligible = a => !members[a] && !pending.includes(a);
  const risk = all.filter(eligible);
  const community = {
    scope: 'historical_only', healthy, count: risk.length, digest: digest(risk),
    observed_at: healthy ? new Date(observed).toISOString() :
      prior?.observed_at ?? previous?.evidence_at ?? evidenceAt,
    archive: healthy ? proof : baseline,
    excluded: all.filter(a => !eligible(a)),
    added: healthy && before.length ? added : null,
    withdrawn: healthy && before.length ? withdrawn : null,
  };
  return { risk, community };
}

function planDailyRelease(input) {
  const {
    entries, root, evidenceAt, runId, commit, initialProfiles, review,
    removed, pending, repair = [], online, previous, documents = {}, facts = {},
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
    insist(ids.length && target.sanctioned && !row.tags.includes('Chainalysis') &&
      row.sources.every(s => ids.some(id => sources[id].tag === s)), 'unverified source');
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
    const priorProof = prior?.sources?.[id]?.integrity;
    const proof = publicIntegrity(id, input.sourceIntegrity?.[id]);
    if (input.sourceIntegrity || priorProof) {
      insist(proof && proof.observed_at === observed && proof.document_sha256 === documents[id] &&
        publicationCurrent(id, proof, priorProof), 'inconsistent or older publication: ' + id);
    }
    const last = prior ? Object.keys(prior.members).filter(a => prior.members[a].sources.includes(id)) : [];
    if (prior && id === 'openSanctions') last.push(...prior.review_candidates);
    // Runner caches are best-effort. A cold or lost cache cannot erase the
    // last activated source baseline when the database has one.
    insist(current.length * 2 > last.length, 'source count dropped by at least 50%: ' + id);
    const before = new Set(last), after = new Set(current);
    sourceEvidence[id] = {
      authority: source.authority, count: current.length, digest: digest(current), healthy: true,
      document_sha256: documents[id] ?? null, observed_at: observed,
      ...(proof ? { integrity: proof } : {}),
      added: current.filter(a => !before.has(a)), withdrawn: last.filter(a => !after.has(a)).sort(),
    };
  }
  const { risk, community } = planArchive(input, members);
  if (community.healthy) oldest = Math.min(oldest, Date.parse(community.observed_at));
  const manifest = {
    schema: 'fidesorigin.daily.v1', chain: 'sepolia', chain_id: 11155111,
    storage: input.storage ?? 'postgres',
    run_id: runId, commit, previous_version: previous?.version ?? null,
    evidence_at: evidenceAt, expires_at: new Date(oldest + evidenceWindow).toISOString(),
    root, sources: sourceEvidence, members, facts, review_candidates: addresses(review),
    changed: addresses(changed), removed: addresses(removed),
    pending_removals: addresses(pending), complete: pending.length === 0,
    repair: addresses(repair), recovered: input.recovered ?? [],
    risk_only: risk, community,
  };
  const receipt = input.corroboration;
  if (receipt?.coverageComplete === true && Date.parse(evidenceAt) - Date.parse(receipt.fetchedAt) <= corroborationWindow) {
    // Verify the ephemeral positives before discarding their identities. A
    // plausible count and an arbitrary subset hash are insufficient.
    insist(Array.isArray(input.corroborationMatches), 'missing corroboration matches');
    const matches = addresses(input.corroborationMatches);
    insist(matches.length === receipt.matched && matches.every(a => Object.hasOwn(members, a)) &&
      digest(matches) === receipt.matchedSha256, 'invalid corroboration matches');
    manifest.corroboration = Object.fromEntries(corroborationFields.map(k => [k, receipt[k]]));
    checkCorroboration(manifest);
  }
  return { manifest, version: digest(manifest), storage: manifest.storage };
}

function checkRelease(release, now = Date.now()) {
  const { version, manifest: m } = release;
  insist(m.schema === 'fidesorigin.daily.v1' && m.chain === 'sepolia' && m.chain_id === 11155111 &&
    release.storage === 'postgres' && release.storage === m.storage &&
    version === digest(m), 'invalid manifest digest or scope');
  insist(Date.parse(m.evidence_at) <= now && now < Date.parse(m.expires_at), 'future or expired release');
  insist(m.repair.every(a => m.removed.includes(a)), 'unexpected removal repair');
  addresses([...Object.keys(m.members), ...m.removed, ...m.pending_removals, ...m.review_candidates]);
  checkCorroboration(m);
  const risk = addresses(m.risk_only);
  const evidence = m.community;
  const observed = Date.parse(evidence?.observed_at);
  if (evidence?.scope !== undefined) {
    const all = addresses([...risk, ...evidence.excluded]);
    insist(evidence.scope === 'historical_only' &&
      evidence.excluded.every(a => m.members[a] || m.pending_removals.includes(a)) &&
      (evidence.archive ? validArchive(evidence.archive, all, observed) : !all.length && !evidence.healthy),
    'invalid historical archive');
  }
  insist(typeof evidence?.healthy === 'boolean' && evidence.count === risk.length &&
    evidence.digest === digest(risk) && observed <= Date.parse(m.evidence_at) &&
    risk.every(a => !m.members[a] && !m.pending_removals.includes(a)) &&
    (!evidence.healthy || (risk.length > 0 && Date.parse(m.expires_at) <= observed + evidenceWindow)),
  'invalid community evidence');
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
      row.finalized === true && !row.recovery_only && !row.skipped &&
      row.hash === signed[i].hash && row.kind === signed[i].kind &&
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
  // Historical evidence lives in the versioned manifest. It may neither
  // create a scored row nor veto a verified registry tombstone.
  return { entries, removed: manifest.removed };
}

// Public artifacts are a digest and counts only, never the underlying lists,
// raw evidence, profile tags, signer inputs or database connection details.
function publicEvidence({ version, manifest: m }, status) {
  return {
    schema: m.schema, chain_id: m.chain_id, run_id: m.run_id, commit: m.commit,
    version, previous_version: m.previous_version, root: m.root, status,
    evidence_at: m.evidence_at, expires_at: m.expires_at, complete: m.complete,
    community: {
      healthy: m.community.healthy, count: m.community.count, digest: m.community.digest,
      observed_at: m.community.observed_at,
      scope: 'historical_only', archive: publicArchive(m.community.archive),
      added: m.community.added?.length ?? null, withdrawn: m.community.withdrawn?.length ?? null,
    },
    sources: Object.fromEntries(Object.entries(m.sources).map(([id, s]) => [id, {
      digest: s.digest, document_sha256: s.document_sha256, count: s.count, observed_at: s.observed_at,
      ...(s.integrity ? { integrity: publicIntegrity(id, s.integrity) } : {}),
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
