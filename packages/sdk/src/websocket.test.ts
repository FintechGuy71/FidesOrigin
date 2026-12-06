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

describe('FidesOriginWebSocket loop and protocol contract', () => {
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

  it('sends the exact top-level api_key authentication frame', async () => {
    const Client = await importClient();
    const client = new Client({ url: 'wss://example.test/stream', apiKey: 'secret-key' });
    const connecting = client.connect();
    const socket = FakeWebSocket.instances[0];
    socket.open();
    confirmConnected(socket);
    await connecting;

    expect(JSON.parse(socket.sent[0])).toEqual({ type: 'auth', api_key: 'secret-key' });
    client.disconnect();
    socket.closeEvent();
  });

  it('does not resolve connect before the server confirms authentication', async () => {
    const Client = await importClient();
    const client = new Client({ url: 'wss://example.test/stream', apiKey: 'secret-key' });
    const connecting = client.connect();
    let resolved = false;
    void connecting.then(() => { resolved = true; });
    const socket = FakeWebSocket.instances[0];
    socket.open();
    await Promise.resolve();
    expect(resolved).toBe(false);

    confirmConnected(socket);
    await connecting;
    expect(resolved).toBe(true);
    client.disconnect();
    socket.closeEvent();
  });

  it('dispatches server outer event types and isolates callback failures', async () => {
    const Client = await importClient();
    const client = new Client({ url: 'wss://example.test/stream' });
    const connecting = client.connect();
    const socket = FakeWebSocket.instances[0];
    const first = vi.fn(() => { throw new Error('consumer failed'); });
    const second = vi.fn();
    client.on('risk_alert', first);
    client.on('risk_alert', second);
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
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
    expect(second.mock.calls[0][0]).toMatchObject({ type: 'risk_alert', address: '0xabc' });
    client.disconnect();
    socket.closeEvent();
  });

  it('contains heartbeat send errors and closes only the current socket', async () => {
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
    socket.send = () => { throw new Error('broken transport'); };

    await vi.advanceTimersByTimeAsync(1000);
    expect(errors).toHaveBeenCalledTimes(1);
    expect(socket.closeCalls).toBe(1);
    client.disconnect();
    socket.closeEvent();
  });

  it('settles a pending connect when disconnected and schedules no reconnect', async () => {
    vi.useFakeTimers();
    const Client = await importClient();
    const client = new Client({ url: 'wss://example.test/stream', reconnectInterval: 100 });
    const connecting = client.connect();
    const socket = FakeWebSocket.instances[0];
    client.disconnect();
    socket.closeEvent();
    await expect(connecting).rejects.toThrow('closed before opening');
    await vi.advanceTimersByTimeAsync(10000);
    expect(FakeWebSocket.instances).toHaveLength(1);
  });

  it('deduplicates reconnect scheduling for repeated close notifications', async () => {
    vi.useFakeTimers();
    const Client = await importClient();
    const client = new Client({ url: 'wss://example.test/stream', reconnectInterval: 100 });
    const connecting = client.connect();
    const first = FakeWebSocket.instances[0];
    first.open();
    confirmConnected(first);
    await connecting;
    first.closeEvent();
    first.closeEvent();

    await vi.advanceTimersByTimeAsync(100);
    expect(FakeWebSocket.instances).toHaveLength(2);
    client.disconnect();
    FakeWebSocket.instances[1].closeEvent();
  });
});


describe('FidesOriginWebSocket retry bounds', () => {
  beforeEach(() => {
    FakeWebSocket.instances = [];
    vi.stubGlobal('window', { WebSocket: FakeWebSocket });
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('stops after the configured attempts when authentication never completes', async () => {
    const { FidesOriginWebSocket } = await import('./websocket');
    const client = new FidesOriginWebSocket({
      url: 'wss://example.test/stream',
      apiKey: 'bad-key',
      reconnectInterval: 100,
      maxReconnectAttempts: 1,
    });
    const errors = vi.fn();
    client.on('error', errors);

    const firstConnect = client.connect();
    const first = FakeWebSocket.instances[0];
    first.open();
    first.closeEvent();
    await expect(firstConnect).rejects.toThrow('closed before opening');
    await vi.advanceTimersByTimeAsync(100);
    const second = FakeWebSocket.instances[1];
    const secondConnect = client.connect();
    second.open();
    second.closeEvent();
    await expect(secondConnect).rejects.toThrow('closed before opening');
    await vi.advanceTimersByTimeAsync(10000);

    expect(FakeWebSocket.instances).toHaveLength(2);
    expect(errors).toHaveBeenCalledWith(expect.objectContaining({
      message: 'Max reconnection attempts (1) reached',
    }));
    client.disconnect();
  });

  it('resets retry attempts only after the server confirms connected', async () => {
    const { FidesOriginWebSocket } = await import('./websocket');
    const client = new FidesOriginWebSocket({
      url: 'wss://example.test/stream',
      reconnectInterval: 100,
      maxReconnectAttempts: 1,
    });
    const connecting = client.connect();
    const socket = FakeWebSocket.instances[0];
    socket.open();
    confirmConnected(socket);
    await connecting;
    socket.onmessage?.({
      data: JSON.stringify({ type: 'system', data: { event: 'connected' }, timestamp: '' }),
    });
    socket.closeEvent();
    await vi.advanceTimersByTimeAsync(100);
    expect(FakeWebSocket.instances).toHaveLength(2);
    client.disconnect();
    FakeWebSocket.instances[1].closeEvent();
  });

  it('rejects invalid timer configuration before opening a socket', async () => {
    const { FidesOriginWebSocket } = await import('./websocket');
    expect(() => new FidesOriginWebSocket({ url: '', apiKey: 'x' })).toThrow('URL is required');
    expect(() => new FidesOriginWebSocket({
      url: 'wss://example.test', heartbeatInterval: 0,
    })).toThrow('heartbeatInterval');
    expect(() => new FidesOriginWebSocket({
      url: 'wss://example.test', maxReconnectAttempts: -1,
    })).toThrow('maxReconnectAttempts');
  });
});


describe('FidesOriginWebSocket subscription contract', () => {
  beforeEach(() => {
    FakeWebSocket.instances = [];
    vi.stubGlobal('window', { WebSocket: FakeWebSocket });
  });

  afterEach(() => vi.unstubAllGlobals());

  it('sends subscribable events and rejects lifecycle pseudo-events', async () => {
    const { FidesOriginWebSocket } = await import('./websocket');
    const client = new FidesOriginWebSocket({ url: 'wss://example.test/stream' });
    const connecting = client.connect();
    const socket = FakeWebSocket.instances[0];
    socket.open();
    confirmConnected(socket);
    await connecting;

    client.subscribe(['risk_alert']);
    expect(JSON.parse(socket.sent.at(-1)!)).toMatchObject({
      type: 'subscribe', data: { eventTypes: ['risk_alert'] },
    });
    client.unsubscribe(['risk_alert']);
    expect(JSON.parse(socket.sent.at(-1)!)).toMatchObject({
      type: 'unsubscribe', data: { eventTypes: ['risk_alert'] },
    });
    expect(() => client.subscribe(['connect'])).toThrow('Subscriptions require');
    expect(() => client.subscribe([])).toThrow('Subscriptions require');
    client.disconnect();
    socket.closeEvent();
  });
});
