'use strict';

const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const { spawn, execFile } = require('child_process');

// ── Redaction ──────────────────────────────────────────────────────────
// Everything the child prints can reach the output log on disk. Mask the
// credential shapes that actually occur in publisher output before the text
// is written. Order matters: the PEM block is masked before the key/value
// rule so a multi-line key does not leak its body.
const REDACTION_RULES = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[redacted-private-key]'],
  [/\b(bearer)\s+[A-Za-z0-9\-._~+/]+=*/gi, '$1 [redacted-token]'],
  [/\b(authorization)\s*[:=]\s*\S+/gi, '$1=[redacted-token]'],
  [
    /\b([A-Z0-9_]*(?:PRIVATE_KEY|SECRET_ACCESS_KEY|SECRET_KEY|API_KEY|TOKEN|PASSWORD|PASSWD|SECRET)[A-Z0-9_]*)\s*=\s*("[^"]*"|'[^']*'|\S+)/g,
    '$1=[redacted-secret]',
  ],
  [/\b(?:AKIA|ASIA|ABIA|ACCA|AIDA|AGPA|AROA|AIPA|ANPA|ANVA|APKA)[A-Z0-9]{16}\b/g, '[redacted-aws-key]'],
  [/0x[a-fA-F0-9]{64}/g, '[redacted-hex]'],
  [/\b[a-fA-F0-9]{64}\b/g, '[redacted-hex]'],
  [/https?:\/\/[^\s"']+/gi, '[redacted-url]'],
];

function redactText(value, maxLength = 1000) {
  let text = String(value);
  for (const [pattern, replacement] of REDACTION_RULES) {
    text = text.replace(pattern, replacement);
  }
  return text.slice(0, maxLength);
}

function nextBackoff(current, maximum = 60000) {
  return Math.min(Math.max(1000, current * 2), maximum);
}

function isProcessAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

function healthPidMatches(body, field, expectedPid) {
  if (!field) return true;
  try {
    const value = JSON.parse(body);
    return Number.isInteger(expectedPid) && expectedPid > 0 && Number(value[field]) === expectedPid;
  } catch {
    return false;
  }
}

function acquireSingletonLock(lockFile, service, options = {}) {
  const alive = options.isProcessAlive || isProcessAlive;
  const owner = options.pid || process.pid;
  fs.mkdirSync(path.dirname(lockFile), { recursive: true });
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const fd = fs.openSync(lockFile, 'wx');
      try {
        fs.writeFileSync(fd, JSON.stringify({ service, pid: owner, startedAt: new Date().toISOString() }));
      } finally {
        fs.closeSync(fd);
      }
      return {
        release() {
          try {
            const current = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
            if (current.pid === owner) fs.rmSync(lockFile, { force: true });
          } catch (error) {
            if (error.code !== 'ENOENT') throw error;
          }
        },
      };
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      let existing;
      try {
        existing = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
      } catch {
        const quarantine = `${lockFile}.corrupt-${Date.now()}`;
        fs.renameSync(lockFile, quarantine);
        continue;
      }
      const existingPid = Number(existing.pid);
      if (Number.isInteger(existingPid) && existingPid > 0 && alive(existingPid)) {
        throw new Error(`${service} supervisor is already running with PID ${existingPid}`);
      }
      fs.rmSync(lockFile, { force: true });
    }
  }
  throw new Error(`Unable to acquire ${service} supervisor lock after stale-lock recovery`);
}

function required(name, env = process.env) {
  const value = env[name];
  if (!value) throw new Error(`Missing ${name}`);
  return value;
}

// ── Supervisor constants ──────────────────────────────────────────────

// [P3-3] The PID guard is ON by default. The publisher returns "pid" in
// /health (data-publisher/src/monitor.ts), so the default field matches the
// payload that is actually served.
const DEFAULT_HEALTH_PID_FIELD = 'pid';
const HEALTH_BODY_LIMIT_BYTES = 64 * 1024;
const HEALTH_INACTIVITY_TIMEOUT_MS = 10000;
const HEALTH_TOTAL_TIMEOUT_MS = 15000;
const HEALTH_INTERVAL_MS = 30000;

/**
 * Default HTTP GET used by the health check. Injected in tests so the
 * supervisor can be exercised without a socket.
 */
function defaultHttpGet(target, requestOptions, onResponse) {
  const transport = target.protocol === 'https:' ? https : http;
  return transport.get(
    {
      hostname: target.hostname,
      port: target.port,
      path: `${target.pathname}${target.search}`,
      timeout: requestOptions.timeout,
    },
    onResponse,
  );
}

/**
 * Create a supervisor instance.
 *
 * Dependencies are injected so the restart, health-check and I/O behaviour
 * can be tested without touching the filesystem, the network or a real
 * child process:
 *   spawn   - child_process.spawn replacement
 *   now     - clock, returns epoch milliseconds
 *   httpGet - (target, options, onResponse) => request
 *   fs      - fs replacement used for the log, output and state files
 */
function createSupervisor(options = {}) {
  const env = options.env || process.env;
  const spawnFn = options.spawn || spawn;
  const nowFn = options.now || (() => Date.now());
  const httpGetFn = options.httpGet || defaultHttpGet;
  const fsApi = options.fs || fs;
  const fetchFn = options.fetch || ((...args) => globalThis.fetch(...args));
  const stderr = options.stderr || process.stderr;

  const service = required('SERVICE_NAME', env);
  const executable = required('SERVICE_EXECUTABLE', env);
  // SERVICE_ARGS uses | as a Windows-safe alternative to JSON quoting in CMD.
  const args = env.SERVICE_ARGS
    ? env.SERVICE_ARGS.split('|')
    : JSON.parse(env.SERVICE_ARGS_JSON || '[]');
  if (!Array.isArray(args)) throw new Error('Service arguments must be an array');
  const cwd = required('SERVICE_CWD', env);
  const stateFile = required('SERVICE_STATE_FILE', env);
  const logFile = required('SERVICE_LOG_FILE', env);
  const outputLog = required('SERVICE_OUTPUT_LOG', env);
  const healthUrl = env.SERVICE_HEALTH_URL || '';
  const redisCli = env.SERVICE_REDIS_CLI || '';
  const alertWebhook = env.ALERT_WEBHOOK_URL || '';
  const healthPidField = env.SERVICE_HEALTH_PID_FIELD || DEFAULT_HEALTH_PID_FIELD;

  fsApi.mkdirSync(path.dirname(stateFile), { recursive: true });
  fsApi.mkdirSync(path.dirname(logFile), { recursive: true });
  fsApi.mkdirSync(path.dirname(outputLog), { recursive: true });

  let child;
  let stopping = false;
  let restarting = false;
  let unhealthyChecks = 0;
  let lastHealth = null;
  let lastState = null;
  let restartDelay = 1000;
  let restartCount = 0;
  let lastStartedAt = 0;
  let healthInFlight = false;
  let healthTimer = null;
  let restartTimer = null;
  let started = false;

  // [P3-2] Logging must never take the supervisor down: a full disk (ENOSPC)
  // inside the child exit handler used to throw before scheduleRestart()
  // ran, leaving the service dead. Logging is best effort and degrades to
  // stderr.
  function log(message) {
    try {
      fsApi.appendFileSync(logFile, `${new Date().toISOString()} ${redactText(message)}\n`);
    } catch (error) {
      try {
        stderr.write(`[supervisor] log write failed: ${error.message}\n`);
      } catch {
        /* ignore */
      }
    }
  }

  function appendOutput(data) {
    try {
      fsApi.appendFileSync(outputLog, redactText(data.toString(), 100000));
    } catch (error) {
      try {
        stderr.write(`[supervisor] output write failed: ${error.message}\n`);
      } catch {
        /* ignore */
      }
    }
  }

  async function alert(message) {
    log(`ALERT ${message}`);
    if (!alertWebhook) return;
    try {
      await fetchFn(alertWebhook, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: `FidesOrigin ${service}: ${redactText(message)}` }),
        signal: AbortSignal.timeout(10000),
      });
    } catch (error) {
      log(`Alert delivery failed: ${error.message}`);
    }
  }

  function writeState(status) {
    const value = {
      service,
      status,
      supervisorPid: process.pid,
      childPid: child && !child.killed ? child.pid : null,
      publisherPid: service === 'publisher' && child && !child.killed ? child.pid : undefined,
      redisPid: service === 'redis' && child && !child.killed ? child.pid : undefined,
      unhealthyChecks,
      restartCount,
      restartDelay,
      lastHealth,
      updatedAt: new Date().toISOString(),
    };
    lastState = value;
    const temp = `${stateFile}.${process.pid}.tmp`;
    try {
      fsApi.writeFileSync(temp, JSON.stringify(value, null, 2));
      fsApi.renameSync(temp, stateFile);
    } catch (error) {
      try {
        stderr.write(`[supervisor] state write failed: ${error.message}\n`);
      } catch {
        /* ignore */
      }
    }
  }

  function startService() {
    if (stopping) return;
    restarting = false;
    unhealthyChecks = 0;
    lastStartedAt = nowFn();
    log(`Starting ${service}; delay=${restartDelay}ms restartCount=${restartCount}`);
    try {
      child = spawnFn(executable, args, {
        cwd,
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      log(`${service} spawn threw: ${error.message}`);
      scheduleRestart();
      return;
    }
    if (child.stdout) child.stdout.on('data', appendOutput);
    if (child.stderr) child.stderr.on('data', appendOutput);
    let terminal = false;
    const stopAndRestart = () => {
      if (terminal) return;
      terminal = true;
      writeState('stopped');
      scheduleRestart();
    };
    child.on('error', error => {
      log(`${service} spawn error: ${error.message}`);
      stopAndRestart();
    });
    child.on('exit', (code, signal) => {
      log(`${service} exited code=${code} signal=${signal}`);
      stopAndRestart();
    });
    writeState('running');
  }

  function scheduleRestart() {
    if (stopping) return;
    if (nowFn() - lastStartedAt > 5 * 60 * 1000) {
      restartDelay = 1000;
      restartCount = 0;
    }
    const delay = restartDelay;
    restartDelay = nextBackoff(restartDelay);
    restartCount += 1;
    if (restartCount % 5 === 0) {
      // [P3-1] The alert promise is caught: an escaping rejection must not
      // terminate the supervisor.
      alert(`${service} has restarted ${restartCount} times without a stable recovery`).catch(() => {});
    }
    restartTimer = setTimeout(startService, delay);
  }

  function noteUnhealthy() {
    unhealthyChecks += 1;
    if (unhealthyChecks >= 2 && child && !restarting) {
      restarting = true;
      log(`Restarting ${service} after ${unhealthyChecks} unhealthy checks`);
      writeState('restarting');
      child.kill();
    }
  }

  function healthy(body) {
    const previous = lastHealth;
    lastHealth = { status: 'healthy', body: redactText(body || ''), checkedAt: new Date().toISOString() };
    unhealthyChecks = 0;
    restartDelay = 1000;
    restartCount = 0;
    if (previous?.status !== 'healthy') log(`${service} health=healthy`);
    if (!restarting) writeState('healthy');
  }

  function unhealthy(error) {
    const previous = lastHealth;
    lastHealth = { status: 'unhealthy', error: redactText(error), checkedAt: new Date().toISOString() };
    if (previous?.status !== 'unhealthy') log(`${service} health=unhealthy: ${error}`);
    writeState('unhealthy');
    noteUnhealthy();
  }

  function checkHealth() {
    if (healthInFlight || (!healthUrl && !redisCli)) return;
    healthInFlight = true;
    let settled = false;
    let totalTimeout;
    const finish = () => {
      if (settled) return false;
      settled = true;
      healthInFlight = false;
      if (totalTimeout) clearTimeout(totalTimeout);
      return true;
    };
    const fail = error => { if (finish()) unhealthy(String(error)); };
    const succeed = body => { if (finish()) healthy(body); };

    if (healthUrl) {
      let target;
      try {
        target = new URL(healthUrl);
        if (!['http:', 'https:'].includes(target.protocol)) throw new Error('Unsupported health URL protocol');
      } catch (error) {
        fail(error.message);
        return;
      }
      const request = httpGetFn(target, { timeout: HEALTH_INACTIVITY_TIMEOUT_MS }, response => {
        let body = '';
        response.on('data', chunk => {
          if (settled) return;
          body += chunk;
          if (Buffer.byteLength(body) > HEALTH_BODY_LIMIT_BYTES) {
            fail('Health response exceeds 64 KiB');
            if (typeof response.destroy === 'function') response.destroy();
          }
        });
        response.on('error', error => fail(error.message));
        response.on('end', () => {
          if (settled) return;
          if (response.statusCode !== 200) {
            fail(`HTTP ${response.statusCode}: ${body}`);
            return;
          }
          if (!healthPidMatches(body, healthPidField, child && child.pid)) {
            fail('Health endpoint PID does not match the supervised child');
            return;
          }
          succeed(body);
        });
      });
      totalTimeout = setTimeout(() => {
        fail('Health check total timeout');
        try {
          request.destroy(new Error('Health check total timeout'));
        } catch {
          /* ignore */
        }
      }, HEALTH_TOTAL_TIMEOUT_MS);
      if (totalTimeout && typeof totalTimeout.unref === 'function') totalTimeout.unref();
      if (request && typeof request.on === 'function') {
        request.on('timeout', () => request.destroy(new Error('Health check inactivity timeout')));
        request.on('error', error => fail(error.message));
      }
      return;
    }

    execFile(redisCli, ['-h', '127.0.0.1', '-p', '6379', 'ping'], { timeout: 8000, windowsHide: true }, (error, stdout, stdoutErr) => {
      if (!finish()) return;
      if (!error && stdout.trim() === 'PONG') healthy('PONG');
      else unhealthy(error ? error.message : stdoutErr || stdout);
    });
  }

  function start() {
    if (started) return api;
    started = true;
    startService();
    checkHealth();
    healthTimer = setInterval(checkHealth, HEALTH_INTERVAL_MS);
    return api;
  }

  function stop() {
    stopping = true;
    if (healthTimer) {
      clearInterval(healthTimer);
      healthTimer = null;
    }
    if (restartTimer) {
      clearTimeout(restartTimer);
      restartTimer = null;
    }
    if (child && !child.killed) {
      try {
        child.kill();
      } catch {
        /* ignore */
      }
    }
  }

  const api = {
    start,
    stop,
    checkHealth,
    log,
    alert,
    writeState,
    getState: () => lastState,
    getLastHealth: () => lastHealth,
    getChild: () => child,
    service,
  };
  return api;
}

function main() {
  let supervisor;
  try {
    supervisor = createSupervisor({ env: process.env });
  } catch (error) {
    console.error(redactText(error.message));
    process.exitCode = 1;
    return;
  }

  const stateFile = process.env.SERVICE_STATE_FILE;
  const service = process.env.SERVICE_NAME;

  let singleton;
  try {
    singleton = acquireSingletonLock(`${stateFile}.lock`, service);
    process.on('exit', () => singleton.release());
  } catch (error) {
    supervisor.log(`Refusing duplicate supervisor: ${error.message}`);
    console.error(redactText(error.message));
    process.exitCode = 1;
    return;
  }

  // [P3-1] Node >= 15 terminates the process on an unhandled rejection. The
  // supervisor used to discard the alert() promise with "void", so a failed
  // webhook delivery could kill the supervisor.
  process.on('unhandledRejection', reason => {
    const message = reason && reason.message ? reason.message : String(reason);
    supervisor.log(`Supervisor unhandledRejection: ${message}`);
    supervisor.alert(`supervisor unhandled rejection: ${message}`).catch(() => {});
  });

  process.on('SIGTERM', () => { supervisor.stop(); process.exit(0); });
  process.on('SIGINT', () => { supervisor.stop(); process.exit(0); });
  process.on('uncaughtException', error => {
    supervisor.log(`Supervisor uncaughtException: ${error.stack || error.message}`);
    supervisor
      .alert(`supervisor failed: ${error.message}`)
      .catch(() => {})
      .finally(() => process.exit(1));
  });

  supervisor.start();
}

if (require.main === module) main();

module.exports = {
  nextBackoff,
  redactText,
  acquireSingletonLock,
  healthPidMatches,
  isProcessAlive,
  createSupervisor,
  defaultHttpGet,
  DEFAULT_HEALTH_PID_FIELD,
  HEALTH_BODY_LIMIT_BYTES,
  HEALTH_TOTAL_TIMEOUT_MS,
};
