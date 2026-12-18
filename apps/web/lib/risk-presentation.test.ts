import { describe, expect, it } from 'vitest';
import {
  formatRiskTags,
  getRiskBadgeKind,
  riskFactorLabel,
  riskTagLabel,
} from './risk-presentation';

describe('risk presentation safety', () => {
  it('treats stored list markers and source tags as historical context only', () => {
    // Backend fallback markers and the list-source vocabulary in data-sync/src/riskGrading.js.
    for (const tag of [
      'sanctioned',
      'OFAC',
      'sdn',
      'STATIC_SNAPSHOT',
      'OFAC_SDN',
      'OFAC_SDN_ADVANCED',
      'OFAC_SDN_ADVANCED_STATIC',
      'OFAC_SDN_FALLBACK',
      'HMT_OFSI',
      'HMT_OFSI_STATIC',
      'OPEN_SANCTIONS',
      'OPEN_SANCTIONS_STATIC',
      'STATIC_CACHE',
      'LOCAL_CACHE',
      'Chainalysis',
      'INTERNAL',
      'ofac_sdn_advanced',
      ' SANCTIONED ',
      'hmt',
      'openSanctions',
    ]) {
      expect(riskTagLabel('en', tag)).toBe('Historical risk tag (cannot confirm list membership)');
    }
  });

  it('keeps the archive attribution and removes its duplicated scam category', () => {
    expect(formatRiskTags('en', ['scam', 'SCAM_SNIFFER', 'customer-note'])).toBe(
      'Scam Sniffer archive, customer-note'
    );
  });

  it('preserves unrelated tags and custom descriptions even when they mention a source', () => {
    for (const tag of [
      'scam',
      'entity:OFAC',
      'country:IR',
      'customer-ofac-review',
      'not-sanctioned',
    ]) {
      expect(riskTagLabel('cn', tag)).toBe(tag);
    }
    const description = 'OFAC_SDN_ADVANCED requires a separate review';
    expect(riskFactorLabel('en', { name: 'operator_note', description })).toBe(description);
  });

  it('collapses the labels only for display and keeps the original wire tags untouched', () => {
    const tags = Object.freeze(['sanctioned', 'HMT_OFSI', 'customer-note']);
    expect(formatRiskTags('en', tags)).toBe(
      'Historical risk tag (cannot confirm list membership), customer-note'
    );
    expect(tags).toEqual(['sanctioned', 'HMT_OFSI', 'customer-note']);
    expect(formatRiskTags('en', [])).toBe('—');
  });

  it('never maps unknown evidence to a green low-risk badge', () => {
    expect(getRiskBadgeKind('UNKNOWN', 0)).toBe('unknown');
    expect(getRiskBadgeKind(undefined, 0)).toBe('unknown');
    expect(getRiskBadgeKind('unexpected', 0)).toBe('unknown');
  });

  it('preserves explicit low, medium, high and sanctioned levels', () => {
    expect(getRiskBadgeKind('LOW', 10)).toBe('low');
    expect(getRiskBadgeKind('MEDIUM', 50)).toBe('medium');
    expect(getRiskBadgeKind('HIGH', 80)).toBe('high');
    expect(getRiskBadgeKind('CRITICAL', 100)).toBe('high');
    expect(getRiskBadgeKind('UNKNOWN', 0, true)).toBe('high');
  });

  it('uses score thresholds only as fallback evidence', () => {
    expect(getRiskBadgeKind('UNKNOWN', 50)).toBe('medium');
    expect(getRiskBadgeKind('UNKNOWN', 80)).toBe('high');
  });
});
