'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { transitionTree } = require('../lib/public/issuer-labels');

// Fixed roots and siblings from ops/intelligence/issuer.py. The candidate adds
// a USDC account in the middle of the two existing leaves.
const dual = '0x' + 'ab'.repeat(20);
const added = '0x' + 'cd'.repeat(20);
const entries = [
  ['USDC', dual, '0x' + '01'.repeat(32), 0],
  ['USDC', added, '0x' + '02'.repeat(32), 4],
  ['USDT', dual, '0x' + '03'.repeat(32), 258],
];
const labels = [entries[0], entries[2]].map(([asset, address, tx, idx]) => ({ asset, address, tx, idx }));
const time = Math.floor(Date.now() / 1000) * 1000;
const stamp = seconds => new Date(time + seconds * 1000).toISOString().replace('.000Z', 'Z');

function release(staged) {
  const generated = stamp(staged ? -100 : -600);
  const end = staged ? 1100 : 1000;
  return {
    schema: 1, generated, transaction_authorized: false, dual_state_reads: true, anchor_due: staged,
    coverage: { start: 1, end, head: end, segments: [[1, end]], latest: generated },
    sources: [{ name: 'ethereum', ok: true, version: '0x' + '44'.repeat(32) }],
    steps: ['follow', 'receipts', 'states'].map(name => ({ name, ok: true })),
    audit: { generated, missing_state_reads: 0, state_differences: 0, unverified_mainnet_claims: 0,
      verified_facts: 2, events: 3, state_reads: 3 },
    totals: { issuer_events: 3, states: 3, facts: 2 },
    issuer_labels: {
      schema: 1, chain: 'eip155:1', usdc: staged ? 2 : 1, usdt: 1, addresses: staged ? 2 : 1,
      active: staged ? 3 : 2, as_of_block: end, expires_at: stamp(staged ? 1200 : 1800),
      root: staged
        ? '0x0a5f13eafdd6c9902ff7d6f214b74fb51324e1893accb2d56f7633b79a40ca70'
        : '0xd2f604f0e2c54ad6f03cf9f1e17e969ab0d94ef4ba79a60cd250e60f3baeb472',
      anchor: staged ? null : {
        chain: 'eip155:11155111', contract: '0x5ad0a4ebfb918a06e9ae2eeb6761aa6872c467a7',
        block: 12345678, source_block: 900, valid_until: stamp(7200),
      },
    },
  };
}

test('unchanged restrictions get independent paths to the proposed root, without claiming finality', () => {
  const candidate = release(true);
  const lookup = transitionTree(release(false), candidate, entries);
  assert.deepEqual(lookup(dual, labels), {
    root: candidate.issuer_labels.root, active: 3, source_block: 1100,
    generated: stamp(-100), expires_at: stamp(1200),
    proofs: [
      { asset: 'USDC', proof: [
        '0xa6ac26f6f6cabd3555397d07a18345c32e6b76607dc6e92121eff32ef05eb52b',
        '0xb137b46f5868fec0c6de9a190e3a79fb8ccc100dac79a968a921464e9d8f45e4',
      ] },
      { asset: 'USDT', proof: ['0xc8a80a3d111eec339f62b1fe795e791fc3c0fc183778af47e32f9beb2ab4b1d7'] },
    ],
  });
  assert.deepEqual(lookup('0x' + '77'.repeat(20), []).proofs, []);
});

test('new, removed or replaced memberships defer the entire address instead of returning a partial decision', () => {
  const lookup = transitionTree(release(false), release(true), entries);
  assert.equal(lookup(added, []), null);
  const removed = '0x' + '55'.repeat(20);
  assert.equal(lookup(removed, [{ ...labels[0], address: removed }]), null);
  assert.equal(lookup(dual, [labels[0]]), null);
  for (const changed of [{ idx: 9 }, { tx: '0x' + '22'.repeat(32) }, { asset: 'USDT' }, { address: added }]) {
    assert.equal(lookup(dual, [{ ...labels[0], ...changed }, labels[1]]), null);
  }
});

test('only audited, current rotation candidates may accompany the anchored snapshot', () => {
  const old = release(false);
  const candidate = release(true);
  for (const change of [
    { schema: 2 }, { dual_state_reads: false }, { transaction_authorized: true }, { anchor_due: false },
    { audit: { ...candidate.audit, unverified_mainnet_claims: 1 } },
    { audit: { ...candidate.audit, generated: old.generated } },
    { audit: { ...candidate.audit, state_differences: 1 } },
    { audit: { ...candidate.audit, missing_state_reads: 1 } },
    { steps: candidate.steps.slice(1) }, { steps: [...candidate.steps, { name: 'follow', ok: true }] },
    { issuer_labels: { ...candidate.issuer_labels, anchor: old.issuer_labels.anchor } },
    { issuer_labels: { ...candidate.issuer_labels, expires_at: stamp(20000) } },
  ]) {
    assert.throws(() => transitionTree(old, { ...candidate, ...change }, entries));
  }
  assert.throws(() => transitionTree({ ...old, generated: candidate.generated }, candidate, entries));
  const oldRoot = { ...old, issuer_labels: { ...old.issuer_labels, root: candidate.issuer_labels.root } };
  assert.throws(() => transitionTree(oldRoot, candidate, entries));
  for (const end of [999, 1000]) {
    const sameHead = { ...candidate, coverage: { ...candidate.coverage, end, head: end, segments: [[1, end]] },
      issuer_labels: { ...candidate.issuer_labels, as_of_block: end } };
    if (end === 999) assert.throws(() => transitionTree(old, sameHead, entries));
    else {
      assert.ok(transitionTree(old, sameHead, entries)(dual, labels));
      const current = release(false);
      current.issuer_labels.anchor.source_block = end;
      assert.throws(() => transitionTree(current, sameHead, entries));
    }
  }
});

test('expiry of any contributing proof stops even a cached lookup at the deadline', t => {
  let now = time;
  t.mock.method(Date, 'now', () => now);
  for (const source of ['old', 'anchor', 'candidate']) {
    const old = release(false);
    const candidate = release(true);
    if (source === 'old') old.issuer_labels.expires_at = stamp(1);
    if (source === 'anchor') old.issuer_labels.anchor.valid_until = stamp(1);
    if (source === 'candidate') candidate.issuer_labels.expires_at = stamp(1);
    const lookup = transitionTree(old, candidate, entries);
    assert.ok(lookup(dual, labels));
    now = time + 1000;
    assert.equal(lookup(dual, labels), null);
    assert.throws(() => transitionTree(old, candidate, entries));
    now = time;
  }
});

test('candidate membership must be canonical, complete and consistent even for unrelated addresses', () => {
  const old = release(false);
  const candidate = release(true);
  const [a, b, c] = entries;
  for (const malformed of [
    [b, a, c], [], [a, b], [a, [b[0], b[1], b[2], '4'], c], [a, [...b, 'extra'], c],
    [a, [b[0], b[1].toString().toUpperCase(), b[2], b[3]], c],
    [a, [b[0], b[1], b[2], 3], c],
  ]) {
    assert.throws(() => transitionTree(old, candidate, malformed));
  }
  for (const counts of [{ usdc: 1, usdt: 2 }, { active: 2, usdc: 1 }, { addresses: 3 }]) {
    assert.throws(() => transitionTree(old,
      { ...candidate, issuer_labels: { ...candidate.issuer_labels, ...counts } }, entries));
  }
});

test('one log cannot support two addresses even if the candidate root matches those bytes', () => {
  const candidate = release(true);
  candidate.issuer_labels.root = '0x7dabfa3c74b2ec306b6364c70f52f21e4c8b4e45c0caa02257b42780885e1d14';
  assert.throws(() => transitionTree(release(false), candidate,
    [entries[0], ['USDC', added, entries[0][2], 0], entries[2]]));
});
