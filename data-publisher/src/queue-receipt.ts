import { ClientClosedError, ClientOfflineError, ErrorReply, type RedisClientType } from 'redis';
import logger from './logger';
import { isPublisherMessageId } from './publisher-reconciliation';

function refused(error: unknown): boolean {
  return error instanceof ErrorReply || error instanceof ClientClosedError || error instanceof ClientOfflineError;
}

const streamId = (value: unknown): value is string =>
  typeof value === 'string' && /^\d+-\d+$/.test(value) && value !== '0-0';

// Read only the most recent entries. An unavailable, ambiguous or trimmed
// record is never proof of rejection and must not cause a second append.
export async function appendOnce(redis: RedisClientType, stream: string, data: string,
  append: () => Promise<string>): Promise<string> {
  try {
    const id = await append();
    if (!streamId(id)) throw new Error('Invalid stream write acknowledgement');
    return id;
  } catch (error) {
    if (!refused(error)) {
      try {
        const recent = await redis.xRevRange(stream, '+', '-', { COUNT: 100 });
        const matches = recent.filter(item => item.message?.data === data);
        if (matches.length === 1 && streamId(matches[0].id)) return matches[0].id;
      } catch { /* A failed read cannot change the outcome of the original write. */ }
    }
    throw error;
  }
}

export async function parkOnce(redis: RedisClientType, key: string, data: string, dueAt: number): Promise<void> {
  try {
    const added = await redis.zAdd(key, { score: dueAt, value: data });
    // A zero reply updates the due time of an existing sorted-set member.
    if (added !== 0 && added !== 1) throw new Error('Invalid deferred write acknowledgement');
  } catch (error) {
    if (!refused(error)) {
      try {
        if (await redis.zScore(key, data) === dueAt) return;
      } catch { /* Preserve the original error, even if the read was denied. */ }
    }
    throw error;
  }
}

// The direct writer checks the same two keys. An unresolved enqueue cannot
// silently become a fresh queue item or a direct chain write on the next poll.
export async function guardedEnqueue(redis: RedisClientType, queueKey: string, txKey: string,
  messageId: string, enqueue: () => Promise<string>): Promise<string> {
  if (!isPublisherMessageId(messageId)) throw new Error('Expected a UUIDv4 queue identifier');
  const reserved = await redis.eval(
    `if redis.call('GET', KEYS[2]) then return 'pending-tx' end
     local current = redis.call('GET', KEYS[1])
     if current then return current end
     if not redis.acl_check_cmd or not redis.acl_check_cmd('DEL', KEYS[1]) then
       return redis.error_reply('NOPERM queue reservation release denied')
     end
     if redis.call('SET', KEYS[1], ARGV[1], 'NX') then return 1 end
     return 0`,
    { keys: [queueKey, txKey], arguments: [messageId] },
  );
  if (reserved !== 1) {
    const original = typeof reserved === 'string' && isPublisherMessageId(reserved) ? reserved : undefined;
    throw Object.assign(new Error('Reconcile the prior queue or transaction reservation before retrying'), {
      messageId: original,
    });
  }
  let settled = false;
  try {
    const confirmed = await enqueue();
    settled = true;
    return confirmed;
  } catch (error) {
    settled = refused(error);
    throw error;
  } finally {
    if (settled) {
      let released: unknown;
      try {
        released = await redis.eval(
          `if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
           return redis.call('DEL', KEYS[1])`,
          { keys: [queueKey], arguments: [messageId] },
        );
      } catch { /* A lost reply cannot change the original outcome. */ }
      if (released !== 1) {
        logger.error('Check the queue reservation before any further publication', { messageId });
      }
    }
  }
}
