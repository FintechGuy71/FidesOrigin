/**
 * Etherscan API 适配器
 * 获取已标记合约和账户信息
 *
 * [FIX 2026-12-08]
 *   1. 硬编码的 Known Exploit Contracts 地址 0x8d3e657e5e5e... 是伪造字面量，
 *      以 100 分 BLACKLIST 入库 → 假阳性（拉黑无辜地址）。已移除。
 *   2. 地址统一取自规范地址表（单一权威来源），Tornado Cash Router 补齐到 40 hex。
 *   3. API 错误不再等价于「地址是干净的」：合约信息查询失败返回 isContract: null
 *      （未知），筛查单地址时抛出，批量筛查统计失败数 —— 调用方不得把失败当干净。
 */

'use strict';

const axios = require('axios');
const { createLogger } = require('../utils/logger');
const logger = createLogger('etherscanAdapter');

const {
  CANONICAL_SANCTIONED_ADDRESSES,
  assertValidAddress,
} = require('./canonicalAddresses');

class EtherscanAdapter {
  constructor() {
    this.name = 'Etherscan';
    this.apiKey = process.env.ETHERSCAN_API_KEY;
    this.baseURL = 'https://api.etherscan.io/api';

    this.client = axios.create({
      baseURL: this.baseURL,
      timeout: 30000,
    });

    // 已知的恶意/风险合约和地址 —— 统一取自规范地址表（单一权威来源）。
    // [FIX 2026-12-08] 移除伪造的 0x8d3e657e5e5e... 字面量。
    this.knownRiskAddresses = CANONICAL_SANCTIONED_ADDRESSES.map((e) => e.address);
    for (const addr of this.knownRiskAddresses) {
      assertValidAddress(addr, 'Etherscan knownRiskAddresses');
    }

    // 频率限制：5 calls/second
    this.rateLimitDelay = 250; // 250ms间隔

    // 上一轮批量筛查统计
    this.lastScreen = null;
  }

  /**
   * 检查API Key是否可用
   */
  isAvailable() {
    return !!this.apiKey && this.apiKey.length > 10;
  }

  /**
   * 获取合约ABI信息（间接判断是否是合约）
   *
   * @returns {{isContract: boolean|null, abi?: string, error?: string}}
   *          isContract === null 表示【查询失败/未知】，不得当作「不是合约」
   */
  async getContractInfo(address) {
    if (!this.isAvailable()) {
      console.log(`[${this.name}] API Key未配置`);
      return { isContract: null, error: 'API key not configured' };
    }

    try {
      // 获取合约ABI
      const response = await this.client.get('', {
        params: {
          module: 'contract',
          action: 'getabi',
          address: address,
          apikey: this.apiKey,
        },
      });

      if (response.data.status === '1') {
        return {
          isContract: true,
          abi: response.data.result,
        };
      }

      return { isContract: false };
    } catch (error) {
      console.error(`[${this.name}] 获取合约信息失败:`, error.message);
      logger.error(`[${this.name}] 获取合约信息失败 ${address}: ${error.message}`);
      // 未知 ≠ 干净：交由调用方按「未知」处理（fail closed）
      return { isContract: null, error: error.message };
    }
  }

  /**
   * 获取账户交易历史（检测异常活动）
   */
  async getTransactionHistory(address) {
    if (!this.isAvailable()) {
      return null;
    }

    try {
      const response = await this.client.get('', {
        params: {
          module: 'account',
          action: 'txlist',
          address: address,
          startblock: 0,
          endblock: 99999999,
          sort: 'desc',
          apikey: this.apiKey,
        },
      });

      if (response.data.status === '1' && response.data.result) {
        const txs = response.data.result;
        return {
          totalTxs: txs.length,
          firstTx: txs[txs.length - 1]?.timeStamp,
          lastTx: txs[0]?.timeStamp,
          hasFailedTxs: txs.some(tx => tx.isError === '1'),
        };
      }

      return null;
    } catch (error) {
      console.error(`[${this.name}] 获取交易历史失败:`, error.message);
      logger.error(`[${this.name}] 获取交易历史失败 ${address}: ${error.message}`);
      return null;
    }
  }

  /**
   * 批量检查地址列表
   *
   * [FIX 2026-12-08] 失败地址不再被静默吞掉：统计失败数并暴露在 lastScreen；
   * 全部失败时抛错（拒绝把「API 挂了」当作「0 个风险地址」）。
   */
  async screenAddresses(addresses) {
    if (!this.isAvailable()) {
      console.log(`[${this.name}] API Key未配置，跳过`);
      this.lastScreen = { total: 0, failed: 0, skipped: true, failedAddresses: [] };
      return [];
    }

    console.log(`\n[${this.name}] 开始筛查 ${addresses.length} 个地址...`);
    console.log(`⏱️  预计耗时: ${Math.ceil(addresses.length * 0.25)} 秒\n`);

    const riskAddresses = [];
    const failedAddresses = [];

    for (let i = 0; i < addresses.length; i++) {
      const address = addresses[i];

      try {
        const result = await this.screenAddress(address);

        if (result) {
          riskAddresses.push(result);
          console.log(`⚠️  [${i + 1}/${addresses.length}] ${address.slice(0, 20)}... - 风险地址！`);
        } else {
          console.log(`✓  [${i + 1}/${addresses.length}] ${address.slice(0, 20)}... - 正常`);
        }

      } catch (error) {
        failedAddresses.push({ address, error: error.message });
        console.log(`✗  [${i + 1}/${addresses.length}] ${address.slice(0, 20)}... - 检查失败: ${error.message}`);
      }

      // 频率限制
      if (i < addresses.length - 1) {
        await this.sleep(this.rateLimitDelay);
      }
    }

    this.lastScreen = {
      total: addresses.length,
      failed: failedAddresses.length,
      risk: riskAddresses.length,
      failedAddresses,
    };

    if (addresses.length > 0 && failedAddresses.length === addresses.length) {
      throw new Error(
        `Etherscan: all ${failedAddresses.length} address checks failed — refusing to report a clean screen`
      );
    }
    if (failedAddresses.length > 0) {
      logger.error(
        `[${this.name}] ${failedAddresses.length}/${addresses.length} 地址筛查失败 — 本轮结果不完整`
      );
    }

    return riskAddresses;
  }

  /**
   * 筛查单个地址
   *
   * @throws {Error} 合约信息查询失败时抛出（不得把失败当成「正常」）
   */
  async screenAddress(address) {
    // 先检查已知风险列表
    if (this.knownRiskAddresses.includes(address.toLowerCase())) {
      return {
        address: address.toLowerCase(),
        chain: 'ethereum',
        category: 'BLACKLIST',
        label: 'sanctioned',
        riskScore: 100,
        tags: JSON.stringify(['OFAC', 'SDN', 'Sanctioned', 'Tornado Cash']),
        sources: JSON.stringify(['Etherscan', 'OFAC_SDN']),
        metadata: JSON.stringify({
          source: 'KnownRiskList',
          addedAt: new Date().toISOString(),
          canonical: true,
          degraded: false,
          low_confidence: false,
        }),
      };
    }

    // 获取合约信息
    const contractInfo = await this.getContractInfo(address);

    if (contractInfo && contractInfo.isContract === null) {
      throw new Error(`etherscan contract check failed: ${contractInfo.error || 'unknown error'}`);
    }

    if (contractInfo && contractInfo.isContract) {
      // 是合约，需要进一步分析
      // 这里可以添加更多合约风险分析逻辑
      return null;
    }

    return null;
  }

  /**
   * 获取热门风险合约列表（基于Etherscan公开数据）
   *
   * [FIX 2026-12-08] 统一取自规范地址表，并如实标注真实来源（OFAC SDN），
   * 不再把 OFAC 名单地址谎称为 Etherscan 社区数据。
   */
  async fetchKnownRiskAddresses() {
    console.log(`[${this.name}] 获取已知风险地址列表...`);

    // Etherscan没有直接的"风险地址列表"API
    // 我们使用社区维护的列表和已知的OFAC地址
    return CANONICAL_SANCTIONED_ADDRESSES.map((entry) => ({
      address: entry.address.toLowerCase(),
      chain: entry.chain || 'ethereum',
      category: entry.category || 'BLACKLIST',
      label: entry.entity,
      riskScore: Number.isFinite(entry.riskScore) ? entry.riskScore : 100,
      tags: JSON.stringify(entry.tags || ['OFAC', 'SDN', 'Sanctioned']),
      sources: JSON.stringify(['Etherscan', 'OFAC_SDN']),
      metadata: JSON.stringify({
        source: 'KnownRiskList',
        entity: entry.entity,
        program: entry.program,
        list: entry.list,
        addedDate: entry.addedDate,
        canonical: true,
        degraded: false,
        low_confidence: false,
        addedAt: new Date().toISOString(),
      }),
    }));
  }

  sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }
}

module.exports = { EtherscanAdapter };
