import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MempoolWatcher } from './watcher';

interface MockProvider {
  url: string;
  websocket: { onclose: ((event: unknown) => void) | null };
  handlers: Record<string, (arg: unknown) => void>;
  destroy: ReturnType<typeof vi.fn>;
  on: ReturnType<typeof vi.fn>;
  getTransaction: ReturnType<typeof vi.fn>;
}

const mocks = vi.hoisted(() => ({
  providers: [] as unknown[],
  factory: null as unknown,
}));

vi.mock('ethers', () => ({
  WebSocketProvider: class {
    handlers: Record<string, (arg: unknown) => void> = {};
    websocket: { onclose: ((event: unknown) => void) | null } = { onclose: null };
    destroy = vi.fn(async () => undefined);
    on = vi.fn((event: string, handler: (arg: unknown) => void) => {
      this.handlers[event] = handler;
    });
    getTransaction = vi.fn(async (hash: string) => {
      const f = mocks.factory as ((h: string) => Promise<unknown>) | null;
      if (!f) throw new Error('factory not set');
      return f(hash);
    });
    constructor(public url: string) {
      mocks.providers.push(this);
    }
  },
}));

function provider(index = 0): MockProvider {
  return mocks.providers[index] as MockProvider;
}

function fakeTx(hash: string) {
  return {
    hash,
    from: '0x' + 'aa'.repeat(20),
    to: '0x' + 'bb'.repeat(20),
    value: BigInt(0),
    gasPrice: null,
    maxFeePerGas: BigInt(7),
    gasLimit: BigInt(21000),
    data: '0x',
    nonce: 0,
    chainId: 1,
  };
}

function hashes(n: number): string[] {
  return Array.from({ length: n }, (_, i) => '0x' + i.toString(16).padStart(64, '0'));
}

function emitPending(p: MockProvider, list: string[]): void {
  for (const h of list) p.handlers['pending'](h);
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

interface Gate {
  hash: string;
  resolve: (value: unknown) => void;
}

describe('MempoolWatcher — 拉取队列与背压（P2-3 / P2-4）', () => {
  beforeEach(() => {
    mocks.providers.length = 0;
    mocks.factory = null;
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("emit('error') 在没有业务监听器时不再抛未捕获异常（P2-3）", () => {
    const watcher = new MempoolWatcher(['wss://example.invalid']);
    // 修复前：EventEmitter 的保留事件名 'error' 无监听器 → ERR_UNHANDLED_ERROR。
    expect(() =>
      watcher.emit('error', { url: 'wss://example.invalid', error: new Error('ws down') })
    ).not.toThrow();
  });

  it('在途 getTransaction 上限为 8，其余进入等待队列', async () => {
    const gates: Gate[] = [];
    mocks.factory = (hash: string) =>
      new Promise((resolve) => {
        gates.push({ hash, resolve });
      });
    const watcher = new MempoolWatcher(['wss://example.invalid']);
    const seen: unknown[] = [];
    watcher.on('transaction', (t) => seen.push(t));
    await watcher.start();

    emitPending(provider(), hashes(20));
    expect(watcher.getStats().inflightTxs).toBe(8);
    expect(watcher.getStats().queuedTxs).toBe(12);
    expect(watcher.getStats().droppedTxs).toBe(0);
    expect(gates).toHaveLength(8);

    for (let round = 0; round < 4; round++) {
      const batch = gates.splice(0, gates.length);
      if (batch.length === 0) break;
      for (const job of batch) job.resolve(fakeTx(job.hash));
      await tick();
    }

    expect(seen).toHaveLength(20);
    expect(watcher.getStats().inflightTxs).toBe(0);
    expect(watcher.getStats().queuedTxs).toBe(0);
    expect(watcher.getStats().cachedTxs).toBe(20);
    watcher.stop();
  });

  it('同一哈希在途期间只拉取一次（去重）', async () => {
    const gates: Gate[] = [];
    mocks.factory = (hash: string) =>
      new Promise((resolve) => {
        gates.push({ hash, resolve });
      });
    const watcher = new MempoolWatcher(['wss://example.invalid']);
    await watcher.start();
    const h = '0x' + 'ab'.repeat(32);
    emitPending(provider(), [h, h, h]);
    expect(gates).toHaveLength(1);
    expect(watcher.getStats().inflightTxs).toBe(1);
    for (const job of gates.splice(0)) job.resolve(fakeTx(job.hash));
    await tick();
    watcher.stop();
  });

  it('等待队列满后显式丢弃并计数（不再无界堆积）', async () => {
    const gates: Gate[] = [];
    mocks.factory = (hash: string) =>
      new Promise((resolve) => {
        gates.push({ hash, resolve });
      });
    const watcher = new MempoolWatcher(['wss://example.invalid']);
    await watcher.start();
    emitPending(provider(), hashes(2000));
    // 8 在途 + 1024 排队，其余 968 被丢弃并计数。
    expect(watcher.getStats().inflightTxs).toBe(8);
    expect(watcher.getStats().queuedTxs).toBe(1024);
    expect(watcher.getStats().droppedTxs).toBe(968);
    watcher.stop();
  });

  it('拉取失败做有限次指数退避重试，成功后仍会推送', async () => {
    vi.useFakeTimers();
    let calls = 0;
    mocks.factory = async (hash: string) => {
      calls += 1;
      if (calls < 3) throw new Error('rate limited');
      return fakeTx(hash);
    };
    const watcher = new MempoolWatcher(['wss://example.invalid']);
    const seen: unknown[] = [];
    watcher.on('transaction', (t) => seen.push(t));
    await watcher.start();

    emitPending(provider(), ['0x' + 'cd'.repeat(32)]);
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toBe(1);
    expect(seen).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(500);
    expect(calls).toBe(2);
    expect(seen).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(1000);
    expect(calls).toBe(3);
    await vi.advanceTimersByTimeAsync(0);
    expect(seen).toHaveLength(1);
    watcher.stop();
  });

  it('stop() 清空等待队列，在途交易不再推送', async () => {
    const gates: Gate[] = [];
    mocks.factory = (hash: string) =>
      new Promise((resolve) => {
        gates.push({ hash, resolve });
      });
    const watcher = new MempoolWatcher(['wss://example.invalid']);
    const seen: unknown[] = [];
    watcher.on('transaction', (t) => seen.push(t));
    await watcher.start();

    emitPending(provider(), hashes(20));
    expect(watcher.getStats().queuedTxs).toBe(12);
    watcher.stop();
    expect(watcher.getStats().queuedTxs).toBe(0);
    expect(watcher.getStats().running).toBe(false);

    for (const job of gates.splice(0)) job.resolve(fakeTx(job.hash));
    await tick();
    expect(seen).toHaveLength(0);
  });
});
