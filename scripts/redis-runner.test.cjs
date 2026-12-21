'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { startRedis, stopRedis } = require('./redis-runner.cjs');
const id = 'a'.repeat(64);
const digest = 'sha256:7f7d30b7fdd09467bac58198a1f166dd69789d348d4fe859cccb20e0cf287fbe';
const instant = async () => {};

function simulated({ pulls = [], unhealthy = false } = {}) {
  const calls = [];
  function docker(...args) {
    calls.push(args);
    if (args[0] === 'pull' && pulls.shift() === false) throw Error('registry unavailable');
    if (args[0] === 'run') return id;
    if (args[0] === 'exec') return unhealthy ? 'LOADING' : 'PONG';
  }
  return { calls, docker };
}

test('only a pull failure can select the second official registry, preserving the exact digest', async () => {
  for (const first of [true, false]) {
    const { calls, docker } = simulated({ pulls: [first, true] });
    const result = await startRedis(docker, instant);
    assert.equal(result.container, id);
    const refs = calls.filter(a => a[0] === 'pull').map(a => a[1]);
    const expected = ['public.ecr.aws/docker/library/redis:7-alpine@' + digest];
    if (!first) expected.push('docker.io/library/redis:7-alpine@' + digest);
    assert.deepEqual(refs, expected);
    assert.equal(result.image, refs.at(-1));
    const run = calls.find(a => a[0] === 'run');
    assert.ok(run.includes('127.0.0.1:6379:6379') && run.includes('--pull=never'));
    assert.ok(run.includes(result.image));
    assert.deepEqual(calls.at(-1), ['exec', id, 'redis-cli', 'ping']);
    stopRedis(id, docker);
    assert.deepEqual(calls.at(-1), ['rm', '-f', id]);
  }
});

test('all registries failing or an unhealthy container blocks the job without a service restart', async () => {
  const failed = simulated({ pulls: [false, false] });
  await assert.rejects(startRedis(failed.docker, instant));
  assert.deepEqual(failed.calls.map(a => a[0]), ['pull', 'pull']);
  const offline = simulated({ unhealthy:true });
  await assert.rejects(startRedis(offline.docker, instant));
  assert.equal(offline.calls.filter(a => a[0] === 'run').length, 1);
  assert.equal(offline.calls.filter(a => a[0] === 'pull').length, 1);
  assert.deepEqual(offline.calls.at(-1), ['rm','-f',id]);
  assert.throws(() => stopRedis('--all', offline.docker));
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
