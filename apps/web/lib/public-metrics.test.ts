import { describe, expect, it } from 'vitest';
import stats from '../test/visual/public-stats.json';
import { parsePublicStats, formatMetrics, parseMetricsSnapshot } from './public-metrics.mjs';

describe('public risk intelligence counts', () => {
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

  it('displays the union, overlapping sources and the original observation time', () => {
    const result = formatMetrics(
      { ...stats, risk_addresses_total: 2670, overlap_addresses: 4 },
      147
    );
    expect(result).toMatchObject({
      riskAddresses: '2,670',
      onchainProfiles: '147',
      sanctionsAddresses: '144',
      phishingAddresses: '2,530',
      overlapAddresses: '4',
      sources: { ofac: '127', uksl: '5', opensanctions: '144', scam_sniffer: '2,530' },
      generatedAt: stats.generated_at,
    });
  });

  it('normalizes an offset timestamp before the website labels it UTC', () => {
    const result = formatMetrics({ ...stats, generated_at: '2026-12-17T00:38:00+08:00' }, 147);
    expect(result.generatedAt).toBe('2026-12-16T16:38:00.000Z');
  });

  it.each([
    { methodology: 'legacy' },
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
    expect(() => parseMetricsSnapshot({ ...snapshot, riskAddresses: '5,364' })).toThrow();
    expect(() => parseMetricsSnapshot({ ...snapshot, methodology: undefined })).toThrow();
    expect(() => parseMetricsSnapshot({ ...snapshot, onchainProfiles: '147.5' })).toThrow();
    expect(() => parseMetricsSnapshot({ ...snapshot, generatedAt: '' })).toThrow();
    expect(() => formatMetrics(stats, -1)).toThrow();
  });
});
