'use strict';

/**
 * 审查单元 16 回归测试（data-sync 适配器与同步器 · 2026-12-08 P1/P2 修复）
 *
 * 覆盖的缺陷：
 *   P1-1 provenance EIP-55 checksum 校验不可达（被篡改地址静默入库）
 *   P1-2 ofacSimpleAdapter 的 low_confidence 标记是 no-op
 *   P1-3 ofacSimpleAdapter 抓取失败时用 11 条硬编码地址冒充实时 OFAC 数据
 *   P1-4 ChainalysisAdapter 把 API 完全失败变成「成功的空制裁名单」
 *   P1-5 失败/空轮次把 accepted:0 写进 provenance 基线，永久禁用跌落检测
 *   P1-6 三个适配器里的 39-hex 畸形地址字面量（Tornado Cash router 永不可存）
 *   P1-7 加固版 ofacAdapter.js（XML 解析）在生产路径不可达
 *   P1-8 同一实体在不同脚本/适配器里地址不一致（真实制裁漏报 + 错误拉黑）
 *   P2   provenance 分类/归因漂移、etherscan 把 API 错误当「干净」、
 *        BTC/TRON 非地址文本入库、白名单混入风险数据集、syncSingleSource 能力分派
 *
 * 本文件不执行任何网络请求（全部用 mock 注入）。
 */

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ethers } = require('ethers');

const {
  validateRecord,
  compareWithPrevious,
  writeProvenance,
} = require('../src/provenance');
const {
  tagsForEntry,
  isLowConfidence,
  categoryOfSources,
  TAG_BY_STRING,
} = require('../src/riskGrading');
const { OFACSimpleAdapter, FALLBACK_SOURCE } = require('../src/adapters/ofacSimpleAdapter');
const { OFACAdapter } = require('../src/adapters/ofacAdapter');
const { ChainalysisAdapter } = require('../src/adapters/chainalysisAdapter');
const { EtherscanAdapter } = require('../src/adapters/etherscanAdapter');
const { OpenSourceEnhancedAdapter } = require('../src/adapters/openSourceEnhancedAdapter');
const canonical = require('../src/adapters/canonicalAddresses');
const { DatabaseService } = require('../src/services/databaseService');
const { RiskDataSyncService } = require('../src/syncService');

const addr = (c) => '0x' + c.repeat(40);

// EIP-55 规范样例（checksum 合法）
const VALID_CHECKSUMMED = '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed';
// 同一地址、单个十六进制位大小写被改写 → checksum 非法
const TAMPERED = '0x5aAeb6053f3E94C9b9A09f33669435E7Ef1BeAed';

// ============ P1-1 EIP-55 checksum 校验真正生效 ============

test('P1-1: 被篡改的混合大小写地址必须触发 checksum 告警', () => {
  // 前置断言：ethers 确实认为被篡改地址的 checksum 非法
  assert.throws(() => ethers.getAddress(TAMPERED), /checksum/i);

  const r = validateRecord(
    { address: TAMPERED, riskScore: 100, source: 'OFAC_SDN', reason: 'tampered' },
    { sourceId: 'ofac' }
  );
  assert.strictEqual(r.ok, true, 'checksum 问题应告警而非直接拒绝入库');
  assert.ok(
    r.warnings.some((w) => /checksum/i.test(w)),
    `必须产生 checksum 告警，实际: ${JSON.stringify(r.warnings)}`
  );
});

test('P1-1b: 合法 checksum / 全小写地址不得误报 checksum 告警', () => {
  for (const good of [
    VALID_CHECKSUMMED,
    VALID_CHECKSUMMED.toLowerCase(),
    '0x' + VALID_CHECKSUMMED.slice(2).toUpperCase(),
  ]) {
    const r = validateRecord(
      { address: good, riskScore: 100, source: 'OFAC_SDN', reason: 'ok' },
      { sourceId: 'ofac' }
    );
    assert.strictEqual(r.ok, true);
    assert.ok(
      !r.warnings.some((w) => /checksum/i.test(w)),
      `合法地址不应报 checksum: ${good} -> ${JSON.stringify(r.warnings)}`
    );
  }
});

// ============ P1-2 low_confidence 必须真正影响下游 ============

test('P1-2: low_confidence 必须在 provenance / riskGrading 中可见', () => {
  const item = {
    address: addr('a'),
    riskScore: 100,
    source: 'OFAC_SDN',
    reason: 'regex scrape',
    low_confidence: true,
    metadata: JSON.stringify({ low_confidence: true, extraction_method: 'regex_text_scan' }),
  };
  assert.strictEqual(isLowConfidence(item), true);

  const r = validateRecord(item, { sourceId: 'ofac' });
  assert.strictEqual(r.record.lowConfidence, true);
  assert.strictEqual(r.record.provenance.lowConfidence, true);
  assert.ok(r.record.tags.includes('low_confidence'), `标签缺少 low_confidence: ${r.record.tags}`);
  assert.ok(r.warnings.some((w) => /low confidence/i.test(w)));
  assert.ok(TAG_BY_STRING['low_confidence'], 'low_confidence 必须进受控词表');
});

test('P1-2b: 正则抓取的 ETH 地址必须被标为低置信', () => {
  const adapter = new OFACSimpleAdapter();
  const scraped = '0x' + 'ab'.repeat(20); // 恰好 40 hex
  const rows = adapter.extractCryptoAddresses(`contact ${scraped} for details`);
  assert.strictEqual(rows.length, 1);
  assert.strictEqual(rows[0].low_confidence, true);
  const meta = JSON.parse(rows[0].metadata);
  assert.strictEqual(meta.extraction_method, 'regex_text_scan');
  assert.strictEqual(meta.low_confidence, true);
});

test('P1-2c: 高置信（结构化 XML）记录不得被误标低置信', () => {
  const r = validateRecord(
    { address: addr('b'), riskScore: 100, source: 'OFAC_SDN', reason: 'xml', low_confidence: false },
    { sourceId: 'ofac' }
  );
  assert.strictEqual(r.record.lowConfidence, false);
  assert.ok(!r.record.tags.includes('low_confidence'));
  assert.ok(!r.warnings.some((w) => /low confidence/i.test(w)));
});

// ============ P1-3 OFAC 抓取失败不得冒充实时数据 ============

test('P1-3: OFAC 抓取失败必须显式报错，不得以兜底名单冒充实时数据', async () => {
  const adapter = new OFACSimpleAdapter();
  adapter.downloadText = async () => { throw new Error('ETIMEDOUT (mock)'); };
  await assert.rejects(
    () => adapter.fetchSanctions(),
    /refusing to substitute a stale local list/,
    '抓取失败必须抛错，不能返回兜底名单'
  );
});

test('P1-3b: 兜底名单必须带 OFAC_SDN_FALLBACK 来源与 degraded/stale 标记', () => {
  const adapter = new OFACSimpleAdapter();
  const rows = adapter.getKnownAddresses();
  assert.ok(rows.length > 0);
  for (const row of rows) {
    assert.strictEqual(row.degraded, true);
    const meta = JSON.parse(row.metadata);
    assert.strictEqual(meta.source, FALLBACK_SOURCE);
    assert.strictEqual(meta.stale, true);
    assert.strictEqual(meta.fallback, true);
    assert.deepStrictEqual(JSON.parse(row.sources), [FALLBACK_SOURCE]);
  }
});

test('P1-3c: 加固版 OFAC 适配器全部源失败 → 抛错（不得返回空名单）', async () => {
  const adapter = new OFACAdapter();
  adapter._fetchWithStreaming = async () => { throw new Error('HTTP 404 (mock)'); };
  adapter.downloadXML = async () => { throw new Error('HTTP 404 (mock)'); };
  await assert.rejects(() => adapter.fetchSanctions(), /所有 OFAC 源拉取失败/);
});

// ============ P1-4 Chainalysis 失败不得产出「成功的空名单」 ============

test('P1-4: Chainalysis 全部查询失败 → 抛错', async () => {
  const adapter = new ChainalysisAdapter('test-key');
  adapter.checkAddress = async () => { throw new Error('401 Unauthorized (mock)'); };
  await assert.rejects(
    () => adapter.fetchSanctions(),
    /refusing to report an empty sanctions list/,
    'API 全失败必须抛错，不能返回空数组冒充成功'
  );
});

test('P1-4b: Chainalysis 部分失败 → 结果标记 degraded 且失败数可查', async () => {
  const adapter = new ChainalysisAdapter('test-key');
  let calls = 0;
  adapter.checkAddress = async (address) => {
    calls++;
    if (calls === 1) throw new Error('429 Too Many Requests (mock)');
    return {
      address: address.toLowerCase(),
      chain: 'ethereum',
      category: 'BLACKLIST',
      label: 'sanctioned',
      riskScore: 100,
      isSanctioned: true,
      tags: JSON.stringify(['Sanctioned']),
      sources: JSON.stringify(['Chainalysis']),
      metadata: JSON.stringify({}),
    };
  };
  const rows = await adapter.fetchSanctions();
  assert.ok(rows.length > 0);
  assert.strictEqual(adapter.lastRun.failures, 1);
  assert.strictEqual(adapter.lastRun.degraded, true);
  assert.strictEqual(rows[0].degraded, true);
});

// ============ P1-5 失败/空轮次不得污染 provenance 基线 ============

test('P1-5: 失败/空轮次不得污染 provenance 基线（跌落检测保持武装）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'audit2026-prov-'));
  writeProvenance('ofac', { accepted: 124, input: 124, rejected: 0 }, dir);

  // 失败轮次：源抓取抛错 → accepted 0
  writeProvenance('ofac', { accepted: 0, input: 0, rejected: 0 }, dir);

  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'provenance-ofac.json'), 'utf8'));
  assert.strictEqual(saved.accepted, 124, '失败轮次必须保留上一轮基线');
  assert.strictEqual(saved.acceptedThisRound, 0);
  assert.strictEqual(saved.baselineKept, true);

  const after = compareWithPrevious('ofac', 0, { snapshotDir: dir, expectMin: 0 });
  assert.strictEqual(after.previous, 124, '基线不得被清零');

  // 真实的骤降（124 → 3）仍必须被检出
  const crash = compareWithPrevious('ofac', 3, { snapshotDir: dir, expectMin: 0 });
  assert.ok(crash.warnings.some((w) => w.includes('dropped')), JSON.stringify(crash.warnings));
});

// ============ P1-6 畸形地址字面量 ============

test('P1-6: Tornado Cash router 地址必须是 40 hex、可解析、可存储', () => {
  const router = canonical.TORNADO_CASH_ROUTER;
  assert.match(router, /^0x[0-9a-f]{40}$/, 'router 地址必须是 40 hex');

  // 可被入库校验（databaseService.assertAddress）
  const row = { address: router, chain: 'ethereum', category: 'BLACKLIST' };
  assert.doesNotThrow(
    () => DatabaseService.prototype.assertAddress.call({}, row),
    'Tornado Cash router 必须能通过入库校验'
  );

  // 可被各适配器匹配 / 产出
  assert.ok(new ChainalysisAdapter(null).knownSanctionedAddresses.includes(router));
  assert.ok(new EtherscanAdapter().knownRiskAddresses.includes(router));
  const openSource = new OpenSourceEnhancedAdapter();
  assert.ok(openSource.getOFACAddresses().some((r) => r.address === router));
  assert.ok(openSource.getTornadoCashAddresses().some((r) => r.address === router));
  assert.ok(new OFACSimpleAdapter().getKnownAddresses().some((r) => r.address === router));

  // 加固版适配器能识别链类型（结构化路径可达）
  const hardened = new OFACAdapter();
  assert.strictEqual(hardened.detectChain(router), 'ethereum');
  assert.strictEqual(hardened.isCryptoAddress(router), true);
});

test('P1-6b: 所有适配器产出的地址都必须通过 40 hex 校验', () => {
  const adapters = [new ChainalysisAdapter(null), new EtherscanAdapter()];
  for (const a of adapters) {
    for (const address of a.knownSanctionedAddresses || a.knownRiskAddresses) {
      assert.match(address, /^0x[0-9a-fA-F]{40}$/, `畸形地址字面量: ${address}`);
    }
  }
  const openSource = new OpenSourceEnhancedAdapter();
  for (const row of openSource.getOFACAddresses()) {
    assert.match(row.address, /^0x[0-9a-f]{40}$/);
  }
  for (const row of new OFACSimpleAdapter().getKnownAddresses()) {
    assert.match(row.address, /^0x[0-9a-f]{40}$/);
  }
});

test('P1-6c: 畸形地址必须被显式拒绝（守卫生效）', () => {
  assert.throws(() => canonical.assertValidAddress('0xd90e2f925da8c4f35b3c9f9b8b0e4f8a5f5f5f5'), /malformed/);
});

// ============ P1-7 生产路径使用加固版 OFAC 适配器 ============

test('P1-7: 生产同步服务使用加固版 OFAC 适配器（结构化 XML）', () => {
  // 不实例化（会构造 PrismaClient），只检查注册表里的适配器类型
  const proto = RiskDataSyncService.prototype;
  assert.strictEqual(typeof proto.fetchAddresses, 'function');

  const svc = Object.create(RiskDataSyncService.prototype);
  const source = require('node:fs').readFileSync(
    path.join(__dirname, '../src/syncService.js'),
    'utf8'
  );
  assert.ok(source.includes("require('./adapters/ofacAdapter')"), '生产路径必须引用加固版适配器');
  assert.ok(!source.includes("require('./adapters/ofacSimpleAdapter')"), '生产路径不得再注册正则抓取版');
  assert.strictEqual(typeof svc.fetchAddresses, 'function');
});

// ============ P1-8 单一权威地址来源 ============

test('P1-8: 适配器不得再产出历史分歧变体地址（假阳性来源）', () => {
  const variants = new Set(canonical.KNOWN_ADDRESS_VARIANTS.map((v) => v.variant));
  const openSource = new OpenSourceEnhancedAdapter();
  const produced = [
    ...openSource.getOFACAddresses(),
    ...openSource.getTornadoCashAddresses(),
    ...new OFACSimpleAdapter().getKnownAddresses(),
  ].map((r) => String(r.address).toLowerCase());

  for (const address of produced) {
    assert.ok(!variants.has(address), `仍在产出历史分歧变体: ${address}`);
  }
});

test('P1-8b: 规范地址表唯一，同一实体在各适配器中地址一致', () => {
  const list = canonical.canonicalAddresses();
  assert.strictEqual(new Set(list).size, list.length, '规范表地址必须唯一');

  const tornadoEntities = canonical.CANONICAL_SANCTIONED_ADDRESSES.filter((e) =>
    e.entity.startsWith('Tornado Cash')
  );
  assert.ok(tornadoEntities.length >= 5);

  const openSource = new OpenSourceEnhancedAdapter().getTornadoCashAddresses().map((r) => r.address);
  const simple = new OFACSimpleAdapter().getKnownAddresses().map((r) => r.address);
  const chainalysis = new ChainalysisAdapter(null).knownSanctionedAddresses.map((a) => a.toLowerCase());
  const etherscan = new EtherscanAdapter().knownRiskAddresses.map((a) => a.toLowerCase());

  for (const entry of tornadoEntities) {
    const address = entry.address.toLowerCase();
    assert.ok(openSource.includes(address), `openSource 缺少 ${address}`);
    assert.ok(simple.includes(address), `ofacSimple 缺少 ${address}`);
    assert.ok(chainalysis.includes(address), `chainalysis 缺少 ${address}`);
    assert.ok(etherscan.includes(address), `etherscan 缺少 ${address}`);
  }
});

test('P1-8c: 同一实体的分类与分值在各适配器中一致（不再 GRAYLIST/85 vs BLACKLIST/100）', () => {
  const openSource = new OpenSourceEnhancedAdapter().getTornadoCashAddresses();
  const simple = new OFACSimpleAdapter().getKnownAddresses();
  const byAddress = new Map(simple.map((r) => [r.address, r]));
  for (const row of openSource) {
    const other = byAddress.get(row.address);
    assert.ok(other, `规范表缺失 ${row.address}`);
    assert.strictEqual(row.category, other.category);
    assert.strictEqual(row.riskScore, other.riskScore);
  }
});

// ============ P2 分类/归因一致性 ============

test('P2: provenance 与 riskGrading 的分类一致（制裁优先）', () => {
  const r = validateRecord(
    { address: addr('c'), riskScore: 100, sources: ['SCAM_SNIFFER', 'OFAC_SDN_ADVANCED'], reason: 'r' },
    { sourceId: 'openSanctions' }
  );
  assert.strictEqual(r.record.category, 'sanction');
  assert.strictEqual(r.record.provenance.category, 'sanction');
  assert.ok(r.record.tags.includes('sanctioned'));
  assert.strictEqual(categoryOfSources(['SCAM_SNIFFER', 'OFAC_SDN_ADVANCED']), 'sanction');
});

test('P2: 静态/兜底来源必须标记 degraded（不得冒充实时官方抓取）', () => {
  const r = validateRecord(
    { address: addr('d'), riskScore: 100, source: 'STATIC_CACHE', reason: 'r' },
    { sourceId: 'ofac' }
  );
  assert.strictEqual(r.record.provenance.degraded, true);
  assert.strictEqual(r.record.provenance.attributionSource, 'STATIC_CACHE');
});

test('P2: riskScore 取整后推导 tier（score 与 tier 不得分属不同档位）', () => {
  const r = validateRecord(
    { address: addr('e'), riskScore: 79.5, source: 'OFAC_SDN_ADVANCED', reason: 'r' },
    { sourceId: 'ofac' }
  );
  assert.strictEqual(r.record.riskScore, 80);
  assert.strictEqual(r.record.tier, 3, 'tier 必须由取整后的 score 推导');
  assert.strictEqual(r.record.riskLevel, 'HIGH');
});

// ============ P2 etherscan / openSource / 能力分派 ============

test('P2: Etherscan API 错误不得被当作「地址干净」', async () => {
  const adapter = new EtherscanAdapter();
  adapter.apiKey = 'test-key-1234567890';
  adapter.client = { get: async () => { throw new Error('429 rate limited (mock)'); } };

  const info = await adapter.getContractInfo(addr('f'));
  assert.strictEqual(info.isContract, null, '查询失败必须是「未知」而不是「不是合约」');
  assert.ok(info.error);

  await assert.rejects(() => adapter.screenAddress(addr('f')), /contract check failed/);
});

test('P2: 自由文本中的非地址 token 不得作为受制裁地址入库', () => {
  const adapter = new OFACSimpleAdapter();
  const rows = adapter.extractCryptoAddresses(
    'ref 12345678901234567890123456789012 and token ' + 'T' + 'a'.repeat(33)
  );
  assert.strictEqual(rows.length, 0, '非 base58check 的 token 不得入库');
});

test('P2: 白名单条目不得混入风险数据集', async () => {
  const adapter = new OpenSourceEnhancedAdapter();
  const risk = await adapter.fetchAllRiskAddresses();
  assert.ok(risk.length > 0);
  assert.ok(!risk.some((r) => r.category === 'WHITELIST'), '白名单不得进入风险数据集');
  const addresses = risk.map((r) => r.address);
  assert.strictEqual(new Set(addresses).size, addresses.length, '风险数据集内地址不得重复');
});

test('P2: syncService 按能力分派抓取入口（etherscan / opensource 可用）', async () => {
  const svc = Object.create(RiskDataSyncService.prototype);
  const viaEtherscan = await svc.fetchAddresses({
    fetchKnownRiskAddresses: async () => [{ address: addr('1') }],
  });
  assert.strictEqual(viaEtherscan.length, 1);

  const viaOpenSource = await svc.fetchAddresses({
    fetchAllRiskAddresses: async () => [{ address: addr('2') }],
  });
  assert.strictEqual(viaOpenSource.length, 1);

  const viaSanctions = await svc.fetchAddresses({
    fetchSanctions: async () => [{ address: addr('3') }],
  });
  assert.strictEqual(viaSanctions.length, 1);

  await assert.rejects(() => svc.fetchAddresses({}), /未实现任何抓取入口/);
});

test('P3: validateUrl 必须拒绝数值 IP 字面量与 IPv4-mapped IPv6（SSRF 绕过）', () => {
  const { validateUrl } = require('../src/validators');
  for (const bad of [
    'http://2130706433/',
    'http://0x7f000001/',
    'http://[::ffff:127.0.0.1]/',
    'http://127.0.0.1/',
    'http://localhost/',
  ]) {
    assert.throws(() => validateUrl(bad), /被阻止的主机名/, `应拒绝: ${bad}`);
  }
  // 正常公网 URL 不得被误拒
  assert.ok(validateUrl('https://mainnet.infura.io/v3/key'));
});

test('P2: tagsForEntry 与受控词表对低置信标签保持一致', () => {
  const tags = tagsForEntry({ sources: ['OFAC_SDN'], low_confidence: true });
  assert.ok(tags.includes('low_confidence'));
  assert.ok(tags.includes('sanctioned'));
  assert.ok(tags.length <= 10);
});
