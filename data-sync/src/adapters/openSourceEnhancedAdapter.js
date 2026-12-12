/**
 * 开源社区数据源适配器（增强版）
 *
 * ⚠️ 本适配器【不执行任何网络 I/O】—— this.sources 声明了三个上游但从未被读取，
 *    产出全部来自内嵌静态列表。审查确认它此前：
 *      1. 把三条与规范表不一致的地址（Tornado 10 ETH / 1 ETH / 0.1 ETH 池的笔误变体）
 *         以 GRAYLIST/85 或 BLACKLIST/100 混入风险数据 —— 真实池合约漏封 + 笔误地址被拉黑；
 *      2. 混入一条明显伪造的地址 0xdf231d99ff8b6c6cbf4e9b9e9c4b5b9c9b9b9b9b；
 *      3. 把 WHITELIST 条目（交易所/稳定币地址）混进风险数据集合一起入库。
 *    现改为：地址统一取自规范地址表、移除伪造条目、白名单条目移出风险集合。
 */

'use strict';

const {
  CANONICAL_SANCTIONED_ADDRESSES,
  findCanonical,
} = require('./canonicalAddresses');

class OpenSourceEnhancedAdapter {
  constructor() {
    this.name = 'OpenSource';

    // 整合多个数据源（声明保留 —— 但当前实现不做 I/O，产出为内嵌静态列表）
    this.sources = {
      ethereumLists: 'https://raw.githubusercontent.com/ethereum-lists/addresses/main/',
      klerosCurate: 'https://curate.kleros.io/',
      samczsun: 'https://raw.githubusercontent.com/samczsun/ethereum-security-database/main/',
    };

    // 显式声明本适配器的产出性质：静态内嵌列表，非实时抓取
    this.extractionMethod = 'embedded_static_list';
  }

  /**
   * 获取完整的开源风险地址库（不含白名单）
   */
  async fetchAllRiskAddresses() {
    console.log(`\n[${this.name}] 整合开源风险地址库...\n`);

    const allAddresses = [];

    // 1. OFAC制裁地址（规范的单一地址来源）
    const ofacAddresses = this.getOFACAddresses();
    console.log(`  📌 OFAC制裁地址: ${ofacAddresses.length} 个`);
    allAddresses.push(...ofacAddresses);

    // 2. 已知黑客/钓鱼地址
    const hackAddresses = this.getKnownHackAddresses();
    console.log(`  🚨 黑客/钓鱼地址: ${hackAddresses.length} 个`);
    allAddresses.push(...hackAddresses);

    // 3. 智能合约风险地址
    const contractRiskAddresses = this.getContractRiskAddresses();
    console.log(`  📜 合约风险地址: ${contractRiskAddresses.length} 个`);
    allAddresses.push(...contractRiskAddresses);

    // 4. 白名单条目【不再混入风险集合】
    //    [FIX 2026-12-08] 原实现把 WHITELIST 行与风险行一起返回并入库，
    //    污染 syncService 的 blacklist/graylist/whitelist 统计，也让人误以为白名单生效。
    const whitelist = this.getExchangeAddresses();
    console.log(`  ⛔ 白名单条目: ${whitelist.length} 个（不进入风险数据集，当前无白名单存储模型）`);

    const unique = this.deduplicate(allAddresses);
    console.log(`\n  ✅ 总计: ${unique.length} 个地址`);
    return unique;
  }

  /**
   * OFAC制裁地址 —— 统一取自规范地址表（单一权威来源）
   */
  getOFACAddresses() {
    return CANONICAL_SANCTIONED_ADDRESSES.map((entry) => ({
      address: entry.address.toLowerCase(),
      chain: entry.chain || 'ethereum',
      category: entry.category || 'BLACKLIST',
      label: 'OFAC_Sanctioned',
      riskScore: Number.isFinite(entry.riskScore) ? entry.riskScore : 100,
      tags: JSON.stringify(entry.tags || ['OFAC', 'Sanctioned']),
      sources: JSON.stringify(['OFAC_SDN']),
      metadata: JSON.stringify({
        entity: entry.entity,
        program: entry.program,
        list: entry.list,
        addedDate: entry.addedDate,
        canonical: true,
        degraded: false,
        low_confidence: false,
        extraction_method: this.extractionMethod,
      }),
    }));
  }

  /**
   * Tornado Cash相关地址 —— 与 OFAC 规范表同源（子集）
   *
   * [FIX 2026-12-08] 原实现返回了 4 条与规范表不一致的地址
   * （…b39dbf / …c3b53f291 / 伪造的 …b9b9b9b9b / GRAYLIST-85 分级），
   * 现统一为规范地址，分类与分值随规范表（BLACKLIST / 100）。
   */
  getTornadoCashAddresses() {
    return this.getOFACAddresses().filter(
      (row) => findCanonical(row.address) && findCanonical(row.address).entity.startsWith('Tornado Cash')
    );
  }

  /**
   * 已知黑客/钓鱼地址
   */
  getKnownHackAddresses() {
    return [
      {
        address: '0x098b716b8aaf21512996dc57eb0615e2383e2f96',
        chain: 'ethereum',
        category: 'BLACKLIST',
        label: 'Phishing',
        riskScore: 100,
        tags: JSON.stringify(['Phishing', 'Scam']),
        sources: JSON.stringify(['Community']),
        metadata: JSON.stringify({
          entity: 'Known Phishing Address',
          type: 'Phishing',
          degraded: false,
          low_confidence: false,
          extraction_method: this.extractionMethod,
        }),
      },
      // [FIX 2026-12-08] 移除伪造字面量 0x39d0931715d1b4e8a6f2a8c8a5d8e7c6b5a4d3e2
      // （连续递增/递减模式，无对应实体，不得以 70 分风险地址入库）。
    ];
  }

  /**
   * 交易所地址（白名单）—— 【不进入风险数据集】
   *
   * [FIX 2026-12-08] 原实现把这些 WHITELIST 行与风险行一起返回，
   * 由 syncService.runHistoricalImport 当作「OpenSource」风险数据入库。
   */
  getExchangeAddresses() {
    return [
      {
        address: '0x3f5ce5fbfe3e9af3971dd833d26ba9b5c936f0be',
        chain: 'ethereum',
        category: 'WHITELIST',
        label: 'Binance',
        riskScore: 0,
        tags: JSON.stringify(['Exchange', 'CEX', 'Binance']),
        sources: JSON.stringify(['OpenSource']),
        metadata: JSON.stringify({
          entity: 'Binance Hot Wallet',
          type: 'Exchange',
          degraded: false,
          low_confidence: false,
          extraction_method: this.extractionMethod,
        }),
      },
      {
        address: '0xdac17f958d2ee523a2206206994597c13d831ec7',
        chain: 'ethereum',
        category: 'WHITELIST',
        label: 'Tether Treasury',
        riskScore: 0,
        tags: JSON.stringify(['Stablecoin', 'USDT', 'Tether']),
        sources: JSON.stringify(['OpenSource']),
        metadata: JSON.stringify({
          entity: 'Tether Treasury',
          type: 'Stablecoin Issuer',
          degraded: false,
          low_confidence: false,
          extraction_method: this.extractionMethod,
        }),
      },
    ];
  }

  /**
   * 智能合约风险地址
   */
  getContractRiskAddresses() {
    return [
      {
        address: '0x95ad61b0a150d79219dcf64e1e6cc01f0b64c4ce',
        chain: 'ethereum',
        category: 'GRAYLIST',
        label: 'Token Contract',
        riskScore: 50,
        tags: JSON.stringify(['Token', 'SHIB']),
        sources: JSON.stringify(['OpenSource']),
        metadata: JSON.stringify({
          entity: 'Shiba Inu Token',
          type: 'ERC20 Token',
          note: 'High volatility token',
          degraded: false,
          low_confidence: false,
          extraction_method: this.extractionMethod,
        }),
      },
    ];
  }

  /**
   * 去重（按地址）
   */
  deduplicate(addresses) {
    const seen = new Set();
    return addresses.filter((addr) => {
      const key = String(addr.address).toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }
}

module.exports = { OpenSourceEnhancedAdapter };
