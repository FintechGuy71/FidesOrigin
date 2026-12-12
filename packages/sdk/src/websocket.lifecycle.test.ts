// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

class FakeWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static instances: FakeWebSocket[] = [];

  readyState = FakeWebSocket.CONNECTING;
  sent: string[] = [];
  closeCalls = 0;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  onclose: (() => void) | null = null;

  constructor(public url: string) {
    FakeWebSocket.instances.push(this);
  }

  send(payload: string) {
    this.sent.push(payload);
  }

  close() {
    this.closeCalls++;
    this.readyState = FakeWebSocket.CLOSED;
  }

  open() {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.();
  }

  closeEvent() {
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.();
  }
}

function confirmConnected(socket: FakeWebSocket) {
  socket.onmessage?.({
    data: JSON.stringify({ type: 'system', data: { event: 'connected' }, timestamp: '' }),
  });
}

describe('FidesOriginWebSocket lifecycle contract', () => {
  beforeEach(() => {
    FakeWebSocket.instances = [];
    vi.stubGlobal('window', { WebSocket: FakeWebSocket });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  async function importClient() {
    const { FidesOriginWebSocket } = await import('./websocket');
    return FidesOriginWebSocket;
  }

  it('keeps registered handlers across a disconnect and reconnect cycle', async () => {
    const Client = await importClient();
    const client = new Client({ url: 'wss://example.test/stream' });
    const handler = vi.fn();
    client.on('risk_alert', handler);

    const connecting = client.connect();
    const first = FakeWebSocket.instances[0];
    first.open();
    confirmConnected(first);
    await connecting;

    client.disconnect();
    first.closeEvent();

    const reconnecting = client.connect();
    const second = FakeWebSocket.instances[1];
    second.open();
    confirmConnected(second);
    await reconnecting;

    second.onmessage?.({
      data: JSON.stringify({
        type: 'risk_alert',
        timestamp: new Date().toISOString(),
        data: { event: 'initial_risk', address: '0xabc' },
      }),
    });

    expect(handler).toHaveBeenCalledTimes(1);
    client.disconnect();
    second.closeEvent();
  });

  it('removes every handler only through the explicit bulk API', async () => {
    const Client = await importClient();
    const client = new Client({ url: 'wss://example.test/stream' });
    const handler = vi.fn();
    client.on('risk_alert', handler);

    client.removeAllListeners();

    const connecting = client.connect();
    const socket = FakeWebSocket.instances[0];
    socket.open();
    confirmConnected(socket);
    await connecting;
    socket.onmessage?.({
      data: JSON.stringify({
        type: 'risk_alert',
        timestamp: new Date().toISOString(),
        data: { event: 'initial_risk', address: '0xabc' },
      }),
    });

    expect(handler).not.toHaveBeenCalled();
    client.disconnect();
    socket.closeEvent();
  });

  it('does not reconnect when autoReconnect is disabled', async () => {
    vi.useFakeTimers();
    const Client = await importClient();
    const client = new Client({
      url: 'wss://example.test/stream',
      autoReconnect: false,
      reconnectInterval: 100,
    });

    const connecting = client.connect();
    const socket = FakeWebSocket.instances[0];
    socket.open();
    confirmConnected(socket);
    await connecting;
    socket.closeEvent();

    await vi.advanceTimersByTimeAsync(10000);

    expect(FakeWebSocket.instances).toHaveLength(1);
  });

  it('applies the configured subscriptions after the connected handshake', async () => {
    const Client = await importClient();
    const client = new Client({
      url: 'wss://example.test/stream',
      subscriptions: ['risk_alert'],
    });

    const connecting = client.connect();
    const socket = FakeWebSocket.instances[0];
    socket.open();
    confirmConnected(socket);
    await connecting;

    const last = socket.sent[socket.sent.length - 1];
    expect(JSON.parse(last)).toMatchObject({
      type: 'subscribe',
      data: { eventTypes: ['risk_alert'] },
    });
    client.disconnect();
    socket.closeEvent();
  });

  it('rejects an invalid subscription type before opening a socket', async () => {
    const Client = await importClient();
    expect(() => new Client({
      url: 'wss://example.test/stream',
      subscriptions: ['connect' as 'risk_alert'],
    })).toThrow('Subscriptions require');
  });

  it('closes a connection that stops answering heartbeats', async () => {
    vi.useFakeTimers();
    const Client = await importClient();
    const client = new Client({
      url: 'wss://example.test/stream',
      heartbeatInterval: 1000,
    });
    const errors = vi.fn();
    client.on('error', errors);

    const connecting = client.connect();
    const socket = FakeWebSocket.instances[0];
    socket.open();
    confirmConnected(socket);
    await connecting;

    await vi.advanceTimersByTimeAsync(3000);

    expect(socket.closeCalls).toBeGreaterThanOrEqual(1);
    expect(errors).toHaveBeenCalledWith(expect.objectContaining({
      message: expect.stringContaining('no pong'),
    }));
    client.disconnect();
    socket.closeEvent();
  });

  it('keeps the connection alive while the server answers heartbeats', async () => {
    vi.useFakeTimers();
    const Client = await importClient();
    const client = new Client({
      url: 'wss://example.test/stream',
      heartbeatInterval: 1000,
    });

    const connecting = client.connect();
    const socket = FakeWebSocket.instances[0];
    socket.open();
    confirmConnected(socket);
    await connecting;

    await vi.advanceTimersByTimeAsync(1000);
    socket.onmessage?.({
      data: JSON.stringify({ type: 'system', data: { event: 'pong' }, timestamp: '' }),
    });
    await vi.advanceTimersByTimeAsync(1500);

    expect(socket.closeCalls).toBe(0);
    client.disconnect();
    socket.closeEvent();
  });

  it('applies jitter to the reconnect backoff', async () => {
    vi.useFakeTimers();
    const random = vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const timeouts = vi.spyOn(globalThis, 'setTimeout');
    const Client = await importClient();
    const client = new Client({
      url: 'wss://example.test/stream',
      reconnectInterval: 100,
    });

    const connecting = client.connect();
    const socket = FakeWebSocket.instances[0];
    socket.open();
    confirmConnected(socket);
    await connecting;
    socket.closeEvent();

    // nominal backoff 100ms, jitter removes 100 * 0.25 * 0.5 = 12.5ms
    const delays = timeouts.mock.calls
      .map((call) => Number(call[1]))
      .filter((value) => value > 0 && value < 1000);
    expect(delays).toContain(87.5);
    // Exactly ONE jittered reconnect timer — a duplicate would open a second
    // connection and re-subscribe the same addresses.
    expect(delays.filter((value) => value === 87.5)).toHaveLength(1);

    // Timer delays are whole milliseconds (the WebIDL "long" conversion
    // truncates 87.5 -> 87), so the reconnect fires on the 87ms tick and not
    // one tick earlier. Advancing 86ms must still show the original socket.
    await vi.advanceTimersByTimeAsync(86);
    expect(FakeWebSocket.instances).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(1);
    expect(FakeWebSocket.instances).toHaveLength(2);

    random.mockRestore();
    timeouts.mockRestore();
    client.disconnect();
    FakeWebSocket.instances[1].closeEvent();
  });
});
