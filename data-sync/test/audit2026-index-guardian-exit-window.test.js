'use strict';

/**
 * Audit 2026-12-07 · findings/16 P2-12 —— 进程守护的退出窗口与日志通道
 *
 * 原报告称「guardian 吞掉致命异常、进程继续运行」。对当前代码逐条核实后的结论：
 *   - uncaughtException：utils/errors.js 的 setupGlobalErrorHandlers 默认 exitOnUncaught=true，
 *     延迟 exitDelayMs 后 process.exit(1) —— 进程会退出，原报告的定性不成立。
 *   - unhandledRejection：errors.js 默认「记录后继续」，仅 isFatal 才退出，这是既定策略，
 *     并被 test/audit2026-utils-healthcheck-errors.test.js 锁定，guardian 不应推翻。
 *   - 真正残留的两个缺陷：
 *       a) index.js 无参调用 → logger 为 undefined → errors.js:344 退回 console.error，
 *          绕过 winston 的脱敏、时间戳、pid/hostname 与文件轮转；
 *       b) exitDelayMs 默认 1000ms < alertManager.js:15 的 alertAxios.timeout 10000ms →
 *          uncaughtException 时 fire-and-forget 的 sendAlert 被 process.exit(1) 截断。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const path = require('path');
const { spawn } = require('child_process');

const INDEX_PATH = require.resolve('../src/index');
const DS_DIR = path.join(__dirname, '..');

function buildChildScript() {
  return [
    'const index = require(' + JSON.stringify(INDEX_PATH) + ');',
    'index.configureGlobalErrorHandlers();',
    'setImmediate(() => { throw new Error("boom"); });',
  ].join('\n');
}

function startServer(delayMs) {
  return new Promise((resolve) => {
    const state = {
      received: false, bodyLen: 0, socketAliveAtResponse: null, responded: false, err: null,
    };
    const server = http.createServer((req, res) => {
      state.received = true;
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        state.bodyLen = body.length;
        setTimeout(() => {
          state.socketAliveAtResponse = !!(req.socket && !req.socket.destroyed);
          try {
            res.writeHead(200, { 'content-type': 'text/plain' });
            res.end('ok');
          } catch (e) {
            state.err = e.message;
          }
          state.responded = true;
        }, delayMs);
      });
    });
    server.listen(0, '127.0.0.1', () => {
      resolve({ server: server, state: state, port: server.address().port });
    });
  });
}

function runChild(script, port, extraEnv) {
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(process.execPath, ['-e', script], {
      cwd: DS_DIR,
      env: Object.assign({}, process.env, {
        SLACK_WEBHOOK_URL: 'http://127.0.0.1:' + port + '/hook',
        PAGERDUTY_KEY: '',
      }, extraEnv || {}),
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => { stdout += c; });
    child.stderr.on('data', (c) => { stderr += c; });
    child.on('close', (code) => {
      resolve({ code: code, elapsedMs: Date.now() - started, stdout: stdout, stderr: stderr });
    });
  });
}

test('P2-12：uncaughtException 时告警必须在进程退出前送达', async () => {
  const h = await startServer(3000);
  const r = await runChild(buildChildScript(), h.port, {});
  await new Promise((r2) => setTimeout(r2, 1500));
  h.server.close();

  assert.equal(r.code, 1, 'uncaughtException 必须以非 0 退出');
  assert.equal(h.state.received, true, '告警请求必须已发出');
  assert.ok(h.state.bodyLen > 0, '告警请求体必须完整');
  assert.equal(
    h.state.socketAliveAtResponse,
    true,
    '响应时连接必须仍然存活 —— 否则告警被 process.exit 截断'
  );
  assert.ok(
    r.elapsedMs >= 10000,
    '退出窗口必须覆盖 alertAxios 的 10s 超时，实际 ' + r.elapsedMs + 'ms'
  );
});

test('P2-12：全局错误日志必须走 winston（secureLog），不得退回 console', async () => {
  const h = await startServer(50);
  const r = await runChild(buildChildScript(), h.port, { ALERT_EXIT_DELAY_MS: '300' });
  await new Promise((r2) => setTimeout(r2, 800));
  h.server.close();

  assert.equal(r.code, 1, 'uncaughtException 必须以非 0 退出');
  assert.ok(
    r.stdout.includes('[Global] 未捕获异常'),
    '全局错误必须由 winston 输出，实际 stdout: ' + r.stdout.slice(0, 500)
  );
  assert.ok(
    r.stdout.includes('"pid"'),
    'winston 日志必须带 pid 元数据，实际 stdout: ' + r.stdout.slice(0, 500)
  );
  assert.ok(
    !r.stderr.includes('[Global] 未捕获异常'),
    '不得退回 console.error（会绕过 winston 脱敏），实际 stderr: ' + r.stderr.slice(0, 500)
  );
});

test('P2-12：ALERT_EXIT_DELAY_MS 可覆盖退出窗口（还原旧行为的逃生阀）', async () => {
  const h = await startServer(50);
  const r = await runChild(buildChildScript(), h.port, { ALERT_EXIT_DELAY_MS: '3000' });
  await new Promise((r2) => setTimeout(r2, 800));
  h.server.close();

  assert.equal(r.code, 1);
  // 断言子进程打印的「实际采用值」而不是墙钟耗时：墙钟上界在负载高的 CI 上会 flake。
  // 必须同时排除两个默认值：默认 11000ms（无覆盖）与 1000ms（无参调用时的 errors.js 默认）。
  assert.ok(
    r.stdout.includes('退出延迟: 3000ms'),
    'ALERT_EXIT_DELAY_MS=3000 必须真的生效（既非默认 11000 也非 1000），实际 stdout: ' + r.stdout.slice(0, 500)
  );
  assert.ok(r.elapsedMs < 20000, '必须在 20s 内退出（防挂起），实际 ' + r.elapsedMs + 'ms');
});

test('P2-12：非法 ALERT_EXIT_DELAY_MS 必须回退到 11000ms，不得静默变成 1000ms', async () => {
  // parseInt('abc') === NaN，若直接传给 errors.js:345 的 Number.isFinite 判定会失败并静默回退 1000ms，
  // 重新引入「告警被 process.exit 截断」的缺陷。
  const h = await startServer(50);
  const r = await runChild(buildChildScript(), h.port, { ALERT_EXIT_DELAY_MS: 'abc' });
  await new Promise((r2) => setTimeout(r2, 800));
  h.server.close();

  assert.equal(r.code, 1);
  assert.ok(
    r.stdout.includes('退出延迟: 11000ms'),
    '非法值必须回退到 11000ms，实际 stdout: ' + r.stdout.slice(0, 500)
  );
  assert.ok(
    r.stdout.includes('ALERT_EXIT_DELAY_MS 非法'),
    '非法值必须留下 warn 记录，实际 stdout: ' + r.stdout.slice(0, 500)
  );
});
