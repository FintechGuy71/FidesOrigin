import { ethers } from 'ethers';

/**
 * Ethereum address validation utilities.
 *
 * All addresses are normalized to lowercase 0x-prefixed 42-char strings.
 * Checksum validation is optional (default: false) for performance —
 * invalid checksums are rejected at the contract level.
 */

const ETH_ADDRESS_REGEX = /^0x[0-9a-fA-F]{40}$/;
const ETH_ADDRESS_LOWERCASE_REGEX = /^0x[0-9a-f]{40}$/;

/**
 * Validate an Ethereum address format.
 * @param addr Raw address string
 * @param strict If true, also verify EIP-55 checksum
 * @returns true if valid
 */
export function isValidEthAddress(addr: string, strict = false): boolean {
  if (typeof addr !== 'string') return false;
  const trimmed = addr.trim();
  if (!ETH_ADDRESS_REGEX.test(trimmed)) return false;
  if (strict) {
    try {
      return ethers.getAddress(trimmed) === trimmed;
    } catch {
      return false;
    }
  }
  return true;
}

/**
 * Normalize an address to lowercase 0x format.
 * Returns undefined if the address is invalid.
 */
export function normalizeAddress(addr: string): string | undefined {
  if (typeof addr !== 'string') return undefined;
  const trimmed = addr.trim().toLowerCase();
  if (ETH_ADDRESS_LOWERCASE_REGEX.test(trimmed)) {
    return trimmed;
  }
  return undefined;
}

/**
 * Batch-normalize addresses, filtering out invalid ones.
 */
export function normalizeAddresses(addrs: string[]): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const a of addrs) {
    const norm = normalizeAddress(a);
    if (norm && !seen.has(norm)) {
      seen.add(norm);
      result.push(norm);
    }
  }
  return result;
}

/**
 * Convert a string to a bytes32 hex string compatible with Solidity.
 * Uses ethers.encodeBytes32String for short strings (< 32 bytes),
 * safely truncates longer strings at UTF-8 character boundaries.
 *
 * [Audit-Fix #26] 修正：原实现先调用 ethers.encodeBytes32String 再判断长度，
 * 而 ethers 在超过 31 字节时直接抛错 —— 截断分支永远走不到，
 * 所有超长字符串（实体名 / 国家名等）都会抛异常而不是被安全截断。
 */
export function stringToBytes32(str: string): string {
  const truncated = truncateUtf8(str, BYTES32_MAX_BYTES);
  return ethers.encodeBytes32String(truncated);
}

/**
 * bytes32 字符串的最大字节数（ethers.encodeBytes32String 要求 <= 31 字节）。
 */
export const BYTES32_MAX_BYTES = 31;

/**
 * 按 UTF-8 字符边界把字符串截断到最多 maxBytes 字节。
 *
 * [Audit-Fix #26] 修正：之前的截断会切断多字节字符，产生非法 UTF-8。
 * 现在从截断点向前回退到字符起点，保证结果始终是合法 UTF-8。
 */
export function truncateUtf8(str: string, maxBytes: number): string {
  if (maxBytes <= 0) return '';
  const bytes = Buffer.from(str, 'utf8');
  if (bytes.length <= maxBytes) return str;

  let end = maxBytes;
  // bytes[end] 是第一个被丢弃的字节：若它是 UTF-8 续接字节（10xxxxxx），
  // 说明截断点落在多字节字符中间，需要继续回退到该字符的起点。
  while (end > 0 && (bytes[end] & 0xc0) === 0x80) end--;
  return bytes.subarray(0, end).toString('utf8');
}
