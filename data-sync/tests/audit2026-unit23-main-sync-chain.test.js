'use strict';

/**
 * 审查单元 23 回归测试（data-sync 同步主链路 · 2026-12-09 P2/P3 修复）
 *
 * 覆盖：
 *   P2-3  下架逐地址走单条 setter，撞 1 小时频率限制即整笔 revert
 *   P2-4  后端库「跳过」静默（无告警、无 URL 来源记录）
 *   P2-5  chain id 硬编码 11155111（provider 构造 + 事后验收探针）
 *   P2-6  Merkle 叶子排序用 localeCompare，root 随 ICU locale 漂移
 *   P2-7  地址提取无 token 边界（0x+64hex 被截成前 40 位当制裁地址）
 *   P2-8  「数据源骤降 90%」检测分支不可达
 *   P2-9  缓存 HMAC 默认关闭 + 空签名 fail-open + hex 按 ASCII 比较
 *   P2-10 npm run sanctions 是静默空转
 *   P2-11 checkStatus.js 检查失败仍 exit 0
 *   P2-12 batch-verify.js 依赖不存在的包/文件，且校验的是另一棵树
 *   P2-13 调度重试快于 oracle 间隔 + timezone 字段写死
 *   P2-14 整体物化（xml.split / text.match）
 *   P3-1  调度日志无轮转
 *   P3-2  sourceHealth 缺 chainalysis / localCache
 *
 * 不执行任何真实网络请求：合约与适配器全部用 mock 注入；
 * 需要 env 的模块级常量（sanctions-sync 的 CACHE_HMAC_*）一律走子进程隔离。
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');

const DATA_SYNC_ROOT = path.join(__dirname, '..');
const { buildMerkleTree, dumpTree } = require('../src/merkleBuilder');
const { DailySyncService } = require('../scripts/daily-sync');

function runNode(args, env) {
  return new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      args,
      { cwd: DATA_SYNC_ROOT, env: { ...process.env, ...env }, encoding: 'utf8', timeout: 120000 },
      (error, stdout, stderr) => {
        if (error && error.killed) { reject(new Error('child timed out')); return; }
        const code = error ? (typeof error.code === 'number' ? error.code : 1) : 0;
        resolve({ code, stdout: String(stdout || ''), stderr: String(stderr || '') });
      }
    );
  });
}

function read(rel) {
  return fs.readFileSync(path.join(DATA_SYNC_ROOT, rel), 'utf8');
}

/**
 * 去掉块注释与整行行注释，只留代码。
 * 修复说明里会引用被禁用的旧写法（如 `xml.split(/<Feature\s/i)`），
 * 直接对全文做 doesNotMatch 会把这些说明本身当成回归。
 */
function code(rel) {
  return read(rel)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^[ \t]*\/\/.*$/gm, '');
}

// ============ P2-6 Merkle 叶子排序 ============

test('P2-6: 叶子按字节序排序 —— root 与输入顺序无关', () => {
  const addrs = ['0x' + 'b'.repeat(40), '0x' + 'a'.repeat(40), '0x' + '0'.repeat(40), '0x' + 'f'.repeat(40)];
  const entries = addrs.map((address, i) => ({ address, riskScore: 50 + i }));
  const t1 = buildMerkleTree(entries);
  const t2 = buildMerkleTree([...entries].reverse());
  assert.strictEqual(t1.root, t2.root, 'root 必须与输入顺序无关');
  assert.deepStrictEqual(t1.entries.map(e => e.address), [
    '0x' + '0'.repeat(40), '0x' + 'a'.repeat(40), '0x' + 'b'.repeat(40), '0x' + 'f'.repeat(40),
  ]);
});

test('P2-6: 排序比较器不得再使用 localeCompare', () => {
  const src = code('src/merkleBuilder.js');
  assert.doesNotMatch(src, /localeCompare/);
  assert.match(src, /ax < bx \? -1 : ax > bx \? 1 : 0/);
});

test('P2-6: 对纯小写十六进制地址，字节序与 localeCompare 在本运行时同序（迁移不翻转已发布 root）', () => {
  for (let i = 0; i < 300; i++) {
    const a = '0x' + crypto.randomBytes(20).toString('hex');
    const b = '0x' + crypto.randomBytes(20).toString('hex');
    const bytewise = a < b ? -1 : a > b ? 1 : 0;
    const locale = Math.sign(a.localeCompare(b));
    assert.strictEqual(bytewise, locale, `顺序分歧: ${a} vs ${b}`);
  }
});

// ============ P2-7 / P2-14 地址提取 ============

test('P2-7/P2-14: 提取路径不再整体物化，且使用带 token 边界的正则', () => {
  const src = code('scripts/daily-sync.js');
  assert.match(src, /const EVM_ADDRESS_RE = /);
  assert.doesNotMatch(src, /xml\.split\(\/<Feature\\s\/i\)/, 'extractEvmAddresses 不得再 split 全文');
  assert.doesNotMatch(src, /String\(text\)\.match\(\/0x\[a-fA-F0-9\]\{40\}\/g\)/);
  assert.doesNotMatch(src, /response\.data\.match\(\/0x\[a-fA-F0-9\]\{40\}\/g\)/);
});

test('P2-7: 地址提取带 token 边界（41/64 hex 拒绝，40 hex 产出，相邻与前置邻接不漏报）', () => {
  // 变异复核发现：本单元此前只有源码级断言（M4 变异只被 unit14 的行为断言捕获），
  //   故在本单元补一份行为断言，让 P2-7 由本单元独立锁定。
  const { extractOpenSanctionsAddresses } = require('../scripts/daily-sync');
  const A = (c) => '0x' + c.repeat(40);
  assert.deepStrictEqual(extractOpenSanctionsAddresses('0x' + 'a'.repeat(41)), []);
  assert.deepStrictEqual(extractOpenSanctionsAddresses('0x' + 'b'.repeat(64)), []);
  assert.deepStrictEqual(extractOpenSanctionsAddresses(A('c')), [A('c')]);
  assert.deepStrictEqual(extractOpenSanctionsAddresses(A('d') + A('e')), [A('d'), A('e')]);
  assert.deepStrictEqual(extractOpenSanctionsAddresses('ffff' + A('f')), [A('f')]);
});

// ============ P2-3 下架频率限制预检 ============

test('P2-3: 落在 1 小时频率窗口内的下架地址被跳过并记入 rateLimited，且不算失败', async () => {
  const service = new DailySyncService();
  const nowS = Math.floor(Date.now() / 1000);
  const inWindow = '0x' + 'a'.repeat(40);
  const outOfWindow = '0x' + 'b'.repeat(40);
  const written = [];
  let reads = 0;
  service.wallet = { __tag: 'fake-signer' };
  service.primarySourceOk = true;
  service.hmtSourceOk = true;
  service.openSanctionsOk = true;
  service.contract = {
    getSanctionedAddresses: async () => {
      reads += 1;
      return reads === 1 ? [inWindow, outOfWindow] : [inWindow];
    },
    getRiskProfile: async (addr) => [0, 0, [], addr === inWindow ? nowS - 60 : nowS - 7200, true],
    updateRiskProfile: async (addr) => {
      written.push(addr);
      return { wait: async () => ({ status: 1, hash: '0xdead' }) };
    },
  };

  const result = await service.syncDelisted([], false);

  assert.deepStrictEqual(result.rateLimited.map(r => r.address), [inWindow]);
  assert.deepStrictEqual(result.addresses, [outOfWindow], 'addresses 只含真正发起下架的地址');
  assert.deepStrictEqual(written, [outOfWindow], '频率窗口内的地址不得发起交易');
  assert.strictEqual(result.postWriteRemaining.length, 0, '被跳过的地址不算写后核对失败');
  assert.strictEqual(result.ok, true, '频率限制跳过不得让整轮失败');
});

// ============ P2-4 后端库跳过 ============

test('P2-4: 后端库「跳过」必须告警并记录 URL 来源变量名', () => {
  const src = read('scripts/daily-sync.js');
  assert.match(src, /summary\.backendDb\.status === 'skipped'/);
  assert.match(src, /Backend DB sync was skipped/);
  assert.match(src, /Backend DB URL source/);
});

// ============ P2-5 chain id ============

test('P2-5: chain id 走 CHAIN_ID env 并向节点实取断言（两个文件）', () => {
  const daily = read('scripts/daily-sync.js');
  const verify = read('scripts/verify-daily-runtime.js');
  assert.match(daily, /chainId: Number\(process\.env\.CHAIN_ID\) \|\| 11155111,/);
  assert.doesNotMatch(daily, /new ethers\.JsonRpcProvider\(url, 11155111\)/);
  assert.match(daily, /detectedChainId !== CONFIG\.chainId/);
  assert.match(verify, /const CHAIN_ID = Number\(process\.env\.CHAIN_ID\) \|\| 11155111;/);
  assert.doesNotMatch(verify, /JsonRpcProvider\(rpcUrl, 11155111/);
  assert.match(verify, /detectedChainId !== CHAIN_ID/);
});

// ============ P2-8 / P2-9 缓存完整性（子进程隔离模块级 env）============

const HMAC_PROBE = [
  "const fs = require('fs');",
  "const os = require('os');",
  "const path = require('path');",
  "const crypto = require('crypto');",
  "const { SanctionsDataManager } = require('./sanctions-sync');",
  "const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fides-u23-hmac-'));",
  "const m = new SanctionsDataManager();",
  "m.cacheDir = dir;",
  "const payload = JSON.stringify({ total: 3, entries: [] });",
  "const p = path.join(dir, 'ofac-cache.json');",
  "fs.writeFileSync(p, payload, 'utf8');",
  "const mode = process.env.SIG_MODE;",
  "if (mode === 'valid') fs.writeFileSync(p + '.sig', crypto.createHmac('sha256', process.env.CACHE_HMAC_KEY).update(payload).digest('hex'), 'utf8');",
  "if (mode === 'empty') fs.writeFileSync(p + '.sig', '', 'utf8');",
  "if (mode === 'blank') fs.writeFileSync(p + '.sig', '   \\n', 'utf8');",
  "if (mode === 'wrong') fs.writeFileSync(p + '.sig', crypto.createHmac('sha256', 'other-key').update(payload).digest('hex'), 'utf8');",
  "m.readCache('ofac').then((r) => { process.stdout.write('RESULT=' + (r === null ? 'NULL' : 'CACHE')); });"
].join('\n');

async function probeHmac(env) {
  const r = await runNode(['-e', HMAC_PROBE], env);
  const m = /RESULT=(\w+)/.exec(r.stdout);
  return m ? m[1] : 'NO_RESULT(' + r.stdout.slice(0, 200) + '|' + r.stderr.slice(0, 200) + ')';
}

test('P2-9: 配了 key 但签名文件缺失 → 拒绝使用缓存', async () => {
  assert.strictEqual(await probeHmac({ CACHE_HMAC_KEY: 'k1', CACHE_HMAC_REQUIRED: 'true', SIG_MODE: 'none' }), 'NULL');
});

test('P2-9: 配了 key 但签名文件为空 → 拒绝使用缓存（原实现静默放行）', async () => {
  assert.strictEqual(await probeHmac({ CACHE_HMAC_KEY: 'k1', CACHE_HMAC_REQUIRED: 'true', SIG_MODE: 'empty' }), 'NULL');
});

test('P2-9: 配了 key 但签名文件只有空白 → 拒绝使用缓存', async () => {
  assert.strictEqual(await probeHmac({ CACHE_HMAC_KEY: 'k1', CACHE_HMAC_REQUIRED: 'true', SIG_MODE: 'blank' }), 'NULL');
});

test('P2-9: 配了 key 但签名不匹配 → 拒绝使用缓存', async () => {
  assert.strictEqual(await probeHmac({ CACHE_HMAC_KEY: 'k1', CACHE_HMAC_REQUIRED: 'true', SIG_MODE: 'wrong' }), 'NULL');
});

test('P2-9: 配了 key 且签名正确 → 正常使用缓存', async () => {
  assert.strictEqual(await probeHmac({ CACHE_HMAC_KEY: 'k1', CACHE_HMAC_REQUIRED: 'true', SIG_MODE: 'valid' }), 'CACHE');
});

test('P2-9: 未配 key 且要求签名 → 拒绝使用缓存（fail-closed）', async () => {
  assert.strictEqual(await probeHmac({ CACHE_HMAC_KEY: '', CACHE_HMAC_REQUIRED: 'true', SIG_MODE: 'none' }), 'NULL');
});

test('P2-9: 未配 key 且显式放行 → 仍可使用缓存（开发/测试兼容）', async () => {
  assert.strictEqual(await probeHmac({ CACHE_HMAC_KEY: '', CACHE_HMAC_REQUIRED: 'false', SIG_MODE: 'none' }), 'CACHE');
});

const ANOMALY_PROBE = [
  "const fs = require('fs');",
  "const os = require('os');",
  "const path = require('path');",
  "const { SanctionsDataManager } = require('./sanctions-sync');",
  "const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fides-u23-anom-'));",
  "const m = new SanctionsDataManager();",
  "m.cacheDir = dir;",
  "const p = path.join(dir, 'fake-cache.json');",
  "fs.writeFileSync(p, JSON.stringify({ total: 1000, entries: [] }), 'utf8');",
  "const old = new Date(Date.now() - 48 * 3600 * 1000);",
  "fs.utimesSync(p, old, old);",
  "m.adapters = { fake: { fetch: async () => ({ total: Number(process.env.FRESH_TOTAL), entries: [] }) } };",
  "m.syncSource('fake').then((r) => {",
  "  let onDisk = null;",
  "  try { onDisk = JSON.parse(fs.readFileSync(p, 'utf8')).total; } catch (e) { onDisk = null; }",
  "  process.stdout.write('RESULT=' + JSON.stringify({ returned: r && r.total, onDisk }));",
  "});"
].join('\n');

async function probeAnomaly(freshTotal) {
  const r = await runNode(['-e', ANOMALY_PROBE], {
    CACHE_HMAC_KEY: '', CACHE_HMAC_REQUIRED: 'false', FRESH_TOTAL: String(freshTotal),
  });
  const m = /RESULT=(\{.*\})/.exec(r.stdout);
  return { parsed: m ? JSON.parse(m[1]) : null, out: r.stdout + r.stderr };
}

test('P2-8: 记录数骤降 >90% 时保留旧缓存（原实现该分支不可达）', async () => {
  const { parsed, out } = await probeAnomaly(5);
  assert.ok(parsed, 'probe 必须产出 RESULT: ' + out);
  assert.strictEqual(parsed.returned, 1000, '应返回旧缓存');
  assert.strictEqual(parsed.onDisk, 1000, '不得覆盖缓存');
  assert.match(out, /ANOMALY/);
});

test('P2-8: 正常波动（降幅 <90%）时照常更新缓存', async () => {
  const { parsed, out } = await probeAnomaly(900);
  assert.ok(parsed, 'probe 必须产出 RESULT: ' + out);
  assert.strictEqual(parsed.returned, 900);
  assert.strictEqual(parsed.onDisk, 900, '应写入新数据');
  assert.doesNotMatch(out, /ANOMALY/);
});

// ============ P2-10 CLI 入口 ============

test('P2-10: sanctions-sync 有 CLI 入口，且模块级 import 不触发同步', async () => {
  const src = read('sanctions-sync.js');
  assert.match(src, /if \(require\.main === module\)/);
  assert.match(src, /manager\.syncAll\(\)/);
  const r = await runNode(['-e', "require('./sanctions-sync'); process.stdout.write('IMPORTED');"], {});
  assert.strictEqual(r.code, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /IMPORTED/);
  assert.doesNotMatch(r.stdout + r.stderr, /Starting sanctions list sync/);
});

// ============ P2-11 checkStatus 退出码 ============

test('P2-11: checkStatus.js 检查失败必须以非零码退出', async () => {
  const r = await runNode(['scripts/checkStatus.js'], {
    DATABASE_URL: 'file:./prisma/data/__fides_u23_nonexistent__.sqlite',
  });
  assert.notStrictEqual(r.code, 0, '检查失败不得 exit 0：' + r.stdout + r.stderr);
  assert.match(r.stdout + r.stderr, /检查失败/);
});

// ============ P2-12 batch-verify ============

function writeTreeFile(dir, entries, mutate) {
  const tree = buildMerkleTree(entries);
  const dumped = JSON.parse(dumpTree(tree));
  if (mutate) mutate(dumped);
  const file = path.join(dir, 'merkle-tree.json');
  fs.writeFileSync(file, JSON.stringify(dumped), 'utf8');
  return file;
}

test('P2-12: batch-verify 用 merkleBuilder 校验本地树，全通过则 exit 0', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fides-u23-bv-'));
  const entries = [];
  for (let i = 0; i < 12; i++) {
    entries.push({ address: '0x' + String(i).padStart(2, '0').repeat(20), riskScore: 50 + i });
  }
  const file = writeTreeFile(dir, entries);
  const r = await runNode(['scripts/batch-verify.js'], {
    MERKLE_TREE_FILE: file, MERKLE_REGISTRY_ADDRESS: '', RPC_URL: '',
  });
  assert.strictEqual(r.code, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /All tests passed/);
  assert.match(r.stdout, /12 leaves/);
});

test('P2-12: 树文件缺失必须以非零码退出', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fides-u23-bv2-'));
  const r = await runNode(['scripts/batch-verify.js'], {
    MERKLE_TREE_FILE: path.join(dir, 'nope.json'), MERKLE_REGISTRY_ADDRESS: '', RPC_URL: '',
  });
  assert.notStrictEqual(r.code, 0);
});

test('P2-12: 树文件记录的 root 与重建结果不一致必须以非零码退出', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fides-u23-bv3-'));
  const file = writeTreeFile(dir, [{ address: '0x' + 'a'.repeat(40), riskScore: 60 }], (d) => {
    d.root = '0x' + '0'.repeat(64);
  });
  const r = await runNode(['scripts/batch-verify.js'], {
    MERKLE_TREE_FILE: file, MERKLE_REGISTRY_ADDRESS: '', RPC_URL: '',
  });
  assert.notStrictEqual(r.code, 0);
  assert.match(r.stdout + r.stderr, /重建的 root 与文件记录不一致/);
});

test('P2-12: 不再依赖未安装的 @openzeppelin/merkle-tree，也不再读 v91 文件', () => {
  const src = code('scripts/batch-verify.js');
  assert.doesNotMatch(src, /@openzeppelin\/merkle-tree/);
  assert.doesNotMatch(src, /merkle-tree-v91\.json/);
  assert.doesNotMatch(src, /address-labels-v91\.json/);
  assert.match(src, /require\('\.\.\/src\/merkleBuilder'\)/);
  const pkg = JSON.parse(read('package.json'));
  assert.ok(!('@openzeppelin/merkle-tree' in (pkg.dependencies || {})), '该包不在依赖里');
});

// ============ P2-13 / P3-1 调度器 ============

test('P2-13/P3-1: 预演失败不重跑、时区字段与日志轮转', () => {
  const src = code('scripts/daily-sync-scheduler.js');
  assert.match(src, /const maxAttempts = 1;/);
  assert.doesNotMatch(src, /DAILY_SYNC_(?:RETRY_DELAY_MS|MAX_ATTEMPTS)/);
  assert.match(src, /'daily-sync\.js'\), '--dry-run'/);
  assert.doesNotMatch(src, /Asia\/Shanghai/);
  assert.match(src, /Intl\.DateTimeFormat\(\)\.resolvedOptions\(\)\.timeZone/);
  assert.match(src, /rotateLogIfNeeded\(\);/);
  assert.match(src, /flags: 'w'/);
});

// ============ P3-2 sourceHealth ============

test('P3-2: sourceHealth 含 chainalysis / localCache，且默认健康位正确', () => {
  const src = read('scripts/daily-sync.js');
  assert.match(src, /chainalysis: this\.chainalysisOk,/);
  assert.match(src, /localCache: this\.localCacheOk,/);
  const service = new DailySyncService();
  assert.strictEqual(service.chainalysisOk, false);
  assert.strictEqual(service.localCacheOk, true, '主源健康时不读本地兜底，不算降级');
});

test('P3-2: 缺 Chainalysis 缓存时置 chainalysisOk=false；缺本地兜底时置 localCacheOk=false', () => {
  const service = new DailySyncService();
  if (!fs.existsSync(path.join(DATA_SYNC_ROOT, 'cache', 'chainalysis-sanctions.json'))) {
    assert.deepStrictEqual(service.loadChainalysisCache(), []);
    assert.strictEqual(service.chainalysisOk, false);
  }
  if (!fs.existsSync(path.join(DATA_SYNC_ROOT, 'cache', 'risk-database.json'))) {
    assert.deepStrictEqual(service.loadLocalCache(), []);
    assert.strictEqual(service.localCacheOk, false);
  }
});
