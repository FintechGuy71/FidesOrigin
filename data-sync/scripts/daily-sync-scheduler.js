'use strict';

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const app = path.resolve(__dirname, '..');
// 不再读取部署用 .env。旧的本地定时、超时、状态、日志及轮转设置
// 需要通过启动环境显式设置下方 DAILY_SYNC_* 选项，仅调度器使用。
const { resolveSchedule, acquireSchedulerLock } = require('../src/dailySchedule');
const { sendAlert } = require('../src/alertManager');

const hour = Number(process.env.DAILY_SYNC_HOUR || 3);
const minute = Number(process.env.DAILY_SYNC_MINUTE || 37);
const timeoutMs = Number(process.env.DAILY_SYNC_TIMEOUT_MS || 30 * 60 * 1000);
// Local schedules are previews. A failure or interruption consumes this occurrence.
const retryDelayMs = 0;
const maxAttempts = 1;
const stateFile = process.env.DAILY_SYNC_STATE_FILE || path.join(app, 'cache', 'daily-sync-scheduler-state.json');
const logFile = process.env.DAILY_SYNC_LOG_FILE || path.join(app, 'logs', 'daily-sync-scheduler.log');
// [FIX 2026-12-09 P2] 记录【实际】调度基准时区（dailySchedule 用本地 setHours 排程），
//   不再用写死的 'Asia/Shanghai' 冒充 —— 运维据此外推触发时间会得到错误结论。
const resolvedTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'unknown';
const previewLogFile = process.env.DAILY_SYNC_PREVIEW_LOG_FILE || path.join(app, 'logs', 'daily-sync-preview.log');
fs.mkdirSync(path.dirname(stateFile), { recursive: true });
fs.mkdirSync(path.dirname(logFile), { recursive: true });
fs.mkdirSync(path.dirname(previewLogFile), { recursive: true });

let state = { status: 'scheduled', lastResult: null };
try {
  state = { ...state, ...JSON.parse(fs.readFileSync(stateFile, 'utf8')) };
} catch (error) {
  if (error.code !== 'ENOENT') {
    const backup = `${stateFile}.corrupt-${Date.now()}`;
    try { fs.renameSync(stateFile, backup); } catch { /* retain original if backup fails */ }
    console.warn(`Invalid scheduler state was quarantined: ${error.message}`);
  }
}
let child = null;
let nextRun = null;
let releaseLock;
let timedOut = false;

function saveState(status) {
  const value = {
    ...state,
    dryRun: true,
    status,
    schedulerPid: process.pid,
    syncPid: child ? child.pid : null,
    nextRun: nextRun ? nextRun.toISOString() : null,
    timezone: resolvedTimezone,
    schedule: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')} daily`,
    updatedAt: new Date().toISOString(),
  };
  state = value;
  const temp = `${stateFile}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(value, null, 2));
  fs.renameSync(temp, stateFile);
}

// [FIX 2026-12-09 P3] 日志此前只追加不轮转：调度器长期驻留，磁盘会无上限增长；
//   写满后 saveState() 也会失败，而那条失败没有任何告警。
const LOG_MAX_BYTES = Number(process.env.DAILY_SYNC_LOG_MAX_BYTES) || 10 * 1024 * 1024;
const LOG_MAX_ROTATIONS = Number(process.env.DAILY_SYNC_LOG_MAX_ROTATIONS) || 3;

function rotateLogIfNeeded() {
  try {
    const stat = fs.statSync(logFile);
    if (stat.size < LOG_MAX_BYTES) return;
    for (let i = LOG_MAX_ROTATIONS - 1; i >= 1; i--) {
      const from = `${logFile}.${i}`;
      const to = `${logFile}.${i + 1}`;
      if (fs.existsSync(from)) fs.renameSync(from, to);
    }
    fs.renameSync(logFile, `${logFile}.1`);
  } catch (error) {
    // 轮转失败不能打挂调度器：继续追加，并让下一条 stderr 里能看到。
    process.stderr.write(`[scheduler] log rotation failed: ${error.message}\n`);
  }
}

function log(message) {
  const line = `${new Date().toISOString()} ${message}\n`;
  rotateLogIfNeeded();
  fs.appendFileSync(logFile, line);
  process.stdout.write(line);
}

function previewEnvironment() {
  // spawn also enumerates inherited properties and otherwise copies NODE_V8_COVERAGE.
  const env = {
    __proto__: null,
    NODE_V8_COVERAGE: undefined,
    ELECTRON_RUN_AS_NODE: '1',
    DRY_RUN: 'true',
    // Custom RPC and source URLs may embed production API keys.
    RPC_URL: 'https://ethereum-sepolia-rpc.publicnode.com',
    CHAIN_ID: '11155111',
  };
  for (const name of ['PATH', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'TMPDIR', 'LANG', 'LC_ALL', 'TZ']) {
    if (process.env[name]) env[name] = process.env[name];
  }
  for (const name of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy']) {
    const value = process.env[name];
    if (!value) continue;
    try {
      const proxy = new URL(value);
      if (/^https?:$/.test(proxy.protocol) && !proxy.username && !proxy.password &&
          proxy.pathname === '/' && !proxy.search && !proxy.hash) env[name] = proxy.origin;
    } catch { /* Never log a proxy URL. */ }
  }
  for (const name of ['NO_PROXY', 'no_proxy']) {
    const value = process.env[name];
    if (value && /^[\w:.* ,\[\]-]+$/.test(value)) env[name] = value;
  }
  for (const name of ['RISK_REGISTRY_ADDRESS', 'RISK_REGISTRY_CONTRACT', 'MERKLE_REGISTRY_ADDRESS']) {
    const value = process.env[name];
    if (/^0x[0-9a-fA-F]{40}$/.test(value)) env[name] = value;
  }
  for (const name of ['BATCH_SIZE', 'OFAC_DOWNLOAD_INACTIVITY_MS', 'OFAC_DOWNLOAD_MAX_DURATION_MS']) {
    const value = process.env[name];
    const limit = name === 'BATCH_SIZE' ? 100 : 2147483647;
    if (/^[1-9]\d*$/.test(value) && Number(value) <= limit) env[name] = value;
  }
  return env;
}

function runSync(scheduledFor) {
  if (child) return;
  timedOut = false;
  nextRun = scheduledFor;
  const scheduledIso = scheduledFor.toISOString();
  const previous = state.lastResult && state.lastResult.scheduledFor === scheduledIso
    ? state.lastResult
    : null;
  if (previous) return;
  const attempt = 1;
  const startedAt = new Date().toISOString();
  state.lastResult = { scheduledFor: scheduledIso, startedAt, attempt };
  saveState('running');
  log(`Starting daily-sync preview for ${scheduledIso}, attempt=${attempt}/${maxAttempts}`);
  const output = fs.createWriteStream(previewLogFile, { flags: 'w' });
  child = spawn(process.execPath, [path.join(app, 'scripts', 'daily-sync.js'), '--dry-run'], {
    cwd: app,
    env: previewEnvironment(),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.pipe(output);
  child.stderr.pipe(output);
  saveState('running');
  const timeout = setTimeout(() => {
    if (!child) return;
    timedOut = true;
    log(`Daily-sync exceeded ${timeoutMs}ms; terminating pid ${child.pid}`);
    child.kill();
  }, timeoutMs);
  child.on('error', error => log(`Daily-sync spawn error: ${error.message}`));
  child.on('exit', (code, signal) => {
    clearTimeout(timeout);
    const finishedAt = new Date().toISOString();
    const exitCodeHex = code === null ? null : `0x${code.toString(16)}`;
    state.lastResult = {
      ...state.lastResult,
      scheduledFor: scheduledIso,
      startedAt,
      finishedAt,
      attempt,
      exitCode: code,
      exitCodeHex,
      signal,
      error: timedOut
        ? `Timed out after ${timeoutMs}ms`
        : code !== 0 ? 'Non-zero exit; inspect the daily preview log' : null,
    };
    child = null;
    output.end();
    nextRun = resolveSchedule(
      state, new Date(finishedAt), hour, minute, retryDelayMs, maxAttempts
    ).nextRun;
    const status = code === 0 && !timedOut ? 'scheduled' : 'failed';
    saveState(status);
    log(`Daily-sync exited code=${code} (${exitCodeHex}) signal=${signal} timedOut=${timedOut} attempt=${attempt}/${maxAttempts}`);
    if (status === 'failed') {
      void sendAlert(`Daily preview failed at ${finishedAt}: exit=${code} (${exitCodeHex}), signal=${signal}, timeout=${timedOut}, attempt=${attempt}/${maxAttempts}`);
    }
  });
}

function tick() {
  if (child) return;
  const decision = resolveSchedule(state, new Date(), hour, minute, retryDelayMs, maxAttempts);
  nextRun = decision.nextRun;
  if (decision.runNow) runSync(decision.scheduledFor);
  else saveState(state.status === 'failed' ? 'failed' : 'scheduled');

  const last = state.lastResult;
  const succeededAt = last && last.exitCode === 0 ? new Date(last.finishedAt).getTime() : 0;
  const lastStaleAlert = state.lastStaleAlertAt ? new Date(state.lastStaleAlertAt).getTime() : 0;
  if (succeededAt && Date.now() - succeededAt > 25 * 60 * 60 * 1000
      && Date.now() - lastStaleAlert > 24 * 60 * 60 * 1000) {
    state.lastStaleAlertAt = new Date().toISOString();
    saveState('failed');
    void sendAlert(`Daily preview has not succeeded since ${last.finishedAt}`);
  }
}

function shutdown() {
  if (releaseLock) releaseLock();
  if (child) child.kill();
  process.exit(0);
}

if (require.main === module) {
  try {
    releaseLock = acquireSchedulerLock(`${stateFile}.lock`);
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  process.on('exit', () => { if (releaseLock) releaseLock(); });
  tick();
  setInterval(tick, 30000);
}

module.exports = { runSync, tick };
