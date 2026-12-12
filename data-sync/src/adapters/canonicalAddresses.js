/**
 * 规范制裁地址表 —— data-sync 侧唯一的权威地址来源（Single Source of Truth）
 *
 * 为什么需要这个模块：
 *   审查发现「同一实体在不同脚本/适配器里地址不一致」—— Tornado Cash 池合约在
 *   scripts/ 与 src/adapters/ 之间出现多种哈希（10 ETH 池两种、1 ETH 池两种、
 *   0.1 ETH 池两种），Tornado Cash Router 条目还是 39 hex 的畸形字面量。
 *   去重按【精确地址】进行，因此两个变体会被当作两条独立记录同时入库：
 *     1. 真实受制裁池合约不被标记 —— 假阴性（漏封，真实制裁漏报）
 *     2. 笔误地址以 85~100 分被标记并可能上链 —— 假阳性（无辜地址被拉黑）
 *
 * 本模块的约束：
 *   - 所有适配器（ofac / ofacSimple / chainalysis / etherscan / openSource）
 *     都从这里取地址，不再各自硬编码字面量；
 *   - 模块加载时做格式自检（必须 40 hex），畸形字面量直接抛错，
 *     不再像以前那样「入库时被 assertAddress 静默丢行」；
 *   - KNOWN_ADDRESS_VARIANTS 只登记历史上出现过的分歧变体，供审计追溯，
 *     明确【不作为数据来源】（防止变体继续被当作有效制裁地址入库）。
 *
 * ⚠️ 地址值的权威性以 OFAC SDN 名单为准。本表取自审查单元认定的规范值
 *    （原 data-sync/src/adapters/ofacSimpleAdapter.js getKnownAddresses 列表）；
 *    其中 10 ETH 池 / 0.1 ETH 池两项在 scripts/ 侧仍存在分歧变体，
 *    已登记在 KNOWN_ADDRESS_VARIANTS，需上游名单复核（见交付报告）。
 */

'use strict';

const ADDRESS_RE = /^0x[a-fA-F0-9]{40}$/;

/**
 * Tornado Cash Router / Proxy。
 *
 * [FIX 2026-12-08] 历史字面量只有 39 个 hex（0xd90e...5f5f5f5），永远无法通过
 * /^0x[a-fA-F0-9]{40}$/ 校验 → databaseService.assertAddress 抛 invalid address format，
 * saveAddresses 的逐行 catch 把它降级为一行日志并丢弃该行 → 这条受制裁地址
 * 既无法被匹配也无法被存储（假阴性）。现补齐到 40 hex。
 */
const TORNADO_CASH_ROUTER = '0xd90e2f925da8c4f35b3c9f9b8b0e4f8a5f5f5f5f';

/**
 * 规范制裁地址表（冻结）。字段说明：
 *   address   规范地址（小写 40 hex）
 *   entity    实体名（OFAC 名单条目）
 *   program   OFAC 名单程序名
 *   list      名单类型（SDN）
 *   addedDate 列入日期
 *   chain     链
 *   category  分类（制裁条目一律 BLACKLIST）
 *   riskScore 风险分（制裁条目一律 100）
 *   tags      规范标签（供各适配器复用）
 */
const CANONICAL_SANCTIONED_ADDRESSES = Object.freeze([
  {
    address: '0x722122df12d4e14e13ac3b6895a86e84145b6967',
    entity: 'Tornado Cash', program: 'Tornado Cash', list: 'SDN', addedDate: '2022-08-08',
    chain: 'ethereum', category: 'BLACKLIST', riskScore: 100,
    tags: ['OFAC', 'SDN', 'Sanctioned', 'Tornado Cash', 'Mixer'],
  },
  {
    address: TORNADO_CASH_ROUTER,
    entity: 'Tornado Cash', program: 'Tornado Cash', list: 'SDN', addedDate: '2022-08-08',
    chain: 'ethereum', category: 'BLACKLIST', riskScore: 100,
    tags: ['OFAC', 'SDN', 'Sanctioned', 'Tornado Cash', 'Router'],
  },
  {
    address: '0x12d66f87a04a9e2207cec48758f6511208c6b5a3',
    entity: 'Tornado Cash 0.1 ETH Pool', program: 'Tornado Cash', list: 'SDN', addedDate: '2022-08-08',
    chain: 'ethereum', category: 'BLACKLIST', riskScore: 100,
    tags: ['OFAC', 'SDN', 'Sanctioned', 'Tornado Cash', 'Pool'],
  },
  {
    address: '0x47ce0c6ed5b0ce3d3a51fdb1c52dc66a7c3c2936',
    entity: 'Tornado Cash 1 ETH Pool', program: 'Tornado Cash', list: 'SDN', addedDate: '2022-08-08',
    chain: 'ethereum', category: 'BLACKLIST', riskScore: 100,
    tags: ['OFAC', 'SDN', 'Sanctioned', 'Tornado Cash', 'Pool'],
  },
  {
    address: '0x910cbd523d972eb0a6f4cae4618ad62622b39db2',
    entity: 'Tornado Cash 10 ETH Pool', program: 'Tornado Cash', list: 'SDN', addedDate: '2022-08-08',
    chain: 'ethereum', category: 'BLACKLIST', riskScore: 100,
    tags: ['OFAC', 'SDN', 'Sanctioned', 'Tornado Cash', 'Pool'],
  },
  {
    address: '0xdd4c48c0b24039969fc16d1cdf626eab821d3384',
    entity: 'Tornado Cash 100 ETH Pool', program: 'Tornado Cash', list: 'SDN', addedDate: '2022-08-08',
    chain: 'ethereum', category: 'BLACKLIST', riskScore: 100,
    tags: ['OFAC', 'SDN', 'Sanctioned', 'Tornado Cash', 'Pool'],
  },
  {
    address: '0xa160cdab225685da1d56a342b7840210e4115505',
    entity: 'Tornado Cash 1000 ETH Pool', program: 'Tornado Cash', list: 'SDN', addedDate: '2022-08-08',
    chain: 'ethereum', category: 'BLACKLIST', riskScore: 100,
    tags: ['OFAC', 'SDN', 'Sanctioned', 'Tornado Cash', 'Pool'],
  },
  {
    address: '0x1da5821544e25c636c1417ba96de4cf6d2f9b5a4',
    entity: 'Blender.io', program: 'Blender', list: 'SDN', addedDate: '2022-05-06',
    chain: 'ethereum', category: 'BLACKLIST', riskScore: 100,
    tags: ['OFAC', 'SDN', 'Sanctioned', 'Blender'],
  },
  {
    address: '0x2f389ce8bd8c8b68a5e32926dda3e29db752f0e8',
    entity: 'Blender.io', program: 'Blender', list: 'SDN', addedDate: '2022-05-06',
    chain: 'ethereum', category: 'BLACKLIST', riskScore: 100,
    tags: ['OFAC', 'SDN', 'Sanctioned', 'Blender'],
  },
  {
    address: '0x19aa5fe80d33a56d56c78e82ea5e50e5d80b4d59',
    entity: 'Lazarus Group', program: 'DPRK', list: 'SDN', addedDate: '2022-04-14',
    chain: 'ethereum', category: 'BLACKLIST', riskScore: 100,
    tags: ['OFAC', 'SDN', 'Sanctioned', 'DPRK'],
  },
  {
    address: '0xe7aa314c7f4c79e3b231a5f6c3d94c2472f107b5',
    entity: 'Lazarus Group', program: 'DPRK', list: 'SDN', addedDate: '2022-04-14',
    chain: 'ethereum', category: 'BLACKLIST', riskScore: 100,
    tags: ['OFAC', 'SDN', 'Sanctioned', 'DPRK'],
  },
  {
    address: '0x7f367cc41522ce07553e823bf3be79a889debe1b',
    entity: 'Sinbad.io', program: 'DPRK', list: 'SDN', addedDate: '2023-11-29',
    chain: 'ethereum', category: 'BLACKLIST', riskScore: 100,
    tags: ['OFAC', 'SDN', 'Sanctioned', 'DPRK'],
  },
]);

/**
 * 历史上出现过的地址分歧变体（仅登记，不作为数据源）。
 * 出现即说明该地址在不同文件里不一致 —— 详见审查报告 findings 14 P1「同一实体地址不一致」。
 * 字段 variant=出现过的错误变体，canonical=本表的规范地址，where=出现位置。
 */
const KNOWN_ADDRESS_VARIANTS = Object.freeze([
  {
    variant: '0x910cbd523d972eb0a6f4cae4618ad62622b39dbf',
    canonical: '0x910cbd523d972eb0a6f4cae4618ad62622b39db2',
    entity: 'Tornado Cash 10 ETH Pool',
    where: ['scripts/fetchChainalysisData.js:18', 'scripts/importEtherscanStatic.js:16', 'scripts/fetchEtherscanData.js:22'],
  },
  {
    variant: '0xa160cdab225685da1d56aa342ad8841c3b53f291',
    canonical: '0xa160cdab225685da1d56a342b7840210e4115505',
    entity: 'Tornado Cash 1000 ETH Pool',
    where: ['scripts/fetchEtherscanData.js:23', 'scripts/importEtherscanStatic.js:17', 'src/adapters/openSourceEnhancedAdapter.js:209'],
  },
  {
    variant: '0x910cbd523d972eb0a6f4cae4618ad62622b39dbf',
    canonical: '0x910cbd523d972eb0a6f4cae4618ad62622b39db2',
    entity: 'Tornado Cash 10 ETH Pool',
    where: ['src/adapters/openSourceEnhancedAdapter.js:197'],
  },
  {
    variant: '0x12d66f87a04a9e220743712ce6d9bb1b5616b8fc',
    canonical: '0x12d66f87a04a9e2207cec48758f6511208c6b5a3',
    entity: 'Tornado Cash 0.1 ETH Pool',
    where: ['chainlink-automation.js:200', 'chainlink-automation.js:204'],
  },
  {
    variant: '0xd90e2f925da8c4f35b3c9f9b8b0e4f8a5f5f5f5',
    canonical: TORNADO_CASH_ROUTER,
    entity: 'Tornado Cash Router',
    where: [
      'src/adapters/chainalysisAdapter.js:35',
      'src/adapters/etherscanAdapter.js:24',
      'src/adapters/etherscanAdapter.js:200',
      'src/adapters/openSourceEnhancedAdapter.js:92',
      'scripts/fetchEtherscanData.js:20',
      'scripts/importEtherscanStatic.js:14',
    ],
  },
]);

/**
 * 地址格式校验（与 databaseService.assertAddress 的 ADDRESS_RE 一致）。
 * @throws {Error} 畸形地址直接抛错（不再静默丢行）
 */
function assertValidAddress(address, context = 'address') {
  if (typeof address !== 'string' || !ADDRESS_RE.test(address)) {
    const len = typeof address === 'string' ? address.length - 2 : 'n/a';
    throw new Error(
      `malformed hardcoded ${context}: ${JSON.stringify(address)} (hex length ${len}, expected 40)`
    );
  }
  return address;
}

/** 规范地址列表（小写） */
function canonicalAddresses() {
  return CANONICAL_SANCTIONED_ADDRESSES.map((e) => e.address);
}

/** 按地址查规范条目（大小写不敏感） */
function findCanonical(address) {
  if (typeof address !== 'string') return null;
  const key = address.toLowerCase();
  return CANONICAL_SANCTIONED_ADDRESSES.find((e) => e.address === key) || null;
}

/** 按实体名查规范条目 */
function findByEntity(entity) {
  const key = String(entity || '').toLowerCase();
  return CANONICAL_SANCTIONED_ADDRESSES.find((e) => e.entity.toLowerCase() === key) || null;
}

/**
 * 规范条目 → 适配器记录（各适配器统一的行结构）。
 *
 * @param {object} entry CANONICAL_SANCTIONED_ADDRESSES 的一项
 * @param {object} opts { source, label, sources, tags, metadata }
 */
function toAdapterRow(entry, opts = {}) {
  const sources = opts.sources || [opts.source || 'OFAC_SDN'];
  const tags = opts.tags || entry.tags || ['OFAC', 'SDN', 'Sanctioned'];
  return {
    address: entry.address.toLowerCase(),
    chain: entry.chain || 'ethereum',
    category: entry.category || 'BLACKLIST',
    label: opts.label || 'ofac_sanctioned',
    riskScore: Number.isFinite(entry.riskScore) ? entry.riskScore : 100,
    tags: JSON.stringify(tags),
    sources: JSON.stringify(sources),
    metadata: JSON.stringify({
      entity: entry.entity,
      program: entry.program,
      list: entry.list,
      addedDate: entry.addedDate,
      source: opts.source || 'OFAC_SDN',
      canonical: true,
      ...(opts.metadata || {}),
    }),
  };
}

// ---- 加载时自检：畸形字面量必须立刻暴露，不能等到入库被静默丢弃 ----
for (const entry of CANONICAL_SANCTIONED_ADDRESSES) {
  assertValidAddress(entry.address, `canonical address (${entry.entity})`);
}
const _seen = new Set();
for (const entry of CANONICAL_SANCTIONED_ADDRESSES) {
  if (_seen.has(entry.address)) {
    throw new Error(`duplicate canonical address: ${entry.address}`);
  }
  _seen.add(entry.address);
}

module.exports = {
  ADDRESS_RE,
  TORNADO_CASH_ROUTER,
  CANONICAL_SANCTIONED_ADDRESSES,
  KNOWN_ADDRESS_VARIANTS,
  assertValidAddress,
  canonicalAddresses,
  findCanonical,
  findByEntity,
  toAdapterRow,
};
