import { WebSocketProvider } from 'ethers';
import { EventEmitter } from 'events';

/**
 * 规则处置级别。
 *
 * [P2-5 FIX] 原先 detector 为每条规则声明了 action 字段却无任何读取处，
 * 「命中即处置」的语义被简化成「分数够高即处置」。现在 action 随 DetectionResult
 * 传到推送侧：只有 BLOCK 级规则（且完整命中）才允许直写制裁缓存。
 */
export type RuleAction = 'BLOCK' | 'WARN';

export interface MempoolTx {
  hash: string;
  from: string;
  to: string | null;
  value: bigint;
  gasPrice: bigint;
  gasLimit: bigint;
  data: string;
  nonce: number;
  chainId: number;
  timestamp: number;
}

export interface DetectionResult {
  matched: boolean;
  confidence: number;
  riskScore: number;
  patterns: string[];
  reason: string;
  /** 贡献最高分的规则的处置级别；部分命中与行为分析一律为 WARN。 */
  action: RuleAction;
}

/** [P2-4 FIX] 同时在途的 getTransaction 上限（背压）。 */
const MAX_INFLIGHT_FETCHES = 8;
/** [P2-4 FIX] 等待队列上限；超出即显式丢弃并计数，不再无界堆积。 */
const MAX_PENDING_FETCHES = 1024;
/** [P2-4 FIX] 单笔交易最多尝试次数（含首次）。 */
const MAX_FETCH_ATTEMPTS = 3;
/** [P2-4 FIX] 指数退避基数：500ms → 1000ms。 */
const RETRY_BASE_DELAY_MS = 500;

interface FetchJob {
  provider: WebSocketProvider;
  txHash: string;
  attempts: number;
}

export class MempoolWatcher extends EventEmitter {
  private providers: WebSocketProvider[] = [];
  private isRunning = false;
  private reconnectTimers = new Map<WebSocketProvider, NodeJS.Timeout>();
  // [L-22 FIX] 去重缓存改为 Map（保持插入序）实现 FIFO 淘汰：
  // 原实现 Set 达 10 万上限时整体 clear() —— 近期去重记忆全部丢失，
  // 已见交易会重复处理。Map 逐条淘汰最旧条目，保留近期记忆。
  private processedTxs = new Map<string, true>();
  private maxCacheSize = 100000;
  // [P2-4 FIX] 拉取队列 + 在途计数 + 丢弃计数（替代「每笔 pending 各自发起一次 RPC」）。
  private pendingFetches: FetchJob[] = [];
  private activeHashes = new Set<string>();
  private inflightFetches = 0;
  private droppedFetches = 0;
  private retryTimers = new Set<NodeJS.Timeout>();

  constructor(private rpcUrls: string[]) {
    super();
    /* [P2-3 FIX] 'error' 是 EventEmitter 的保留事件名：无监听器时 emit 会抛
       ERR_UNHANDLED_ERROR 并终止进程。进程内入口（src/index.ts）注册了监听器，
       但本类同时作为公开 API 导出，外部使用方若直接 new MempoolWatcher(urls).start()
       而未注册 'error' 监听器，一次 WS 抖动就会打挂整个进程（且日志里只有一行 WS 错误，
       没有堆栈线索）。这里注册一个兜底空监听器，使 'error' 永不变成未捕获异常；
       使用方注册的监听器照常被调用（EventEmitter 会调用全部监听器）。 */
    this.on('error', () => {});
  }

  private markProcessed(txHash: string): void {
    this.processedTxs.set(txHash, true);
    while (this.processedTxs.size > this.maxCacheSize) {
      const oldest = this.processedTxs.keys().next().value;
      if (oldest === undefined) break;
      this.processedTxs.delete(oldest);
    }
  }

  /**
   * [P2-4 FIX] 入队一笔待拉取的 pending 交易。
   *
   * 原实现对每个 pending 哈希直接 `await provider.getTransaction(txHash)`：
   * N 笔 pending = N 次并发 RPC，无并发上限、无批处理、无背压；多个 provider
   * 各自独立发起，倍数叠加。高流量时段触发限流后 catch 分支静默丢弃 → 实际是漏检。
   */
  private enqueueFetch(provider: WebSocketProvider, txHash: string): void {
    if (!this.isRunning) return;
    if (this.processedTxs.has(txHash) || this.activeHashes.has(txHash)) return;
    if (this.pendingFetches.length >= MAX_PENDING_FETCHES) {
      this.droppedFetches += 1;
      if (this.droppedFetches === 1 || this.droppedFetches % 100 === 0) {
        console.warn(
          `[mempool-watcher] pending fetch queue full (${MAX_PENDING_FETCHES}); ` +
            `dropped ${this.droppedFetches} transaction(s) so far`
        );
      }
      return;
    }
    this.activeHashes.add(txHash);
    this.pendingFetches.push({ provider, txHash, attempts: 0 });
    this.pumpFetches();
  }

  private pumpFetches(): void {
    while (this.inflightFetches < MAX_INFLIGHT_FETCHES && this.pendingFetches.length > 0) {
      const job = this.pendingFetches.shift() as FetchJob;
      this.inflightFetches += 1;
      void this.runFetchJob(job)
        .catch(() => {
          /* runFetchJob 内部已处理全部失败路径 */
        })
        .finally(() => {
          this.inflightFetches -= 1;
          this.pumpFetches();
        });
    }
  }

  private async runFetchJob(job: FetchJob): Promise<void> {
    const { provider, txHash } = job;
    job.attempts += 1;
    try {
      const tx = await provider.getTransaction(txHash);
      /* [AUDIT FIX 2026-09-18 R3-W1] 原先标记后拉取：拉取失败/返回 null
         的交易被永久标记已处理 → 静默漏检。改为成功获取后才标记。 */
      if (!tx) {
        this.activeHashes.delete(txHash);
        return;
      }
      if (!this.isRunning) {
        this.activeHashes.delete(txHash);
        return;
      }
      this.markProcessed(txHash);
      this.activeHashes.delete(txHash);

      const mempoolTx: MempoolTx = {
        hash: tx.hash,
        from: tx.from,
        to: tx.to,
        value: tx.value,
        // [AUDIT FIX 2026-09-18 R3-W3] type-2 交易 gasPrice 为 null →
        // 规则恒不触发。用 maxFeePerGas 兜底。
        gasPrice: tx.gasPrice ?? tx.maxFeePerGas ?? BigInt(0),
        gasLimit: tx.gasLimit,
        data: tx.data,
        nonce: tx.nonce,
        chainId: Number(tx.chainId),
        timestamp: Date.now(),
      };

      this.emit('transaction', mempoolTx);
    } catch {
      // [P2-4 FIX] 原实现直接静默丢弃；现做有限次指数退避重试，
      // 仍失败才丢弃并留痕（不再「无痕漏检」）。
      if (job.attempts < MAX_FETCH_ATTEMPTS && this.isRunning) {
        const delay = RETRY_BASE_DELAY_MS * 2 ** (job.attempts - 1);
        const timer = setTimeout(() => {
          this.retryTimers.delete(timer);
          if (!this.isRunning) {
            this.activeHashes.delete(txHash);
            return;
          }
          this.pendingFetches.push(job);
          this.pumpFetches();
        }, delay);
        this.retryTimers.add(timer);
        return;
      }
      this.activeHashes.delete(txHash);
      console.warn(
        `[mempool-watcher] dropping ${txHash} after ${job.attempts} attempt(s)`
      );
    }
  }

  /* [AUDIT FIX 2026-09-18 R3-W2] 单 URL 建连提取为独立方法，供断线重连复用
     （原实现无重连：WS 断开期间 mempool 全丢；且初版重连调 start() 会被
     isRunning 守卫挡住——真正的修复必须按 URL 维度重建 provider）。 */
  private connectProvider(url: string): void {
    {
      try {
        const provider = new WebSocketProvider(url);

        provider.on('pending', (txHash: string) => {
          this.enqueueFetch(provider, txHash);
        });

        provider.on('error', (err) => {
          console.error(`WebSocket error on ${url}:`, err.message);
          this.emit('error', { url, error: err });
        });

        /* [AUDIT FIX 2026-09-18 R3-W2] 原无断线重连：WS 断开后仅 emit error，
           断线期间 mempool 全丢。底层 websocket close 后延迟重建 provider。 */
        type CloseHandler = (this: unknown, event: unknown) => void;
        const ws = provider.websocket as unknown as {
          onclose?: CloseHandler | null;
        };
        if (ws && typeof ws === 'object') {
          const prev = ws.onclose;
          ws.onclose = (ev: unknown) => {
            prev?.call(ws, ev);
            if (!this.isRunning || this.reconnectTimers.has(provider)) return;
            console.warn(`WebSocket closed on ${url}, reconnecting in 5s...`);
            const timer = setTimeout(() => {
              this.reconnectTimers.delete(provider);
              if (!this.isRunning) return;
              const idx = this.providers.indexOf(provider);
              if (idx >= 0) this.providers.splice(idx, 1);
              void provider.destroy().catch(() => {});
              this.connectProvider(url);
            }, 5000);
            this.reconnectTimers.set(provider, timer);
          };
        }

        this.providers.push(provider);
        console.log(`Connected to mempool: ${url}`);
      } catch (err) {
        console.error(`Failed to connect to ${url}:`, err);
      }
    }
  }

  async start(): Promise<void> {
    if (this.isRunning) return;
    this.isRunning = true;

    for (const url of this.rpcUrls) {
      this.connectProvider(url);
    }

    this.emit('started');
  }

  stop(): void {
    this.isRunning = false;
    for (const timer of this.reconnectTimers.values()) clearTimeout(timer);
    this.reconnectTimers.clear();
    // [P2-4 FIX] 停止时清空重试定时器、等待队列与在途去重集合。
    for (const timer of this.retryTimers) clearTimeout(timer);
    this.retryTimers.clear();
    this.pendingFetches.length = 0;
    this.activeHashes.clear();
    for (const provider of this.providers) {
      void provider.destroy().catch(() => {});
    }
    this.providers = [];
    this.emit('stopped');
  }

  getStats(): {
    providers: number;
    cachedTxs: number;
    running: boolean;
    queuedTxs: number;
    inflightTxs: number;
    droppedTxs: number;
  } {
    return {
      providers: this.providers.length,
      cachedTxs: this.processedTxs.size,
      running: this.isRunning,
      queuedTxs: this.pendingFetches.length,
      inflightTxs: this.inflightFetches,
      droppedTxs: this.droppedFetches,
    };
  }
}
