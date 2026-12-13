'use strict';

/**
 * scripts/ops-libs.test.cjs
 *
 * 根目录 scripts/ 运维脚本的离线回归测试（不触网、不广播交易）。
 *
 * 覆盖本次修复的关键不变量：
 *   - ASN.1：SPKI → 以太坊地址、DER → 扁平 RSV（P1-5）
 *   - 风险数据 schema 与清洗规则、两个生成器的数据合法性（P1-2）
 *   - Merkle leaf 格式与仓库内权威实现（data-sync/src/merkleBuilder.js）一致（P1-3）
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const { requireDep } = require('./lib/deps');
const { ethers } = requireDep('ethers');
const asn1 = require('./lib/asn1');
const riskData = require('./lib/risk-data');
const merkle = require('./lib/merkle');
const { compare, check } = require('./check-sepolia-overlap.cjs');
const { diamond, proposals, getter, assertNoSepoliaOverlap } = require('../apps/contracts/scripts/lib/sepolia-overlap.cjs');

function fakeReader(states, chainId = 11155111n) {
  const calls = [];
  const provider = {
    getNetwork: async () => ({ chainId }),
    getBlockNumber: async () => 12330581,
  };
  class Contract {
    constructor(address, abi, runner) {
      assert.equal(address, diamond);
      assert.deepEqual(abi, [getter]);
      assert.equal(runner, provider);
    }
    async diamondCutProposals(hash, { blockTag }) {
      assert.equal(blockTag, 12330581);
      calls.push(hash);
      const result = states[proposals.findIndex(p => p.hash === hash)];
      if (result instanceof Error) throw result;
      return result;
    }
  }
  return { provider, Contract, calls };
}

test('finding 89 holds both pending cuts even after unlock, using only same-block reads', async () => {
  const reader = fakeReader([[1n, 0n], [2n, 0n]]);
  await assert.rejects(assertNoSepoliaOverlap(reader, diamond.toUpperCase()), /DiamondCut hold/);
  assert.deepEqual(reader.calls, proposals.map(p => p.hash));
  assert.notEqual(reader.calls[0], reader.calls[1]);
});

test('finding 89 treats a deleted peer as unresolved, and distinguishes an explicit cancellation', async () => {
  const pending = [10n, 0n], absent = [0n, 0n], cancelled = [10n, 1n];
  for (const pair of [[pending, absent], [absent, pending]]) {
    await assert.rejects(assertNoSepoliaOverlap(fakeReader(pair), diamond), /DiamondCut hold/);
  }
  for (const pair of [[cancelled, pending], [pending, cancelled], [absent, absent], [cancelled, cancelled]]) {
    await assertNoSepoliaOverlap(fakeReader(pair), diamond);
  }
});

test('finding 89 fails closed on unreadable state and is scoped to the recorded target', async () => {
  for (const bad of [new Error('RPC failure'), [8n, 2n], [0n, 1n], []]) {
    await assert.rejects(assertNoSepoliaOverlap(fakeReader([[9n, 1n], bad]), diamond), /RPC failure|Unexpected/);
  }
  await assert.rejects(assertNoSepoliaOverlap(fakeReader([], 1n), diamond), /Expected Sepolia/);
  const reader = fakeReader([], 31337n);
  await assertNoSepoliaOverlap(reader, diamond);
  await assertNoSepoliaOverlap({}, ethers.ZeroAddress);
  assert.deepEqual(reader.calls, []);
});

test('all four retained cut entry points check the hold before obtaining a signer', () => {
  for (const name of ['upgrade-r3-propose', 'upgrade-r3-propose-cut', 'upgrade-r3-execute', 'deploy-merkle-sepolia']) {
    const script = fs.readFileSync(path.resolve(__dirname, '../apps/contracts/scripts', name + '.js'), 'utf8');
    const main = script.slice(script.indexOf('async function main()'));
    const guard = main.indexOf('.assertNoSepoliaOverlap(ethers, ');
    assert.ok(guard > 0 && guard < main.indexOf('await ethers.getSigners()'), name);
  }
});

test('finding 89 only flags distinct pending proposals sharing a selector', () => {
  const a = { hash: 'a', state: 'pending', selectors: new Set(['x', 'y']) };
  const b = { hash: 'b', state: 'pending', selectors: new Set(['y', 'z']) };
  assert.deepEqual(compare(a, b), { overlap: 1, conflict: true });
  assert.equal(compare(a, a).conflict, false);
  assert.equal(compare(a, { ...b, state: 'cancelled' }).conflict, false);
  assert.equal(compare(a, { ...b, state: 'absent' }).conflict, false);
  assert.equal(compare(a, { ...b, selectors: new Set(['z']) }).conflict, false);
});

test('proposal check stops before reading any transaction on another chain', async () => {
  await assert.rejects(check(async method => {
    assert.equal(method, 'eth_chainId');
    return '0x1';
  }), /Expected Sepolia/);
});

const SCRIPTS_DIR = __dirname;

/**
 * 用 ethers 的未压缩公钥构造一个 P-256 SubjectPublicKeyInfo（91 字节），
 * 结构与 AWS KMS 返回的公钥一致。
 */
function buildP256Spki(uncompressedPublicKey) {
  const point = Buffer.concat([Buffer.from([0x04]), Buffer.from(uncompressedPublicKey)]);
  const algorithmIdentifier = Buffer.concat([
    Buffer.from([0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01]),
    Buffer.from([0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07]),
  ]);
  const bitString = Buffer.concat([Buffer.from([0x00]), point]);
  const body = Buffer.concat([
    Buffer.from([0x30, algorithmIdentifier.length]),
    algorithmIdentifier,
    Buffer.from([0x03, bitString.length]),
    bitString,
  ]);
  return Buffer.concat([Buffer.from([0x30, body.length]), body]);
}

/**
 * 由 r / s 构造 DER 编码的 ECDSA 签名。
 */
function buildDerSignature(r, s) {
  const encodeInteger = (value) => {
    let bytes = Buffer.from(value.slice(2), 'hex');
    if (bytes[0] & 0x80) bytes = Buffer.concat([Buffer.from([0x00]), bytes]);
    return Buffer.concat([Buffer.from([0x02, bytes.length]), bytes]);
  };
  const body = Buffer.concat([encodeInteger(r), encodeInteger(s)]);
  return Buffer.concat([Buffer.from([0x30, body.length]), body]);
}

// ========== scripts/lib/asn1.js ==========

test('asn1: SPKI 公钥能正确推导出以太坊地址', () => {
  const wallet = new ethers.Wallet(
    '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d'
  );
  const uncompressed = ethers.SigningKey.computePublicKey(wallet.privateKey, false);
  const spki = buildP256Spki(Buffer.from(uncompressed.slice(4), 'hex'));

  assert.equal(spki.length, 91, 'P-256 SPKI 应为 91 字节');

  const pubKey = asn1.parseSpkiPublicKey(spki);
  assert.equal(pubKey.length, 64);
  assert.equal(
    asn1.ethereumAddressFromPublicKey(pubKey).toLowerCase(),
    wallet.address.toLowerCase()
  );
});

test('asn1: 游标推进跳过的是长度字段本身，而不是内容长度', () => {
  // 构造一个内容长度与长度字段大小不同的 SPKI（外层内容 89 字节，长度字段 1 字节），
  // 旧实现会把游标推进 89 字节从而越过 AlgorithmIdentifier。
  const wallet = new ethers.Wallet(
    '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d'
  );
  const uncompressed = ethers.SigningKey.computePublicKey(wallet.privateKey, false);
  const spki = buildP256Spki(Buffer.from(uncompressed.slice(4), 'hex'));

  const outerLength = asn1.readLength(spki, 1);
  assert.equal(outerLength, 89);
  assert.equal(asn1.lengthSize(spki, 1), 1);
  // 旧实现的错误推进位置
  const buggyOffset = 1 + outerLength;
  assert.notEqual(spki[buggyOffset], 0x30, '旧游标位置不应是 AlgorithmIdentifier 的 tag');

  assert.doesNotThrow(() => asn1.parseSpkiPublicKey(spki));
});

test('asn1: DER 签名能还原为 65 字节扁平签名并恢复出正确地址', () => {
  const wallet = new ethers.Wallet(
    '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d'
  );
  const digest = ethers.id('fidesorigin-kms-test');
  const signature = wallet.signingKey.sign(digest);

  const der = buildDerSignature(signature.r, signature.s);
  const flat = asn1.derToFlatSignature(der, digest, wallet.address);

  assert.equal(flat.length, 132, '0x + 130 hex');
  const parts = asn1.derToSignatureParts(der);
  assert.equal('0x' + parts.r.toString('hex'), signature.r);
  assert.equal('0x' + parts.s.toString('hex'), signature.s);

  const recovered = ethers.recoverAddress(digest, {
    r: flat.slice(0, 66),
    s: '0x' + flat.slice(66, 130),
    v: parseInt(flat.slice(130, 132), 16),
  });
  assert.equal(recovered.toLowerCase(), wallet.address.toLowerCase());
});

// ========== scripts/lib/risk-data.js ==========

test('risk-data: 非法地址与零地址被剔除且被记录', () => {
  const { entries, rejected } = riskData.sanitizeEntries(
    [
      { address: '0x722122dF12d4E14e13aC3B6895b412872145F532', entity: 'ok' },
      { address: '0x2f5054b3e3b0e3e3b0e3e3b0e3e3b0e3e3b0e3e', entity: '41 chars' },
      { address: '0x0000000000000000000000000000000000000000', entity: 'zero' },
      { address: 'not-an-address', entity: 'garbage' },
      { entity: 'missing address' },
    ],
    'TEST'
  );

  assert.equal(entries.length, 1);
  assert.equal(entries[0].address, '0x722122df12d4e14e13ac3b6895b412872145f532');
  assert.equal(rejected.length, 4, '每条被剔除的记录都必须被记录');
  for (const r of rejected) assert.ok(r.reason && r.reason.length > 0);
});

test('risk-data: 主索引跨表去重，黑名单优先且合并标签', () => {
  const black = riskData.applyTier(
    riskData.sanitizeEntries([{ address: '0x722122dF12d4E14e13aC3B6895b412872145F532', tags: ['OFAC'] }], 'B').entries,
    riskData.TIER_BLACK
  );
  const gray = riskData.applyTier(
    riskData.sanitizeEntries([{ address: '0x722122df12d4e14e13ac3b6895b412872145f532', tags: ['MIXER'] }], 'G').entries,
    riskData.TIER_GRAY
  );

  const merged = riskData.mergeEntries(black, gray);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].riskTier, riskData.TIER_BLACK);
  assert.deepEqual(merged[0].tags.sort(), ['MIXER', 'OFAC']);
});

test('risk-data: 名单文件与主索引文件形状固定', () => {
  const list = riskData.buildListFile({ description: 'd', entries: [{ address: '0x' + '1'.repeat(40) }] });
  assert.deepEqual(Object.keys(list), ['generatedAt', 'schemaVersion', 'description', 'count', 'addresses']);
  assert.equal(list.count, 1);

  const master = riskData.buildMasterFile({ description: 'd', entries: [], blacklistCount: 2, graylistCount: 3 });
  assert.deepEqual(Object.keys(master), [
    'generatedAt', 'schemaVersion', 'description', 'totalUnique', 'blacklistCount', 'graylistCount', 'addresses',
  ]);
});

// ========== scripts/lib/merkle.js ==========

test('merkle: leaf 与合约公式 keccak256(concat(keccak256(abi.encode(addr,uint256,uint8)))) 一致', () => {
  const address = '0x722122dF12d4E14e13aC3B6895b412872145F532';
  const encoded = ethers.AbiCoder.defaultAbiCoder().encode(
    ['address', 'uint256', 'uint8'],
    [address, 95, 4]
  );
  const expected = ethers.keccak256(ethers.keccak256(encoded));

  assert.equal(merkle.computeLeaf(address, 95, 4), expected);
  assert.equal(merkle.computeLeaf(address, 95, 'CRITICAL'), expected);
});

test('merkle: 与 data-sync/src/merkleBuilder.js 的实现结果一致', (t) => {
  let builder;
  try {
    builder = require('../data-sync/src/merkleBuilder');
  } catch (err) {
    // data-sync 不在 pnpm workspace（pnpm-workspace.yaml 只有 apps/* 与 packages/*），
    // 其 node_modules 只在 cd data-sync && npm ci 之后存在；而 merkleBuilder.js 第 27 行
    // 是裸 require('ethers')，从 data-sync/src/ 向上解析不到根 node_modules。
    // 与 ops.test.cjs 第 221-232 行的既有做法一致，只对这一个已知的环境缺口 skip；
    // 其它错误（模块路径写错、导出缺失、语法错误）一律照旧抛出，绝不掩盖真实故障。
    if (err && err.code === 'MODULE_NOT_FOUND' && String(err.message).includes("'ethers'")) {
      t.skip('data-sync deps are not installed in this environment');
      return;
    }
    throw err;
  }
  const entries = [
    { address: '0x722122dF12d4E14e13aC3B6895b412872145F532', riskScore: 95 },
    { address: '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2', riskScore: 60 },
  ];

  const mine = merkle.buildMerkleTree(entries);
  const theirs = builder.buildMerkleTree(entries);

  assert.equal(mine.root, theirs.root);
  assert.deepEqual(mine.leaves, theirs.leaves);
});

test('merkle: BLACK/GRAY 标签映射到链上 tier 编码', () => {
  assert.equal(merkle.tierToNumber('BLACK'), 4);
  assert.equal(merkle.tierToNumber('GRAY'), 2);
  assert.equal(merkle.tierToNumber('GREY'), 2);
  assert.equal(merkle.tierToNumber('UNKNOWN'), 0);
});

// ========== 两个风险数据生成器 ==========

function extractAddresses(fileName) {
  const source = fs.readFileSync(path.join(SCRIPTS_DIR, fileName), 'utf8');
  const matches = source.match(/address:\s*'(0x[0-9a-zA-Z]+)'/g) || [];
  return matches.map((m) => m.match(/'(0x[0-9a-zA-Z]+)'/)[1]);
}

for (const generator of ['fetch-free-risk-data.js', 'fetch-free-risk-data-fast.js']) {
  test(`risk-data: ${generator} 中的每个地址都是合法的 EVM 地址`, () => {
    const addresses = extractAddresses(generator);
    assert.ok(addresses.length > 0, '未从生成器中读到任何地址');
    const invalid = addresses.filter((a) => !riskData.EVM_ADDRESS_RE.test(a));
    assert.deepEqual(
      invalid,
      [],
      `以下地址格式非法（期望 0x + 40 位十六进制），必须从数据集中移除或修正：${invalid.join(', ')}`
    );
  });
}

test('risk-data: 两个生成器的同名产物 schema 一致', () => {
  const slow = fs.readFileSync(path.join(SCRIPTS_DIR, 'fetch-free-risk-data.js'), 'utf8');
  const fast = fs.readFileSync(path.join(SCRIPTS_DIR, 'fetch-free-risk-data-fast.js'), 'utf8');

  for (const source of [slow, fast]) {
    assert.match(source, /require\(.\.\/lib\/risk-data/, '生成器必须使用共享的 schema 模块');
    assert.doesNotMatch(source, /saveJson\('sanctions-blacklist\.json',\s*blacklist\)/, '不得再写入裸数组');
  }
});

// ========== scripts/build-merkle-tree.js ==========

test('build-merkle-tree: 产出的根与规范实现一致，并写入 merkle-root-latest.txt', () => {
  const os = require('os');
  const { spawnSync } = require('child_process');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fides-merkle-'));
  const labelsFile = path.join(tmpDir, 'labels.json');
  const cacheDir = path.join(tmpDir, 'cache');

  const entries = [
    { address: '0x722122dF12d4E14e13aC3B6895b412872145F532', entity: 'Tornado Cash', tags: ['OFAC'], sources: ['OFAC'], reason: '', riskScore: 100, riskTier: 'BLACK' },
    { address: '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2', entity: 'WETH', tags: ['DEFI'], sources: ['Community'], reason: '', riskScore: 60, riskTier: 'GRAY' },
  ];
  fs.writeFileSync(labelsFile, JSON.stringify({
    generatedAt: new Date().toISOString(),
    schemaVersion: '1.0.0',
    description: 'test',
    count: entries.length,
    addresses: entries,
  }), 'utf8');

  const result = spawnSync(
    process.execPath,
    [path.join(SCRIPTS_DIR, 'build-merkle-tree.js'), '--input', labelsFile, '--cache-dir', cacheDir],
    { encoding: 'utf8' }
  );
  assert.equal(result.status, 0, result.stderr);

  const rootFile = path.join(cacheDir, 'merkle-root-latest.txt');
  assert.ok(fs.existsSync(rootFile), '必须写出 merkle-root-latest.txt');

  const writtenRoot = fs.readFileSync(rootFile, 'utf8').trim();
  assert.match(writtenRoot, /^0x[0-9a-f]{64}$/);

  const expected = merkle.buildMerkleTree(
    merkle.entriesFromLabelFile({ addresses: entries })
  );
  assert.equal(writtenRoot, expected.root, '产物根必须与规范实现一致');

  const tree = JSON.parse(fs.readFileSync(path.join(cacheDir, 'merkle-tree.json'), 'utf8'));
  assert.equal(tree.count, 2);
  assert.equal(tree.root, expected.root);
});
