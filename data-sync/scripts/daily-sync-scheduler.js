'use strict';

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const app = path.resolve(__dirname, '..');
require('dotenv').config({ path: path.join(app, '.env'), quiet: true });
const { resolveSchedule, acquireSchedulerLock } = require('../src/dailySchedule');
const { sendAlert } = require('../src/alertManager');

const hour = Number(process.env.DAILY_SYNC_HOUR || 3);
const minute = Number(process.env.DAILY_SYNC_MINUTE || 37);
const timeoutMs = Number(process.env.DAILY_SYNC_TIMEOUT_MS || 30 * 60 * 1000);
// [FIX 2026-12-09 P2] 原默认 15 分钟 < MerkleRiskRegistry.MIN_ORACLE_UPDATE_INTERVAL（1 小时）：
//   因根推送冲突而失败的重试，在 45 分钟内必然再次撞上同一个 oracle 窗口，三次尝试全部
//   注定失败，当天的根就丢了。现默认 70 分钟（间隔 + 10 分钟余量），仍可用 env 覆盖。
const retryDelayMs = Number(process.env.DAILY_SYNC_RETRY_DELAY_MS || 70 * 60 * 1000);
const maxAttempts = Number(process.env.DAILY_SYNC_MAX_ATTEMPTS || 3);
const stateFile = process.env.DAILY_SYNC_STATE_FILE || path.join(app, 'cache', 'daily-sync-scheduler-state.json');
const logFile = process.env.DAILY_SYNC_LOG_FILE || path.join(app, 'logs', 'daily-sync-scheduler.log');
// [FIX 2026-12-09 P2] 记录【实际】调度基准时区（dailySchedule 用本地 setHours 排程），
//   不再用写死的 'Asia/Shanghai' 冒充 —— 运维据此外推触发时间会得到错误结论。
const resolvedTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'unknown';
const liveLogFile = process.env.DAILY_SYNC_LIVE_LOG_FILE || path.join(app, 'logs', 'daily-sync-live.log');
fs.mkdirSync(path.dirname(stateFile), { recursive: true });
fs.mkdirSync(path.dirname(logFile), { recursive: true });
fs.mkdirSync(path.dirname(liveLogFile), { recursive: true });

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

function runSync(scheduledFor) {
  if (child) return;
  timedOut = false;
  nextRun = scheduledFor;
  const scheduledIso = scheduledFor.toISOString();
  const previous = state.lastResult && state.lastResult.scheduledFor === scheduledIso
    ? state.lastResult
    : null;
  const attempt = previous ? (Number(previous.attempt) || 1) + 1 : 1;
  const startedAt = new Date().toISOString();
  state.lastResult = { scheduledFor: scheduledIso, startedAt, attempt };
  saveState('running');
  log(`Starting daily-sync for ${scheduledIso}, attempt=${attempt}/${maxAttempts}`);
  // [FIX 2026-12-09 P3] 每次运行截断重写（原为 flags:'a' 无限追加）：
  //   live 日志的用途是「看最近一次运行」，保留历史只会让磁盘无上限增长。
  const output = fs.createWriteStream(liveLogFile, { flags: 'w' });
  child = spawn(process.execPath, [path.join(app, 'scripts', 'daily-sync.js')], {
    cwd: app,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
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
        : code !== 0 ? 'Non-zero exit; inspect daily-sync-live.log' : null,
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
      void sendAlert(`Daily sync failed at ${finishedAt}: exit=${code} (${exitCodeHex}), signal=${signal}, timeout=${timedOut}, attempt=${attempt}/${maxAttempts}`);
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
    void sendAlert(`Daily sync has not succeeded since ${last.finishedAt}`);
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
