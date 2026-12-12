'use strict';
// [AUDIT 2026-12-12 findings/29 §3.1 #7] ensureCacheDir 回归测试。
// 原实现 catch {} 吞掉一切错误：fs.mkdir 的 recursive:true 对已存在目录不抛 EEXIST，
// 因此该 catch 实际吞掉的只有真实故障（EROFS / ENOTDIR / EACCES / ENOSPC），
// 运行时缓存（上游制裁源故障时的静态快照后备）静默失效且运营方无任何信号。
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs').promises;
const os = require('os');
const path = require('path');

const { SanctionsDataManager } = require('../sanctions-sync.js');

test('已存在目录不抛错（recursive:true 本身不产生 EEXIST）', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'fides-cache-'));
  const m = new SanctionsDataManager();
  m.cacheDir = dir;
  await m.ensureCacheDir();
  await m.ensureCacheDir();
  const st = await fs.stat(dir);
  assert.ok(st.isDirectory());
});

test('缺失的嵌套目录会被创建', async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'fides-cache-'));
  const dir = path.join(base, 'a', 'b', 'sanctions');
  const m = new SanctionsDataManager();
  m.cacheDir = dir;
  await m.ensureCacheDir();
  const st = await fs.stat(dir);
  assert.ok(st.isDirectory());
});

test('真实故障必须上抛而不是静默吞掉', async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'fides-cache-'));
  const blocker = path.join(base, 'blocker');
  await fs.writeFile(blocker, 'x');
  const m = new SanctionsDataManager();
  // 父路径是普通文件 -> mkdir 必然 ENOTDIR
  m.cacheDir = path.join(blocker, 'sanctions');
  await assert.rejects(
    () => m.ensureCacheDir(),
    (e) => {
      assert.strictEqual(e.code, 'ENOTDIR');
      return true;
    }
  );
});

test('失败时输出含错误码的告警，而不是静默', async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'fides-cache-'));
  const blocker = path.join(base, 'blocker');
  await fs.writeFile(blocker, 'x');
  const m = new SanctionsDataManager();
  m.cacheDir = path.join(blocker, 'sanctions');

  const original = console.error;
  const captured = [];
  console.error = (...args) => { captured.push(args.join(' ')); };
  try {
    await assert.rejects(() => m.ensureCacheDir());
  } finally {
    console.error = original;
  }

  assert.ok(captured.length >= 1, '应当输出告警');
  assert.ok(captured.join('\n').includes('ENOTDIR'), '告警应包含错误码');
  assert.ok(captured.join('\n').includes(m.cacheDir), '告警应包含缓存目录路径');
});
