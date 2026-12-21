'use strict';

// GitHub service containers are pulled before any steps can run. Only the
// registry may change, and only while preparing this job-local lock service.
const { execFileSync } = require('node:child_process');
const { setTimeout: pause } = require('node:timers/promises');
const { appendFileSync } = require('node:fs');
const assert = require('node:assert/strict');
const digest = 'sha256:7f7d30b7fdd09467bac58198a1f166dd69789d348d4fe859cccb20e0cf287fbe';
const refs = ['public.ecr.aws/docker/library/', 'docker.io/library/'].map(prefix => prefix + 'redis:7-alpine@' + digest);

function docker(...args) {
  return execFileSync('docker', args, {
    encoding: 'utf8', stdio: ['ignore','pipe','pipe'], timeout: args[0] === 'pull' ? 45000 : 9000,
  }).trim();
}

function stopRedis(container, run = docker) {
  assert.match(container, /^[a-f0-9]{64}$/);
  run('rm', '-f', container);
}

async function startRedis(run = docker, wait = pause) {
  let image = refs[0];
  try { run('pull', image); } catch {
    image = refs[1];
    run('pull', image);
  }
  const container = run('run', '--detach', '--rm', '--pull=never', '--publish', '127.0.0.1:6379:6379', image);
  assert.match(container, /^[a-f0-9]{64}$/);
  for (let i = 0; i < 12; i++) {
    try {
      if (run('exec', container, 'redis-cli', 'ping') === 'PONG') return { container, image };
    } catch { /* During startup Redis may not yet accept a connection. */ }
    await wait(1000);
  }
  stopRedis(container, run);
  throw Error('Redis readiness failed');
}

module.exports = { startRedis, stopRedis };
if (require.main === module) {
  (async () => {
    const mode = process.argv[2];
    assert.ok(process.env.GITHUB_ACTIONS === 'true' && process.env.GITHUB_OUTPUT);
    if (mode === 'stop') return stopRedis(process.env.REDIS_RUNNER_ID);
    assert.equal(mode, 'start');
    const { container, image } = await startRedis();
    appendFileSync(process.env.GITHUB_OUTPUT, 'container=' + container + '\n');
    if (image === refs[1]) console.log('::warning::Primary Redis registry unavailable. Using digest-identical Docker Hub image.');
    console.log('Redis ready: ' + image);
  })().catch(() => {
    console.error('Job-local Redis operation failed. Check the registry, runner and local service.');
    process.exitCode = 1;
  });
}
