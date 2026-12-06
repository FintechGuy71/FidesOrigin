import { describe, expect, it } from 'vitest';
import { deepMerge } from './utils';

describe('deepMerge', () => {
  it('ignores prototype pollution keys and inherited properties', () => {
    const source = JSON.parse('{"__proto__":{"polluted":true},"constructor":{"bad":true},"safe":{"value":1}}');
    const inherited = Object.create({ inherited: true });
    inherited.safe = { other: 2 };
    const merged = deepMerge<Record<string, unknown>>({ safe: { old: true } }, inherited);
    expect({}.polluted).toBeUndefined();
    expect(merged).not.toHaveProperty('__proto__.polluted');
    expect(merged).not.toHaveProperty('inherited');
    expect(merged.safe).toEqual({ old: true, other: 2 });
    expect(deepMerge({}, source).safe).toEqual({ value: 1 });
  });
});
