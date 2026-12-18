'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { execFile } = require('node:child_process');

// [FIX 2026-12-09 P2] 原测试只断言两件事：
//   (a) daily-sync.js 源码里出现字符串 require('../../packages/shared/dist/index.js')
//   (b) packages/shared/dist 导出 createSigner
// 两者都无法证明日常管道真的解析并【使用】签名器去签 Merkle 更新 ——
// 把 daily-sync 改成用裸 PRIVATE_KEY 钱包，这个测试照样绿。
// 它还硬依赖预构建的 packages/shared/dist（未构建即 MODULE_NOT_FOUND），
// 让单测的成败取决于一个无关的构建步骤。
//
// 现改为行为测试：
//   1) 注入签名器工厂，断言 resolveSigner() 确实调用它并返回其结果（真正走产品代码）；
//   2) 子进程隔离模块级 CONFIG，断言「生产环境拒绝明文私钥」这条守卫仍然生效；
//   3) 子进程断言「既无明文私钥也无 KMS 时返回 null」（不静默伪造签名器）。

const DATA_SYNC_ROOT = path.join(__dirname, '..');

// dotenv 会往 stdout 打一行横幅（"◇ injected env (0) from .env // tip: ..."），
// 因此判定必须落在【最后一行非空输出】上，而不是整段 stdout 的开头。
// 这不是放宽断言：两个用例仍然要求末行内容精确匹配，
// 且额外用 doesNotMatch 排除「没抛错 / 不是 null」的分支。
function lastLine(stdout) {
  const lines = String(stdout).split('\n').map(l => l.trim()).filter(Boolean);
  return lines.length ? lines[lines.length - 1] : '';
}

function runInChild(source, env) {
  return new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      ['-e', source],
      { cwd: DATA_SYNC_ROOT, env: { ...process.env, ...env }, encoding: 'utf8' },
      (error, stdout, stderr) => {
        if (error) {
          reject(new Error('child failed: ' + error.message + '\nstdout=' + stdout + '\nstderr=' + stderr));
          return;
        }
        resolve({ stdout, stderr });
      }
    );
  });
}

test('daily preview startup cannot import dotenv or inspect private keys', async () => {
  const source = [
    "require('dotenv').config = () => { throw Error('unexpected dotenv import'); };",
    "process.env = new Proxy({ DRY_RUN: 'true' }, { get(target, key) {",
    "  if (['PRIVATE_KEY','SYNC_PRIVATE_KEY'].includes(key)) throw Error('unexpected key access');",
    "  return target[key]; } });",
    "require('./scripts/daily-sync.js');",
    "process.stdout.write('PREVIEW');",
  ].join('\n');
  const { stdout } = await runInChild(source, { DRY_RUN: 'true' });
  assert.equal(lastLine(stdout), 'PREVIEW');
});

test('daily sync resolves the injected signer and hands it the provider', async () => {
  const { DailySyncService } = require('../scripts/daily-sync.js');
  const calls = [];
  const fakeSigner = { __tag: 'injected-signer' };
  const service = new DailySyncService({
    signerFactory: (ctx) => { calls.push(ctx); return fakeSigner; },
  });

  const resolved = await service.resolveSigner();

  assert.equal(resolved, fakeSigner);
  assert.equal(calls.length, 1);
  assert.ok(
    Object.prototype.hasOwnProperty.call(calls[0], 'providerInstance'),
    '签名器工厂必须拿到 providerInstance'
  );
});

test('plaintext private key is still refused in production', async () => {
  const source = [
    "const { DailySyncService } = require('./scripts/daily-sync.js');",
    'const s = new DailySyncService();',
    's.resolveSigner().then(',
    "  () => { process.stdout.write('NO_THROW'); },",
    "  (e) => { process.stdout.write('THREW:' + e.message); }",
    ');'
  ].join('\n');

  const { stdout } = await runInChild(source, {
    NODE_ENV: 'production',
    // 32 字节假私钥（纯占位，非真实凭据）；生产分支必须在构造 Wallet 之前就抛错
    SYNC_PRIVATE_KEY: '0x' + '11'.repeat(32),
    PRIVATE_KEY: '',
    KMS_PROVIDER: '',
    AWS_KMS_KEY_ID: ''
  });

  assert.doesNotMatch(stdout, /NO_THROW/, '生产环境必须抛错，不得解析出明文私钥签名器');
  assert.match(lastLine(stdout), /^THREW:/);
  assert.match(lastLine(stdout), /Plaintext private keys are forbidden in production/);
});

test('resolveSigner returns null when no signing capability is configured', async () => {
  const source = [
    "const { DailySyncService } = require('./scripts/daily-sync.js');",
    'const s = new DailySyncService();',
    "s.resolveSigner().then((w) => { process.stdout.write(w === null ? 'NULL' : 'NOT_NULL'); });"
  ].join('\n');

  const { stdout } = await runInChild(source, {
    NODE_ENV: 'test',
    SYNC_PRIVATE_KEY: '',
    PRIVATE_KEY: '',
    KMS_PROVIDER: '',
    AWS_KMS_KEY_ID: ''
  });

  assert.doesNotMatch(stdout, /NOT_NULL/, '无签名能力时不得伪造签名器');
  assert.equal(lastLine(stdout), 'NULL');
});
