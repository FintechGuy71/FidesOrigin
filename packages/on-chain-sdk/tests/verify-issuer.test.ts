import { expect, it } from 'vitest';
import { decisionDigest } from '../../../apps/api/lib/decision.js';
import { checkSnapshot, renewalIdentity, renewalAssessment } from '../scripts/issuer-renewal.mjs';

const token = '0x' + '11'.repeat(20);
const address = '0x' + '22'.repeat(20);
const root = '0x' + '33'.repeat(32);
const release = '44'.repeat(32);
const membership = '55'.repeat(32);
const probe = { address, asset: 'USDC', tx: '0x' + '66'.repeat(32), idx: 1 };
const label = { ...probe, proof: [] };
const now = Math.floor(Date.now() / 1000);
const until = new Date((now + 3600) * 1000).toISOString();
const anchor = { block: 50, source_block: 100, valid_until: until };
const generated = new Date((now - 10) * 1000).toISOString();
const summary = { active: 5, addresses: 4, as_of_block: 105, anchor, root, expires_at: until };
const evidence = {
  address, generated, sha256: release, issuer_labels: summary, labels: [label],
  transaction_authorized: false, stale: false,
};
const query = { token, address, evidence };
const run = '12345';
const baseVersion = '77'.repeat(32);
const policyVersion = '88'.repeat(32);
const manifest = {
  run_id: run, sha256: release, issuer_probe: { ...probe, block: 10 }, issuer_labels: summary,
  membership: { sha256: membership, file: `membership-${membership}.json.gz`, size: 500 },
  transaction_authorized: false,
};

it('binds a renewal to the public sample, never an arbitrary address or a neighbouring run', () => {
  const env = { RENEWAL_RUN: run, RENEWAL_PROBE: JSON.stringify(probe) };
  expect(renewalIdentity(manifest, env)).toEqual({
    run, membership, active: 5, addresses: 4, probe, anchorBlock: 50,
  });
  expect(() => renewalIdentity(manifest, { RENEWAL_RUN: '12346' })).toThrow();
  for (const invalid of [null, [], { ...probe, idx: 2 }, { ...probe, url: '' }]) {
    expect(() => renewalIdentity(manifest, { RENEWAL_PROBE: JSON.stringify(invalid) })).toThrow();
  }
  expect(() => renewalIdentity({ ...manifest, membership: { sha256: membership } }, {})).toThrow();
});

it('rejects another commitment even when its root is unchanged', () => {
  const expiry = BigInt(now + 3600);
  expect(() => checkSnapshot([root, 100n, expiry, 5n], summary)).not.toThrow();
  for (const invalid of [[root, 99n, expiry, 5n], [root, 100n, expiry + 1n, 5n], [root, 100n, expiry, 4n]]) {
    expect(() => checkSnapshot(invalid, summary)).toThrow();
  }
});

function fixture() {
  const decision = {
    schema_version: 'screening.v1', address, asset: token, chain: 'ethereum', operation: 'screen',
    quality: 'valid', degraded: false, policy_version: policyVersion, expires_at: until,
    action: 'block', risk_score: '100', reason_codes: ['issuer_restricted'], transaction_authorized: false,
    issuer: { root, sha256: release, assets: ['USDC'], base_action: 'block', base_risk_score: '100.0',
      valid_until: until, expires_at: until },
  };
  return {
    observed: {
      address, chain: 'ethereum', risk_score: 100,
      screening: { ...decision, decision_digest: decisionDigest(decision) },
      issuer_screening: { status: 'match', transaction_authorized: false, evidence, risk_score: 75, action: 'review' },
    },
    stats: {
      data_version: baseVersion, expires_at: until,
      risk_union: { methodology: 'evm-address-union-v1', screening: 2, issuer_root: root,
        issuer_block: 105, issuer_generated_at: generated, expires_at: until },
    },
  };
}

it('preserves a stronger decision and validates the real gateway checksum', () => {
  const { observed, stats } = fixture();
  expect(renewalAssessment(query, label, observed, stats)).toEqual({
    screening: 2, baseVersion, baseScore: 100, baseAction: 'block',
    observedAction: 'block', observedAt: expect.any(Number),
    quality: 'valid', degraded: false, policyVersion, reasonCodes: ['issuer_restricted'],
    issuerBlock: 105, issuerGenerated: generated,
  });
  observed.screening.decision_digest = '00'.repeat(32);
  expect(() => renewalAssessment(query, label, observed, stats)).toThrow();
  const { decision_digest, ...fields } = observed.screening;
  fields.action = 'review';
  observed.screening = { ...fields, decision_digest: decisionDigest(fields) };
  expect(() => renewalAssessment(query, label, observed, stats)).toThrow();
});

it('rejects stale website statistics or unscoped evidence', () => {
  const { observed, stats } = fixture();
  expect(() => renewalAssessment(query, label, observed, { ...stats, expires_at: 'invalid' })).toThrow();
  expect(() => renewalAssessment(query, { ...label, idx: 5 }, observed, stats)).toThrow();
});

it('retains chain_not_covered and a previous valid heartbeat for the same root', () => {
  const { observed, stats } = fixture();
  const { decision_digest, ...fields } = observed.screening;
  const decision = {
    ...fields, quality: 'unavailable', degraded: true, list_status: 'unknown',
    reason_codes: ['chain_not_covered', 'issuer_restricted'],
    expires_at: null, data_version: null, block_number: null, root: null,
    action: 'review', risk_score: '75', issuer: { ...fields.issuer, base_risk_score: '0.0', base_action: 'review' },
  };
  const row = { ...observed, risk_score: 75, screening: { ...decision, decision_digest: decisionDigest(decision) } };
  const previous = new Date((now - 1200) * 1000).toISOString();
  stats.risk_union.issuer_block = 101;
  stats.risk_union.issuer_generated_at = previous;
  expect(renewalAssessment(query, label, row, stats)).toMatchObject({
    quality: 'unavailable', degraded: true, reasonCodes: decision.reason_codes, policyVersion,
    issuerBlock: 101, issuerGenerated: previous,
  });
  for (const invalid of [{ issuer_root: 'other' }, { issuer_block: 105 },
    { issuer_generated_at: new Date((now - 10801) * 1000).toISOString() }]) {
    const report = { ...stats, risk_union: { ...stats.risk_union, ...invalid } };
    expect(() => renewalAssessment(query, label, row, report)).toThrow();
  }
});

it('rejects a stale or unaccountably degraded decision even with a correct digest', () => {
  const { observed, stats } = fixture();
  const { decision_digest, ...fields } = observed.screening;
  for (const invalid of [{ quality: 'stale' }, { degraded: true }, { expires_at: generated }]) {
    const decision = { ...fields, ...invalid };
    observed.screening = { ...decision, decision_digest: decisionDigest(decision) };
    expect(() => renewalAssessment(query, label, observed, stats)).toThrow();
  }
});

it('requires the exact matching website release and heartbeat after activation', () => {
  const { observed, stats } = fixture();
  const website = { ...manifest, stale: false };
  expect(() => renewalAssessment(query, label, observed, stats, website)).not.toThrow();
  for (const invalid of [{ sha256: 'different' }, { stale: true },
    { issuer_labels: { ...summary, anchor: { ...anchor, source_block: 99 } } }]) {
    expect(() => renewalAssessment(query, label, observed, stats, { ...website, ...invalid })).toThrow();
  }
  stats.risk_union.issuer_block = 101;
  stats.risk_union.issuer_generated_at = new Date((now - 1200) * 1000).toISOString();
  expect(() => renewalAssessment(query, label, observed, stats, website)).toThrow();
});
