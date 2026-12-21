import { randomUUID } from 'crypto';
import type { RedisClientType } from 'redis';
import { resolveChainName } from './chains';
import type { PublisherConfig } from './types';

export type PublicationScope = Pick<PublisherConfig, 'chainId' | 'riskRegistryAddress'>;

export function publicationKeys(scope: PublicationScope, address: string) {
  const target = address.toLowerCase();
  const chain = resolveChainName(scope.chainId);
  return {
    chain,
    queue: `fides:mq:publishing:${chain}:${target}`,
    transaction: `fides:publisher:pending:${scope.chainId}:${scope.riskRegistryAddress.toLowerCase()}:${target}`,
  };
}

export function isPublisherMessageId(value: unknown): value is string {
  return typeof value === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

/** A pending transaction is not an invitation to run the handler again. */
export class PublisherReconciliationError extends Error {
  readonly code = 'PUBLISHER_RECONCILIATION_REQUIRED';

  constructor(readonly messageId: string, readonly txHash?: string, readonly queuePending = false) {
    super(`Reconcile publisher task ${messageId}${txHash ? ' transaction ' + txHash : ''} before retrying`);
    this.name = 'PublisherReconciliationError';
  }
}

export function transactionHash(value: unknown): string | undefined {
  return typeof value === 'string' && /^0x[0-9a-f]{64}$/i.test(value) ? value : undefined;
}

// Match the full record, including the unique reservation. A stale response
// cannot clear or overwrite a later claim, even for the same queue message.
const compareAndChange = `
  if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
  if #ARGV == 1 then return redis.call('DEL', KEYS[1]) end
  redis.call('SET', KEYS[1], ARGV[2])
  return 1`;

/** Shared with other ordinary publishers, without the write lease's expiry. */
export class PendingPublication {
  private readonly key: string;
  private readonly queueKey: string;
  private readonly reservation = randomUUID();
  private txHash?: string;

  constructor(
    private readonly connect: () => Promise<RedisClientType>,
    scope: PublicationScope,
    address: string,
    private readonly messageId: string,
  ) {
    const keys = publicationKeys(scope, address);
    this.key = keys.transaction;
    this.queueKey = keys.queue;
  }

  private serialize(): string {
    return JSON.stringify({ reservation: this.reservation, messageId: this.messageId, txHash: this.txHash });
  }

  unresolved(): PublisherReconciliationError {
    return new PublisherReconciliationError(this.messageId, this.txHash);
  }

  async assertClear(): Promise<void> {
    try {
      const redis = await this.connect();
      const stored = await redis.get(this.key);
      if (stored !== null) {
        const previous = JSON.parse(stored);
        if (typeof previous?.messageId !== 'string' || !previous.messageId) throw this.unresolved();
        throw new PublisherReconciliationError(previous.messageId, transactionHash(previous.txHash));
      }
      const queued = await redis.get(this.queueKey);
      if (queued !== null) {
        throw new PublisherReconciliationError(isPublisherMessageId(queued) ? queued : this.messageId, undefined, true);
      }
    } catch (error) {
      if (error instanceof PublisherReconciliationError) throw error;
      throw this.unresolved();
    }
  }

  async reserve(): Promise<void> {
    try {
      const redis = await this.connect();
      // The queue can acquire its own reservation after the preflight reads.
      const claimed = await redis.eval(
        `if redis.call('GET', KEYS[2]) then return 0 end
         return redis.call('SET', KEYS[1], ARGV[1], 'NX')`,
        { keys: [this.key, this.queueKey], arguments: [this.serialize()] }
      );
      if (claimed === 'OK') return;
    } catch { /* A lost SET reply does not grant permission to send. */ }
    await this.assertClear();
    throw this.unresolved();
  }

  async submitted(hash: string): Promise<void> {
    const expected = this.serialize();
    this.txHash = hash;
    await this.change([expected, this.serialize()]);
  }

  async resolved(): Promise<void> {
    await this.change([this.serialize()]);
  }

  private async change(args: string[]): Promise<void> {
    try {
      const redis = await this.connect();
      if (await redis.eval(compareAndChange, { keys: [this.key], arguments: args }) === 1) return;
    } catch { /* Never repeat or force a write after losing its reply. */ }
    throw this.unresolved();
  }
}
