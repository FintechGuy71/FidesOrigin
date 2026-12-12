import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MempoolWatcher } from './watcher';

interface MockProvider {
  url: string;
  websocket: { onclose: ((event: unknown) => void) | null };
  destroy: ReturnType<typeof vi.fn>;
  on: ReturnType<typeof vi.fn>;
}

const mocks = vi.hoisted(() => ({
  providers: [] as MockProvider[],
  previousOnClose: null as ((event: unknown) => void) | null,
}));

vi.mock('ethers', () => ({
  WebSocketProvider: class {
    websocket: { onclose: ((event: unknown) => void) | null } = {
      onclose: mocks.previousOnClose,
    };
    destroy = vi.fn(async () => undefined);
    on = vi.fn();

    constructor(public url: string) {
      mocks.providers.push(this);
    }
  },
}));

describe('MempoolWatcher reconnect lifecycle', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mocks.providers.length = 0;
    mocks.previousOnClose = null;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('reconnects after close and preserves the previous socket callback', async () => {
    let previousCalls = 0;
    mocks.previousOnClose = () => {
      previousCalls += 1;
    };
    const watcher = new MempoolWatcher(['wss://example.invalid']);
    await watcher.start();
    const original = mocks.providers[0];
    expect(original.websocket.onclose).not.toBe(mocks.previousOnClose);
    expect(watcher.getStats().running).toBe(true);
    original.websocket.onclose?.({});
    expect(previousCalls).toBe(1);
    await vi.advanceTimersByTimeAsync(5000);
    expect(mocks.providers).toHaveLength(2);
    expect(original.destroy).toHaveBeenCalledOnce();
    expect(watcher.getStats().providers).toBe(1);
    watcher.stop();
    expect(mocks.providers[1].destroy).toHaveBeenCalledOnce();
  });

  it('cancels a pending reconnect and destroys the current provider on stop', async () => {
    const watcher = new MempoolWatcher(['wss://example.invalid']);
    await watcher.start();
    const original = mocks.providers[0];
    original.websocket.onclose?.({});
    watcher.stop();

    await vi.advanceTimersByTimeAsync(10_000);
    expect(mocks.providers).toHaveLength(1);
    expect(original.destroy).toHaveBeenCalledOnce();
    expect(watcher.getStats()).toEqual({
      providers: 0,
      cachedTxs: 0,
      running: false,
      queuedTxs: 0,
      inflightTxs: 0,
      droppedTxs: 0,
    });
  });
});
