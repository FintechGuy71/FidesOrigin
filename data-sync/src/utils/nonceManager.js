const { createHash } = require('crypto');

/**
 * 并发安全的 Nonce 管理器
 * 解决多线程/多进程环境下的 nonce 冲突问题
 */

class NonceManager {
  constructor(provider, walletAddress, options = {}) {
    this.provider = provider;
    this.walletAddress = walletAddress;
    this._nonce = null;
    this._pending = new Map(); // txHash -> { nonce, submittedAt }
    // [P3 修复] markCompleted 的 success 标志此前是死参数；这里加可观测计数。
    this.stats = { completed: 0, failed: 0 };
    this._lock = Promise.resolve();
    this._initialized = false;

    // [P2 修复] 互斥锁超时：一次挂起的 RPC 调用不得永久阻塞所有 nonce 操作
    this.lockTimeoutMs = Number.isFinite(options.lockTimeoutMs)
      ? options.lockTimeoutMs
      : 30000;
    // [P1 修复] pending 交易多久之后视为「已从 mempool 消失」而可回收其 nonce
    this.stalePendingMs = Number.isFinite(options.stalePendingMs)
      ? options.stalePendingMs
      : 300000; // 5 分钟（与链上确认截止时间一致）
  }

  /**
   * 初始化 nonce（从链上获取最新 pending nonce）
   */
  async initialize() {
    // [High Fix] Use double-checked locking to prevent TOCTOU race
    if (this._initialized) return this._nonce;
    const release = await this._acquireLock();
    try {
      if (this._initialized) return this._nonce; // double-check after acquiring lock
      this._nonce = await this.provider.getTransactionCount(this.walletAddress, 'pending');
      if (!Number.isSafeInteger(this._nonce) || this._nonce < 0) {
        throw new Error(`Invalid nonce from provider: ${this._nonce}`);
      }
      this._initialized = true;
      return this._nonce;
    } finally {
      release();
    }
  }

  /**
   * 获取下一个可用 nonce（原子操作）
   */
  async getNextNonce() {
    // initialize() 内部也会加锁，必须在进入本方法的临界区之前调用，
    // 否则首次取号会在同一把 Promise 锁上自等待形成死锁。
    if (!this._initialized) await this.initialize();
    const release = await this._acquireLock();
    try {
      let nonce = this._nonce;
      // [P1 修复] 跳过仍被 pending 交易占用的 nonce：回退后可能出现
      // 「空洞在低位、在途交易在高位」的情况，直接自增会与在途交易撞 nonce
      //（在途交易被替换、永不确认）
      while (this._isPendingNonce(nonce)) nonce += 1;
      this._nonce = nonce + 1;
      return nonce;
    } finally {
      release();
    }
  }

  /**
   * 私有：某个 nonce 是否仍被在途（pending）交易占用
   */
  _isPendingNonce(nonce) {
    for (const info of this._pending.values()) {
      if (info.nonce === nonce) return true;
    }
    return false;
  }

  /**
   * 预分配 nonce 用于批量交易
   */
  async allocateNonces(count) {
    if (!Number.isSafeInteger(count) || count <= 0 || count > 1000) {
      throw new Error(`Invalid count for allocateNonces: ${count}. Must be a positive integer <= 1000`);
    }
    if (!this._initialized) await this.initialize();
    const release = await this._acquireLock();
    try {
      const startNonce = this._nonce;
      this._nonce += count;
      return Array.from({ length: count }, (_, i) => startNonce + i);
    } finally {
      release();
    }
  }

  /**
   * 标记交易已提交（用于追踪 pending）
   */
  markSubmitted(txHash, nonce) {
    this._pending.set(txHash, { nonce, submittedAt: Date.now() });
  }

  /**
   * 标记交易已确认/失败，释放 nonce
   */
  markCompleted(txHash, success = true) {
    const info = this._pending.get(txHash);
    if (!info) return false;
    this._pending.delete(txHash);
    // [P3 修复] 旧实现接受 `success` 却完全忽略它 —— 成功与失败的交易处理完全一样，
    // 调用方无法观测结果。失败仍【不】自动回退 nonce（EIP 规则：nonce 只能递增，
    // 回退会造成 nonce 复用），但必须可观测：计入 stats 并在 getStatus() 暴露。
    this.stats.completed += 1;
    if (success === false) this.stats.failed += 1;
    return true;
  }

  /**
   * 同步链上 nonce（用于恢复或重启后）
   *
   * [P1 修复] 旧实现只允许 nonce 前移：交易被丢弃/被替换后本地 _nonce 会永久
   * 领先链上 pending nonce，之后所有交易都用「未来 nonce」签名 → 留在 mempool
   * 永不确认，链上发布静默停滞。
   * 现在链上 nonce 落后时回退到「未被 pending 交易占用的空洞」：
   *   - provider 的 pending 计数已包含 mempool 交易，因此 nonce >= chainNonce 的
   *     pending 记录若超过 stalePendingMs 仍未被链上看到，视为已被丢弃 → 释放；
   *   - 仍被 pending 交易占用的 nonce 不可复用（Ethereum 要求 nonce 连续），
   *     因此空洞从 chainNonce 起逐个跳过被占用的 nonce。
   */
  async syncFromChain() {
    const release = await this._acquireLock();
    try {
      const chainNonce = await this.provider.getTransactionCount(this.walletAddress, 'pending');
      if (!Number.isSafeInteger(chainNonce) || chainNonce < 0) {
        throw new Error(`Invalid nonce from provider: ${chainNonce}`);
      }

      // 尚未初始化 → 直接采用链上 nonce
      if (this._nonce === null || this._nonce === undefined) {
        this._nonce = chainNonce;
        return this._nonce;
      }

      // 如果链上 nonce 大于本地，说明有外部交易，需要同步（只前移）
      if (chainNonce > this._nonce) {
        this._nonce = chainNonce;
        return this._nonce;
      }

      // 链上 nonce 落后 → 回退到未被 pending 交易占用的空洞
      if (chainNonce < this._nonce) {
        const now = Date.now();
        const occupied = new Set();
        for (const [txHash, info] of this._pending) {
          if (now - info.submittedAt >= this.stalePendingMs) {
            // 超过确认截止时间仍未确认 → 视为已被丢弃/被替换，释放其 nonce
            this._pending.delete(txHash);
            continue;
          }
          // nonce < chainNonce 说明链上已消费（已上链），不再占用空洞
          if (info.nonce >= chainNonce) occupied.add(info.nonce);
        }

        // 回退到「未被在途交易占用」的空洞
        let target = chainNonce;
        while (occupied.has(target)) target += 1;
        if (target < this._nonce) this._nonce = target;
      }

      return this._nonce;
    } finally {
      release();
    }
  }

  /**
   * 获取当前 pending 交易数
   */
  getPendingCount() {
    return this._pending.size;
  }

  /**
   * 获取当前 nonce 状态（用于调试）
   */
  getStatus() {
    return {
      localNonce: this._nonce,
      pendingCount: this._pending.size,
      initialized: this._initialized,
      // [P3 修复] 新增：markCompleted 的成功/失败计数（此前 success 是死参数）
      stats: { completed: this.stats.completed, failed: this.stats.failed },
    };
  }

  /**
   * 私有：获取锁（带超时）
   *
   * [P2 修复] 旧实现无超时：一次挂起的 RPC 调用会让 _lock 链永久阻塞，
   * 之后所有 nonce 操作（getNextNonce / syncFromChain / allocateNonces）全部挂死。
   * 超时后断开锁链（持有者视为已挂起），避免单点故障扩散到整个进程。
   */
  async _acquireLock(timeoutMs = this.lockTimeoutMs) {
    let release;
    const newLock = new Promise(resolve => { release = resolve; });
    const oldLock = this._lock;
    this._lock = oldLock.then(() => newLock);

    let timer = null;
    try {
      await Promise.race([
        oldLock,
        new Promise((_, reject) => {
          timer = setTimeout(
            () => reject(new Error(`NonceManager 锁获取超时 (${timeoutMs}ms)`)),
            timeoutMs
          );
          if (typeof timer.unref === 'function') timer.unref();
        }),
      ]);
    } catch (err) {
      // 持锁者可能已挂起 → 断开锁链，让后续操作可以继续
      this._lock = Promise.resolve();
      throw err;
    } finally {
      if (timer) clearTimeout(timer);
    }
    return release;
  }
}

module.exports = { NonceManager };
