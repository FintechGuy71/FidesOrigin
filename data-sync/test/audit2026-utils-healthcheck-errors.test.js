'use strict';

/**
 * Audit 2026-12-07 · 健康检查与全局错误处理
 *   P2：数据库健康探针无超时 → /health 与 /ready 可永久挂起
 *   P2：HealthCheckServer.stop() 等待 keep-alive 连接 → 优雅停机挂起并以退出码 1 结束
 *   P2：setupGlobalErrorHandlers 对任何未处理 rejection 直接退出进程 → guardian 告警发不出去
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('net');
const { execFileSync } = require('child_process');

const { HealthCheckServer } = require('../src/utils/healthCheck');

test('P2：数据库健康探针有超时，不会永久挂起', async () => {
  const server = new HealthCheckServer({
    port: 3001,
    prisma: { $queryRaw: () => new Promise(() => {}) }, // 永久挂起
    provider: null,
    dbProbeTimeoutMs: 50,
  });

  // [AUDIT FIX 2026-12-08] 实现里的探针超时计时器是 unref() 的（healthCheck.js:233）——
  // 探针不该拖住进程退出，这是有意设计。但单独调用内部方法时事件循环里没有别的
  // 句柄，Node 会在超时触发前判定「事件循环已空」并把整个文件标成 cancelled。
  // 这里挂一个 keep-alive 句柄把事件循环撑住，测的仍然是「探针必须超时返回」。
  const keepAlive = setInterval(() => {}, 1000);
  try {
    const started = Date.now();
    const health = await server._getHealthStatus();
    const elapsed = Date.now() - started;

    assert.equal(health.checks.database, false);
    assert.ok(elapsed < 2000, '数据库探针必须在超时内返回，实际 ' + elapsed + 'ms');
  } finally {
    clearInterval(keepAlive);
  }
});

test('P2：stop() 在存在 keep-alive 连接时也能在超时内返回', async () => {
  const server = new HealthCheckServer({ port: 3001, shutdownTimeoutMs: 150 });
  server.port = 0; // 随机端口
  server.start();

  const deadline = Date.now() + 5000;
  while (!server.server.listening && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.ok(server.server.listening, '健康检查服务器必须已监听');

  // 建立一个 keep-alive 连接（不发完整请求）：server.close() 会一直等它
  const socket = net.connect(server.server.address().port, '127.0.0.1');
  await new Promise((resolve, reject) => {
    socket.once('connect', resolve);
    socket.once('error', reject);
  });

  const started = Date.now();
  await server.stop();
  const elapsed = Date.now() - started;
  socket.destroy();

  assert.ok(elapsed < 2000, 'stop() 必须在超时内返回，实际 ' + elapsed + 'ms');
});

test('P2：未处理的 rejection 不再直接退出进程（guardian 的告警才发得出去）', () => {
  const errorsPath = require.resolve('../src/utils/errors');
  const script = [
    'const { setupGlobalErrorHandlers } = require(' + JSON.stringify(errorsPath) + ');',
    'setupGlobalErrorHandlers(console, { exitDelayMs: 50 });',
    'Promise.reject(new Error("boom"));',
    'setTimeout(() => { console.log("STILL_ALIVE"); process.exit(0); }, 300);',
  ].join('\n');

  const out = execFileSync(process.execPath, ['-e', script], {
    encoding: 'utf8',
    timeout: 15000,
  });
  assert.ok(out.includes('STILL_ALIVE'), '非致命 rejection 之后进程必须继续运行');
});

test('P2：致命错误（CONFIG_ERROR）仍会导致进程退出', () => {
  const errorsPath = require.resolve('../src/utils/errors');
  const script = [
    'const { setupGlobalErrorHandlers, ConfigError } = require(' + JSON.stringify(errorsPath) + ');',
    'setupGlobalErrorHandlers(console, { exitDelayMs: 50 });',
    'Promise.reject(new ConfigError("bad config"));',
    'setTimeout(() => { console.log("STILL_ALIVE"); process.exit(0); }, 300);',
  ].join('\n');

  let exited = false;
  let stdout = '';
  try {
    stdout = execFileSync(process.execPath, ['-e', script], {
      encoding: 'utf8',
      timeout: 15000,
      stdio: 'pipe',
    });
  } catch (err) {
    exited = true;
    stdout = String(err.stdout || '');
  }
  assert.equal(exited, true, '致命错误必须导致进程退出');
  assert.ok(!stdout.includes('STILL_ALIVE'));
});
