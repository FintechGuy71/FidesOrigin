import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FidesOriginClient, isSafe, verifyScreeningDigest } from './index';

const address = '0x1111111111111111111111111111111111111111';
const asset = '0x2222222222222222222222222222222222222222';
const intent = { chain: 'sepolia', asset, operation: 'transfer' } as const;
const screening = {
  ...intent,
  list_status: 'unknown',
  quality: 'stale',
  action: 'review',
  policy_version: 'policy-1',
  data_version: 'data-2',
  sources: ['registry'],
  reason_codes: ['stale_evidence'],
  evidence_at: '2026-01-01T00:00:00Z',
  evaluated_at: '2026-01-03T00:00:00Z',
  read_at: '2026-01-03T00:01:00Z',
  transaction_authorized: false,
  block_number: 52,
  block_hash: '0x' + '33'.repeat(32),
  root: '0x' + '44'.repeat(32),
  decision_id: '0136d490-9282-4738-a337-9d01392d19ba',
};
const result = {
  address,
  chain: 'sepolia',
  known_address: true,
  confidence: 0.9,
  risk_score: 20,
  risk_level: 'LOW',
  risk_factors: [],
  screening,
};

const noMatch = {
  ...screening,
  address,
  schema_version: 'screening.v1',
  operation: 'screen',
  asset: null,
  list_status: 'no_match',
  quality: 'valid',
  action: 'allow',
  covered_sources: ['hmt', 'ofac', 'openSanctions'],
  sources: [],
  reason_codes: [],
  degraded: false,
  registry_flag: false,
  evidence_at: '2026-01-02T01:00:00Z',
  expires_at: '2026-01-03T01:00:00Z',
};

// Recompute a wire digest independently, including for deliberately invalid field combinations.
function decision(change: Record<string, unknown> = {}) {
  const payload = JSON.parse(JSON.stringify({
    ...noMatch, risk_score: '20.0', known_address: true, community_listed: false,
    triggered_rule_ids: [], registry_read_at: noMatch.evaluated_at, ...change,
  }));
  const canonical = JSON.stringify(payload, (_key, value) =>
    !value || typeof value !== 'object' || Array.isArray(value) ? value :
      Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])));
  return { ...payload, decision_digest: createHash('sha256').update(canonical).digest('hex') };
}

function issuerRow() {
  const chain = 'ethereum';
  const base = decision({ chain });
  const sha256 = 'ab'.repeat(32);
  const expires_at = noMatch.expires_at;
  const at = noMatch.evaluated_at;
  const label = { address, asset: 'USDC', tx: '0x' + '01'.repeat(32), idx: 0, block: 95 };
  const root = '0x' + createHash('sha256')
    .update('\x00FidesOrigin:issuer:v1:eip155:1:' + label.asset, 'ascii')
    .update(Buffer.from(address.slice(2) + label.tx.slice(2), 'hex'))
    .update(Buffer.alloc(4)).digest('hex');
  const issuer = {
    policy_version: 'issuer-review-75.v1', assets: [label.asset], root, sha256, expires_at,
    valid_until: expires_at, base_decision_id: base.decision_id, base_decision_digest: base.decision_digest,
    base_risk_score: base.risk_score, base_action: base.action,
  };
  const evidence = {
    chain: 'eip155:1', address, generated: at, sha256, coverage: { end: 100, latest: at },
    stale: false, transaction_authorized: false,
    issuer_labels: {
      schema: 1, chain: 'eip155:1', active: 1, addresses: 1, usdc: 1, usdt: 0, as_of_block: 100, root, expires_at,
      anchor: {
        chain: 'eip155:11155111', contract: '0x5ad0a4ebfb918a06e9ae2eeb6761aa6872c467a7',
        block: 77, source_block: 99, valid_until: expires_at,
      },
    },
    labels: [{ ...label, code: 'ISSUER_RESTRICTED', action: 'REVIEW', state_block: 100, proof: [] }],
    events: [{ ...label, at, block_hash: '0x' + '55'.repeat(32), kind: 'restricted' }],
    statuses: [{ address, asset: label.asset, block: 100, at, hash: '0x' + '44'.repeat(32), restricted: true }],
  };
  return {
    ...result, chain, risk_score: 75, risk_level: 'MEDIUM', risk_factors: [{ name: 'issuer_restricted' }],
    screening: decision({ chain, issuer, action: 'review', risk_score: '75', reason_codes: ['issuer_restricted'] }),
    issuer_screening: { status: 'match', risk_score: 75, action: 'review', transaction_authorized: false, evidence },
  };
}

describe('screening evidence', () => {
  const client = new FidesOriginClient({ baseUrl: 'https://example.test' });
  const fetch = vi.fn();
  beforeEach(() => {
    fetch.mockReset();
    vi.stubGlobal('fetch', fetch);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('keeps issuer evidence, the original digest and one gateway score through all HTTP interfaces', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-03T00:30:00Z'));
    const row = issuerRow();
    const opts = { chain: 'ethereum', operation: 'screen' } as const;
    for (const payload of [row, row, { results: [row] }, { results: [row] }]) {
      fetch.mockResolvedValueOnce(Response.json(payload));
    }
    const raw = await client.checkRisk({ chainId: 1, address });
    const single = await client.checkAddress(address, opts);
    const rawBatch = await client.batchCheckRisk({ chainId: 1, addresses: [address] });
    const batch = await client.checkBatchAddresses({ ...opts, addresses: [address] });
    for (const item of [raw, rawBatch.results[0]]) expect(item.issuer_screening).toEqual(row.issuer_screening);
    for (const profile of [single, batch.results[0]]) {
      expect(profile.issuerScreening).toEqual(row.issuer_screening);
      expect(profile.risk.score).toBe(75);
      expect(profile.flags).toEqual(['issuer_restricted']);
      expect(profile.screening?.issuer?.base_decision_digest).toBe(decision({ chain: opts.chain }).decision_digest);
      expect(verifyScreeningDigest(profile.screening)).toBe(true);
      expect(isSafe(profile)).toBe(false);
    }
  });

  it('binds issuer evidence to the Ethereum decision and never lets it authorize a transaction', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-03T00:30:00Z'));
    const row = issuerRow();
    const { evidence } = row.issuer_screening;
    const invalid = [
      { ...evidence, address: asset },
      { ...evidence, chain: 'eip155:11155111' },
      { ...evidence, stale: true },
      { ...evidence, transaction_authorized: true },
      { ...evidence, sha256: 'bc'.repeat(32) },
      { ...evidence, labels: [{ ...evidence.labels[0], asset: 'USDT' }] },
      { ...evidence, labels: [{ ...evidence.labels[0], idx: 1 }] },
      { ...evidence, labels: [{ ...evidence.labels[0], tx: '0x' + '04'.repeat(32) }] },
      { ...evidence, labels: [{ ...evidence.labels[0], proof: [noMatch.root] }] },
      { ...evidence, issuer_labels: { ...evidence.issuer_labels, root: noMatch.root } },
    ];
    for (const data of invalid) {
      fetch.mockResolvedValueOnce(Response.json({ ...row, issuer_screening: { ...row.issuer_screening, evidence: data } }));
      const profile = await client.checkAddress(address, { chain: 'ethereum' });
      expect(profile.errorCode).toBe('invalid_issuer_evidence');
      expect(profile.issuerScreening).toBeUndefined();
      expect(isSafe(profile)).toBe(false);
    }
    const base = { ...result, chain: 'ethereum', screening: decision({ chain: 'ethereum' }) };
    const block = decision({ chain: 'ethereum', action: 'block', list_status: 'match', risk_score: '95' });
    fetch.mockResolvedValueOnce(Response.json({ ...row, risk_score: 95, risk_level: 'CRITICAL', screening: block }));
    const blocked = await client.checkAddress(address, { chain: 'ethereum' });
    expect(blocked.screening?.action).toBe('block');
    expect(blocked.errorCode).toBe('invalid_issuer_evidence');
    expect(blocked.issuerScreening).toBeUndefined();
    const noHit = {
      ...row.issuer_screening, status: 'no_match', risk_score: null, action: null,
      evidence: { ...evidence, labels: [], statuses: [], events: [] },
    };
    fetch.mockResolvedValueOnce(Response.json({ ...base, issuer_screening: row.issuer_screening }));
    expect(isSafe(await client.checkAddress(address, { chain: 'ethereum' }))).toBe(false);
    fetch.mockResolvedValueOnce(Response.json({
      ...base, issuer_screening: { ...noHit, evidence: { ...noHit.evidence, statuses: evidence.statuses } },
    }));
    expect(isSafe(await client.checkAddress(address, { chain: 'ethereum' }))).toBe(false);
    fetch.mockResolvedValueOnce(Response.json({ ...base, issuer_screening: noHit }));
    const current = await client.checkAddress(address, { chain: 'ethereum' });
    expect(isSafe(current)).toBe(true);
    expect(isSafe({ ...current, issuerScreening: {
      transaction_authorized: false, status: 'unavailable', evidence: null, action: null, risk_score: null,
    } })).toBe(false);
    if (current.issuerScreening?.evidence) current.issuerScreening.evidence.issuer_labels.anchor.valid_until = evidence.generated;
    expect(isSafe(current)).toBe(false);
  });

  it('requires the latest restriction and a current matching state for each ETH issuer proof', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-03T00:30:00Z'));
    const row = issuerRow();
    const { evidence } = row.issuer_screening;
    const state = evidence.statuses[0];
    const restricted = evidence.events[0];
    const release = { ...restricted, idx: 1, kind: 'released', tx: '0x' + '03'.repeat(32) };
    const changes = [
      { statuses: [] }, { statuses: [state, state] }, { events: [] }, { events: [restricted, restricted] },
      { events: [release, restricted] }, { events: [restricted, { ...release, block: 96 }] },
      { events: [{ ...restricted, block: 101 }] }, { events: [{ ...restricted, at: '2026-01-03T00:10:00Z' }] },
      { statuses: [{ ...state, restricted: false }] }, { statuses: [{ ...state, block: 99 }] },
      { statuses: [{ ...state, at: '2026-01-01T20:30:00Z' }] },
      { coverage: { end: 100, latest: '2026-01-02T21:00:00Z' } }, { coverage: { end: 100 } },
    ];
    for (const change of changes) {
      fetch.mockResolvedValueOnce(Response.json({
        ...row, issuer_screening: { ...row.issuer_screening, evidence: { ...evidence, ...change } },
      }));
      const profile = await client.checkAddress(address, { chain: 'ethereum' });
      expect(profile.errorCode).toBe('invalid_issuer_evidence');
      expect(profile.issuerScreening).toBeUndefined();
      expect(profile.risk.level).toBe('unknown');
    }
  });

  it('rejects orphan events and checks a release by block and log index even in cached no-matches', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-03T00:30:00Z'));
    const { evidence } = issuerRow().issuer_screening;
    const restricted = evidence.events[0];
    const release = { ...restricted, idx: 1, kind: 'released', tx: '0x' + '03'.repeat(32) };
    const released = { ...evidence.statuses[0], restricted: false };
    const check = async (events: typeof evidence.events, statuses: typeof evidence.statuses) => {
      fetch.mockResolvedValueOnce(Response.json({
        ...result, chain: 'ethereum', screening: decision({ chain: 'ethereum' }),
        issuer_screening: {
          status: 'no_match', transaction_authorized: false, action: null, risk_score: null,
          evidence: { ...evidence, events, statuses, labels: [] },
        },
      }));
      return client.checkAddress(address, { chain: 'ethereum' });
    };
    expect(isSafe(await check([restricted], []))).toBe(false);
    expect(isSafe(await check([restricted], [released]))).toBe(false);
    expect(isSafe(await check([], [released]))).toBe(false);
    expect(isSafe(await check([release], [{ ...released, at: '2026-01-01T20:30:00Z' }]))).toBe(false);
    const profile = await check([release, restricted], [released]);
    expect(isSafe(profile)).toBe(true);
    profile.issuerScreening?.evidence?.events.shift();
    expect(isSafe(profile)).toBe(false);
  });

  it('keeps the covered no-match separate from a community-listed profile', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-03T00:30:00Z'));
    const data = decision({
      community_listed: true, action: 'review',
      reason_codes: ['risk_signals'], extra_metadata: { source: 'example' },
    });
    fetch.mockResolvedValueOnce(Response.json({ ...result, known_address: undefined, screening: data }));
    const response = await client.checkAddress(address, { chain: 'sepolia' });
    expect(response.screening).toEqual(data);
    expect(response.knownAddress).toBe(true);
    expect(isSafe(response)).toBe(false);
  });

  it('checks the Python screening.v1 digest offline before using the decision', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-03T00:30:00Z'));
    const original = {
      ...noMatch,
      decision_digest: 'd839acf90f674e6262def6aea94de301c87f63ad0f0dd20cc0be0f0704596b03',
    };
    expect(verifyScreeningDigest(original)).toBe(true);
    const tampered = { ...original, data_version: 'data-3' };
    expect(verifyScreeningDigest(tampered)).toBe(false);
    fetch.mockResolvedValueOnce(Response.json({ ...result, screening: tampered }));
    const response = await client.checkAddress(address, { chain: 'sepolia' });
    expect(response.errorCode).toBe('digest_mismatch');
    expect(isSafe(response)).toBe(false);
  });

  it('uses source coverage for no_match and never renews it at read time', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-03T00:30:00Z'));
    const complete = decision();
    fetch.mockResolvedValueOnce(Response.json({ ...result, screening: complete }));
    const current = await client.checkAddress(address, { chain: 'sepolia', operation: 'screen' });
    expect(current.screening).toEqual(complete);
    expect(isSafe(current)).toBe(true);
    vi.setSystemTime(new Date(noMatch.expires_at));
    expect(isSafe(current)).toBe(false);
    fetch.mockResolvedValueOnce(Response.json({ ...result, screening: complete }));
    const expired = await client.checkAddress(address, { chain: 'sepolia', operation: 'screen' });
    expect(expired.screening).toMatchObject({
      list_status: 'unknown', quality: 'stale', action: 'review',
    });
    expect(isSafe(expired)).toBe(false);
  });

  it('downgrades an allow missing its digest even when the profile is low risk', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-03T00:30:00Z'));
    for (const data of [noMatch, { ...decision(), decision_digest: undefined }]) {
      fetch.mockResolvedValueOnce(Response.json({ ...result, screening: data }));
      const response = await client.checkAddress(address, { chain: 'sepolia' });
      expect(response.screening?.action).toBe('review');
      expect(isSafe(response)).toBe(false);
    }
  });

  it('checks score, chain, address and the digest again on cached safety checks', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-03T00:30:00Z'));
    const complete = decision();
    fetch.mockResolvedValueOnce(Response.json({ ...result, screening: complete }));
    const response = await client.checkAddress(address, { chain: 'sepolia' });
    expect(isSafe(response)).toBe(true);
    expect(isSafe({ ...response, address: asset })).toBe(false);
    expect(isSafe({ ...response, chain: 'ethereum' })).toBe(false);
    expect(isSafe({ ...response, risk: { ...response.risk, score: 10 } })).toBe(false);
    expect(isSafe({ ...response, screening: { ...complete, data_version: 'changed' } })).toBe(false);
    expect(isSafe({ ...response, screening: { ...complete, decision_digest: undefined } })).toBe(false);
    expect(isSafe({ ...response, screening: decision({ known_address: false }) })).toBe(false);
  });

  it.each([
    { address: asset }, { covered_sources: [] }, { data_version: null }, { policy_version: null },
    { block_hash: null }, { root: null }, { expires_at: null }, { registry_flag: true },
    { degraded: true }, { sources: ['ofac'] }, { schema_version: 'other' },
    { address: undefined }, { risk_score: undefined }, { risk_score: '21.0' }, { risk_score: 20 },
    { risk_score: '2e1' }, { schema_version: undefined }, { degraded: undefined }, { degraded: null },
    { registry_flag: null }, { registry_flag: undefined }, { community_listed: true },
    { community_listed: null }, { community_listed: undefined }, { block_number: 0 },
    { covered_sources: ['ofac', 'hmt'] }, { covered_sources: ['openSanctions', 'ofac'] },
    { covered_sources: ['openSanctions', 'hmt', 'hmt'] },
    { evidence_at: '2026-01-03T00:33:00Z' }, { read_at: '2026-01-03T00:31:00Z' },
    { expires_at: '2026-01-03T05:00:00Z' }, { triggered_rule_ids: [4] },
  ])('refuses an allow despite a matching digest for %o', async (change) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-03T00:30:00Z'));
    fetch.mockResolvedValueOnce(Response.json({ ...result, screening: decision(change) }));
    const response = await client.checkAddress(address, { chain: 'sepolia' });
    expect(isSafe(response)).toBe(false);
    expect(response.screening?.action).not.toBe('allow');
  });

  it('preserves a review decision when community data is unavailable', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-03T00:30:00Z'));
    const data = decision({
      action: 'review', reason_codes: ['community_unavailable'], community_listed: null, degraded: true,
    });
    fetch.mockResolvedValueOnce(Response.json({ ...result, screening: data }));
    const response = await client.checkAddress(address, { chain: 'sepolia' });
    expect(response.screening).toEqual(data);
    expect(isSafe(response)).toBe(false);
  });

  it('downgrades individual batch rows with errors, high scores or a mismatched outer score', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-03T00:30:00Z'));
    const rows = [
      { ...result, screening: decision(), error_code: 'timeout' },
      { ...result, screening: decision(), risk_score: 19 },
      { ...result, screening: decision({ risk_score: '80.0' }), risk_score: 80 },
      { ...result, screening: decision() },
    ];
    fetch.mockResolvedValueOnce(Response.json({ results: rows.map((row, index) => ({ ...row, index })) }));
    const batch = await client.checkBatchAddresses({ chain: 'sepolia', addresses: rows.map(() => address) });
    expect(batch.results.map(row => row.screening?.action)).toEqual(['review', 'review', 'review', 'allow']);
    expect(batch.results.map(isSafe)).toEqual([false, false, false, true]);
  });

  it('keeps original batch indexes, duplicate addresses, timeouts and missing rows', async () => {
    const addresses = [address, asset, address];
    fetch.mockResolvedValueOnce(Response.json({
      results: [
        {
          ...result, index: 2, risk_level: 'UNKNOWN', error_code: 'timeout', known_address: false,
          screening: {
            ...screening, quality: 'unavailable', reason_codes: ['timeout'], evidence_at: null,
          },
        },
        { ...result, index: 0 },
      ],
    }));
    const batch = await client.checkBatchAddresses({ ...intent, addresses });
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({
      addresses, operation: 'transfer', asset, chainId: 11155111,
    });
    expect(batch.results).toMatchObject([
      { index: 0, address, screening },
      { index: 1, address: asset, errorCode: 'missing_result', risk: { level: 'unknown' } },
      { index: 2, address, errorCode: 'timeout', screening: { reason_codes: ['timeout'] } },
    ]);
    expect(batch.failed).toEqual([asset, address]);
  });

  it.each([
    ['scope_mismatch', { ...result, chain: 'ethereum' }],
    ['scope_mismatch', { ...result, address: asset }],
    ['scope_mismatch', { ...result, screening: { ...screening, chain: 'ethereum' } }],
    ['scope_mismatch', { ...result, screening: { ...screening, asset: 'native' } }],
    ['scope_mismatch', { ...result, screening: { ...screening, operation: 'screen' } }],
    ['invalid_screening', { ...result, screening: { ...screening, transaction_authorized: true } }],
    ['screening_unavailable', { ...result, screening: undefined }],
  ])('returns unknown without using foreign evidence (%s)', async (errorCode, payload) => {
    fetch.mockResolvedValueOnce(Response.json(payload));
    const assessment = await client.checkAddress(address, intent);
    expect(assessment).toMatchObject({
      address,
      chain: 'sepolia',
      assessedAt: null,
      errorCode,
      risk: { level: 'unknown', confidence: null },
      screening: {
        ...intent,
        list_status: 'unknown',
        quality: 'unavailable',
        action: 'review',
        reason_codes: [errorCode],
        evidence_at: null,
        transaction_authorized: false,
      },
    });
    expect(isSafe(assessment)).toBe(false);
  });

  it.each([
    { asset, operation: 'transfer' as const },
    { chain: 'sepolia' as const, operation: 'transfer' as const },
    { ...intent, asset: 'invalid-asset' },
  ])('rejects incomplete or invalid transfer scope before sending a request', async (options) => {
    fetch.mockResolvedValueOnce(Response.json(result));
    await expect(client.checkAddress(address, options)).rejects.toMatchObject({
      code: expect.stringMatching(/INVALID_CHAIN_ID|BAD_REQUEST|INVALID_ADDRESS/),
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('preserves the decision and evidence times, even for a low profile score', async () => {
    fetch.mockResolvedValueOnce(Response.json(result));
    const assessment = await client.checkAddress(address, intent);
    const url = new URL(fetch.mock.calls[0][0]);
    expect(Object.fromEntries(url.searchParams.entries())).toEqual(intent);
    expect(assessment.screening).toEqual(screening);
    expect(assessment.assessedAt).toBe(screening.evaluated_at);
    expect(isSafe(assessment)).toBe(false);
  });
});
