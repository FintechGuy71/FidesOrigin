"use strict";

/**
 * 回归测试：审查单元 20（data-sync/src/services）本轮修复（2026-12-09）。
 *
 * 覆盖：P2-9 / P2-10 / P2-11 / P2-12 / P2-6 / P2-7 / P2-8 / P3-14 /
 *       P2-2 / P2-3 / P2-4 / P2-5 / P3-2 / P3-3 /
 *       P2-16 / P2-17 / P2-19 / P2-20 / P3-12 /
 *       P2-18 / P2-13 / P2-14 / P2-15 / P3-7
 *
 * 全部使用 mock，不发起任何真实网络请求（DNS 亦被替换）。
 */

const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const dns = require("dns");
const { ethers } = require("ethers");

const { DatabaseService } = require("../src/services/databaseService");
const { DLQService } = require("../src/services/dlq");
const { IncrementalSyncScheduler } = require("../src/services/scheduler");
const { BlockchainSyncService, CONTRACT_ABI, GasLimitExceededError } = require("../src/services/blockchainService");
const { ChainWriteLock } = require("../src/services/chainWriteLock");
const { downloadWithResume, downloadTextWithResume } = require("../src/services/resilientDownload");
const { isPrivateIp } = require("../src/validators");

const ADDR = "0x" + "a".repeat(40);

// ============ databaseService ============

test("P2-9: riskScore 非有限数必须抛错进入错误明细；小数截断、越界夹取、字符串按数值解析", () => {
  const db = Object.create(DatabaseService.prototype);
  assert.strictEqual(db.normalizeRiskScore(55.5), 55);
  assert.strictEqual(db.normalizeRiskScore("95"), 95);
  assert.strictEqual(db.normalizeRiskScore(150), 100);
  assert.strictEqual(db.normalizeRiskScore(-5), 0);
  assert.strictEqual(db.normalizeRiskScore(null), 0);
  assert.strictEqual(db.normalizeRiskScore(undefined), 0);
  assert.throws(() => db.normalizeRiskScore(NaN), /invalid riskScore/);
  assert.throws(() => db.normalizeRiskScore("abc"), /invalid riskScore/);
  assert.throws(() => db.normalizeRiskScore(Infinity), /invalid riskScore/);
});

test("P2-10: sources 为单个字符串时来源标签不得丢失（source 参数必须被用上）", () => {
  const db = Object.create(DatabaseService.prototype);
  assert.deepStrictEqual(db.resolveSourceList("OFAC_SDN", "FALLBACK"), ["OFAC_SDN"]);
  assert.deepStrictEqual(db.resolveSourceList(JSON.stringify(["A", "B"]), "FALLBACK"), ["A", "B"]);
  assert.deepStrictEqual(db.resolveSourceList(["A"], "FALLBACK"), ["A"]);
  assert.deepStrictEqual(db.resolveSourceList(null, "FALLBACK"), ["FALLBACK"]);
  assert.deepStrictEqual(db.resolveSourceList("   ", "FALLBACK"), ["FALLBACK"]);
  // 以 `{` / `[` 开头的字符串是【序列化尝试】而非标签字面量：解析失败必须回落 [source]，
  // 不得把畸形串当来源标签写进库。生产侧来源全部为数组或 JSON.stringify(数组)
  // （见 adapters/canonicalAddresses.js:220 与 ofacSimpleAdapter.js:273），无 `{` 开头的标签。
  assert.deepStrictEqual(db.resolveSourceList("{not json}", "FALLBACK"), ["FALLBACK"]);
  assert.deepStrictEqual(db.resolveSourceList("[not json", "FALLBACK"), ["FALLBACK"]);
});

test("P2-11: 新增路径的 metadata 必须经过 sanitizeObject（剔除原型污染键）", () => {
  const db = Object.create(DatabaseService.prototype);
  const raw = { safe: 1, constructor: "x" };
  Object.defineProperty(raw, "__proto__", {
    value: { polluted: true },
    enumerable: true,
    configurable: true,
    writable: true,
  });
  const normalized = db.normalizeAddressData({ address: ADDR, riskScore: 10, metadata: raw }, "OFAC");
  assert.deepStrictEqual(JSON.parse(normalized.metadata), { safe: 1 });
});
test("P2-12: Serializable 事务 P2034 冲突自动重试（最多 3 次）", async () => {
  let attempts = 0;
  const db = Object.create(DatabaseService.prototype);
  db.prisma = {
    $transaction: async (fn) => {
      attempts++;
      if (attempts < 3) {
        const e = new Error("deadlock");
        e.code = "P2034";
        throw e;
      }
      return fn({
        riskAddress: { findUnique: async () => null, create: async () => ({}) },
        syncLog: { create: async () => ({}) },
      });
    },
  };
  const res = await db.saveAddresses([{ address: ADDR, riskScore: 50, category: "BLACKLIST" }], "OFAC");
  assert.strictEqual(attempts, 3, "前两次 P2034 必须重试");
  assert.strictEqual(res.newCount, 1);
  assert.strictEqual(res.errors, 0);
});

test("P2-12b: 非 P2034 错误不得重试；P2034 耗尽后必须抛出", async () => {
  let attempts = 0;
  const db = Object.create(DatabaseService.prototype);
  db.prisma = {
    $transaction: async () => {
      attempts++;
      const e = new Error("connection refused");
      e.code = "P1001";
      throw e;
    },
  };
  await assert.rejects(() => db.saveAddresses([{ address: ADDR, riskScore: 1 }], "OFAC"), /connection refused/);
  assert.strictEqual(attempts, 1, "非 P2034 不得重试");

  attempts = 0;
  db.prisma = {
    $transaction: async () => {
      attempts++;
      const e = new Error("deadlock");
      e.code = "P2034";
      throw e;
    },
  };
  await assert.rejects(() => db.saveAddresses([{ address: ADDR, riskScore: 1 }], "OFAC"), /deadlock/);
  assert.strictEqual(attempts, 3, "P2034 最多重试 3 次");
});

// ============ dlq ============

function makeDlqPrisma(overrides = {}) {
  const calls = { upsert: 0, findMany: [], count: 0, groupBy: 0 };
  const prisma = {
    calls,
    syncFailure: {
      upsert: async () => { calls.upsert++; throw new Error("where needs at least one of id"); },
      findFirst: async () => null,
      create: async ({ data }) => ({ id: "f1", ...data }),
      update: async ({ data }) => ({ id: "f1", ...data }),
      findMany: async (args) => { calls.findMany.push(args); return []; },
      count: async () => { calls.count++; return 0; },
      groupBy: async () => { calls.groupBy++; return []; },
      ...(overrides.syncFailure || {}),
    },
  };
  return prisma;
}

test("P2-6: recordFailure 不得再调用必然抛错的 upsert 主路径", async () => {
  const prisma = makeDlqPrisma();
  const dlq = new DLQService(prisma);
  const failure = await dlq.recordFailure("ofac", "R1", new Error("boom"));
  assert.strictEqual(prisma.calls.upsert, 0, "upsert 主路径必须已移除");
  assert.strictEqual(failure.recordId, "R1");
  assert.strictEqual(failure.status, "pending");
});

test("P2-8: getPermanentFailures / getPendingFailures 必须带 take 上限", async () => {
  const prisma = makeDlqPrisma();
  const dlq = new DLQService(prisma);
  await dlq.getPermanentFailures();
  await dlq.getPendingFailures();
  assert.strictEqual(prisma.calls.findMany.length, 2);
  assert.strictEqual(prisma.calls.findMany[0].take, 500);
  assert.strictEqual(prisma.calls.findMany[1].take, 500);
  await dlq.getPermanentFailures(null, { limit: 99999 });
  assert.strictEqual(prisma.calls.findMany[2].take, 5000, "上限必须夹取到 5000");
});

test("P2-8b: alertPermanentFailures 用 count + groupBy 聚合，不把整表读进内存", async () => {
  const prisma = makeDlqPrisma({
    syncFailure: {
      count: async () => 7,
      groupBy: async () => [{ source: "ofac", _count: { id: 5 } }, { source: "un", _count: { id: 2 } }],
    },
  });
  const dlq = new DLQService(prisma);
  const res = await dlq.alertPermanentFailures();
  assert.strictEqual(res.count, 7, "总数必须来自 count，不受 take 截断影响");
  assert.deepStrictEqual(res.bySource, { ofac: 5, un: 2 });
});

test("P3-14: 告警发送失败必须如实返回 alerted=false", () => {
  const src = fs.readFileSync(path.join(__dirname, "../src/services/dlq.js"), "utf8");
  assert.match(
    src,
    /return \{ alerted: false, count: total, bySource, error: alertError\.message \};/,
    "告警失败分支必须返回 alerted=false"
  );
  assert.doesNotMatch(src, /return \{ alerted: true, count: failures\.length, bySource \};/);
});
test("P2-7: processRetries 在 catch 分支 update 失败时必须继续处理其余记录", async () => {
  const updates = [];
  const prisma = {
    syncFailure: {
      findMany: async () => [
        { id: "f1", source: "ofac", recordId: "R1", retryCount: 0, status: "pending", nextRetryAt: new Date(0) },
        { id: "f2", source: "ofac", recordId: "R2", retryCount: 0, status: "pending", nextRetryAt: new Date(0) },
      ],
      update: async ({ where, data }) => {
        updates.push({ id: where.id, status: data.status });
        if (data.error && String(data.error).startsWith("Retry handler error") && where.id === "f1") {
          throw new Error("db down");
        }
        return { id: where.id };
      },
    },
  };
  const dlq = new DLQService(prisma);
  const stats = await dlq.processRetries(async () => { throw new Error("handler blew up"); });
  assert.strictEqual(stats.processed, 2);
  assert.strictEqual(stats.failed, 2);
  assert.ok(updates.some((u) => u.id === "f2"), "f1 的 update 失败不得中断 f2");
});

// ============ services/scheduler ============

function makeSchedulerPrisma(state = {}) {
  const calls = { upsert: 0, findUnique: 0, create: 0, update: [], syncHistory: [], failures: [] };
  return {
    calls,
    dataSourceConfig: {
      upsert: async ({ where }) => {
        calls.upsert++;
        return {
          name: where.name,
          enabled: true,
          lastSyncMode: "full",
          lastSyncCursor: state.lastSyncCursor || null,
          lastSync: null,
        };
      },
      findUnique: async () => { calls.findUnique++; return null; },
      create: async () => { calls.create++; return {}; },
      update: async (args) => { calls.update.push(args); return {}; },
    },
    syncHistory: { create: async ({ data }) => { calls.syncHistory.push(data); return {}; } },
    syncFailure: {
      findFirst: async () => null,
      create: async ({ data }) => { calls.failures.push(data); return { id: "f", ...data }; },
      update: async () => ({}),
      count: async () => 0,
      groupBy: async () => [],
    },
  };
}

function stubManager(adapters) {
  return { adapters, readCache: async () => null, ensureCacheDir: async () => {} };
}

test("P2-2 + P2-3: fetchError 必须降级状态；有失败时不得推进游标", async () => {
  const prisma = makeSchedulerPrisma();
  const svc = new IncrementalSyncScheduler(prisma);
  svc.sanctionsManager = stubManager({
    ofac: {
      fetchIncremental: async () => ({
        entries: [{ uid: "A" }, { uid: "B" }],
        cursor: "C1",
        error: "partial page",
      }),
    },
  });
  const res = await svc.syncSource("ofac", {
    processRecord: async (entry) => { if (entry.uid === "B") throw new Error("boom"); },
  });
  assert.strictEqual(res.failed, 1);
  assert.strictEqual(prisma.calls.update.length, 0, "有失败时不得推进游标");
  assert.strictEqual(prisma.calls.syncHistory.length, 1);
  const history = prisma.calls.syncHistory[0];
  assert.strictEqual(history.status, "PARTIAL", "fetchError 存在时不得记为 SUCCESS");
  assert.strictEqual(JSON.parse(history.details).fetchError, "partial page");
});

test("P2-4: 整体失败的数据源必须计入 failed，syncAllSources 返回 ok=false", async () => {
  const prisma = makeSchedulerPrisma();
  const svc = new IncrementalSyncScheduler(prisma);
  svc.sanctionsManager = stubManager({
    ofac: { fetch: async () => ({ entries: [], fetchedAt: "2026-01-01T00:00:00.000Z" }) },
  });
  const res = await svc.syncAllSources({ processRecord: async () => {} });
  assert.strictEqual(res.totalFailed, 3, "un/hmt/eu 三个源整体失败必须计入 failed");
  assert.deepStrictEqual(res.errorSources, ["un", "hmt", "eu"]);
  assert.strictEqual(res.ok, false);
});

test("P2-5 + P3-2: DLQ 写入失败不中断循环；兜底 recordId 必须唯一", async () => {
  const prisma = makeSchedulerPrisma();
  const svc = new IncrementalSyncScheduler(prisma);
  svc.dlq = { recordFailure: async () => { throw new Error("dlq db down"); } };
  svc.sanctionsManager = stubManager({
    ofac: { fetchIncremental: async () => ({ entries: [{}, {}, {}], cursor: "C1" }) },
  });
  const res = await svc.syncSource("ofac", { processRecord: async () => { throw new Error("boom"); } });
  assert.strictEqual(res.failed, 3, "DLQ 写入失败不得中断循环");
  assert.strictEqual(new Set(res.failedRecordIds).size, 3, "兜底 ID 必须唯一");
  for (const id of res.failedRecordIds) {
    assert.match(id, /^unknown-\d+-\d+$/);
  }
});

test("P3-3: getSourceConfig 必须使用 upsert，不得 check-then-act", async () => {
  const prisma = makeSchedulerPrisma();
  const svc = new IncrementalSyncScheduler(prisma);
  const config = await svc.getSourceConfig("ofac");
  assert.strictEqual(prisma.calls.upsert, 1);
  assert.strictEqual(prisma.calls.findUnique, 0, "不得再先 findUnique");
  assert.strictEqual(prisma.calls.create, 0, "不得再单独 create");
  assert.strictEqual(config.name, "ofac");
});
// ============ blockchainService ============

test("P2-16: 四个 _init*KMSWallet 必须显式抛 DEPRECATED（不得再抛 TypeError）", async () => {
  const svc = Object.create(BlockchainSyncService.prototype);
  for (const name of ["_initAWSKMSWallet", "_initAzureKMSWallet", "_initVaultKMSWallet", "_initGCPKMSWallet"]) {
    await assert.rejects(() => svc[name](), /DEPRECATED/, name + " 必须显式抛 DEPRECATED");
  }
});

test("P2-17: _processRetryQueue 抛异常后 isProcessingRetryQueue 必须复位", async () => {
  const svc = Object.create(BlockchainSyncService.prototype);
  svc.isProcessingRetryQueue = false;
  let accesses = 0;
  const queue = [{ batch: [], error: "x", retryCount: 0, nextRetryAt: 0 }];
  Object.defineProperty(svc, "retryQueue", {
    configurable: true,
    get() {
      accesses++;
      if (accesses > 2) throw new Error("simulated failure");
      return queue;
    },
  });
  await assert.rejects(() => svc._processRetryQueue(null), /simulated failure/);
  assert.strictEqual(svc.isProcessingRetryQueue, false, "异常后标志必须复位，否则队列永久停摆");
});

test("P2-19: getStatus 在 KMS 路径下必须返回缓存的签名者地址", () => {
  const svc = Object.create(BlockchainSyncService.prototype);
  svc.retryQueue = [];
  svc.contractAddress = ADDR;
  svc.wallet = { getAddress: async () => ADDR };
  assert.strictEqual(svc.getStatus().walletAddress, null, "未缓存且无 .address 时为 null");
  svc._walletAddress = ADDR;
  const status = svc.getStatus();
  assert.strictEqual(status.walletAddress, ADDR);
  assert.strictEqual(status.walletInitialized, true);

  const local = Object.create(BlockchainSyncService.prototype);
  local.retryQueue = [];
  local.contractAddress = ADDR;
  local.wallet = { address: "0x" + "b".repeat(40) };
  assert.strictEqual(local.getStatus().walletAddress, "0x" + "b".repeat(40));
});

test("P2-20: syncToChain 早退分支必须返回与成功分支同构的对象", async () => {
  const svc = Object.create(BlockchainSyncService.prototype);
  svc.retryQueue = [];
  svc.isShuttingDown = true;
  svc.isSyncing = false;
  const a = await svc.syncToChain();
  assert.deepStrictEqual(a, {
    skipped: true,
    reason: "shutting_down",
    successCount: 0,
    failedCount: 0,
    retryQueueLength: 0,
  });

  svc.isShuttingDown = false;
  svc.isSyncing = true;
  assert.strictEqual((await svc.syncToChain()).reason, "already_syncing");

  svc.isSyncing = false;
  svc.wallet = { address: ADDR };
  svc._createContract = () => ({});
  svc.db = { getAllUnsyncedAddresses: async () => [] };
  const c = await svc.syncToChain();
  assert.strictEqual(c.skipped, true);
  assert.strictEqual(c.reason, "nothing_to_sync");
  assert.strictEqual(svc.isSyncing, false, "finally 必须复位 isSyncing");
});

test("P3-12: Gas 超限必须抛带 code 的 GasLimitExceededError", async () => {
  const svc = Object.create(BlockchainSyncService.prototype);
  svc.retryQueue = [];
  svc.rpcUrl = "http://mock.invalid";
  const fn = async () => { throw new Error("must not send"); };
  fn.estimateGas = async () => 6000000n;
  const contract = {
    interface: new ethers.Interface(CONTRACT_ABI),
    getRiskProfile: async () => [0, 0, [], 0, false],
    batchUpdateRiskProfiles: fn,
  };
  await assert.rejects(
    () => svc._sendBatchWithGasLimit(contract, [{ address: ADDR, riskScore: 10, category: "UNKNOWN", tags: "[]", sources: "[]" }]),
    (err) => err.code === "GAS_LIMIT_EXCEEDED" && err instanceof GasLimitExceededError
  );
});

test("P3-12b: 批次降级判定必须基于 error.code，不得匹配错误文案", () => {
  const src = fs.readFileSync(path.join(__dirname, "../src/services/blockchainService.js"), "utf8");
  assert.match(src, /error\.code === 'GAS_LIMIT_EXCEEDED'/);
  assert.doesNotMatch(src, /includes\('Gas估算超出硬上限'\)/);
});

test("P2-21: 优雅停机退出码必须随未完成状态变化", () => {
  const src = fs.readFileSync(path.join(__dirname, "../src/services/blockchainService.js"), "utf8");
  assert.match(src, /process\.exit\(exitCode\)/);
  assert.doesNotMatch(src, /process\.exit\(0\)/);
});

// ============ chainWriteLock ============

test("P2-18: 锁丢失必须抛 ChainWriteLockLostError 并标注 writeCompleted", async () => {
  const client = {
    isOpen: true,
    async set() { return "OK"; },
    async eval() { return 0; },
    async quit() { this.isOpen = false; },
    async disconnect() { this.isOpen = false; },
  };
  const lock = new ChainWriteLock({ url: "redis://test", ttlMs: 300, waitMs: 20 });
  lock.connect = async () => { lock.client = client; return client; };
  await assert.rejects(
    () => lock.runExclusive(() => new Promise((resolve) => setTimeout(resolve, 150))),
    (err) => {
      assert.strictEqual(err.code, "CHAIN_WRITE_LOCK_LOST");
      assert.strictEqual(err.writeCompleted, true);
      assert.match(err.message, /lost during the exclusive operation/);
      assert.match(err.message, /DO NOT retry automatically/);
      return true;
    }
  );
});
// ============ resilientDownload ============

function startServer(content, digest, opts = {}) {
  const server = http.createServer((req, res) => {
    if (digest) res.setHeader("Digest", "sha-256=" + digest);
    if (req.method === "HEAD") { res.end(); return; }
    if (opts.redirectTo) {
      res.writeHead(302, { Location: opts.redirectTo });
      res.end();
      return;
    }
    const range = req.headers.range;
    if (range) {
      const offset = Number(range.match(/bytes=(\d+)-/)[1]);
      res.writeHead(206, {
        "Content-Range": "bytes " + offset + "-" + (content.length - 1) + "/" + content.length,
      });
      res.end(content.slice(offset));
      return;
    }
    res.writeHead(200);
    res.end(content);
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

test("P2-14: 无摘要时 digestSource 必须为 null，且 DOWNLOAD_REQUIRE_DIGEST 可全局强制", async () => {
  const server = await startServer("abcdef", null);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fides-f20-digest-"));
  const url = "http://127.0.0.1:" + server.address().port + "/source";
  try {
    const result = await downloadWithResume(url, path.join(dir, "source.txt"), { allowHttp: true, attempts: 1 });
    assert.strictEqual(result.digestVerified, false);
    assert.strictEqual(result.digestSource, null);

    process.env.DOWNLOAD_REQUIRE_DIGEST = "true";
    try {
      await assert.rejects(
        downloadWithResume(url, path.join(dir, "other.txt"), { allowHttp: true, attempts: 1 }),
        /Digest is required/
      );
    } finally {
      delete process.env.DOWNLOAD_REQUIRE_DIGEST;
    }
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("P2-13: downloadTextWithResume 超过 maxTextBytes 必须 fail-loud", async () => {
  const server = await startServer("abcdef", null);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fides-f20-text-"));
  const url = "http://127.0.0.1:" + server.address().port + "/source";
  try {
    await assert.rejects(
      downloadTextWithResume(url, path.join(dir, "source.txt"), { allowHttp: true, attempts: 1, maxTextBytes: 2 }),
      /maxTextBytes/
    );
    const ok = await downloadTextWithResume(url, path.join(dir, "ok.txt"), {
      allowHttp: true,
      attempts: 1,
      maxTextBytes: 1024,
    });
    assert.strictEqual(ok.text, "abcdef");
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("P3-7: 下载成功后 .part.json 断点元数据必须被清理", async () => {
  const server = await startServer("abcdef", null);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fides-f20-part-"));
  const destination = path.join(dir, "source.txt");
  const url = "http://127.0.0.1:" + server.address().port + "/source";
  try {
    fs.writeFileSync(destination + ".part", "abc");
    fs.writeFileSync(destination + ".part.json", JSON.stringify({ sourceUrl: url, expectedDigest: null }));
    const result = await downloadWithResume(url, destination, { allowHttp: true, attempts: 1 });
    assert.strictEqual(result.resumed, true);
    assert.strictEqual(fs.readFileSync(destination, "utf8"), "abcdef");
    assert.strictEqual(fs.existsSync(destination + ".part.json"), false, "成功后必须清理 .part.json");
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("P2-15: 公网起始 URL 重定向到内网地址必须被拒绝（SSRF）", async () => {
  const target = await startServer("internal-secret", null);
  const redirect = await startServer("", null, {
    redirectTo: "http://127.0.0.1:" + target.address().port + "/",
  });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fides-f20-ssrf-"));
  const destination = path.join(dir, "source.txt");
  const origLookup = dns.lookup;
  const origPromiseLookup = dns.promises.lookup;
  const origNodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = "test";
  dns.lookup = function (hostname, options, callback) {
    const cb = typeof options === "function" ? options : callback;
    const opts = typeof options === "function" ? {} : (options || {});
    if (opts.all) return cb(null, [{ address: "127.0.0.1", family: 4 }]);
    return cb(null, "127.0.0.1", 4);
  };
  dns.promises.lookup = async () => [{ address: "93.184.216.34", family: 4 }];
  try {
    assert.notStrictEqual(dns.lookup, origLookup, "dns.lookup 必须可替换，否则本测试无意义");
    assert.notStrictEqual(dns.promises.lookup, origPromiseLookup, "dns.promises.lookup 必须可替换");
    await assert.rejects(
      downloadWithResume("http://public.example:" + redirect.address().port + "/", destination, {
        allowHttp: true,
        attempts: 1,
      }),
      /Blocked redirect to internal\/private address/
    );
    assert.strictEqual(fs.existsSync(destination), false, "不得落盘任何内网响应体");
  } finally {
    dns.lookup = origLookup;
    dns.promises.lookup = origPromiseLookup;
    if (origNodeEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = origNodeEnv;
    redirect.close();
    target.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ============ validators ============

test("P2-15 前置: 共享 isPrivateIp 判定与原 ofacAdapter 语义一致", () => {
  for (const ip of [
    "127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", "169.254.169.254",
    "0.0.0.0", "100.64.0.1", "198.18.0.1", "224.0.0.1",
    "::1", "fd00::1", "fe80::1", "::ffff:127.0.0.1", "example.com",
  ]) {
    assert.strictEqual(isPrivateIp(ip), true, ip + " 必须判为内网或危险");
  }
  for (const ip of ["8.8.8.8", "93.184.216.34", "2606:4700::1111"]) {
    assert.strictEqual(isPrivateIp(ip), false, ip + " 必须判为公网");
  }
});
