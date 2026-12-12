'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('node:events');
const {
  nextBackoff,
  redactText,
  acquireSingletonLock,
  healthPidMatches,
  createSupervisor,
} = require('./service-supervisor.cjs');

function tempDir() {
  return fs.mkdtempSync(path.join(__dirname, '.test-supervisor-'));
}

test('supervisor: exponential backoff is bounded', () => {
  assert.strictEqual(nextBackoff(1000), 2000);
  assert.strictEqual(nextBackoff(2000), 4000);
  assert.strictEqual(nextBackoff(32000), 60000);
  assert.strictEqual(nextBackoff(60000), 60000);
});

test('supervisor: logs redact URLs, private-length hex, and oversized input', () => {
  const secret = `0x${'a'.repeat(64)}`;
  const value = redactText(`failed https://user:pass@example.com/v2/secret ${secret}`);
  assert.ok(!value.includes('example.com'));
  assert.ok(!value.includes(secret));
  assert.ok(value.includes('[redacted-hex]'));
  assert.strictEqual(redactText('x', 1), 'x');
});

test('supervisor: health PID must match the supervised child when enabled', () => {
  assert.strictEqual(healthPidMatches('{"pid":1234}', 'pid', 1234), true);
  assert.strictEqual(healthPidMatches('{"pid":9999}', 'pid', 1234), false);
  assert.strictEqual(healthPidMatches('not-json', 'pid', 1234), false);
  assert.strictEqual(healthPidMatches('not-json', '', 1234), true);
});

test('supervisor: singleton lock rejects a live duplicate and releases cleanly', () => {
  const dir = tempDir();
  const lock = path.join(dir, 'service.lock');
  try {
    const first = acquireSingletonLock(lock, 'publisher', { isProcessAlive: () => true });
    assert.throws(
      () => acquireSingletonLock(lock, 'publisher', { isProcessAlive: () => true }),
      /already running/
    );
    first.release();
    assert.strictEqual(fs.existsSync(lock), false);
    first.release();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('supervisor: stale PID lock is reclaimed', () => {
  const dir = tempDir();
  const lock = path.join(dir, 'service.lock');
  try {
    fs.writeFileSync(lock, JSON.stringify({ pid: 987654, service: 'publisher' }));
    const current = acquireSingletonLock(lock, 'publisher', { isProcessAlive: () => false });
    const saved = JSON.parse(fs.readFileSync(lock, 'utf8'));
    assert.strictEqual(saved.pid, process.pid);
    current.release();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('supervisor: corrupt lock is quarantined and never silently reused', () => {
  const dir = tempDir();
  const lock = path.join(dir, 'service.lock');
  try {
    fs.writeFileSync(lock, '{corrupt');
    const current = acquireSingletonLock(lock, 'publisher', { isProcessAlive: () => false });
    assert.ok(fs.readdirSync(dir).some(name => name.startsWith('service.lock.corrupt-')));
    assert.strictEqual(JSON.parse(fs.readFileSync(lock, 'utf8')).pid, process.pid);
    current.release();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ── Test doubles ──────────────────────────────────────────────────────

class FakeChild extends EventEmitter {
  constructor(pid) {
    super();
    this.pid = pid;
    this.killed = false;
    this.stdout = new EventEmitter();
    this.stderr = new EventEmitter();
  }

  kill() {
    this.killed = true;
    return true;
  }
}

function fakeFs(overrides = {}) {
  const files = new Map();
  return {
    files,
    mkdirSync() {},
    appendFileSync(file, data) {
      files.set(file, (files.get(file) || '') + data);
    },
    writeFileSync(file, data) {
      files.set(file, data);
    },
    renameSync(from, to) {
      files.set(to, files.get(from));
      files.delete(from);
    },
    readFileSync(file) {
      return files.get(file);
    },
    ...overrides,
  };
}

function testEnv(overrides = {}) {
  return {
    SERVICE_NAME: 'publisher',
    SERVICE_EXECUTABLE: 'node',
    SERVICE_CWD: process.cwd(),
    SERVICE_STATE_FILE: 'state.json',
    SERVICE_LOG_FILE: 'supervisor.log',
    SERVICE_OUTPUT_LOG: 'output.log',
    SERVICE_HEALTH_URL: 'http://127.0.0.1:9090/health',
    ...overrides,
  };
}

/** A request that never answers: the health check stays in flight. */
function pendingHttpGet(calls) {
  return (target, requestOptions, onResponse) => {
    calls.push({ target, requestOptions, onResponse });
    const request = new EventEmitter();
    request.destroy = () => {};
    return request;
  };
}

/** A request whose response can be driven by the test. */
function controllableHttpGet(holder) {
  return (target, requestOptions, onResponse) => {
    const request = new EventEmitter();
    request.destroy = () => {};
    const response = new EventEmitter();
    response.statusCode = 200;
    response.destroy = () => {};
    holder.responses = holder.responses || [];
    holder.responses.push(response);
    setImmediate(() => onResponse(response));
    return request;
  };
}

// ── Redaction ─────────────────────────────────────────────────────────

test('supervisor: logs redact bare hex, AWS keys, bearer tokens and private keys', () => {
  const bareHex = 'a'.repeat(64);
  const awsKey = 'AKIAIOSFODNN7EXAMPLE';
  const bearer = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.abcdefghijklmnop';
  const value = redactText("bare " + bareHex + " key " + awsKey + " Bearer " + bearer);
  assert.ok(!value.includes(bareHex));
  assert.ok(!value.includes(awsKey));
  assert.ok(!value.includes(bearer));
  assert.ok(value.includes('[redacted-hex]'));
  assert.ok(value.includes('[redacted-aws-key]'));

  const pem = redactText("-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQ\n-----END PRIVATE KEY-----");
  assert.ok(!pem.includes('MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQ'));
  assert.ok(pem.includes('[redacted-private-key]'));

  const assignment = redactText("PUBLISHER_PRIVATE_KEY=0x" + "b".repeat(64));
  assert.ok(!assignment.includes("0x" + "b".repeat(64)));
  assert.ok(assignment.includes('[redacted-secret]'));

  const secret = redactText("AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY");
  assert.ok(!secret.includes('wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY'));
  assert.ok(secret.includes('[redacted-secret]'));

  const auth = redactText("Authorization: Bearer abc.def.ghi");
  assert.ok(!auth.includes('abc.def.ghi'));
});

// ── createSupervisor ──────────────────────────────────────────────────

test('supervisor: a spawn error schedules a restart', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const children = [];
  const spawnFake = () => {
    const child = new FakeChild(4242);
    children.push(child);
    return child;
  };
  const supervisor = createSupervisor({
    env: testEnv(),
    spawn: spawnFake,
    now: () => 1000,
    httpGet: pendingHttpGet([]),
    fs: fakeFs(),
  });
  supervisor.start();
  assert.strictEqual(children.length, 1, 'the child must be spawned on start');
  children[0].emit('error', new Error('spawn ENOENT'));
  t.mock.timers.tick(1000);
  assert.strictEqual(children.length, 2, 'a spawn error must schedule a restart');
  supervisor.stop();
});

test('supervisor: health checks are single flight', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const calls = [];
  const supervisor = createSupervisor({
    env: testEnv(),
    spawn: () => new FakeChild(4242),
    now: () => 0,
    httpGet: pendingHttpGet(calls),
    fs: fakeFs(),
  });
  supervisor.start();
  supervisor.checkHealth();
  supervisor.checkHealth();
  assert.strictEqual(calls.length, 1, 'only one health request may be in flight');
  supervisor.stop();
});

test('supervisor: a health body larger than 64 KiB is rejected', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const holder = { responses: [] };
  const supervisor = createSupervisor({
    env: testEnv(),
    spawn: () => new FakeChild(4242),
    now: () => 0,
    httpGet: controllableHttpGet(holder),
    fs: fakeFs(),
  });
  supervisor.start();
  await new Promise(resolve => setImmediate(resolve));
  holder.responses[0].emit("data", Buffer.alloc(70 * 1024, 0x61));
  const health = supervisor.getLastHealth();
  assert.ok(health, "the supervisor must record the failed health check");
  assert.strictEqual(health.status, 'unhealthy');
  assert.match(health.error, /64 KiB/);
  supervisor.stop();
});

test('supervisor: the health check has a 15 s total timeout', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const supervisor = createSupervisor({
    env: testEnv(),
    spawn: () => new FakeChild(4242),
    now: () => 0,
    httpGet: pendingHttpGet([]),
    fs: fakeFs(),
  });
  supervisor.start();
  t.mock.timers.tick(15000);
  const health = supervisor.getLastHealth();
  assert.ok(health, "the supervisor must record the timed out health check");
  assert.strictEqual(health.status, 'unhealthy');
  assert.match(health.error, /total timeout/);
  supervisor.stop();
});

test('supervisor: the health PID guard is enabled by default', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const holder = { responses: [] };
  const supervisor = createSupervisor({
    env: testEnv(),
    spawn: () => new FakeChild(4242),
    now: () => 0,
    httpGet: controllableHttpGet(holder),
    fs: fakeFs(),
  });
  supervisor.start();
  await new Promise(resolve => setImmediate(resolve));
  holder.responses[0].emit("data", JSON.stringify({ pid: 999999 }));
  holder.responses[0].emit("end");
  const rejected = supervisor.getLastHealth();
  assert.strictEqual(rejected.status, 'unhealthy');
  assert.match(rejected.error, /PID does not match/);

  supervisor.checkHealth();
  await new Promise(resolve => setImmediate(resolve));
  holder.responses[1].emit("data", JSON.stringify({ pid: 4242 }));
  holder.responses[1].emit("end");
  assert.strictEqual(supervisor.getLastHealth().status, 'healthy');
  supervisor.stop();
});

test('supervisor: a failing log or state write does not stop the restart', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const children = [];
  const enospc = () => {
    throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
  };
  const fsApi = fakeFs({
    appendFileSync: enospc,
    writeFileSync: enospc,
    renameSync: enospc,
  });
  const supervisor = createSupervisor({
    env: testEnv(),
    spawn: () => {
      const child = new FakeChild(4242);
      children.push(child);
      return child;
    },
    now: () => 0,
    httpGet: pendingHttpGet([]),
    fs: fsApi,
    stderr: { write() {} },
  });
  supervisor.start();
  children[0].emit('exit', 1, null);
  t.mock.timers.tick(1000);
  assert.strictEqual(children.length, 2, 'the restart must not depend on logging success');
  supervisor.stop();
});
