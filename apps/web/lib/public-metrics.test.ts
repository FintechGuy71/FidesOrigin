import { describe, expect, it } from 'vitest';
import audit from '../public/studio/intelligence-snapshot.json';
import stats from '../test/visual/public-stats.json';
import { parsePublicStats, formatMetrics, parseMetricsSnapshot } from './public-metrics.mjs';

describe('public risk intelligence counts', () => {
  it('keeps each EVM address once across lists, both tokens and the session cache', () => {
    const risk_union = {
      methodology: 'evm-address-union-v1', screening: 144, issuer_addresses: 3353,
      issuer_labels: 3391, overlap: 40, total: 3457, issuer_block: 999,
      issuer_root: '0x' + 'ad'.repeat(32), issuer_generated_at: stats.generated_at,
      expires_at: '2026-12-17T17:00:00Z',
    };
    const input = { ...stats, data_version: 'ab'.repeat(32), root: '0x' + 'aa'.repeat(32),
      block_number: 100, risk_union };
    const observed = formatMetrics(input, 147);
    expect(observed.riskAddresses).toBe('144');
    expect(observed.riskUnion?.total).toBe(3457);
    expect(parseMetricsSnapshot(observed)).toEqual(observed);
    for (const bad of [{ total: 3497 }, { overlap: 145 }, { issuer_labels: 2 },
      { screening: 154 }, { issuer_root: 'bad' }, { expires_at: stats.evidence_at }]) {
      expect(formatMetrics({ ...input, risk_union: { ...risk_union, ...bad } }, 147).riskUnion).toBeNull();
    }
  });

  it('keeps review counts and the exact release together through the browser cache', () => {
    const release = {
      official_list_addresses: 129,
      review_required_addresses: 15,
      data_version: audit.sync.version,
      root: '0x' + audit.sync.sanctions_merkle_root_hex,
      block_number: audit.sync.block_number,
    };
    const metrics = formatMetrics({ ...stats, ...release }, 147);
    expect(metrics).toMatchObject({
      officialListAddresses: '129',
      reviewRequiredAddresses: '15',
      release: {
        version: release.data_version,
        root: release.root,
        blockNumber: release.block_number,
      },
    });
    expect(parseMetricsSnapshot(JSON.parse(JSON.stringify(metrics)))).toEqual(metrics);
    expect(() => parseMetricsSnapshot({ ...metrics, officialListAddresses: '144' })).toThrow();
    expect(() => parseMetricsSnapshot({ ...metrics, release: { root: release.root } })).toThrow();
    for (const invalid of [
      { official_list_addresses: 144 },
      { review_required_addresses: null },
      { official_list_addresses: -1, review_required_addresses: 145 },
      { root: '0x' + '0'.repeat(64) },
      { data_version: null },
      { block_number: 0 },
      { block_number: '1' },
      { data_version: 'unknown' },
    ]) {
      expect(() => parsePublicStats({ ...stats, ...release, ...invalid })).toThrow();
    }
  });

  it('does not fabricate review counts or a release hash for a legacy response', () => {
    expect(formatMetrics(stats, 147)).toMatchObject({
      officialListAddresses: null,
      reviewRequiredAddresses: null,
      release: null,
    });
    expect(() => parsePublicStats({ ...stats, official_list_addresses: 129 })).toThrow();
    expect(() => parsePublicStats({ ...stats, block_number: 123 })).toThrow();
  });

  it('reconciles the published audit, dated release and per-source evidence', () => {
    const counts = parsePublicStats({
      ...audit,
      generated_at: audit.observed_at,
      monitored_transactions: 0,
      blocked_today: 0,
    });
    expect(counts.risk_addresses_total).toBe(audit.risk_addresses_total);
    expect(Date.parse(audit.sync.activated_at)).toBeLessThanOrEqual(Date.parse(audit.observed_at));
    expect(audit.sync.version).toMatch(/^[a-f0-9]{64}$/);
    expect(audit.sync.review_required).toBeLessThanOrEqual(counts.sanctions_addresses);
    for (const [key, source] of Object.entries(audit.sync.source_evidence)) {
      expect(source.count).toBe(
        key === 'scam_sniffer'
          ? counts.archive.address_count
          : counts.sources[key as keyof typeof counts.sources]
      );
      expect(source.membership_sha256).toMatch(/^[a-f0-9]{64}$/);
      expect(Date.parse(source.observed_at)).toBeLessThanOrEqual(
        Date.parse(audit.sync.activated_at)
      );
    }
    expect(Object.keys(audit.sync.source_evidence).sort()).toEqual(
      Object.keys(audit.sources).sort()
    );
    expect(Object.keys(audit.sha256).sort()).toEqual(
      [...Object.keys(audit.sources), 'union', 'sanctions'].sort()
    );
    for (const digest of Object.values(audit.sha256)) expect(digest).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(audit)).not.toMatch(/0x[a-f0-9]{40}/i);
  });

  it('refuses tagged v1 counts and sessions that include archived phishing addresses', () => {
    const prior = {
      ...stats,
      methodology: 'sepolia-tagged-v1',
      risk_addresses_total: 2674,
      phishing_addresses: 2530,
      sources: { ...stats.sources, scam_sniffer: 2530 },
    };
    expect(() => parsePublicStats(prior)).toThrow();
  });

  it('rejects the legacy unfiltered table count even if it has a timestamp', () => {
    expect(() =>
      parsePublicStats({
        risk_addresses_total: 5364,
        risk_addresses_high: 276,
        monitored_transactions: 0,
        blocked_today: 0,
        generated_at: stats.generated_at,
      })
    ).toThrow();
  });

  it('shows the archive separately from attributed addresses and keeps the dates distinct', () => {
    const result = formatMetrics(stats, 147);
    expect(result).toMatchObject({
      riskAddresses: '144',
      onchainProfiles: '147',
      sanctionsAddresses: '144',
      phishingAddresses: '0',
      overlapAddresses: '0',
      sources: { ofac: '127', uksl: '6', opensanctions: '144', scam_sniffer: '0' },
      archive: {
        addressCount: '2,530',
        updatedAt: stats.archive.updated_at,
        checkedAt: stats.archive.checked_at,
        sha256: stats.archive.sha256,
      },
      evidenceAt: stats.evidence_at,
      expiresAt: stats.expires_at,
      generatedAt: stats.generated_at,
    });
    expect(
      formatMetrics({ ...stats, archive: { ...stats.archive, checked_at: null } }, 0).archive
        .checkedAt
    ).toBeNull();
  });

  it('normalizes an offset timestamp before the website labels it UTC', () => {
    const result = formatMetrics({ ...stats, generated_at: '2026-12-18T00:38:00+08:00' }, 147);
    expect(result.generatedAt).toBe('2026-12-17T16:38:00.000Z');
  });

  it.each([
    { methodology: 'legacy' },
    { archive: undefined },
    { archive: { ...stats.archive, source: 'unknown' } },
    { archive: { ...stats.archive, status: 'current' } },
    { archive: { ...stats.archive, updated_at: '2024-02-31T00:00:00Z' } },
    { archive: { ...stats.archive, checked_at: '2023-12-31T00:00:00Z' } },
    { archive: { ...stats.archive, address_count: 0 } },
    { archive: { ...stats.archive, address_count: -1 } },
    { archive: { ...stats.archive, checked_at: stats.generated_at } },
    { archive: { ...stats.archive, checked_at: null, updated_at: stats.generated_at } },
    { archive: { ...stats.archive, sha256: 'invalid' } },
    { evidence_at: undefined },
    { expires_at: stats.evidence_at },
    { generated_at: stats.archive.updated_at },
    {
      risk_addresses_total: 2674,
      phishing_addresses: 2530,
      sources: { ...stats.sources, scam_sniffer: 2530 },
    },
    { generated_at: undefined },
    { generated_at: '2026-02-31T00:00:00Z' },
    { generated_at: '2026-12-16' },
    { sanctions_addresses: 143, risk_addresses_total: 2673 },
    { sanctions_addresses: 300, risk_addresses_total: 2830 },
    { risk_addresses_total: '2674' },
    { risk_addresses_total: 2675 },
    { overlap_addresses: 145, risk_addresses_total: 2529 },
    { sources: { ...stats.sources, scam_sniffer: 2500 } },
    { sources: { ...stats.sources, ofac: 0.5 } },
    { sources: { ...stats.sources, uksl: -1 } },
    { monitored_transactions: null },
    { blocked_today: Number.MAX_SAFE_INTEGER + 1 },
    { risk_addresses_high: 2675 },
  ])('rejects malformed or inconsistent statistics %j', (patch) => {
    expect(() => parsePublicStats({ ...stats, ...patch })).toThrow();
  });

  it('rechecks the methodology and all counts before reusing cached or exported figures', () => {
    const snapshot = formatMetrics(stats, 147);
    expect(parseMetricsSnapshot(snapshot)).toEqual(snapshot);
    expect(() => parseMetricsSnapshot({ ...snapshot, methodology: 'sepolia-tagged-v1' })).toThrow();
    expect(() => parseMetricsSnapshot({ ...snapshot, archive: undefined })).toThrow();
    expect(() =>
      parseMetricsSnapshot({ ...snapshot, archive: { ...snapshot.archive, addressCount: '2.530' } })
    ).toThrow();
    expect(() => parseMetricsSnapshot({ ...snapshot, riskAddresses: '5,364' })).toThrow();
    expect(() => parseMetricsSnapshot({ ...snapshot, methodology: undefined })).toThrow();
    expect(() => parseMetricsSnapshot({ ...snapshot, onchainProfiles: '147.5' })).toThrow();
    expect(() => parseMetricsSnapshot({ ...snapshot, generatedAt: '' })).toThrow();
    expect(() => formatMetrics(stats, -1)).toThrow();
  });
});
