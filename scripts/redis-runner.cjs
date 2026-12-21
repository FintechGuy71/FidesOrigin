'use strict';

// GitHub service containers are pulled before any steps can run. Only the
// registry may change, and only while preparing this job-local lock service.
const { execFileSync } = require('node:child_process');
const { setTimeout: pause } = require('node:timers/promises');
const { appendFileSync } = require('node:fs');
const { randomUUID } = require('node:crypto');
const { createConnection } = require('node:net');
const digest = 'sha256:7f7d30b7fdd09467bac58198a1f166dd69789d348d4fe859cccb20e0cf287fbe';
const refs = ['public.ecr.aws/docker/library/', 'docker.io/library/'].map(prefix => prefix + 'redis:7-alpine@' + digest);

// Nominal worst case: 2 pulls, run, 2 port checks, 12 internal + host
// probes, 11 waits and removal = 202s. The workflow allows 240s.
const timeouts = { pull: 45000, run: 20000, exec: 3000 };
function docker(...args) {
  return execFileSync('docker', args, {
    encoding: 'utf8', stdio: ['ignore','pipe','pipe'], timeout: timeouts[args[0]] || 9000,
    killSignal: 'SIGKILL',
  }).replace(/\r?\n$/, '');
}

// Docker errors can contain credentials, registry response text or workflow
// commands. Only static categories and bounded numeric exit statuses may escape.
function reason(error) {
  if (error?.code === 'ETIMEDOUT') return 'timeout';
  if (error?.code === 'ENOENT') return 'not-found';
  if (error?.code === 'ECONNREFUSED') return 'connection-refused';
  if (error?.code === 'EACCES' || error?.code === 'EPERM') return 'permission';
  if (error?.code === 'ENOSPC') return 'disk-full';
  const stderr = String(error?.stderr || '');
  if (/already allocated|address already in use/i.test(stderr)) return 'port-busy';
  if (/too many requests|toomanyrequests|rate limit/i.test(stderr)) return 'rate-limit';
  if (/cannot connect to the docker daemon/i.test(stderr)) return 'daemon-unavailable';
  if (/permission denied|unauthorized|access denied/i.test(stderr)) return 'permission';
  if (Number.isInteger(error?.status) && error.status > 0 && error.status < 256) return 'exit-' + error.status;
  return 'failed';
}

class RedisFailure extends Error {
  constructor(stage, error) {
    super('Job-local Redis stage=' + stage + ' reason=' + reason(error));
  }
}

function validId(value) {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
}

function stopRedis(container, run = docker) {
  if (!validId(container)) throw new RedisFailure('stop-id');
  try { run('rm', '-f', container); } catch (error) { throw new RedisFailure('stop', error); }
}

function mappedPort(run, container) {
  const raw = run('port', container, '6379/tcp');
  const port = Number(/^127\.0\.0\.1:([1-9]\d{3,4})$/.exec(raw)?.[1]);
  if (raw !== '127.0.0.1:' + port || !(port >= 1024 && port <= 65535)) throw Error();
  return port;
}

async function pingHost(port, connect = createConnection) {
  const socket = connect({ host: '127.0.0.1', port });
  let timer;
  try {
    return await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(Object.assign(Error(), { code: 'ETIMEDOUT' })), 1500);
      let reply = '';
      socket.once('error', reject);
      socket.once('close', () => reject(Error()));
      socket.on('data', bytes => {
        reply += bytes.toString('latin1');
        if (reply === '+PONG\r\n') resolve('PONG');
        else if (!'+PONG\r\n'.startsWith(reply)) reject(Error());
      });
      socket.write('*1\r\n$4\r\nPING\r\n');
    });
  } finally {
    clearTimeout(timer);
    socket.destroy();
  }
}

async function startRedis(run = docker, wait = pause, {
  ping = pingHost, writeOutput = () => {}, report = console.log,
} = {}) {
  const owner = randomUUID();
  const name = 'fo-redis-' + owner;
  let image = refs[0];
  let stage = 'pull-ecr';
  let container;
  try {
    try { run('pull', image); } catch (error) {
      report('::warning::' + new RedisFailure(stage, error).message + ' retry=pull-hub');
      stage = 'pull-hub';
      image = refs[1];
      run('pull', image);
    }
    stage = 'run';
    container = run('run', '--detach', '--rm', '--pull=never', '--name', name,
      '--label', 'fidesorigin.owner=' + owner, '--publish', '127.0.0.1::6379', image);
    if (!validId(container)) throw Error();
    stage = 'port';
    const port = mappedPort(run, container);
    for (let i = 0; i < 12; i++) {
      try {
        stage = 'container-ping';
        if (run('exec', container, 'redis-cli', 'ping') !== 'PONG') throw Error();
        stage = 'host-ping';
        if (await ping(port) !== 'PONG') throw Error();
        break;
      } catch (error) {
        if (i === 11) throw error;
        await wait(1000);
      }
    }
    stage = 'verify-port';
    if (mappedPort(run, container) !== port) throw Error();
    stage = 'output';
    await writeOutput('container=' + container + '\nport=' + port + '\n');
    return { container, image, port };
  } catch (error) {
    if (stage === 'run' || validId(container)) {
      try {
        // A timed-out docker run may have succeeded. Never retry it or remove
        // by name alone. Recover only the full ID with this launch's label.
        if (!validId(container)) {
          const recovered = run('inspect', '--type', 'container', '--format',
            '{{.Id}} {{index .Config.Labels "fidesorigin.owner"}}', name);
          const candidate = recovered.slice(0, 64);
          if (!validId(candidate) || recovered !== candidate + ' ' + owner) throw Error();
          container = candidate;
        }
        stopRedis(container, run);
      } catch {
        report('::warning::Job-local Redis stage=cleanup reason=unconfirmed');
      }
    }
    throw new RedisFailure(stage, error);
  }
}

module.exports = { startRedis, stopRedis, pingHost };
if (require.main === module) {
  (async () => {
    const mode = process.argv[2];
    if (process.env.GITHUB_ACTIONS !== 'true' || !process.env.GITHUB_OUTPUT) throw new RedisFailure('context');
    if (mode === 'stop') return stopRedis(process.env.REDIS_RUNNER_ID);
    if (mode !== 'start') throw new RedisFailure('mode');
    const { image } = await startRedis(docker, pause, {
      writeOutput: data => appendFileSync(process.env.GITHUB_OUTPUT, data),
    });
    console.log('Redis ready: ' + image);
  })().catch(error => {
    console.error('::error::' + (error instanceof RedisFailure ? error.message : 'Job-local Redis stage=unknown'));
    process.exitCode = 1;
  });
}
