"use strict";

/**
 * Audit 2026-12-09 · findings/13（data-sync 工具层 / 备份 / Chainlink）收口回归。
 * 覆盖本轮实际改动的 6 条：P2-3 / P3-2 / P3-3 / P3-5 / P3-6 / P3-7。
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");

const { GracefulShutdown } = require("../src/utils/gracefulShutdown");
const { RedisDistributedLock } = require("../src/utils/lock");
const { BackupService } = require("../src/backup");
const { NonceManager } = require("../src/utils/nonceManager");
const { AppError } = require("../src/utils/errors");
const { ChainlinkFunctionsAutomation } = require("../chainlink-automation");

test("P3-5: GracefulShutdown 超时必须校验（0 / 负值 / NaN 回落 30000，正值原样采用）", () => {
  assert.strictEqual(new GracefulShutdown({ timeout: 0 }).timeout, 30000);
  assert.strictEqual(new GracefulShutdown({ timeout: -1 }).timeout, 30000);
  assert.strictEqual(new GracefulShutdown({ timeout: NaN }).timeout, 30000);
  assert.strictEqual(new GracefulShutdown({ timeout: 5000 }).timeout, 5000);
  assert.strictEqual(new GracefulShutdown().timeout, 30000);
});

test("P3-7: Redis release 在 CAS 失败时不得清本地簿记", async () => {
  const make = (ret) => {
    const lock = new RedisDistributedLock({ eval: async () => ret });
    lock.locks.add("res");
    return lock;
  };
  const ok = make(1);
  assert.strictEqual(await ok.release("res", "tok"), true);
  assert.strictEqual(ok.locks.has("res"), false, "CAS 成功必须清本地簿记");

  const fail = make(0);
  assert.strictEqual(await fail.release("res", "tok"), false);
  assert.strictEqual(fail.locks.has("res"), true, "CAS 失败必须保留本地簿记");
});

test("P3-3: saveFunctionsSource 必须拒绝逃逸路径，并对已存在文件显式 chmod 0600", async () => {
  // 注意：不能用 process.chdir —— 在 node:test 的子进程 IPC 下改 CWD 会让 runner
  // 报 "Unable to deserialize cloned data"（本轮实测）。改为直接用绝对逃逸路径。
  const auto = Object.create(ChainlinkFunctionsAutomation.prototype);
  const base = path.resolve("./chainlink");

  await assert.rejects(() => auto.saveFunctionsSource("../evil.js"), /逃逸/);
  await assert.rejects(() => auto.saveFunctionsSource("/etc/passwd"), /逃逸/);
  await assert.rejects(() => auto.saveFunctionsSource(path.join(base, "..", "evil.js")), /逃逸/);

  const target = path.join(base, "unit13-source.js");
  fs.mkdirSync(base, { recursive: true });
  fs.writeFileSync(target, "x", { mode: 0o644 });
  try {
    const resolved = await auto.saveFunctionsSource(target);
    assert.strictEqual(resolved, target);
    // Windows 的 fs.chmod 只支持只读位，POSIX mode 位不生效 —— 该断言仅在 POSIX 平台有意义。
    if (process.platform !== "win32") {
      assert.strictEqual(fs.statSync(target).mode & 0o777, 0o600, "已存在文件必须被显式 chmod 为 0600");
    }
  } finally {
    fs.rmSync(target, { force: true });
  }
});

test("P2-3: calculateChecksum 必须流式哈希，且结果与整文件 readFile 一致", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "unit13-bk-"));
  const file = path.join(dir, "b.json");
  fs.writeFileSync(file, "x".repeat(200000));

  const svc = Object.create(BackupService.prototype);
  svc.checksumAlgorithm = "sha256";
  const streamed = await svc.calculateChecksum(file);
  const direct = crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
  assert.strictEqual(streamed, direct, "流式哈希结果必须与整文件一致");
  // 静态兜底：防止有人改回 fs.readFile（该断言只证明源码形态，不证明运行时内存行为）
  assert.match(svc.calculateChecksum.toString(), /createReadStream/);
  assert.doesNotMatch(svc.calculateChecksum.toString(), /await fs\.readFile\(/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("P3-6: markCompleted 必须返回是否命中，并统计成功 / 失败", () => {
  const provider = { getTransactionCount: async () => 5 };
  const nm = new NonceManager(provider, "0x" + "11".repeat(20));
  nm.markSubmitted("0x" + "aa".repeat(32), 5);
  assert.strictEqual(nm.markCompleted("0x" + "aa".repeat(32), true), true);
  assert.strictEqual(nm.markCompleted("0x" + "aa".repeat(32), true), false, "未命中必须返回 false");
  nm.markSubmitted("0x" + "bb".repeat(32), 6);
  nm.markCompleted("0x" + "bb".repeat(32), false);
  assert.deepStrictEqual(nm.getStatus().stats, { completed: 2, failed: 1 });
});

test("P3-2: AppError.toJSON 必须对 message 与非敏感键名里的值做形状脱敏", () => {
  const err = new AppError("failed apikey=SUPERSECRET123", "EXT", 500, {
    url: "https://api.etherscan.io/api?apikey=REALKEY&module=account",
    endpoint: "https://x.example/?token=abc123def456",
    safe: "plain",
  });
  const json = JSON.stringify(err.toJSON());
  assert.ok(!json.includes("SUPERSECRET123"), "message 里的密钥必须被脱敏");
  assert.ok(!json.includes("REALKEY"), "url 值里的密钥必须被脱敏");
  assert.ok(!json.includes("abc123def456"), "endpoint 值里的 token 必须被脱敏");
  assert.ok(json.includes("plain"), "普通值必须保留");
});
