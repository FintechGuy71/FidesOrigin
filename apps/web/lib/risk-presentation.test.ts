import { describe, expect, it } from 'vitest';
import { getRiskBadgeKind } from './risk-presentation';

describe('risk presentation safety', () => {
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
