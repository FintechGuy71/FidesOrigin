import { decodeBytes32String } from 'ethers';
import { stringToBytes32 } from './address-utils';

/** RiskRegistry.MAX_TAGS_PER_ADDRESS. */
export const MAX_SYNC_TAGS = 10;

/**
 * Regular feeds supply positive evidence. Their absence cannot revoke a
 * listing or a label supplied by another writer. Keep the original bytes,
 * including opaque tags, and compare text only to find missing additions.
 */
export function mergeSyncTags(current: string[], requested: string[]): string[] {
  const seen = new Set<string>();
  for (const raw of current) {
    try {
      seen.add(decodeBytes32String(raw).trim().toLowerCase());
    } catch {
      // A valid bytes32 need not represent UTF-8 text.
    }
  }
  const merged = [...current];
  for (const tag of requested) {
    const raw = stringToBytes32(tag.trim());
    const key = decodeBytes32String(raw).trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    merged.push(raw);
  }
  return merged;
}
