import { ethers } from 'ethers';

/**
 * Contract frequency limit: RiskRegistry.MIN_UPDATE_INTERVAL = 1 hours
 * (apps/contracts/contracts/RiskRegistry.sol:73) and the revert
 * UpdateTooFrequent(address) (RiskRegistry.sol:143, raised at :345-347).
 *
 * [Audit 2026-12-07 #12 P1] A queued update that hits the limit used to be
 * treated as a hard failure: it was retried every 60s and pushed to the DLQ
 * after three attempts, so legitimate updates were silently dropped (and every
 * attempt burned gas). UpdateTooFrequent is a scheduling problem, not a
 * failure: the work must be deferred until the interval expires.
 */
export const MIN_UPDATE_INTERVAL_SECONDS = 3600;
export const MIN_UPDATE_INTERVAL_MS = MIN_UPDATE_INTERVAL_SECONDS * 1000;

/** Safety margin added to the contract interval before a deferred write. */
export const UPDATE_DEFER_MARGIN_MS = 120_000;

/**
 * Local clock skew guard: only pre-emptively defer when the remaining
 * interval is clearly inside the contract window (the node's block.timestamp
 * may be slightly ahead of the local clock).
 */
export const UPDATE_DEFER_SKEW_GUARD_MS = 60_000;

/** keccak256("UpdateTooFrequent(address)")[0:4] — the revert selector. */
export const UPDATE_TOO_FREQUENT_SELECTOR = ethers.id('UpdateTooFrequent(address)').slice(0, 10);

/**
 * Error thrown when work must be retried later instead of being failed.
 * The message queue re-enqueues the message after retryAfterMs.
 */
export class DeferredUpdateError extends Error {
  readonly retryAfterMs: number;

  constructor(message: string, retryAfterMs: number) {
    super(message);
    this.name = 'DeferredUpdateError';
    this.retryAfterMs = Math.max(1000, Math.floor(retryAfterMs));
  }
}

/** Type guard that also works across duplicated module instances. */
export function isDeferredError(error: unknown): error is DeferredUpdateError {
  if (error instanceof DeferredUpdateError) return true;
  if (!error || typeof error !== 'object') return false;
  const candidate = error as { name?: unknown; retryAfterMs?: unknown };
  return candidate.name === 'DeferredUpdateError' && typeof candidate.retryAfterMs === 'number';
}

function collectErrorText(error: unknown, depth = 0): string {
  if (error === null || error === undefined || depth > 5) return '';
  if (typeof error === 'string') return error;
  if (typeof error !== 'object') return String(error);

  const parts: string[] = [];
  const source = error as Record<string, unknown>;
  for (const key of [
    'message',
    'shortMessage',
    'reason',
    'errorName',
    'code',
    'data',
    'value',
    'args',
    'info',
    'revert',
    'error',
    'transaction',
  ]) {
    const value = source[key];
    if (value === null || value === undefined) continue;
    if (typeof value === 'string' || typeof value === 'number') {
      parts.push(String(value));
    } else if (Array.isArray(value)) {
      parts.push(value.filter((item) => typeof item === 'string').join(' '));
    } else if (key === 'data' || key === 'value') {
      parts.push(String(value));
    } else {
      parts.push(collectErrorText(value, depth + 1));
    }
  }
  return parts.join(' ');
}

/**
 * Detect the contract's UpdateTooFrequent revert. Ethers does not decode the
 * custom error for us (the minimal ABI does not declare it), so the check
 * looks for the error name and for the raw 4-byte revert selector.
 */
export function isUpdateTooFrequentError(error: unknown): boolean {
  const text = collectErrorText(error).toLowerCase();
  if (!text) return false;
  if (text.includes('updatetoofrequent')) return true;
  return text.includes(UPDATE_TOO_FREQUENT_SELECTOR.slice(2));
}

/**
 * Delay before a deferred write may be retried, derived from the on-chain
 * lastUpdated timestamp. Returns undefined when the address is not inside the
 * contract's frequency window.
 */
export function deferDelayForOnChainState(
  lastUpdatedSeconds: number,
  nowMs: number = Date.now()
): number | undefined {
  if (!Number.isFinite(lastUpdatedSeconds) || lastUpdatedSeconds <= 0) return undefined;
  const elapsedMs = nowMs - lastUpdatedSeconds * 1000;
  const remainingMs = MIN_UPDATE_INTERVAL_MS - elapsedMs;
  if (remainingMs <= UPDATE_DEFER_SKEW_GUARD_MS) return undefined;
  return remainingMs + UPDATE_DEFER_MARGIN_MS;
}
