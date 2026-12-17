import assert from 'node:assert/strict';
import test from 'node:test';
import { checkIssuance, matchesTranscript } from './issuance.mjs';
import { instant, release, responseFor } from './synthetic-health.mjs';

const expected = {
  release, scopeDigest: '1'.repeat(64), expires: instant + 300_000, clock: () => instant,
};

test('unmodified FastAPI synthetic receipt matches the Python checksum, six microsecond digits and UTC cutoff', () => {
  const request = {
    chain: 'sepolia', expires_at: '2026-12-18T07:17:00.000Z', challenge_digest: 'a1'.repeat(32),
    data_version: '8dc84250324d0e989ddcc7bd7952ff92725ce42c75abc63b3283df4991c81b80',
    policy_version: 'c89731f03ff91df0b6b01caf2c4c2d6c3e07434e685ea081ef8facf39032b18e',
  };
  const pins = { block_hash: '0x' + '56'.repeat(32), root: '0x' + '39'.repeat(32) };
  const wire = {
    ...request, ...pins, status: 'current', checked_at: '2026-12-17T17:19:16.057709Z',
    next_sync_at: '2026-12-18T07:17:00Z', evidence_at: '2026-12-17T07:17:00Z',
    expires_at: '2026-12-18T09:17:00Z', requested_expires_at: '2026-12-18T07:17:00Z',
    attempt_id: '80a229f2ce23fecac855647953a251d1fcd7d055a1fbf93354c40bfed0bfeb8b',
    attempt_status: 'published', attempt_finished_at: '2026-12-17T17:19:15.945468Z',
    source_complete: true, reason_codes: [], transaction_authorized: false, schema_version: 'issuance-check.v1',
    receipt_digest: '0cff0396c81bb883a00c2db928c0c6d790abd1076a86d594296a151ed29d729d',
  };
  const issued = Date.parse('2026-12-17T17:19:16.057Z');
  const transcript = { request, ...pins, issued, finished: issued + 1 };
  assert.equal(matchesTranscript(transcript, wire), true);
  assert.equal(matchesTranscript(transcript, { ...wire, attempt_id: '3'.repeat(64) }), false);
});

test('binds every isolated issuer check to a fresh backend challenge and the exact active release', async () => {
  let previous;
  const current = await checkIssuance(expected, async request => {
    assert.deepEqual(Object.keys(request).sort(), [
      'chain', 'challenge_digest', 'data_version', 'expires_at', 'policy_version',
    ]);
    assert.equal(request.chain, 'sepolia');
    assert.equal(request.data_version, release.data_version);
    assert.equal(request.policy_version, release.policy_version);
    assert.match(request.challenge_digest, /^[a-f0-9]{64}$/);
    previous = responseFor(request);
    return previous.clone();
  });
  assert.equal(current, true);
  assert.equal(await checkIssuance(expected, async () => previous), false);
});

test('a previously active release does not excuse failed, partial, stale or unconfirmed collection', async () => {
  for (const change of [
    { attempt_status: 'started' }, { attempt_status: 'failed' }, { attempt_status: null },
    { attempt_id: null }, { attempt_finished_at: null }, { source_complete: false },
    { attempt_finished_at: '2026-12-18T07:18:00Z' }, { attempt_finished_at: '2026-12-18T11:01:00Z' },
    { reason_codes: ['source_unavailable'] }, { transaction_authorized: true }, { status: 'stop' },
    { data_version: 'f'.repeat(64) }, { policy_version: '0'.repeat(64) }, { root: null },
    { block_hash: '0x' + '2'.repeat(64) }, { challenge_digest: '5'.repeat(64) },
    { checked_at: '2026-12-18T10:59:59Z' }, { checked_at: '2026-12-18T11:01:00Z' },
    { requested_expires_at: '2026-12-18T11:05:00.000001Z' },
    { expires_at: '2026-12-18T11:04:59Z' }, { next_sync_at: '2026-12-18T11:04:59Z' },
    { expires_at: '2026-12-19T11:05:00Z' }, { evidence_at: '2026-12-18T11:00:00.123456Z' },
    { next_sync_at: '2026-12-20T07:17:00Z' }, { unexpected: 'unverified protocol extension' },
  ]) {
    const result = await checkIssuance(expected, request => responseFor(request, change));
    assert.equal(result, false, JSON.stringify(change));
  }
});

test('rejects unavailable, timed-out or inconsistent responses, including an HTTP 200 with a bad checksum', async () => {
  for (const adapter of [
    () => { throw new Error('offline'); },
    () => new Response(null, { status: 503 }),
    () => new Response('bad JSON'),
    async request => {
      const data = await responseFor(request).json();
      return Response.json({ ...data, attempt_id: '9'.repeat(64) });
    },
    () => new Promise(() => {}),
  ]) {
    assert.equal(await checkIssuance({ ...expected, timeoutMs: 25 }, adapter), false);
  }
});

test('fails closed on a blocked event loop even if the HTTP adapter resolves before its timer runs', async () => {
  let now = instant;
  const accepted = await checkIssuance({ ...expected, clock: () => now }, request => {
    now += 6000;
    return responseFor(request);
  });
  assert.equal(accepted, false);
});
