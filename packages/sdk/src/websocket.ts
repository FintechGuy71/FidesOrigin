/**
 * FidesOrigin WebSocket Client
 * Real-time transaction monitoring and risk alerts
 */

import type { TransactionEvent, WebSocketMessage } from './_shared';
import { WEBSOCKET_CONFIG } from './_shared';
import { FidesOriginError } from './error';
import type { WebSocketEventType } from './types';

// [P1 Fix] Lazy-load WebSocket implementation for SSR compatibility
let _WebSocketImpl: typeof WebSocket | null = null;
function getWebSocketImpl(): typeof WebSocket {
  if (_WebSocketImpl) return _WebSocketImpl;
  if (typeof window !== 'undefined' && typeof window.WebSocket !== 'undefined') {
    _WebSocketImpl = window.WebSocket;
  } else {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      _WebSocketImpl = require('isomorphic-ws') as typeof WebSocket;
    } catch {
      throw new FidesOriginError(
        'WebSocket implementation not available. Install "ws" or run in a browser environment.',
        'NETWORK_ERROR'
      );
    }
  }
  return _WebSocketImpl;
}

/**
 * Map a WebSocket close code to a precise error.
 *
 * [Audit 2026-12-07 #18 P3] The backend closes with a specific code instead of
 * dropping the connection:
 *   4000 — no addresses provided (monitor.py:86)
 *   4001 — authentication required / invalid API key / auth timeout (monitor.py:118-146)
 *   4003 — origin not allowed / too many pending authentications (monitor.py:81,101)
 *   4009 — authentication message too large (monitor.py:111)
 *   1011 — authentication unavailable, server-side failure (monitor.py:138)
 * The client previously discarded the close code and always reported
 * 'WebSocket closed before opening', so an authentication failure looked like a
 * generic transport error (or, worse, a 10 s timeout).
 */
function describeCloseError(code?: number, reason?: string): FidesOriginError {
  const suffix = reason ? `: ${reason}` : '';
  if (code === 4001) {
    // [R5] 后端 4001 是复用码：除鉴权外还用于 "Too many addresses"
    // （monitor.py:89）与 "Invalid address format"（monitor.py:95）。
    // 只有鉴权类 reason 才给「请传 apiKey」的指引，否则会把配置错误误导成凭证问题。
    const authReason = /authentication|api key|auth message/i;
    if (!reason || authReason.test(reason)) {
      return new FidesOriginError(
        `WebSocket authentication failed${suffix}. ` +
        'Pass an apiKey to createWebSocket() — the server rejects unauthenticated connections.',
        'UNAUTHORIZED'
      );
    }
    return new FidesOriginError(
      `WebSocket connection rejected by the server${suffix}`,
      'BAD_REQUEST'
    );
  }
  if (code === 4003) {
    return new FidesOriginError(
      `WebSocket connection rejected by the server${suffix}`,
      'UNAUTHORIZED'
    );
  }
  if (code === 4000) {
    return new FidesOriginError(
      `WebSocket connection rejected: no addresses were provided${suffix}`,
      'BAD_REQUEST'
    );
  }
  // [R5] 4009 / 1011 此前落到通用 NETWORK_ERROR，把「消息过大」与
  // 「服务端鉴权不可用」都伪装成传输故障。
  if (code === 4009) {
    return new FidesOriginError(
      `WebSocket authentication message rejected as too large${suffix}`,
      'BAD_REQUEST'
    );
  }
  if (code === 1011) {
    return new FidesOriginError(
      `WebSocket authentication is temporarily unavailable${suffix}`,
      'SERVER_ERROR'
    );
  }
  return new FidesOriginError(
    `WebSocket closed before opening${code ? ` (code ${code})` : ''}${suffix}`,
    'NETWORK_ERROR'
  );
}

export interface WebSocketClientOptions {
  /** WebSocket server URL */
  url: string;
  /** API key for authentication */
  apiKey?: string;
  /** Reconnect interval in milliseconds */
  reconnectInterval?: number;
  /** Maximum reconnection attempts */
  maxReconnectAttempts?: number;
  /** Heartbeat interval in milliseconds */
  heartbeatInterval?: number;
  /** Enable debug logging */
  debug?: boolean;
  /** Reconnect automatically after an unexpected disconnect (default: true) */
  autoReconnect?: boolean;
  /** Event types subscribed right after the server confirms the connection */
  subscriptions?: WebSocketEventType[];
}

export type WebSocketEventCallback = (event: TransactionEvent) => void;
export type WebSocketErrorCallback = (error: FidesOriginError) => void;
export type WebSocketConnectCallback = () => void;
export type WebSocketDisconnectCallback = () => void;

const SUBSCRIBABLE_EVENTS = new Set(['transaction', 'risk_alert', 'compliance_alert']);

function validateSubscriptionEvents(eventTypes: WebSocketEventType[]): void {
  if (
    !Array.isArray(eventTypes) ||
    eventTypes.length === 0 ||
    eventTypes.some(event => !SUBSCRIBABLE_EVENTS.has(event))
  ) {
    throw new FidesOriginError(
      'Subscriptions require non-empty transaction/risk_alert/compliance_alert event types',
      'BAD_REQUEST'
    );
  }
}

/**
 * FidesOriginWebSocket - Real-time WebSocket client
 *
 * Provides connection management, automatic reconnection, heartbeat,
 * and typed event handling for real-time risk alerts.
 *
 * The public serverless website does not expose WebSocket streaming.
 * Supply a verified self-hosted backend URL instead of a retired public hostname.
 * @example
 * ```ts
 * import type { FidesOriginClient } from '@fintechguy71/fidesorigin-sdk';
 *
 * // Server only. Use the streaming endpoint of your self-hosted backend.
 * async function monitor(client: FidesOriginClient, address: string) {
 *   const ws = client.createWebSocket({ addresses: [address], subscriptions: ['risk_alert'] });
 *   ws.on('risk_alert', event => console.log(event.type));
 *   try {
 *     await ws.connect();
 *     return () => ws.disconnect();
 *   } catch (error) {
 *     ws.disconnect();
 *     throw error;
 *   }
 * }
 * ```
 */
export class FidesOriginWebSocket {
  private ws: WebSocket | null = null;
  private options: Required<WebSocketClientOptions>;
  private reconnectAttempts = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private isManualClose = false;
  private connectingPromise: Promise<void> | null = null;
  private connectedHandler: (() => void) | null = null;
  /** Timestamp of the last heartbeat acknowledgement (pong) — used for liveness. */
  private lastPongAt = 0;

  private eventCallbacks: {
    transaction: WebSocketEventCallback[];
    risk_alert: WebSocketEventCallback[];
    compliance_alert: WebSocketEventCallback[];
  } = {
    transaction: [],
    risk_alert: [],
    compliance_alert: [],
  };

  private connectCallbacks: WebSocketConnectCallback[] = [];
  private disconnectCallbacks: WebSocketDisconnectCallback[] = [];
  private errorCallbacks: WebSocketErrorCallback[] = [];
  private readonly MAX_CALLBACKS = 100;

  constructor(options: WebSocketClientOptions) {
    this.options = {
      reconnectInterval: WEBSOCKET_CONFIG.reconnectInterval,
      maxReconnectAttempts: WEBSOCKET_CONFIG.maxReconnectAttempts,
      heartbeatInterval: WEBSOCKET_CONFIG.heartbeatInterval,
      debug: false,
      apiKey: '',
      autoReconnect: true,
      subscriptions: [],
      ...options,
    };
    // 显式传入 undefined 时回退到默认值
    if (!this.options.subscriptions) this.options.subscriptions = [];
    if (this.options.autoReconnect === undefined) this.options.autoReconnect = true;
    if (!this.options.url || typeof this.options.url !== 'string') {
      throw new FidesOriginError('WebSocket URL is required', 'BAD_REQUEST');
    }
    if (!Number.isFinite(this.options.reconnectInterval) || this.options.reconnectInterval < 0) {
      throw new FidesOriginError('reconnectInterval must be finite and non-negative', 'BAD_REQUEST');
    }
    if (!Number.isInteger(this.options.maxReconnectAttempts) || this.options.maxReconnectAttempts < 0) {
      throw new FidesOriginError('maxReconnectAttempts must be a non-negative integer', 'BAD_REQUEST');
    }
    if (!Number.isFinite(this.options.heartbeatInterval) || this.options.heartbeatInterval <= 0) {
      throw new FidesOriginError('heartbeatInterval must be finite and positive', 'BAD_REQUEST');
    }
    // [P2-8] 订阅类型在构造时校验，避免连上之后才发现配置非法
    if (this.options.subscriptions.length > 0) {
      validateSubscriptionEvents(this.options.subscriptions);
    }
  }

  /**
   * Connect to the WebSocket server
   *
   * @returns Promise that resolves when connected
   */
  connect(): Promise<void> {
    // [High Fix] If already connected, resolve immediately
    if (this.ws?.readyState === getWebSocketImpl().OPEN) {
      return Promise.resolve();
    }

    // [High Fix] If already connecting, return existing promise to prevent concurrent connections
    if (this.connectingPromise) {
      return this.connectingPromise;
    }

    this.isManualClose = false;

    this.connectingPromise = new Promise((resolve, reject) => {
      // [High Fix] Force wss:// to prevent plaintext API Key transmission
      const connectUrl = this.options.url.replace(/^ws:/, 'wss:');
      if (!connectUrl.startsWith('wss:')) {
        this.connectingPromise = null;
        throw new FidesOriginError(
          'WebSocket URL must use wss:// protocol for secure API key transmission',
          'NETWORK_ERROR'
        );
      }

      if (this.options.debug) {
        console.log('[FidesOriginWebSocket] Connecting to', connectUrl);
      }

      const socket = new (getWebSocketImpl())(connectUrl) as WebSocket;
      this.ws = socket;
      let settled = false;
      const resolveOnce = () => {
        if (settled) return;
        settled = true;
        this.connectingPromise = null;
        resolve();
      };
      const rejectOnce = (error: FidesOriginError) => {
        if (settled) return;
        settled = true;
        this.connectingPromise = null;
        reject(error);
      };

      const connectionTimeout = setTimeout(() => {
        if (this.ws !== socket) return;
        const err = new FidesOriginError('WebSocket connection timeout (10s)', 'TIMEOUT');
        this.errorCallbacks.forEach((cb) => cb(err));
        socket.close();
        rejectOnce(err);
      }, 10000);

      this.connectedHandler = () => {
        clearTimeout(connectionTimeout);
        this.connectedHandler = null;
        this.startHeartbeat();
        // [P2-8] 握手完成后按配置订阅事件类型
        if (this.options.subscriptions.length > 0) {
          try {
            this.subscribe(this.options.subscriptions);
          } catch (error) {
            if (this.options.debug) {
              console.error('[FidesOriginWebSocket] Failed to apply subscriptions', error);
            }
          }
        }
        this.connectCallbacks.forEach((cb) => cb());
        resolveOnce();
      };

      socket.onopen = () => {
        if (this.ws !== socket || this.isManualClose) {
          socket.close();
          rejectOnce(new FidesOriginError('WebSocket connection was cancelled', 'NETWORK_ERROR'));
          return;
        }
        if (this.options.debug) console.log('[FidesOriginWebSocket] Transport opened; awaiting authentication');
        if (this.options.apiKey) {
          if (this.options.debug) console.log('[FidesOriginWebSocket] Sending auth message');
          try {
            socket.send(JSON.stringify({ type: 'auth', api_key: this.options.apiKey }));
          } catch {
            const err = new FidesOriginError('Failed to send WebSocket authentication', 'NETWORK_ERROR');
            this.errorCallbacks.forEach((cb) => cb(err));
            socket.close();
            rejectOnce(err);
            return;
          }
        }
        // connect() resolves only after handleMessage receives system/connected.
      };

      socket.onmessage = (event) => {
        if (this.ws === socket) this.handleMessage(event.data);
      };

      socket.onerror = (error) => {
        if (this.ws !== socket) return;
        clearTimeout(connectionTimeout);
        const err = new FidesOriginError(
          'WebSocket connection error',
          'NETWORK_ERROR',
          { cause: error instanceof Error ? error : undefined }
        );
        this.errorCallbacks.forEach((cb) => cb(err));
        rejectOnce(err);
        socket.close();
      };

      socket.onclose = (event) => {
        if (this.ws !== socket) return;
        clearTimeout(connectionTimeout);
        this.connectedHandler = null;
        this.stopHeartbeat();
        this.ws = null;
        this.disconnectCallbacks.forEach((cb) => cb());
        // [Audit 2026-12-07 #18 P3] 之前 onclose 丢弃了 close code：
        // 未携带 API key 的连接会被后端以 4001 关闭
        // （backend/app/controllers/monitor.py:118），客户端却要等满 10 秒
        // 才报 'WebSocket connection timeout (10s)' —— 把鉴权失败伪装成网络超时。
        rejectOnce(describeCloseError(event?.code, event?.reason));
        if (!this.isManualClose) this.scheduleReconnect();
      };
    });

    return this.connectingPromise;
  }

  /**
   * Disconnect from the WebSocket server.
   *
   * [P1-5] 此处曾顺带清空所有用户注册的回调 → 文档化的 disconnect()/connect()
   * 周期之后事件静默不再投递。批量移除请显式调用 removeAllListeners()。
   */
  disconnect(): void {
    this.isManualClose = true;
    this.connectedHandler = null;
    this.stopHeartbeat();

    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    if (this.ws) {
      // 保留实例身份到 onclose，使 pending connect() 能被拒绝并清理；
      // isManualClose 会阻止该 close 事件安排重连。
      this.ws.close();
    }

    if (this.options.debug) {
      console.log('[FidesOriginWebSocket] Disconnected');
    }
  }

  /**
   * Remove every registered handler.
   *
   * [P1-5] 批量移除回调的显式入口；disconnect() 不再隐式清空回调。
   */
  removeAllListeners(): void {
    this.eventCallbacks.transaction = [];
    this.eventCallbacks.risk_alert = [];
    this.eventCallbacks.compliance_alert = [];
    this.connectCallbacks = [];
    this.disconnectCallbacks = [];
    this.errorCallbacks = [];
  }

  /**
   * Subscribe to server-side event types
   */
  subscribe(eventTypes: WebSocketEventType[]): void {
    validateSubscriptionEvents(eventTypes);
    this.send('subscribe', { eventTypes });
  }

  /**
   * Unsubscribe from server-side event types
   */
  unsubscribe(eventTypes: WebSocketEventType[]): void {
    validateSubscriptionEvents(eventTypes);
    this.send('unsubscribe', { eventTypes });
  }

  /**
   * Subscribe to an event type
   *
   * @param event - Event type to subscribe to
   * @param callback - Callback function
   */
  on(event: 'transaction' | 'risk_alert' | 'compliance_alert', callback: WebSocketEventCallback): void;
  on(event: 'connect', callback: WebSocketConnectCallback): void;
  on(event: 'disconnect', callback: WebSocketDisconnectCallback): void;
  on(event: 'error', callback: WebSocketErrorCallback): void;
  on(
    event: string,
    callback: WebSocketEventCallback | WebSocketConnectCallback | WebSocketDisconnectCallback | WebSocketErrorCallback
  ): void {
    // [Fix] Prevent unbounded callback array growth (memory leak protection)
    // [Audit 2026-12-07 #18 P3] 达到上限时此前会静默 shift() 掉最早的回调：
    // 调用方毫不知情，而被丢弃的回调也无法再用 off() 注销 → 事件悄悄不再投递。
    // 现在：始终告警，并【拒绝】这次注册（不静默丢弃已有回调）。
    const enforceLimit = (arr: any[]): boolean => {
      if (arr.length < this.MAX_CALLBACKS) return true;
      console.warn(
        `[FidesOriginWebSocket] Callback limit (${this.MAX_CALLBACKS}) reached for event "${event}" ` +
        '— the new callback was NOT registered. Call off() to remove a listener first.'
      );
      return false;
    };

    switch (event) {
      case 'transaction':
      case 'risk_alert':
      case 'compliance_alert':
        if (!enforceLimit(this.eventCallbacks[event])) return;
        this.eventCallbacks[event].push(callback as WebSocketEventCallback);
        break;
      case 'connect':
        if (!enforceLimit(this.connectCallbacks)) return;
        this.connectCallbacks.push(callback as WebSocketConnectCallback);
        break;
      case 'disconnect':
        if (!enforceLimit(this.disconnectCallbacks)) return;
        this.disconnectCallbacks.push(callback as WebSocketDisconnectCallback);
        break;
      case 'error':
        if (!enforceLimit(this.errorCallbacks)) return;
        this.errorCallbacks.push(callback as WebSocketErrorCallback);
        break;
    }
  }

  /**
   * Unsubscribe from an event type
   */
  off(event: 'transaction' | 'risk_alert' | 'compliance_alert', callback: WebSocketEventCallback): void;
  off(event: 'connect', callback: WebSocketConnectCallback): void;
  off(event: 'disconnect', callback: WebSocketDisconnectCallback): void;
  off(event: 'error', callback: WebSocketErrorCallback): void;
  off(
    event: string,
    callback: WebSocketEventCallback | WebSocketConnectCallback | WebSocketDisconnectCallback | WebSocketErrorCallback
  ): void {
    switch (event) {
      case 'transaction':
      case 'risk_alert':
      case 'compliance_alert':
        this.eventCallbacks[event] = this.eventCallbacks[event].filter((cb) => cb !== callback);
        break;
      case 'connect':
        this.connectCallbacks = this.connectCallbacks.filter((cb) => cb !== callback);
        break;
      case 'disconnect':
        this.disconnectCallbacks = this.disconnectCallbacks.filter((cb) => cb !== callback);
        break;
      case 'error':
        this.errorCallbacks = this.errorCallbacks.filter((cb) => cb !== callback);
        break;
    }
  }

  /**
   * Send a message to the server
   *
   * @param type - Message type
   * @param data - Message payload
   */
  send(type: string, data: unknown): void {
    if (this.ws?.readyState !== getWebSocketImpl().OPEN) {
      throw new FidesOriginError('WebSocket is not connected', 'NETWORK_ERROR');
    }

    const message: WebSocketMessage = {
      type,
      data,
      timestamp: new Date().toISOString(),
    };

    // [High Fix] Handle BigInt serialization to prevent JSON.stringify crash
    this.ws.send(JSON.stringify(message, (_, v) => typeof v === 'bigint' ? v.toString() : v));
  }

  /**
   * Check if WebSocket is connected
   */
  isConnected(): boolean {
    return this.ws?.readyState === getWebSocketImpl().OPEN;
  }

  /**
   * Get current connection state
   */
  getReadyState(): number {
    return this.ws?.readyState ?? getWebSocketImpl().CLOSED;
  }

  private handleMessage(data: string | ArrayBufferLike | ArrayBufferView): void {
    let message: WebSocketMessage<unknown>;
    try {
      const parsed = JSON.parse(data.toString());
      if (!parsed || typeof parsed !== 'object' || typeof parsed.type !== 'string') return;
      message = parsed as WebSocketMessage<unknown>;
    } catch (error) {
      if (this.options.debug) console.error('[FidesOriginWebSocket] Failed to parse message', error);
      return;
    }

    if (this.options.debug) {
      console.log('[FidesOriginWebSocket] Message received', message.type);
    }
    if (message.type === 'system') {
      const payload = message.data;
      if (payload && typeof payload === 'object') {
        const event = (payload as { event?: string }).event;
        // [P3-4] 后端对 ping 的回应是 system/pong —— 记录它用于存活检测
        if (event === 'pong') {
          this.lastPongAt = Date.now();
          return;
        }
        if (event === 'connected') {
          this.reconnectAttempts = 0;
          this.connectedHandler?.();
        }
      }
      return;
    }
    if (!['transaction', 'risk_alert', 'compliance_alert'].includes(message.type)) return;

    const callbacks = this.eventCallbacks[message.type as 'transaction' | 'risk_alert' | 'compliance_alert'];
    const payload = message.data;
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return;
    // 服务端的事件类型在外层；兼容旧服务端把 type 放在 data 内的格式。
    const event = (typeof (payload as TransactionEvent).type === 'string'
      ? payload
      : { ...payload, type: message.type }) as TransactionEvent;
    for (const callback of [...callbacks]) {
      try {
        callback(event);
      } catch (error) {
        // 一个业务回调不能中断其他回调或连接的消息循环。
        if (this.options.debug) console.error('[FidesOriginWebSocket] Event callback failed', error);
      }
    }
  }

  private scheduleReconnect(): void {
    if (this.isManualClose || this.reconnectTimer) return;
    // [P2-8] autoReconnect: false → 不再自动重连
    if (!this.options.autoReconnect) return;
    if (this.reconnectAttempts >= this.options.maxReconnectAttempts) {
      const error = new FidesOriginError(
        `Max reconnection attempts (${this.options.maxReconnectAttempts}) reached`,
        'NETWORK_ERROR'
      );
      this.errorCallbacks.forEach((cb) => cb(error));
      return;
    }

    this.reconnectAttempts++;
    const baseDelay = this.options.reconnectInterval;
    const exponentialDelay = Math.min(
      baseDelay * Math.pow(2, this.reconnectAttempts - 1),
      30000
    );
    // [P3-4] 退避加入抖动：实际延迟在名义指数退避的 [0.75x, 1.0x] 区间内随机，
    // 避免大量客户端在同一时刻集中重连，且不会超过名义退避上限。
    const delay = exponentialDelay - exponentialDelay * 0.25 * Math.random();

    if (this.options.debug) {
      console.log(
        `[FidesOriginWebSocket] Reconnecting in ${Math.round(delay)}ms (attempt ${this.reconnectAttempts})`
      );
    }

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.isManualClose) void this.connect().catch(() => undefined);
    }, delay);
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.lastPongAt = Date.now();
    this.heartbeatTimer = setInterval(() => {
      const socket = this.ws;
      if (socket?.readyState !== getWebSocketImpl().OPEN) return;

      // [P3-4] 存活检测：超过 2 倍心跳间隔没有收到 pong → 判定连接已死，关闭并触发重连
      if (this.lastPongAt && Date.now() - this.lastPongAt > this.options.heartbeatInterval * 2) {
        const err = new FidesOriginError(
          'WebSocket heartbeat timed out (no pong received)',
          'TIMEOUT'
        );
        this.errorCallbacks.forEach((cb) => cb(err));
        this.lastPongAt = 0;
        socket.close();
        return;
      }

      try {
        this.send('ping', {});
      } catch (error) {
        const err = new FidesOriginError('WebSocket heartbeat failed', 'NETWORK_ERROR');
        this.errorCallbacks.forEach((cb) => cb(err));
        socket.close();
      }
    }, this.options.heartbeatInterval);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }
}

export default FidesOriginWebSocket;
