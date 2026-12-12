'use strict';

const fs = require('fs');
const path = require('path');

function getScheduledFor(now, hour = 3, minute = 37) {
  const scheduled = new Date(now);
  scheduled.setHours(hour, minute, 0, 0);
  if (scheduled > now) scheduled.setDate(scheduled.getDate() - 1);
  return scheduled;
}

function getNextRun(now, hour = 3, minute = 37) {
  const next = getScheduledFor(now, hour, minute);
  next.setDate(next.getDate() + 1);
  return next;
}

/** Decide whether the latest occurrence needs a catch-up or bounded retry. */
function resolveSchedule(state, now, hour = 3, minute = 37, retryDelayMs = 15 * 60 * 1000, maxAttempts = 3) {
  const scheduledFor = getScheduledFor(now, hour, minute);
  const scheduledIso = scheduledFor.toISOString();
  const last = state && state.lastResult;
  const lastFor = last && last.scheduledFor;
  const lastFinished = last && last.finishedAt ? new Date(last.finishedAt) : null;
  const hasFinished = lastFinished && !Number.isNaN(lastFinished.getTime());
  // [FIX 2026-12-08 P3] 判定必须按【窗口身份】而不是完成时间：
  // 原实现 lastFinished >= scheduledFor 会把「上一次跑的是上一个窗口、但跨过了今天的
  // 03:37 边界才结束」误判成「今天的窗口已经跑过」→ 当天的窗口被整轮跳过
  // （当天不发布任何制裁数据，下次尝试要等 24 小时）。
  // 现：有 scheduledFor 时按身份比较；只有旧状态（没有 scheduledFor）才回退到
  // finishedAt 判定（保持向后兼容）。
  const sameOccurrence = lastFor
    ? lastFor === scheduledIso
    : (hasFinished && lastFinished >= scheduledFor);

  if (!sameOccurrence) return { runNow: true, scheduledFor, nextRun: scheduledFor };

  const attempt = Math.max(1, Number(last.attempt) || 1);
  if (!hasFinished) {
    const interruptedCanRetry = attempt < maxAttempts;
    return {
      runNow: interruptedCanRetry,
      scheduledFor,
      nextRun: interruptedCanRetry ? scheduledFor : getNextRun(now, hour, minute),
    };
  }

  if (last.exitCode === 0) {
    return { runNow: false, scheduledFor, nextRun: getNextRun(now, hour, minute) };
  }

  const retryAt = new Date(lastFinished.getTime() + retryDelayMs);
  if (attempt < maxAttempts) {
    return { runNow: now >= retryAt, scheduledFor, nextRun: retryAt };
  }
  return { runNow: false, scheduledFor, nextRun: getNextRun(now, hour, minute) };
}

function acquireSchedulerLock(lockPath) {
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  if (fs.existsSync(lockPath)) {
    const pid = Number(fs.readFileSync(lockPath, 'utf8').trim());
    let alive = false;
    if (Number.isInteger(pid) && pid > 0) {
      try { process.kill(pid, 0); alive = true; } catch { alive = false; }
    }
    if (alive) throw new Error(`Another daily scheduler is running with pid ${pid}`);
    fs.unlinkSync(lockPath);
  }
  fs.writeFileSync(lockPath, String(process.pid), { flag: 'wx' });
  return () => {
    try {
      if (fs.existsSync(lockPath) && fs.readFileSync(lockPath, 'utf8').trim() === String(process.pid)) {
        fs.unlinkSync(lockPath);
      }
    } catch { /* stale lock is handled on next startup */ }
  };
}

module.exports = { getScheduledFor, getNextRun, resolveSchedule, acquireSchedulerLock };
