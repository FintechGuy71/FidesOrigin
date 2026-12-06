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
 * const ws = new FidesOriginWebSocket({
 *   url: 'wss://your-verified-backend/api/v1/monitor/stream',
 *   apiKey: 'your-api-key'
 * });
 *
 * ws.on('transaction', (event) => {
 *   console.log('New transaction:', event.transaction.hash);
 * });
 *
 * ws.on('risk_alert', (event) => {
 *   console.log('Risk alert:', event.riskAssessment?.overallLevel);
 * });
 *
 * await ws.connect();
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
      ...options,
    };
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

      socket.onclose = () => {
        if (this.ws !== socket) return;
        clearTimeout(connectionTimeout);
        this.connectedHandler = null;
        this.stopHeartbeat();
        this.ws = null;
        this.disconnectCallbacks.forEach((cb) => cb());
        rejectOnce(new FidesOriginError('WebSocket closed before opening', 'NETWORK_ERROR'));
        if (!this.isManualClose) this.scheduleReconnect();
      };
    });

    return this.connectingPromise;
  }

  /**
   * Disconnect from the WebSocket server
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

    // [Fix] Clear callback arrays on disconnect to prevent memory leaks in long-running apps
    this.eventCallbacks.transaction = [];
    this.eventCallbacks.risk_alert = [];
    this.eventCallbacks.compliance_alert = [];
    this.connectCallbacks = [];
    this.disconnectCallbacks = [];
    this.errorCallbacks = [];

    if (this.options.debug) {
      console.log('[FidesOriginWebSocket] Disconnected');
    }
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
    const enforceLimit = (arr: any[]) => {
      if (arr.length >= this.MAX_CALLBACKS) {
        if (this.options.debug) {
          console.warn(`[FidesOriginWebSocket] Callback limit (${this.MAX_CALLBACKS}) reached for event "${event}"`);
        }
        arr.shift(); // remove oldest callback
      }
    };

    switch (event) {
      case 'transaction':
      case 'risk_alert':
      case 'compliance_alert':
        enforceLimit(this.eventCallbacks[event]);
        this.eventCallbacks[event].push(callback as WebSocketEventCallback);
        break;
      case 'connect':
        enforceLimit(this.connectCallbacks);
        this.connectCallbacks.push(callback as WebSocketConnectCallback);
        break;
      case 'disconnect':
        enforceLimit(this.disconnectCallbacks);
        this.disconnectCallbacks.push(callback as WebSocketDisconnectCallback);
        break;
      case 'error':
        enforceLimit(this.errorCallbacks);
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
      if (payload && typeof payload === 'object' && (payload as any).event === 'connected') {
        this.reconnectAttempts = 0;
        this.connectedHandler?.();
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

    if (this.options.debug) {
      console.log(
        `[FidesOriginWebSocket] Reconnecting in ${exponentialDelay}ms (attempt ${this.reconnectAttempts})`
      );
    }

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.isManualClose) void this.connect().catch(() => undefined);
    }, exponentialDelay);
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.heartbeatTimer = setInterval(() => {
      const socket = this.ws;
      if (socket?.readyState !== getWebSocketImpl().OPEN) return;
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
