'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const test = require('node:test');
const { gzipSync } = require('node:zlib');

process.env.AUTH_REQUIRED = 'true';
process.env.REDIS_URL = 'redis://127.0.0.1:1';
const base = 'https://github.com/FintechGuy71/FidesOrigin/releases/download/intelligence-data-v1/';
const generated = new Date(Date.now() - 60000).toISOString();
const address = '0x' + 'ab'.repeat(20);
const coverage = { complete: false, end: 26693964 };
const sources = [{ name: 'ethereum', ok: true }];
const sample = { generated, coverage, sources, facts: [], statuses: [], events: [] };

const mainnet = 'eip155:1';
const otherAddress = '0x' + 'cd'.repeat(20);
const until = new Date(Date.now() + 3600000).toISOString();
const block = coverage.end;
const summary = {
  schema: 1, chain: mainnet, active: 3, addresses: 2, usdt: 1, usdc: 2,
  root: '0x' + '0a5f13eafdd6c9902ff7d6f214b74fb51324e1893accb2d56f7633b79a40ca70',
  as_of_block: block, expires_at: until,
  anchor: {
    chain: 'eip155:11155111', contract: '0x5ad0a4ebfb918a06e9ae2eeb6761aa6872c467a7',
    block: 12345678, source_block: block - 1, valid_until: until,
  },
};

function release(data = sample) {
  const bytes = gzipSync(JSON.stringify(data));
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const manifest = {
    schema: 1, generated: data.generated, sha256, file: `evidence-${sha256}.json.gz`,
    size: bytes.length, coverage, totals: {}, audit: {}, sources, run_id: '123',
    steps: [{ name: 'follow', ok: true }], transaction_authorized: false,
  };
  return { manifest, bytes, download: { format: 'gzip', sha256 } };
}

// Fixed test vector independently evaluated in Python, including an odd leaf
// carried unchanged to the next level and a log index above one byte.
function labeledSnapshot() {
  const labels = [
    { asset: 'USDC', address, tx: '0x' + '01'.repeat(32), idx: 0, block: block - 50, state_block: block },
    { asset: 'USDC', address: otherAddress, tx: '0x' + '02'.repeat(32), idx: 4, block: block - 38, state_block: block },
    { asset: 'USDT', address, tx: '0x' + '03'.repeat(32), idx: 258, block: block - 70, state_block: block },
  ];
  return {
    ...sample, coverage: { ...coverage, start: block - 100, head: block, latest: generated, segments: [[block - 100, block]] },
    sources: [{ name: 'ethereum', ok: true, version: '0x' + '44'.repeat(32) }],
    issuer_labels: structuredClone(summary), labels,
    statuses: labels.map(({ address, asset }) =>
      ({ address, asset, block, at: generated, restricted: true, hash: '0x' + '44'.repeat(32) })),
    events: labels.map(({ asset, address, tx, idx, block }) =>
      ({ address, asset, kind: 'restricted', tx, idx, block, at: generated, block_hash: '0x' + '55'.repeat(32) })),
  };
}

function labelRelease(data = labeledSnapshot()) {
  const out = release(data);
  const active = data.facts.filter(row => row.until === null).length;
  return { ...out, manifest: {
    ...out.manifest, issuer_labels: structuredClone(data.issuer_labels), coverage: data.coverage,
    sources: data.sources, dual_state_reads: true,
    totals: { states: data.statuses.length, issuer_events: data.events.length,
      facts: active, retired: data.facts.length - active },
    audit: { state_differences: 0, missing_state_reads: 0, events: data.events.length,
      state_reads: data.statuses.length, verified_facts: active },
    steps: [{ name: 'follow', ok: true }, { name: 'states', ok: true }, { name: 'receipts', ok: true }],
  } };
}

let client = 0;
test('an unreadable staged membership cannot silently reinstate a withdrawn label', async t => {
  const { manifest, bytes } = labelRelease();
  Object.assign(manifest, { staged: { membership: { file: 'invalid' } } });
  t.mock.method(global, 'fetch', async url =>
    url === base + 'current.json' ? Response.json(manifest) : new Response(bytes));
  const read = gateway();
  assert.equal((await read({ chain: 'eip155:10', address })).statusCode, 200);
  const reply = await read({ chain: mainnet, address });
  assert.equal(reply.statusCode, 503);
  const { readIssuerSnapshot } = require('../lib/public/intelligence');
  assert.equal(await readIssuerSnapshot(), null);
});

test('a manifest refresh coalesces concurrent readers and rate limits explicit retries', async t => {
  const { manifest } = labelRelease();
  const requests = t.mock.method(global, 'fetch', async () => Response.json(manifest));
  gateway();
  const { readIssuerManifest } = require('../lib/public/intelligence');
  assert.equal((await readIssuerManifest()).run_id, '123');
  manifest.run_id = '124';
  const get = () => readIssuerManifest({ refresh: true });
  assert.ok((await Promise.all([get(), get(), get()])).every(r => r.run_id === '124'));
  await get();
  assert.equal(requests.mock.callCount(), 2);
});

test('all risk routes share a verified index without leaking the entire package', async t => {
  const { manifest, bytes } = labelRelease();
  const requests = t.mock.method(global, 'fetch', async url =>
    url === base + 'current.json' ? Response.json(manifest) : new Response(bytes));
  gateway();
  const { readIssuerSnapshot } = require('../lib/public/intelligence');
  const [s, other] = await Promise.all([readIssuerSnapshot(), readIssuerSnapshot()]);
  assert.deepEqual(s.lookup('0x' + '9'.repeat(40)).labels, []);
  assert.equal(s.lookup(address).labels.length, 2);
  assert.equal(other.lookup(otherAddress).labels.length, 1);
  assert.equal(s.lookup(address).events.length, 2);
  assert.ok(!Object.hasOwn(s.lookup(address), 'facts'));
  assert.equal(s.lookup(address).coverage.latest, generated);
  assert.equal(s.lookup(address).sha256, manifest.sha256);
  assert.equal(requests.mock.callCount(), 2);
  t.mock.method(Date, 'now', () => Date.parse(until));
  assert.equal(s.lookup(address), null);
  assert.equal(await readIssuerSnapshot(), null);
});

function gateway() {
  delete require.cache[require.resolve('../api/v1/public/[action]')];
  delete require.cache[require.resolve('../lib/public/intelligence')];
  const route = require('../api/v1/public/[action]');
  const socket = { remoteAddress: `192.0.2.${++client}` };
  return async (query = {}, method = 'GET', origin = 'https://fidesorigin.com', url = '') => {
    const res = {
      statusCode: 200, headers: new Headers(), body: undefined,
      setHeader(key, value) { this.headers.set(key, value); },
      status(value) { this.statusCode = value; return this; },
      json(value) { this.body = value; return this; },
      end(value) { this.body = value; return this; },
    };
    await route({ method, headers: { origin }, socket, url, query: { action: 'intelligence', ...query } }, res);
    return res;
  };
}

test('the manifest exposes the label summary and its anchor without fetching the archive', async t => {
  const { manifest } = labelRelease();
  const requests = t.mock.method(global, 'fetch', async () => Response.json(manifest));
  const res = await gateway()();
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body.issuer_labels, summary);
  assert.equal(res.body.transaction_authorized, false);
  assert.equal(requests.mock.callCount(), 1);
});

test('only the requested Ethereum address receives anchored review labels and separate asset proofs', async t => {
  const data = labeledSnapshot();
  const { manifest, bytes } = labelRelease(data);
  const requests = t.mock.method(global, 'fetch', async url =>
    url === base + 'current.json' ? Response.json(manifest) : new Response(bytes));
  const request = gateway();
  const first = await request({ chain: mainnet, address: address.toUpperCase() });
  assert.equal(first.statusCode, 200);
  assert.equal(first.headers.get('cache-control'), 'no-store');
  assert.deepEqual(first.body.issuer_labels, summary);
  const review = { code: 'ISSUER_RESTRICTED', action: 'REVIEW' };
  const odd = '0x' + 'b137b46f5868fec0c6de9a190e3a79fb8ccc100dac79a968a921464e9d8f45e4';
  assert.deepEqual(first.body.labels, [
    { ...data.labels[0], ...review, proof: ['0x' + 'a6ac26f6f6cabd3555397d07a18345c32e6b76607dc6e92121eff32ef05eb52b', odd] },
    { ...data.labels[2], ...review, proof: ['0x' + 'c8a80a3d111eec339f62b1fe795e791fc3c0fc183778af47e32f9beb2ab4b1d7'] },
  ]);
  assert.equal(first.body.transaction_authorized, false);
  const second = await request({ chain: mainnet, address: otherAddress });
  assert.deepEqual(second.body.labels, [
    { ...data.labels[1], ...review, proof: ['0x' + '8bbbd5ca71eac6f83edb5706b62196669aa0ec7b7561995954fded4b8fe522b1', odd] },
  ]);
  for (const chain of ['eip155:11155111', 'eip155:137', 'evm']) {
    const other = await request({ chain, address });
    assert.deepEqual(other.body.labels, []);
    assert.deepEqual(other.body.issuer_labels, summary);
  }
  assert.equal(requests.mock.callCount(), 2);
});

test('matched historical receipts and subsequent burns preserve corroborated restrictions', async t => {
  const data = labeledSnapshot();
  const event = data.events[2];
  data.labels[2].block = event.block = block - 101;
  data.sources.push({ name: 'trust', ok: true, version: 'snapshot' });
  data.facts = [{ source: 'trust', chain: mainnet, asset: 'USDT', address, until: null,
    label: 'reported_restricted', ref: event.tx, details: { check: 'matched', block: event.block, at: event.at } }];
  data.events.unshift({ ...event, block, kind: 'destroyed', idx: 3, block_hash: data.statuses[2].hash });
  const { manifest, bytes } = labelRelease(data);
  t.mock.method(global, 'fetch', async url =>
    url === base + 'current.json' ? Response.json(manifest) : new Response(bytes));
  const res = await gateway()({ chain: mainnet, address });
  assert.equal(res.body.labels.length, 2);
  assert.equal(res.body.labels[1].block, event.block);
});

test('withdrawn facts stay in the archive but count separately from active evidence', async t => {
  const data = labeledSnapshot();
  data.facts = [{ source: 'ofac', address, chain: mainnet, until: null },
    { source: 'uksl', address, chain: mainnet, until: generated }];
  const { manifest, bytes } = labelRelease(data);
  t.mock.method(global, 'fetch', async url =>
    url === base + 'current.json' ? Response.json(manifest) : new Response(bytes));
  const query = { chain: mainnet, address };
  const result = await gateway()(query);
  assert.equal(result.statusCode, 200);
  assert.deepEqual(result.body.facts, data.facts);
  assert.equal(result.body.labels.length, 2);
  for (const [active, retired] of [[1, 0], [2, 1], [2, 0], [0, 2]]) {
    manifest.totals.facts = manifest.audit.verified_facts = active;
    manifest.totals.retired = retired;
    const invalid = await gateway()(query);
    assert.deepEqual(invalid.body.labels, []);
    assert.equal(invalid.body.issuer_labels, undefined);
    assert.deepEqual(invalid.body.facts, data.facts);
  }
});

test('cached evidence never extends either the issuer expiry or the anchor lifetime', async t => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  let artifact;
  const requests = t.mock.method(global, 'fetch', async url =>
    url === base + 'current.json' ? Response.json(artifact.manifest) : new Response(artifact.bytes));
  for (const reason of ['issuer', 'anchor']) {
    const data = labeledSnapshot();
    const deadline = new Date(now + 10000).toISOString();
    if (reason === 'issuer') data.issuer_labels.expires_at = deadline;
    else data.issuer_labels.anchor.valid_until = deadline;
    artifact = labelRelease(data);
    const request = gateway();
    assert.equal((await request()).headers.get('cache-control'), 'public, max-age=10');
    assert.equal((await request({ chain: mainnet, address })).body.labels.length, 2);
    now += 10000;
    assert.deepEqual((await request({ chain: mainnet, address })).body.labels, []);
  }
  assert.equal(requests.mock.callCount(), 4);
});

test('a verified empty root retires old labels while historical evidence stays accessible', async t => {
  const data = labeledSnapshot();
  data.events.push(...data.events.map((event, i) => ({
    ...event, kind: 'released', idx: i + 20, block, block_hash: data.statuses[i].hash,
    tx: '0x' + '1'.repeat(63) + i,
  })));
  data.statuses.forEach(state => { state.restricted = false; });
  Object.assign(data.issuer_labels, { active: 0, addresses: 0, usdc: 0, usdt: 0, root: '0x' + '0'.repeat(64) });
  data.issuer_labels.anchor.source_block = block;
  data.labels = [];
  const { manifest, bytes } = labelRelease(data);
  t.mock.method(global, 'fetch', async url =>
    url === base + 'current.json' ? Response.json(manifest) : new Response(bytes));
  const result = await gateway()({ chain: mainnet, address });
  assert.deepEqual(result.body.labels, []);
  assert.deepEqual(result.body.issuer_labels, data.issuer_labels);
  assert.equal(result.body.events.length, 4);
});

test('queued historical claims do not invalidate verified logs, conflicting receipts do', async t => {
  const { manifest, bytes } = labelRelease();
  t.mock.method(global, 'fetch', async url =>
    url === base + 'current.json' ? Response.json(manifest) : new Response(bytes));
  Object.assign(manifest.steps[2], { ok: false, updated: 10, pending: 20 });
  const query = { chain: mainnet, address };
  assert.equal((await gateway()(query)).body.labels.length, 2);
  Object.assign(manifest.steps[2], { results: { mismatch: 1 } });
  assert.deepEqual((await gateway()(query)).body.labels, []);
  manifest.steps[2] = { name: 'receipts', ok: true };
  Object.assign(manifest.audit, { receipts: { mismatch: 1 } });
  assert.deepEqual((await gateway()(query)).body.labels, []);
});

test('standby pointers, pending roots, mismatched versions and stale snapshots cannot issue labels', async t => {
  let artifact, standby;
  t.mock.method(global, 'fetch', async url => {
    if (url === base + 'current.json' && standby) return new Response(null, { status: 404 });
    return url === base + artifact.manifest.file ? new Response(artifact.bytes) : Response.json(artifact.manifest);
  });
  for (const scenario of ['standby', 'pending', 'mismatched anchor', 'failed follow', 'failed audit',
    'unconfirmed reads', 'missing facts', 'stale']) {
    standby = scenario === 'standby';
    const data = labeledSnapshot();
    if (scenario === 'pending') data.issuer_labels.anchor = null;
    if (scenario === 'stale') data.generated = new Date(Date.now() - 4 * 3600000).toISOString();
    artifact = labelRelease(data);
    if (scenario === 'mismatched anchor') artifact.manifest.issuer_labels.anchor.block--;
    if (scenario === 'failed follow') artifact.manifest.steps[0].ok = false;
    if (scenario === 'failed audit') artifact.manifest.audit.state_differences = 1;
    if (scenario === 'unconfirmed reads') artifact.manifest.dual_state_reads = false;
    if (scenario === 'missing facts') artifact.manifest.totals.facts = 200;
    const request = gateway();
    const result = await request({ chain: mainnet, address });
    assert.equal(result.statusCode, 200, scenario);
    assert.deepEqual(result.body.labels, [], scenario);
    assert.equal(result.body.events.length, 2);
    if (standby) assert.equal((await request()).body.issuer_labels, undefined);
    if (scenario === 'pending') assert.deepEqual(result.body.issuer_labels, data.issuer_labels);
    if (scenario === 'stale') assert.equal(result.body.stale, true);
  }
});

test('invalid projections suppress the whole label set without suppressing raw evidence', async t => {
  let artifact;
  t.mock.method(global, 'fetch', async url =>
    url === base + 'current.json' ? Response.json(artifact.manifest) : new Response(artifact.bytes));
  for (const [reason, change] of Object.entries({
    'contradictory state': d => { d.statuses[0].restricted = false; },
    'wrong source': d => { d.sources[0].name = 'trust'; },
    'unverified source': d => { d.sources[0].ok = false; },
    'unknown state': d => { d.statuses.pop(); },
    'duplicate state': d => { d.statuses.push({ ...d.statuses[0] }); },
    'orphan state': d => { d.statuses.push({ ...d.statuses[2], address: otherAddress }); },
    'orphan burn': d => { d.events.push({ ...d.events[2], kind: 'destroyed', address: otherAddress, idx: 10 }); },
    'duplicate receipt': d => { d.events.push({ ...d.events[2], block: block - 71 }); },
    'conflicting status block': d => { d.statuses[1].hash = '0x' + '65'.repeat(32); },
    'conflicting event block': d => {
      d.labels[1].block = d.events[1].block = d.events[0].block;
      d.events[1].block_hash = '0x' + '65'.repeat(32);
    },
    'failed state check': d => { d.sources[0].meta = { checks: { states: false } }; },
    'mismatched source totals': d => { d.sources[0].count = 111; },
    'broken coverage': d => { d.coverage.head -= 1; },
    'expired state': d => { d.statuses[0].at = new Date(Date.now() - 28 * 3600000).toISOString(); },
    'disconnected state': d => { d.labels[0].state_block = d.statuses[0].block = block - 150; },
    'future event': d => { d.events[2].block = block + 1; },
    'release at later index': d => { d.events.unshift({ ...d.events[0], idx: 100, kind: 'released' }); },
    'newer restriction': d => { d.events.unshift({ ...d.events[2], idx: 500 }); },
    'read before burn': d => {
      d.events.push({ ...d.events[2], block, kind: 'destroyed' });
      d.statuses[2].block = d.labels[2].state_block = block - 1;
    },
    'sparse event missing corroboration': d => { d.labels[0].block = d.events[0].block = block - 101; },
    'withdrawn corroboration': d => {
      const event = d.events[0];
      d.labels[0].block = event.block = block - 101;
      d.sources.push({ name: 'trust', ok: true, version: 'snapshot' });
      d.facts = [{ source: 'trust', chain: mainnet, asset: event.asset, address, until: generated,
        label: 'reported_restricted', ref: event.tx, details: { check: 'matched', block: event.block, at: event.at } }];
    },
    'missing event': d => { d.events.pop(); },
    'different counts': d => { d.issuer_labels.addresses = 3; },
    'wrong chain': d => { d.issuer_labels.chain = 'eip155:10'; },
    'wrong anchor': d => { d.issuer_labels.anchor.contract = address; },
    'anchor predates restriction': d => { d.issuer_labels.anchor.source_block = block - 60; },
    'future anchor': d => { d.issuer_labels.anchor.source_block = block + 1; },
    'tampered root': d => { d.issuer_labels.root = '0x' + '11'.repeat(32); },
    'bad address': d => { d.labels[2].address += 'zz'; },
    'bad transaction': d => { d.labels[2].tx += 'zz'; },
    'bad index': d => { d.labels[2].idx = 2 ** 32; },
    'wrong event height': d => { d.labels[2].block += 1; },
    'wrong state height': d => { d.labels[1].state_block -= 1; },
    'unordered pairs': d => { d.labels.reverse(); },
  })) {
    const data = labeledSnapshot();
    change(data);
    artifact = labelRelease(data);
    const res = await gateway()({ chain: mainnet, address });
    assert.equal(res.statusCode, 200, reason);
    assert.deepEqual(res.body.labels, [], reason);
    assert.equal(res.body.issuer_labels, undefined, reason);
    assert.ok(res.body.events.length > 0, reason);
    assert.equal(res.body.transaction_authorized, false);
  }
});

test('the public route coalesces status reads, exposes freshness and uses a dedicated quota', async t => {
  const { manifest } = release();
  const requests = t.mock.method(global, 'fetch', async () => Response.json({
    ...manifest, checkpoint: { file: 'checkpoint.json.gz' },
  }));
  const request = gateway();
  const [first, second] = await Promise.all([request(), request()]);
  assert.equal(first.statusCode, 200);
  assert.deepEqual(first.body, { ...manifest, stale: false });
  assert.deepEqual(second.body, first.body);
  assert.equal(first.headers.get('x-ratelimit-limit'), '20');
  assert.match(first.headers.get('cache-control'), /^public, max-age=/);
  assert.equal(requests.mock.callCount(), 1);
  assert.equal(requests.mock.calls[0].arguments[0], base + 'current.json');
  for (let i = 2; i < 20; i++) assert.equal((await request()).statusCode, 200);
  assert.equal((await request()).statusCode, 429);
});

test('fallback reports the original generation time and never disguises a stale snapshot', async t => {
  const { manifest } = release();
  const old = { ...manifest, generated: new Date(Date.now() - 4 * 3600000).toISOString() };
  const requests = t.mock.method(global, 'fetch', async url =>
    url === base + 'standby.json' ? Response.json(old) : new Response(null, { status: 404 }));
  const result = await gateway()();
  assert.equal(result.statusCode, 200);
  assert.deepEqual(result.body, { ...old, stale: true });
  assert.deepEqual(requests.mock.calls.map(c => c.arguments[0]), [
    base + 'current.json', base + 'current.json', base + 'standby.json',
  ]);
});

test('only a named release digest downloads raw gzip, shared across concurrent readers', async t => {
  const { manifest, download, bytes } = release();
  const signed = 'https://release-assets.githubusercontent.com/test?signature=example';
  const requests = t.mock.method(global, 'fetch', async url => {
    if (url === base + 'current.json') return Response.json(manifest);
    if (url === base + manifest.file) return Response.redirect(signed);
    if (url === signed) return new Response(bytes);
    throw new Error('Unknown asset');
  });
  const request = gateway();
  const retired = await request({ ...download, sha256: '0'.repeat(64) });
  assert.equal(retired.statusCode, 409);
  assert.equal(requests.mock.callCount(), 1);
  const results = await Promise.all([request(download), request(download)]);
  for (const result of results) {
    assert.equal(result.statusCode, 200);
    assert.deepEqual(result.body, bytes);
    assert.equal(result.headers.get('content-type'), 'application/gzip');
    assert.equal(result.headers.has('content-encoding'), false);
    assert.match(result.headers.get('cache-control'), /immutable/);
  }
  assert.equal(requests.mock.callCount(), 3);
  for (const { arguments: [, init] } of requests.mock.calls) {
    assert.equal(init.redirect, 'manual');
    assert.ok(init.signal instanceof AbortSignal);
  }
});

test('address lookups stay in the gateway and never mix chains or authorize transactions', async t => {
  const other = '0x' + 'cd'.repeat(20);
  const fact = { address, chain: 'eip155:1', until: null };
  const retired = { address, chain: 'eip155:10', until: generated };
  const event = { address, asset: 'USDC', kind: 'released' };
  const state = { address, asset: 'USDC', restricted: false };
  const { manifest, bytes } = release({
    ...sample,
    facts: [fact, retired, { ...fact, address: other }, { ...fact, chain: 'evm' }],
    statuses: [state, { ...state, address: other }],
    events: [event, { ...event, address: other }],
  });
  const requests = t.mock.method(global, 'fetch', async url =>
    url === base + 'current.json' ? Response.json(manifest) : new Response(bytes));
  const request = gateway();
  const first = await request({ chain: 'eip155:1', address: address.toUpperCase() });
  assert.equal(first.statusCode, 200);
  assert.deepEqual(first.body.facts, [fact]);
  assert.deepEqual(first.body.events, [event]);
  assert.deepEqual(first.body.statuses, [state]);
  assert.deepEqual(first.body.labels, []);
  assert.deepEqual(first.body.coverage, coverage);
  assert.deepEqual(first.body.sources, sources);
  assert.equal(first.body.stale, false);
  assert.equal(first.body.transaction_authorized, false);
  assert.equal(first.headers.get('cache-control'), 'no-store');
  const optimism = await request({ chain: 'eip155:10', address });
  assert.deepEqual(optimism.body.facts, [retired]);
  assert.deepEqual(optimism.body.events, []);
  assert.deepEqual(optimism.body.statuses, []);
  const missing = await request({ chain: 'eip155:137', address });
  assert.deepEqual(missing.body.facts, []);
  assert.equal(missing.body.transaction_authorized, false);
  assert.deepEqual(requests.mock.calls.map(c => c.arguments[0]), [base + 'current.json', base + manifest.file]);
});

test('rejects ambiguous, malformed, cross-origin or non-GET requests before contacting GitHub', async t => {
  const fetch = t.mock.method(global, 'fetch', async () => Response.json({}));
  const request = gateway();
  const { download } = release();
  const lookup = { chain: 'eip155:1', address };
  assert.equal((await request({}, 'DELETE')).statusCode, 405);
  assert.equal((await request({}, 'GET', 'https://example.net')).statusCode, 403);
  for (const query of [
    { address }, { chain: 'eip155:1' }, { chain: 'eip155:01', address }, { chain: 'evm', address: '0x00' },
    { ...lookup, address: [address] }, { ...lookup, extra: '' }, { ...lookup, ...download },
    { format: 'gzip' }, { sha256: download.sha256 }, { ...download, sha256: ['0'.repeat(64)] },
    { ...download, sha256: '../current.json' }, { url: 'https://example.net' },
  ]) assert.equal((await request(query)).statusCode, 400);
  const duplicate = await request(lookup, 'GET', '', '/?chain=eip155:1&ch%61in=eip155:1');
  assert.equal(duplicate.statusCode, 400);
  assert.equal(fetch.mock.callCount(), 0);
});

test('invalid, oversized or redirected pointers fail closed and never fetch untrusted locations', async t => {
  const { manifest } = release();
  let pointer;
  const requests = t.mock.method(global, 'fetch', async () => pointer());
  for (const payload of [
    { schema: 2 }, { file: '../other.gz' }, { size: 3950001 }, { size: 0.5 },
    { generated: '2026-02-30T00:00:00Z' }, { generated: '2099-01-01T00:00:00Z' },
    { sources: null }, { audit: [] }, { coverage: null }, { run_id: null },
    { steps: 'unverified' }, { transaction_authorized: true }, { audit: { generated: '2025-01-01T00:00:00Z' } },
  ]) {
    pointer = () => Response.json({ ...manifest, ...payload });
    assert.equal((await gateway()()).statusCode, 503);
  }
  pointer = () => Response.redirect('https://release-assets.githubusercontent.com.evil.example/test');
  const request = gateway();
  const failure = await request();
  assert.equal(failure.statusCode, 503);
  assert.equal(failure.headers.get('cache-control'), 'no-store');
  const count = requests.mock.callCount();
  assert.equal((await request()).statusCode, 503);
  assert.equal(requests.mock.callCount(), count);
  assert.ok(requests.mock.calls.every(c => [base + 'current.json', base + 'standby.json'].includes(String(c.arguments[0]))));
});

test('a corrupt or overlong stream never reaches the caller and failures have a cooldown', async t => {
  const { manifest, bytes, download } = release();
  const tampered = Buffer.from(bytes);
  tampered[tampered.length - 1] ^= 1;
  let body;
  const requests = t.mock.method(global, 'fetch', async url =>
    url === base + 'current.json' ? Response.json(manifest) : new Response(body));
  for (body of [tampered, bytes.subarray(0, -1), Buffer.concat([bytes, Buffer.from([0])])]) {
    const request = gateway();
    const response = await request(download);
    assert.equal(response.statusCode, 503);
    assert.equal(response.body.code, 'INTELLIGENCE_UNAVAILABLE');
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal((await request(download)).statusCode, 503);
  }
  assert.equal(requests.mock.callCount(), 6);
});

test('a malformed snapshot or generation mismatch cannot masquerade as an empty lookup', async t => {
  let artifact;
  t.mock.method(global, 'fetch', async url =>
    url === base + 'current.json' ? Response.json(artifact.manifest) : new Response(artifact.bytes));
  for (const data of [{ ...sample, facts: null }, { ...sample, statuses: [{}] },
    { ...sample, generated: '2025-01-01T00:00:00Z' }]) {
    artifact = release(data);
    artifact.manifest.generated = generated;
    const result = await gateway()({ chain: 'eip155:1', address });
    assert.equal(result.statusCode, 503);
    assert.equal(result.body.code, 'INTELLIGENCE_UNAVAILABLE');
  }
});
