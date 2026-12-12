// findings/14（data-sync scripts / tests / ops）修复的回归测试（node:test）
// 覆盖：原子写、push-to-backend-db 的 dry-run / fail-loud / 下架档位、
//       提取纯函数边界、manageRetry 的 fail-closed 入口、调试脚本的密钥守卫、
//       以及「入口不得 .catch(console.error) 后 exit 0」的静态回归闸门。
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');

const ROOT = path.join(__dirname, '..');

function runNode(args, env) {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      args,
      { cwd: ROOT, env: { ...process.env, ...env }, encoding: 'utf8' },
      (error, stdout, stderr) => {
        resolve({ code: error ? (error.code === undefined ? 1 : error.code) : 0, stdout, stderr });
      }
    );
  });
}

function lastLine(s) {
  const ls = String(s).split('\n').map(l => l.trim()).filter(Boolean);
  return ls.length ? ls[ls.length - 1] : '';
}

// ============ 1. 原子写（P3-14）============

test('writeJsonAtomic: 覆盖已存在文件且不残留 .tmp', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fides-atomic-'));
  const target = path.join(dir, 'risk-database.json');
  try {
    fs.writeFileSync(target, JSON.stringify([{ v: 1 }], null, 2));
    const { writeJsonAtomic } = require('../src/utils/atomicWrite');

    writeJsonAtomic(target, [{ v: 2 }]);
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(target, 'utf8')), [{ v: 2 }]);
    assert.equal(fs.existsSync(target + '.tmp'), false, '.tmp 不得残留');

    // 第二次覆盖（Windows 上 rename 覆盖已存在文件必须成立）
    writeJsonAtomic(target, [{ v: 3 }]);
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(target, 'utf8')), [{ v: 3 }]);
    assert.equal(fs.existsSync(target + '.tmp'), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('writeJsonAtomic: 目标目录不存在时自动创建', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fides-atomic-'));
  const target = path.join(dir, 'nested', 'deep', 'aggregated-risk-data.json');
  try {
    const { writeJsonAtomic } = require('../src/utils/atomicWrite');
    writeJsonAtomic(target, { ok: true });
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(target, 'utf8')), { ok: true });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('writeJsonAtomic: 写入失败时抛错且不留下半截目标文件', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fides-atomic-'));
  const target = path.join(dir, 'risk-database.json');
  try {
    const { writeJsonAtomic } = require('../src/utils/atomicWrite');
    // 循环引用 → JSON.stringify 抛错：目标文件必须保持原样
    fs.writeFileSync(target, JSON.stringify([{ v: 'original' }]));
    const cyclic = {};
    cyclic.self = cyclic;
    assert.throws(() => writeJsonAtomic(target, cyclic));
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(target, 'utf8')), [{ v: 'original' }]);
    assert.equal(fs.existsSync(target + '.tmp'), false, '失败后 .tmp 必须被清理');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ============ 2. push-to-backend-db（P2-4 / P2-12）============

test('下架清零行的 risk_level 必须是 UNKNOWN（与 backend 口径一致）', () => {
  const src = fs.readFileSync(path.join(ROOT, 'scripts', 'push-to-backend-db.js'), 'utf8');
  // backend 侧权威口径（score=0 → UNKNOWN）：
  //   packages/shared/src/constants/index.ts:178-184 RISK_THRESHOLDS 含 unknown: 0-29
  //   backend/app/services/risk_sync_service.py:33-53 _level_from_score(<30) → UNKNOWN
  //   backend/app/models.py:41 / alembic/versions/001_initial.py:32 枚举含 UNKNOWN
  // 因此下架行必须写 UNKNOWN，【不得】用 data-sync 的 sharedRiskLevel(0)（= 'LOW'）。
  assert.match(src, /const DELISTED_RISK_LEVEL = 'UNKNOWN';/);
  assert.doesNotMatch(src, /const DELISTED_RISK_LEVEL = sharedRiskLevel\(/);
  // SQL 里不出现硬编码字面量（统一走 $4 绑定）
  assert.doesNotMatch(src, /risk_level\s*=\s*'UNKNOWN'/);
});

test('N35 现状固化: data-sync SHARED_RISK_THRESHOLDS 与 packages/shared 已漂移（4 档 vs 5 档）', () => {
  const { SHARED_RISK_THRESHOLDS, sharedRiskLevel } = require('../src/riskGrading');
  // packages/shared/src/constants/index.ts:178-184 是 5 档（含 unknown: 0-29），
  // data-sync 只有 4 档（LOW 0-49）→ sharedRiskLevel(0..29) 返回 'LOW'，
  // 而 backend _level_from_score(<30) 返回 'UNKNOWN'。
  // 本轮【不改】：这是跨模块契约决策 —— 改 sharedRiskLevel 会连带影响
  // push-to-backend-db 的 upsert 路径、riskGrading.js 的 riskLevel，
  // 以及范围外的 packages/ui / apps/web，需用户拍板。
  // 此处只把现状固化为可回归的文档。
  assert.deepStrictEqual(Object.keys(SHARED_RISK_THRESHOLDS).sort(), ['CRITICAL', 'HIGH', 'LOW', 'MEDIUM']);
  assert.deepStrictEqual(SHARED_RISK_THRESHOLDS.LOW, { min: 0, max: 49 });
  assert.equal(sharedRiskLevel(0), 'LOW');
});

test('N36 现状固化: provenance 的「与 packages/shared 逐值一致」断言两侧都是硬编码（闸门是空的）', () => {
  const src = fs.readFileSync(path.join(ROOT, 'test', 'provenance.test.js'), 'utf8');
  // 该用例（:86-103）把 SHARED_RISK_THRESHOLDS 与一份硬编码的期望对象比较，
  // 从不 require packages/shared → 它无法发现 N35 的漂移。
  // 本轮【不改测试语义】（改了会让既有断言失败，属产品决策），只固化现状。
  assert.match(src, /展示阈值表与 packages\/shared RISK_THRESHOLDS 逐值一致/);
  assert.doesNotMatch(src, /require\(['\"].*packages\/shared/);
});

test('pushToBackendDb: dry-run 不连库、不写库，只报告影响面', async () => {
  const { pushToBackendDb } = require('../scripts/push-to-backend-db');
  const saved = { url: process.env.BACKEND_DATABASE_URL, req: process.env.BACKEND_SYNC_REQUIRED };
  process.env.BACKEND_DATABASE_URL = 'postgresql://127.0.0.1:1/never-connected';
  process.env.BACKEND_SYNC_REQUIRED = 'false';
  try {
    const entries = [
      { address: '0x' + 'a'.repeat(40), riskScore: 100, sources: ['OFAC_SDN_ADVANCED'] },
      { address: '0x' + 'b'.repeat(40), riskScore: 75, sources: ['SCAM_SNIFFER'] }
    ];
    const r = await pushToBackendDb(entries, ['0x' + 'c'.repeat(40)], { dryRun: true });
    assert.deepStrictEqual(r, { dryRun: true, wouldUpsert: 2, wouldDelist: 1 });
  } finally {
    if (saved.url === undefined) delete process.env.BACKEND_DATABASE_URL;
    else process.env.BACKEND_DATABASE_URL = saved.url;
    if (saved.req === undefined) delete process.env.BACKEND_SYNC_REQUIRED;
    else process.env.BACKEND_SYNC_REQUIRED = saved.req;
  }
});

test('pushToBackendDb: BACKEND_SYNC_REQUIRED=true 且未配 URL 时必须抛错（拒绝静默跳过）', async () => {
  const { pushToBackendDb } = require('../scripts/push-to-backend-db');
  const saved = { url: process.env.BACKEND_DATABASE_URL, sync: process.env.DATABASE_URL_SYNC_VALUE, req: process.env.BACKEND_SYNC_REQUIRED };
  delete process.env.BACKEND_DATABASE_URL;
  delete process.env.DATABASE_URL_SYNC_VALUE;
  process.env.BACKEND_SYNC_REQUIRED = 'true';
  try {
    await assert.rejects(
      () => pushToBackendDb([{ address: '0x' + 'a'.repeat(40), riskScore: 100 }], []),
      /BACKEND_SYNC_REQUIRED=true 但未配置 BACKEND_DATABASE_URL/
    );
  } finally {
    if (saved.url !== undefined) process.env.BACKEND_DATABASE_URL = saved.url;
    if (saved.sync !== undefined) process.env.DATABASE_URL_SYNC_VALUE = saved.sync;
    if (saved.req === undefined) delete process.env.BACKEND_SYNC_REQUIRED;
    else process.env.BACKEND_SYNC_REQUIRED = saved.req;
  }
});

test('pushToBackendDb: 未要求后端同步时仍保持原有的 benign skip（向后兼容）', async () => {
  const { pushToBackendDb } = require('../scripts/push-to-backend-db');
  const saved = { url: process.env.BACKEND_DATABASE_URL, sync: process.env.DATABASE_URL_SYNC_VALUE, req: process.env.BACKEND_SYNC_REQUIRED };
  delete process.env.BACKEND_DATABASE_URL;
  delete process.env.DATABASE_URL_SYNC_VALUE;
  delete process.env.BACKEND_SYNC_REQUIRED;
  try {
    const r = await pushToBackendDb([{ address: '0x' + 'a'.repeat(40), riskScore: 100 }], []);
    assert.deepStrictEqual(r, { skipped: true });
  } finally {
    if (saved.url !== undefined) process.env.BACKEND_DATABASE_URL = saved.url;
    if (saved.sync !== undefined) process.env.DATABASE_URL_SYNC_VALUE = saved.sync;
    if (saved.req !== undefined) process.env.BACKEND_SYNC_REQUIRED = saved.req;
  }
});

// ============ 3. 提取纯函数边界（P2-6）============

test('extractOpenSanctionsAddresses: 空/非字符串输入返回空数组', () => {
  const { extractOpenSanctionsAddresses } = require('../scripts/daily-sync');
  assert.deepStrictEqual(extractOpenSanctionsAddresses(''), []);
  assert.deepStrictEqual(extractOpenSanctionsAddresses('no addresses here'), []);
  assert.deepStrictEqual(extractOpenSanctionsAddresses(null), []);
  assert.deepStrictEqual(extractOpenSanctionsAddresses(undefined), []);
});

test('extractOpenSanctionsAddresses: 39 hex 不产出；41/64 hex 令牌整体拒绝；40 hex 正常产出', () => {
  const { extractOpenSanctionsAddresses } = require('../scripts/daily-sync');
  // 39 hex：正则要求恰好 40 位 → 不匹配（这是必须成立的有效断言）
  assert.deepStrictEqual(extractOpenSanctionsAddresses('0x' + 'a'.repeat(39)), []);

  // [FIX 2026-12-09 P2 / 审查单元 23 P2-7] 本断言此前的期望值是「41 hex 取前 40」，
  //   即把「0x+64hex 交易哈希被截成前 40 位并当成制裁地址写链」这个缺陷固化成了回归基线。
  //   单元 23 判定该行为是缺陷（误封一个真实钱包），而单元 14 的原注释本身已把它标为
  //   「待产品决策」。现产品行为已改：尾部 token 边界 —— 41 hex 与 64 hex 一律不产出。
  assert.deepStrictEqual(extractOpenSanctionsAddresses('0x' + 'a'.repeat(41)), []);
  assert.deepStrictEqual(extractOpenSanctionsAddresses('0x' + 'b'.repeat(64)), []);

  // 边界不能过严：恰好 40 hex 必须照常产出，否则就是制裁漏报。
  assert.deepStrictEqual(
    extractOpenSanctionsAddresses('0x' + 'c'.repeat(40)),
    ['0x' + 'c'.repeat(40)]
  );

  // 两个地址首尾相接、中间无分隔符时两个都要产出（(?=0x) 分支）。
  assert.deepStrictEqual(
    extractOpenSanctionsAddresses('0x' + 'd'.repeat(40) + '0x' + 'e'.repeat(40)),
    ['0x' + 'd'.repeat(40), '0x' + 'e'.repeat(40)]
  );

  // 前面紧邻十六进制字符的真实地址不得被拒（刻意不加前置 lookbehind）。
  assert.deepStrictEqual(
    extractOpenSanctionsAddresses('ffff0x' + 'f'.repeat(40)),
    ['0x' + 'f'.repeat(40)]
  );
});

test('extractHmtAddresses: 空记录返回空数组；非 EVM 地址不产出', () => {
  const { extractHmtAddresses } = require('../scripts/daily-sync');
  assert.deepStrictEqual(extractHmtAddresses([]), []);
  assert.deepStrictEqual(extractHmtAddresses([{ 'Other Information': 'nothing' }]), []);
});

// ============ 4. manageRetry fail-closed 入口（P2-9 / P2-10）============

test('manageRetry: 未知命令必须以非 0 退出且不写 crontab', async () => {
  const r = await runNode(['scripts/debug/manageRetry.js', 'whatever'], {});
  assert.notEqual(r.code, 0, '未知命令不得被当作 install');
  assert.match(r.stdout + r.stderr, /未知命令/);
  assert.match(r.stdout + r.stderr, /--status/);
  assert.match(r.stdout + r.stderr, /--install/);
  assert.match(r.stdout + r.stderr, /--remove/);
});

test('manageRetry: 不带参数只打印用法，不安装任务', async () => {
  const r = await runNode(['scripts/debug/manageRetry.js'], {});
  assert.equal(r.code, 0);
  assert.match(r.stdout, /用法: node manageRetry\.js <command>/);
  assert.doesNotMatch(r.stdout, /Cron 任务已写入/);
});

test('manageRetry: 源码中不再存在经 shell 写 crontab 的调用', () => {
  const src = fs.readFileSync(path.join(ROOT, 'scripts', 'debug', 'manageRetry.js'), 'utf8');
  // 排除注释行：注释里保留了旧实现字面量用于说明
  const code = src.split('\n').filter(l => {
    const t = l.trim();
    return t !== '' && !t.startsWith('//') && !t.startsWith('*') && !t.startsWith('/*');
  }).join('\n');
  assert.doesNotMatch(code, /execPromise\(/, '不得再用 promisify(exec) 走 shell');
  assert.doesNotMatch(code, /echo "\$\{newCrontab\}"/, '不得再用 echo | crontab -');
  assert.match(code, /execFile\('crontab', \['-'\]/);
});

// ============ 5. 调试脚本密钥守卫（P2-8）============

const KEYED_DEBUG_SCRIPTS = [
  { file: 'scripts/debug/testEtherscanSimple.js', key: 'ETHERSCAN_API_KEY' },
  { file: 'scripts/debug/testEtherscanDebug.js', key: 'ETHERSCAN_API_KEY' },
  { file: 'scripts/debug/testChainalysisDocs.js', key: 'CHAINALYSIS_API_KEY' },
  { file: 'scripts/debug/testReactorDeep.js', key: 'CHAINALYSIS_API_KEY' }
];

for (const s of KEYED_DEBUG_SCRIPTS) {
  test(`${path.basename(s.file)}: 密钥缺失时以非 0 退出（不再 TypeError / exit 0）`, async () => {
    const r = await runNode([s.file], { [s.key]: '' });
    assert.notEqual(r.code, 0, '缺少密钥必须 fail-loud');
    assert.match(r.stdout + r.stderr, /未配置/);
  });

  test(`${path.basename(s.file)}: 不打印任何密钥片段`, () => {
    const src = fs.readFileSync(path.join(ROOT, s.file), 'utf8');
    const code = src.split('\n').filter(l => {
      const t = l.trim();
      return t !== '' && !t.startsWith('//') && !t.startsWith('*') && !t.startsWith('/*');
    }).join('\n');
    assert.doesNotMatch(code, /API_KEY\.slice/, '不得打印密钥前后缀');
    assert.doesNotMatch(code, /API_KEY\.length/, '密钥长度本身也是情报');
  });
}

// ============ 6. 静态回归闸门：入口不得 .catch(console.error) 后 exit 0（P2-1）============
// 说明：这是【静态断言】，只证明「不再存在该反模式的调用语句」，
//   不等于运行期验证。运行期验证由上面第 4、5 节的子进程用例承担。

const ENTRY_FILES = [
  'scripts/fetchChainalysisData.js',
  'scripts/fetchEtherscanData.js',
  'scripts/importComprehensive.js',
  'scripts/importEtherscanStatic.js',
  'scripts/fetchRealRiskData.js',
  'scripts/aggregateOpenSource.js',
  'scripts/debug/testChainalysisDocs.js',
  'scripts/debug/testReactorDeep.js',
  'scripts/debug/test_etherscan_detailed.js'
];

test('静态闸门: 9 个脚本入口均无 .catch(console.error) 调用语句', () => {
  const callForm = /^\s*[A-Za-z_$][\w$.]*\(.*\)\.catch\(console\.error\)/m;
  const offenders = [];
  for (const rel of ENTRY_FILES) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    const code = src.split('\n').filter(l => {
      const t = l.trim();
      return t !== '' && !t.startsWith('//') && !t.startsWith('*') && !t.startsWith('/*');
    }).join('\n');
    if (callForm.test(code)) offenders.push(rel);
  }
  assert.deepStrictEqual(offenders, [], '这些入口仍在吞掉失败后 exit 0');
});

test('静态闸门: retryEtherscan.sh 指向 scripts/debug/ 下的真实探测脚本', () => {
  const sh = fs.readFileSync(path.join(ROOT, 'scripts', 'debug', 'retryEtherscan.sh'), 'utf8');
  assert.match(sh, /node scripts\/debug\/testEtherscanSimple\.js/);
  assert.doesNotMatch(sh, /node scripts\/testEtherscanSimple\.js/);
  assert.ok(fs.existsSync(path.join(ROOT, 'scripts', 'debug', 'testEtherscanSimple.js')));
});
