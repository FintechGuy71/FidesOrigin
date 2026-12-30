'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const vm = require('node:vm');
const fs = require('node:fs');
const { startRedis, stopRedis, pingHost } = require('./redis-runner.cjs');
const id = 'a'.repeat(64);
const digest = 'sha256:7f7d30b7fdd09467bac58198a1f166dd69789d348d4fe859cccb20e0cf287fbe';
const instant = async () => {};
const mapping = '127.0.0.1:41234';
const canary = 'NEVER_LOG_THIS\n::error::untrusted';
const failure = () => Object.assign(new Error(canary), { stderr: canary, code: 'ETIMEDOUT' });

function simulated({ pulls = [], unhealthy = false, ports = [mapping], runError, labelMismatch, invalidId, rmError } = {}) {
  const calls = [];
  const reports = [];
  const options = {
    ping: async port => { calls.push(['host', port]); return 'PONG'; },
    report: line => reports.push(line),
    writeOutput: line => calls.push(['output', line]),
  };
  let name, owner;
  function docker(...args) {
    calls.push(args);
    if (args[0] === 'pull' && pulls.shift() === false) throw failure();
    if (args[0] === 'run') {
      name = args[args.indexOf('--name') + 1];
      owner = args[args.indexOf('--label') + 1].split('=')[1];
      if (runError) throw runError;
      return invalidId ? canary : id;
    }
    if (args[0] === 'inspect') {
      assert.equal(args.at(-1), name);
      return id + ' ' + (labelMismatch ? 'other' : owner);
    }
    if (args[0] === 'port') return ports.length > 1 ? ports.shift() : ports[0];
    if (args[0] === 'exec') return unhealthy ? 'LOADING' : 'PONG';
    if (args[0] === 'rm' && rmError) throw failure();
  }
  return { calls, docker, reports, options, start: () => startRedis(docker, instant, options) };
}

test('only a pull failure can select the second official registry, preserving the exact digest', async () => {
  for (const first of [true, false]) {
    const { calls, docker, start } = simulated({ pulls: [first, true] });
    const result = await start();
    assert.equal(result.container, id);
    assert.equal(result.port, 41234);
    const refs = calls.filter(a => a[0] === 'pull').map(a => a[1]);
    const expected = ['public.ecr.aws/docker/library/redis:7-alpine@' + digest];
    if (!first) expected.push('docker.io/library/redis:7-alpine@' + digest);
    assert.deepEqual(refs, expected);
    assert.equal(result.image, refs.at(-1));
    const run = calls.find(a => a[0] === 'run');
    assert.equal(run[run.indexOf('--publish') + 1], '127.0.0.1::6379');
    assert.ok(run.includes('--rm') && run.includes('--pull=never'));
    assert.ok(run.includes(result.image));
    assert.deepEqual(calls.slice(calls.indexOf(run) + 1), [
      ['port', id, '6379/tcp'], ['exec', id, 'redis-cli', 'ping'], ['host', 41234],
      ['port', id, '6379/tcp'], ['output', 'container=' + id + '\nport=41234\n'],
    ]);
    stopRedis(id, docker);
    assert.deepEqual(calls.at(-1), ['rm', '-f', id]);
  }
});

test('all registries failing or an unhealthy container blocks the job without a service restart', async () => {
  const failed = simulated({ pulls: [false, false] });
  await assert.rejects(failed.start(), /stage=pull-hub reason=timeout/);
  assert.match(failed.reports.join(' '), /stage=pull-ecr reason=timeout/);
  assert.ok(!failed.reports.join(' ').includes(canary));
  assert.deepEqual(failed.calls.map(a => a[0]), ['pull', 'pull']);
  const offline = simulated({ unhealthy:true });
  await assert.rejects(offline.start(), /stage=container-ping/);
  assert.equal(offline.calls.filter(a => a[0] === 'exec').length, 12);
  assert.ok(offline.calls.every(a => a[0] !== 'host' && a[0] !== 'output'));
  assert.equal(offline.calls.filter(a => a[0] === 'run').length, 1);
  assert.equal(offline.calls.filter(a => a[0] === 'pull').length, 1);
  assert.deepEqual(offline.calls.at(-1), ['rm','-f',id]);
  assert.throws(() => stopRedis('--all', offline.docker));
});

test('invalid or changed port bindings never authorize using a different service', async () => {
  for (const invalid of ['', '0.0.0.0:41234', '[::1]:41234', '127.0.0.1:1023', '127.0.0.1:65536',
    '127.0.0.1:04123', mapping + '\n' + mapping, mapping + '\n' + canary]) {
    const sim = simulated({ ports: [invalid] });
    await assert.rejects(sim.start(), /stage=port/);
    assert.deepEqual(sim.calls.map(a => a[0]), ['pull', 'run', 'port', 'rm']);
  }
  const changed = simulated({ ports: [mapping, '127.0.0.1:41235'] });
  await assert.rejects(changed.start(), /stage=verify-port/);
  assert.deepEqual(changed.calls.at(-1), ['rm', '-f', id]);
  assert.ok(!changed.calls.some(a => a[0] === 'output'));
});

test('the caller can distinguish a failed host PING from an unhealthy container', async () => {
  const sim = simulated();
  sim.options.ping = async () => { throw failure(); };
  await assert.rejects(sim.start(), /stage=host-ping reason=timeout/);
  assert.equal(sim.calls.filter(a => a[0] === 'run').length, 1);
  assert.equal(sim.calls.filter(a => a[0] === 'pull').length, 1);
  assert.deepEqual(sim.calls.at(-1), ['rm', '-f', id]);
});

test('host checks send one RESP PING on loopback and accept only a complete PONG', async () => {
  for (const chunks of [['+PO', 'NG\r\n'], ['PONG\r\n'], ['+PONG\r\nextra'], ['+PON'], []]) {
    let closed = false;
    const probe = pingHost(41234, config => {
      assert.deepEqual(config, { host: '127.0.0.1', port: 41234 });
      const socket = new EventEmitter();
      socket.write = data => {
        assert.equal(data, '*1\r\n$4\r\nPING\r\n');
        queueMicrotask(() => {
          for (const chunk of chunks) socket.emit('data', Buffer.from(chunk));
          socket.emit('close');
        });
      };
      socket.destroy = () => { closed = true; };
      return socket;
    });
    if (chunks.length === 2) assert.equal(await probe, 'PONG');
    else await assert.rejects(probe);
    assert.ok(closed);
  }
});

test('after an ambiguous launch only a matching per-run owner authorizes cleanup', async () => {
  for (const opts of [{ runError: failure() }, { invalidId: true }, { runError: failure(), labelMismatch: true }]) {
    const sim = simulated(opts);
    await assert.rejects(sim.start(), /stage=run/);
    assert.deepEqual(sim.calls.map(a => a[0]), ['pull', 'run', 'inspect', ...(opts.labelMismatch ? [] : ['rm'])]);
    if (!opts.labelMismatch) assert.deepEqual(sim.calls.at(-1), ['rm', '-f', id]);
  }
});

test('output and cleanup failures stay distinct and never leak Docker text or workflow commands', async () => {
  const sim = simulated({ pulls: [false, true], rmError: true });
  sim.options.writeOutput = () => { throw failure(); };
  await assert.rejects(sim.start(), error => {
    assert.match(error.message, /stage=output reason=timeout/);
    assert.ok(!error.stack.includes('NEVER_LOG_THIS'));
    return true;
  });
  assert.deepEqual(sim.calls.at(-1), ['rm', '-f', id]);
  assert.match(sim.reports.join(' '), /stage=cleanup/);
  assert.doesNotMatch(sim.reports.join(' '), /NEVER_LOG_THIS|untrusted/);
});

// Run the entry point without granting access to real Docker, sockets or workflow files.
async function runCli(mode, modules, { container, onTimeout = () => {} } = {}) {
  const code = fs.readFileSync(require.resolve('./redis-runner.cjs'), 'utf8');
  const entry = { exports: {} };
  const env = { GITHUB_ACTIONS: 'true', GITHUB_OUTPUT: 'virtual', REDIS_RUNNER_ID: container };
  const process = { env, argv: ['node', 'redis', mode] };
  const logs = [];
  const emit = (...args) => logs.push(args.join(' '));
  const load = name => { assert.ok(Object.hasOwn(modules, name)); return modules[name]; };
  load.main = entry;
  await vm.runInNewContext(code, {
    module: entry, require: load, process, console: { log: emit, error: emit },
    setTimeout: onTimeout, clearTimeout() {},
  });
  return { exitCode: process.exitCode, logs };
}

test('the CLI rejects invalid commands and reports stop failures without exposing input or Docker text', async () => {
  for (const [mode, container, expected] of [
    [canary, id, 'stage=mode reason=failed'],
    ['stop', canary, 'stage=stop-id reason=failed'],
    ['stop', id, 'stage=stop reason=timeout'],
  ]) {
    const calls = [];
    const modules = {
      'node:crypto': {}, 'node:timers/promises': {}, 'node:fs': {}, 'node:net': {},
      'node:child_process': { execFileSync(tool, args, opts) {
        calls.push([tool, ...args, Array.from(opts.stdio)]);
        throw failure();
      } },
    };
    const { exitCode, logs } = await runCli(mode, modules, { container });
    assert.equal(exitCode, 1);
    assert.deepEqual(logs, ['::error::Job-local Redis ' + expected]);
    assert.deepEqual(calls, mode === 'stop' && container === id ? [['docker', 'rm', '-f', id, ['ignore', 'pipe', 'pipe']]] : []);
  }
});

test('the production CLI fits the four-minute budget and only prints bounded diagnostics', async () => {
  const calls = [];
  let budget = 0, probes = 0;
  const modules = {
    'node:crypto': require('node:crypto'),
    'node:child_process': { execFileSync(tool, args, opts) {
      assert.equal(tool, 'docker');
      assert.equal(opts.killSignal, 'SIGKILL');
      budget += opts.timeout;
      calls.push(args[0]);
      if (calls.length === 1) throw Object.assign(Error(canary), { stderr: 'too many requests ' + canary });
      return ({ run: id, exec: 'PONG', port: mapping })[args[0]] + '\n';
    } },
    'node:timers/promises': { setTimeout: async ms => { budget += ms; } },
    'node:fs': { appendFileSync(path, data) {
      assert.equal(path, 'virtual');
      assert.equal(data, 'container=' + id + '\nport=41234\n');
      throw Object.assign(Error(canary), { code: 'ENOSPC' });
    } },
    'node:net': { createConnection() {
      const socket = new EventEmitter();
      socket.destroy = () => {};
      socket.write = () => socket.emit('data', Buffer.from(++probes === 12 ? '+PONG\r\n' : '-ERR\r\n'));
      return socket;
    } },
  };
  const { exitCode, logs } = await runCli('start', modules, { onTimeout: (fn, ms) => { budget += ms; } });
  assert.equal(exitCode, 1);
  assert.deepEqual(calls, ['pull', 'pull', 'run', 'port', ...Array(12).fill('exec'), 'port', 'rm']);
  assert.ok(budget > 0 && budget <= 210000, 'leave at least 30s of workflow margin');
  assert.match(logs.join(' '), /stage=pull-ecr reason=rate-limit.*stage=output reason=disk-full/);
  assert.doesNotMatch(logs.join(' '), /NEVER_LOG_THIS|untrusted/);
});

test('job-local fallback can run only before daily admission or weekly preparation', () => {
  for (const [name, marker] of [['daily-sanctions-sync', 'Reserve one daily attempt'],
    ['weekly-fatf', 'Test the collector and batch constraints']]) {
    const yaml = fs.readFileSync(require.resolve('../.github/workflows/' + name + '.yml'), 'utf8');
    assert.doesNotMatch(yaml, /image: .*redis:/);
    assert.equal(yaml.split('node scripts/redis-runner.cjs start').length, 2);
    const prepare = yaml.indexOf('node scripts/redis-runner.cjs start');
    assert.ok(prepare > yaml.indexOf('actions/checkout@') && prepare < yaml.indexOf(marker));
    assert.match(yaml, /if: always\(\) && steps.redis.outputs.container != ''[\s\S]+node scripts\/redis-runner.cjs stop/);
  }
});
