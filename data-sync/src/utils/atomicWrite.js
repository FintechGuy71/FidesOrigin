'use strict';

const fs = require('fs');
const path = require('path');

/**
 * 原子写 JSON：先写 <file>.tmp，再 rename 覆盖目标。
 *
 * 同文件系统内 rename 是原子的。Windows 上 Node 的 fs.renameSync 会覆盖已存在文件
 * （本仓库实测：对同一路径连续两次 rename 覆盖均成功，.tmp 不残留）。
 * 因此崩溃 / 磁盘满只会留下 .tmp，不会把基线文件截断成半个 JSON。
 *
 * [FIX 2026-12-09 P3] 原实现直接 fs.writeFileSync 覆盖 risk-database.json /
 * aggregated-risk-data.json。中途崩溃会留下截断的 JSON，daily-sync 的
 * loadLocalCache 回退路径解析失败即整轮中止，跨轮 provenance 比对所依赖的
 * 基线被静默摧毁。三个脚本（expand-library / aggregateOpenSource /
 * fetchRealRiskData）写的是同两个文件，且彼此之间没有互斥 —— 原子写至少保证
 * 任何时刻磁盘上都是「完整的旧版本」或「完整的新版本」。
 *
 * @param {string} file 目标文件绝对/相对路径
 * @param {unknown} data 任何可 JSON.stringify 的值
 * @param {{indent?: number}} [options]
 */
function writeJsonAtomic(file, data, options = {}) {
  const indent = options.indent === undefined ? 2 : options.indent;
  const dir = path.dirname(file);
  if (dir && !fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

  const tmp = file + '.tmp';
  try {
    fs.writeFileSync(tmp, JSON.stringify(data, null, indent));
    fs.renameSync(tmp, file);
  } catch (error) {
    // 清理失败不掩盖原始错误
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch (_) { /* noop */ }
    throw error;
  }
}

module.exports = { writeJsonAtomic };
