import { describe, expect, it } from 'vitest';
import { deepMerge, getExplorerUrl, isAddress, normalizeAddress } from './utils';

const ADDRESS = '0x742d35Cc6634C0532925a3b8D4C9db96590f6C7E';

describe('deepMerge', () => {
  it('ignores prototype pollution keys and inherited properties', () => {
    const source = JSON.parse('{"__proto__":{"polluted":true},"constructor":{"bad":true},"safe":{"value":1}}');
    const inherited = Object.create({ inherited: true });
    inherited.safe = { other: 2 };
    const merged = deepMerge<Record<string, unknown>>({ safe: { old: true } }, inherited);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(merged).not.toHaveProperty('__proto__.polluted');
    expect(merged).not.toHaveProperty('inherited');
    expect(merged.safe).toEqual({ old: true, other: 2 });
    expect(deepMerge<Record<string, unknown>>({}, source).safe).toEqual({ value: 1 });
  });
});

// [FIX 2026-12-08] packages/sdk/src/_shared.ts 是 packages/shared 常量的手工拷贝且已漂移：
// sepolia 缺失导致 isAddress(addr, 'sepolia') 对所有地址恒返回 false。
describe('sepolia chain support', () => {
  it('accepts a valid address on sepolia', () => {
    expect(isAddress(ADDRESS, 'sepolia')).toBe(true);
    expect(isAddress(ADDRESS.toLowerCase(), 'sepolia')).toBe(true);
    expect(isAddress('not-an-address', 'sepolia')).toBe(false);
  });

  it('normalizes a sepolia address to lower case', () => {
    expect(normalizeAddress(ADDRESS, 'sepolia')).toBe(ADDRESS.toLowerCase());
  });

  it('returns the sepolia block explorer url for the address', () => {
    // EVM chains resolve to the address-scoped explorer page, exactly like
    // ethereum does — the base URL alone would not identify the address.
    expect(getExplorerUrl(ADDRESS, 'sepolia')).toBe(`https://sepolia.etherscan.io/address/${ADDRESS}`);
    expect(getExplorerUrl(ADDRESS, 'ethereum')).toBe(`https://etherscan.io/address/${ADDRESS}`);
  });
});
