'use strict';

// Read existing evidence only. This report never changes a profile or adds
// an address to a list. The weekly checkpoint alone contains no address map.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { decodeBytes32String, keccak256 } = require('ethers');
const { validateFinality } = require('../src/dailyRelease');
const { checkedLists } = require('../src/weeklyIssue');
const { rebuild, sha } = require('../src/weeklyRelease');

function confirmUpdates(calls, weekly, daily) {
  const { signed, finality: f, snapshot: { report } } = weekly;
  if (!calls.length) {
    assert(!f && !signed?.length && report.changed === 0);
    return;
  }
  assert(f.complete === true && f.chainId === 11155111 && f.remaining === 0 && f.indexed === report.changed);
  assert.deepEqual(f.errors, []);
  assert([signed, f.verified, f.indexChecks].every(rows => rows.length === calls.length));
  for (const [i, { rows, tx }] of calls.entries()) {
    const record = signed[i], receipt = f.verified[i], index = f.indexChecks[i];
    assert(record.kind === 'profiles' && record.nonce === tx.nonce && record.dataHash === keccak256(tx.data));
    assert(receipt.finalized === true && receipt.kind === 'profiles' && !receipt.recovery_only &&
      record.hash === receipt.hash && record.hash === index.hash && /^0x[a-f0-9]{64}$/.test(record.hash));
    assert(receipt.block > (f.verified[i - 1]?.block ?? 0) && receipt.block === index.block &&
      index.signatureVerified === true && index.indexHeight >= receipt.block && index.finalized >= receipt.block &&
      index.updated === rows.length && index.indexed === rows.length);
  }
  const last = f.verified.at(-1);
  assert(last.block <= Number(daily.block_number));
  if (last.block === Number(daily.block_number)) assert.equal(last.blockHash, daily.block_hash);
  assert(f.checks.length === 2 && f.checks[0].host !== f.checks[1].host);
  for (const check of f.checks) {
    assert(check.remaining === 0 && check.profiles === report.inputs && check.finalized >= last.block &&
      check.block === last.block && check.blockHash === last.blockHash);
    assert.deepEqual(check.timestamps, f.verified.map(row => row.timestamp));
  }
}

function weeklyBindings(daily, weekly, now) {
  const { checkpoint, snapshot, trustedHash } = weekly;
  const verification = checkpoint?.verification;
  if (!Number.isFinite(Date.parse(verification?.validUntil)) ||
      !Number.isFinite(Date.parse(verification?.checkedAt))) return { reason: 'missing_validity' };
  try {
    assert(sha(checkpoint) === trustedHash && /^[1-9]\d*$/.test(checkpoint.runId) &&
      /^[a-f0-9]{40}$/.test(checkpoint.sha));
    const checked = Date.parse(verification.checkedAt);
    checkedLists(verification, checked);
    if (now >= Date.parse(verification.validUntil)) return { reason: 'expired' };
    assert(checked <= now && sha(snapshot) === checkpoint.plan);
    assert.deepEqual(verification, snapshot.input.verification);
    const at = Date.parse(snapshot.report.checkedAt);
    assert(at <= Date.parse(daily.manifest.evidence_at));
    // Recheck collection freshness at the original preview, then use the
    // edition cutoff at the observation time. Do not extend either window.
    const calls = rebuild(snapshot, at);
    confirmUpdates(calls, weekly, daily);
    const profiles = new Map([...snapshot.before, ...calls.flatMap(call => call.rows)]
      .map(p => [p.address, p]));
    const bindings = new Map();
    for (const row of snapshot.input.rows) {
      if (!row.iso2) continue;
      const tags = profiles.get(row.address).tags.map(decodeBytes32String).filter(isJurisdiction);
      bindings.set(row.address.toLowerCase(), { level: row.level, tags: tags.sort() });
    }
    return { bindings };
  } catch {
    return { reason: 'unbound' };
  }
}

const isJurisdiction = tag => /^(country:|fatf-)/.test(tag);

function classificationReport(daily, weekly = {}, now = Date.now()) {
  const { manifest, journal } = daily;
  const receipt = journal.at(-1);
  assert(daily.status === 'active' && receipt.phase === 'activated');
  validateFinality({ ...daily, storage: 'postgres' }, journal.slice(0, -1), receipt.proof, now);
  assert.equal(receipt.proof.snapshot.block_number, Number(daily.block_number));
  assert.equal(receipt.proof.snapshot.block_hash, daily.block_hash);
  const { bindings, reason } = weeklyBindings(daily, weekly, now);
  const result = {
    official_listings: 0, blacklist: { current: 0, review: 0 },
    greylist: { current: 0, review: 0 }, other: { current: 0, review: 0 }, reason: reason ?? null,
  };
  for (const [address, member] of Object.entries(manifest.members)) {
    const official = member.review === false && ['ofac', 'hmt'].some(id =>
      member.sources.includes(id) && manifest.sources[id]?.healthy === true);
    if (official) result.official_listings++;
    const tags = member.tags.filter(isJurisdiction).sort();
    if (!tags.length) continue;
    const black = tags.some(t => t === 'fatf-blacklist' || t === 'fatf-call-for-action');
    const grey = tags.some(t => t === 'fatf-greylist' || t === 'fatf-increased-monitoring');
    const group = black === grey ? 'other' : black ? 'blacklist' : 'greylist';
    const row = bindings?.get(address);
    // Official OFAC XML and the weekly OFAC-derived export have distinct
    // digests. Bind by the already listed account and exact committed labels.
    const current = official && manifest.sources.ofac?.healthy === true &&
      member.sources.includes('ofac') && /^[a-f0-9]{64}$/.test(manifest.sources.ofac.document_sha256) &&
      row?.level === (group === 'other' ? 'none' : group) && sha(row.tags) === sha(tags);
    result[group][current ? 'current' : 'review']++;
    if (!current) result.reason ??= 'unbound';
  }
  return result;
}

function readWeekly(directory, trustedHash) {
  if (!directory) return {};
  function read(name) {
    try {
      const data = fs.readFileSync(path.join(directory, name), 'utf8');
      return name.endsWith('.jsonl') ? data.split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line)) : JSON.parse(data);
    } catch {
      return null;
    }
  }
  return {
    checkpoint: read('weekly-checkpoint.json'), trustedHash,
    snapshot: { input: read('weekly-input.json'), before: read('weekly-before.json'), report: read('weekly-preview.json') },
    signed: read('weekly-signed.jsonl'), finality: read('weekly-finality.json'),
  };
}

if (require.main === module) {
  try {
    const [, , file, directory, trustedHash] = process.argv;
    const daily = JSON.parse(fs.readFileSync(file, 'utf8'));
    console.log(JSON.stringify(classificationReport(daily, readWeekly(directory, trustedHash))));
  } catch {
    console.error('Current confirmed daily release required');
    process.exitCode = 1;
  }
}

module.exports = { classificationReport, readWeekly };
