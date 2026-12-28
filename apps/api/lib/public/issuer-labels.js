'use strict';

const { createHash } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');

const MAINNET = 'eip155:1';
const REGISTRY = '0x5ad0a4ebfb918a06e9ae2eeb6761aa6872c467a7';
const HASH = /^0x[a-f0-9]{64}$/;
const EMPTY = '0x' + '0'.repeat(64);
const ZERO_ADDRESS = '0x' + '0'.repeat(40);
const HOUR = 3600000;
const count = n => Number.isSafeInteger(n) && n >= 0;
const positive = n => count(n) && n > 0;
const hash = h => typeof h === 'string' && HASH.test(h) && h !== EMPTY;
const key = r => r.asset + ':' + r.address;

function utc(value) {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) return false;
  return new Date(value).toISOString().replace('.000Z', 'Z') === value.replace('.000Z', 'Z');
}

function validCoverage({ start, end, head, segments, latest }) {
  if (!Array.isArray(segments) || !segments.length || !utc(latest) || end !== head) return false;
  let prev = 0;
  for (const span of segments) {
    if (!Array.isArray(span) || span.length !== 2) return false;
    const [lo, hi] = span;
    if (!positive(lo) || !positive(hi) || lo <= prev || lo > hi) return false;
    prev = hi;
  }
  return start === segments[0][0] && prev === end;
}

// A bounded receipt batch can have more history queued. Only matched claims
// can support a sparse event, and any disagreement stops promotion.
function validIssuerStep(step) {
  if (['follow', 'states'].includes(step.name)) return step.ok === true;
  if (step.name !== 'receipts') return true;
  return !step.results?.mismatch && (step.ok === true
    || (positive(step.pending) && count(step.updated) && step.error === undefined));
}

function validSources({ sources, audit, steps, totals, dual_state_reads }) {
  const source = sources.find(s => s.name === 'ethereum');
  const checks = source?.meta?.checks;
  return source?.ok === true && hash(source.version)
    && new Set(sources.map(s => s.name)).size === sources.length
    && count(totals.issuer_events) && count(totals.states)
    && (source.count === undefined || source.count === totals.issuer_events)
    && (source.meta?.statuses === undefined || source.meta.statuses === totals.states)
    && ['follow', 'states'].every(k => checks?.[k] === undefined || checks[k] === true)
    && (dual_state_reads === undefined || dual_state_reads === true)
    && (!steps || steps.every(validIssuerStep))
    && !audit.receipts?.mismatch
    && (audit.verified_facts === undefined || audit.verified_facts === totals.facts)
    && audit.state_differences === 0 && audit.missing_state_reads === 0
    && audit.events === totals.issuer_events && audit.state_reads === totals.states;
}

// Keep the public heartbeat lightweight. Only a scoped lookup opens the archive.
function labelSummary(doc) {
  const { issuer_labels: value, coverage, generated } = doc;
  if (value?.schema !== 1 || value.chain !== MAINNET) return null;
  const { schema, chain, active, addresses, usdt, usdc, root, as_of_block, expires_at, anchor } = value;
  if (![active, addresses, usdt, usdc].every(count) || active !== usdt + usdc
      || addresses < Math.max(usdt, usdc) || addresses > active
      || typeof root !== 'string' || !HASH.test(root) || (active === 0) !== (root === EMPTY)
      || !positive(as_of_block) || as_of_block !== coverage.end || !utc(expires_at)
      || !validCoverage(coverage) || !validSources(doc) || active > doc.totals.states
      || Date.parse(coverage.latest) > Date.parse(generated)
      || Date.parse(expires_at) <= Date.parse(generated)
      || Date.parse(expires_at) > Date.parse(coverage.latest) + 3 * HOUR) return null;
  const info = { schema, chain, active, addresses, usdt, usdc, root, as_of_block, expires_at };
  if (anchor === null) return { ...info, anchor: null };
  if (anchor?.chain !== 'eip155:11155111' || anchor.contract !== REGISTRY
      || !positive(anchor.block) || !positive(anchor.source_block) || anchor.source_block > as_of_block
      || !utc(anchor.valid_until)) return null;
  return { ...info, anchor: {
    chain: anchor.chain, contract: anchor.contract, block: anchor.block,
    source_block: anchor.source_block, valid_until: anchor.valid_until,
  } };
}

function leaf(row) {
  const index = Buffer.alloc(4);
  index.writeUInt32BE(row.idx);
  return createHash('sha256').update(Buffer.of(0))
    .update('FidesOrigin:issuer:v1:eip155:1:' + row.asset, 'ascii')
    .update(row.address.slice(2), 'hex').update(row.tx.slice(2), 'hex').update(index).digest();
}

function parent(left, right) {
  if (!right) return left;
  if (Buffer.compare(left, right) > 0) [left, right] = [right, left];
  return createHash('sha256').update(Buffer.of(1)).update(left).update(right).digest();
}

function evidenceBlocks({ coverage, sources }) {
  const { end, latest } = coverage;
  const chain = sources.find(s => s.name === 'ethereum');
  const blocks = new Map([[end, { digest: chain.version, at: latest }]]);
  return (row, digest) => {
    if (!['USDT', 'USDC'].includes(row.asset) || (row.chain !== undefined && row.chain !== MAINNET)
        || !/^0x[a-f0-9]{40}$/.test(row.address) || !hash(digest) || !positive(row.block)
        || row.block > end || !utc(row.at) || Date.parse(row.at) > Date.parse(latest)) return false;
    const previous = blocks.get(row.block);
    if (previous) return previous.digest === digest && previous.at === row.at;
    blocks.set(row.block, { digest, at: row.at });
    return true;
  };
}

function later(row, prior) {
  return !prior || row.block > prior.block || (row.block === prior.block && row.idx > prior.idx);
}

// Only the latest restriction or release decides eligibility. A newer burn
// still requires a state read at least as recent as the burn.
function decisionsFor(events, validBlock) {
  const decisions = new Map();
  const latest = new Map();
  const positions = new Set();
  const receipts = new Set();
  for (const row of events) {
    const burn = row.kind === 'destroyed' && row.asset === 'USDT';
    if (!validBlock(row, row.block_hash) || !hash(row.tx) || !count(row.idx) || row.idx > 0xffffffff
        || (!burn && (row.address === ZERO_ADDRESS || !['restricted', 'released'].includes(row.kind)))) return null;
    const position = row.block + ':' + row.idx;
    const receipt = row.tx + ':' + row.idx;
    if (positions.has(position) || receipts.has(receipt)) return null;
    positions.add(position);
    receipts.add(receipt);
    if (row.address === ZERO_ADDRESS) continue;
    const id = key(row);
    if (later(row, latest.get(id))) latest.set(id, row);
    if (!burn && later(row, decisions.get(id))) decisions.set(id, row);
  }
  return { decisions, latest };
}

function historicalMatches(data) {
  const claims = new Set();
  if (data.sources.some(s => s.name === 'trust' && s.ok === true)) {
    for (const row of data.facts) {
      if (row.source !== 'trust' || row.chain !== MAINNET || row.until !== null
          || row.details?.check !== 'matched') continue;
      claims.add(JSON.stringify([row.asset, row.address, row.ref, row.details.block, row.details.at, row.label]));
    }
  }
  return event => claims.has(JSON.stringify([
    event.asset, event.address, event.tx, event.block, event.at, 'reported_' + event.kind,
  ]));
}

// Reconcile the complete projection before caching any tree. A bad leaf for
// another address must also invalidate the shared root. Raw evidence stays readable.
function matchesEvidence(info, data) {
  const lower = data.coverage.segments.at(-1)[0];
  const expires = Date.parse(info.expires_at);
  const validBlock = evidenceBlocks(data);
  const entries = decisionsFor(data.events, validBlock);
  if (!entries || data.statuses.length !== entries.latest.size) return false;
  const states = new Map();
  for (const row of data.statuses) {
    if (!validBlock(row, row.hash) || typeof row.restricted !== 'boolean') return false;
    const id = key(row);
    const last = entries.latest.get(id);
    if (!last || states.has(id) || row.block < Math.max(lower, last.block)
        || Date.parse(row.at) < Date.parse(last.at) || expires > Date.parse(row.at) + 27 * HOUR) return false;
    states.set(id, row);
  }
  const matched = historicalMatches(data);
  const addresses = new Set();
  let i = 0, usdc = 0;
  for (const id of [...entries.decisions.keys()].sort()) {
    const event = entries.decisions.get(id);
    const state = states.get(id);
    if ((event.block < lower && !matched(event))
        || state.restricted !== (event.kind === 'restricted')) return false;
    if (!state.restricted) continue;
    const { asset, address, tx, idx, block } = event;
    if (block > info.anchor.source_block
        || !isDeepStrictEqual(data.labels[i++], { asset, address, tx, idx, block, state_block: state.block })) return false;
    addresses.add(address);
    if (asset === 'USDC') usdc++;
  }
  return i === info.active && addresses.size === info.addresses && usdc === info.usdc;
}

// The archive retains withdrawn rows. The publisher audits only active facts
// and reports withdrawals separately. Compare each count even if the sum agrees.
function validFactTotals(totals, facts) {
  const retired = facts.reduce((n, fact) => fact.until ? n + 1 : n, 0);
  return (totals.facts === undefined || totals.facts === facts.length - retired)
    && (totals.retired === undefined || totals.retired === retired);
}

function labelTree(manifest, data) {
  const info = manifest.issuer_labels;
  if (!info?.anchor || !isDeepStrictEqual(data.issuer_labels, info)
      || !isDeepStrictEqual(data.coverage, manifest.coverage) || !isDeepStrictEqual(data.sources, manifest.sources)
      || !Array.isArray(data.labels) || data.labels.length !== info.active
      || !validFactTotals(manifest.totals, data.facts)
      || data.events.length !== manifest.totals.issuer_events || data.statuses.length !== manifest.totals.states
      || !matchesEvidence(info, data)) return null;
  return levelsFor(data.labels, info.root);
}

function levelsFor(labels, root) {
  if (!labels.length) return [];
  let level = labels.map(leaf);
  const levels = [];
  while (level.length > 1) {
    levels.push(level);
    const next = [];
    for (let i = 0; i < level.length; i += 2) next.push(parent(level[i], level[i + 1]));
    level = next;
  }
  return '0x' + level[0].toString('hex') === root ? levels : null;
}

function proof(levels, index) {
  const path = [];
  for (const level of levels) {
    const sibling = level[index ^ 1];
    if (sibling) path.push('0x' + sibling.toString('hex'));
    index = Math.floor(index / 2);
  }
  return path;
}

function lookupLabels(info, { byAccount, levels }, chain, address, stale) {
  if (chain !== MAINNET || stale || !levels || !info?.anchor
      || Date.now() >= Math.min(Date.parse(info.expires_at), Date.parse(info.anchor.valid_until))) return [];
  const matches = [];
  for (const [index, row] of byAccount.get(address) || []) {
    const { asset, tx, idx, block, state_block } = row;
    matches.push({ asset, address, tx, idx, block, state_block,
      code: 'ISSUER_RESTRICTED', action: 'REVIEW', proof: proof(levels, index) });
  }
  return matches;
}

function transitionSummary(manifest, candidate) {
  const current = labelSummary(manifest);
  const next = labelSummary(candidate);
  const { generated, audit, steps } = candidate;
  if (manifest.schema !== 1 || !current?.anchor || !utc(manifest.generated)
      || candidate.schema !== 1 || candidate.anchor_due !== true || candidate.dual_state_reads !== true
      || candidate.transaction_authorized !== false || audit.generated !== generated
      || audit.unverified_mainnet_claims !== 0 || !Array.isArray(steps)
      || !['follow', 'states', 'receipts'].every(name => steps.some(s => s.name === name && s.ok === true))
      || new Set(steps.map(s => s.name)).size !== steps.length
      || !next || next.anchor !== null || !next.active || next.root === current.root
      || next.as_of_block < current.as_of_block || next.as_of_block <= current.anchor.source_block
      || !utc(generated) || Date.parse(generated) > Date.now()
      || Date.parse(generated) <= Date.parse(manifest.generated)) throw new Error('Invalid issuer transition');
  const { root, active, as_of_block: source_block, expires_at } = next;
  const deadline = Math.min(Date.parse(current.expires_at), Date.parse(current.anchor.valid_until),
    Date.parse(expires_at));
  if (Date.now() >= deadline) throw new Error('Expired issuer transition');
  return { next, deadline, summary: { root, active, source_block, generated, expires_at } };
}

function transitionTree(manifest, candidate, entries) {
  const { next, deadline, summary } = transitionSummary(manifest, candidate);
  if (!Array.isArray(entries) || entries.length !== next.active) throw new Error('Incomplete candidate membership');
  const labels = [];
  const byAccount = new Map();
  const receipts = new Set();
  let previous = '', usdc = 0;
  for (const [index, entry] of entries.entries()) {
    if (!Array.isArray(entry) || entry.length !== 4) throw new Error('Invalid candidate tuple');
    const [asset, address, tx, idx] = entry;
    const row = { asset, address, tx, idx, index };
    if ((asset !== 'USDT' && asset !== 'USDC') || typeof address !== 'string'
        || !/^0x[a-f0-9]{40}$/.test(address) || address === ZERO_ADDRESS
        || !hash(tx) || !count(idx) || idx > 0xffffffff || key(row) <= previous
        || receipts.has(tx + ':' + idx)) {
      throw new Error('Invalid candidate membership');
    }
    previous = key(row);
    receipts.add(tx + ':' + idx);
    if (asset === 'USDC') usdc++;
    labels.push(row);
    if (!byAccount.has(address)) byAccount.set(address, []);
    byAccount.get(address).push(row);
  }
  if (byAccount.size !== next.addresses || usdc !== next.usdc) throw new Error('Incorrect candidate totals');
  const levels = levelsFor(labels, next.root);
  if (!levels) throw new Error('Incorrect candidate root');
  // Compare the entire address before any asset-specific filtering. A pending
  // release or a replacement receipt cannot be represented by the old proof.
  return (address, oldLabels) => {
    if (Date.now() >= deadline) return null;
    const rows = byAccount.get(address) || [];
    if (!Array.isArray(oldLabels) || rows.length !== oldLabels.length || rows.some((row, i) => {
      const old = oldLabels[i];
      return old?.address !== address || old.asset !== row.asset || old.tx !== row.tx || old.idx !== row.idx;
    })) return null;
    const proofs = rows.map(({ asset, index }) => ({ asset, proof: proof(levels, index) }));
    return { ...summary, proofs };
  };
}

module.exports = { labelSummary, labelTree, lookupLabels, transitionTree };
