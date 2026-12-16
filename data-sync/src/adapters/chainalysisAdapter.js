/**
 * Chainalysis Sanctions 数据源适配器
 * 获取Chainalysis制裁筛查API数据
 *
 * [FIX 2026-12-08 P1] 此前 401/403/429/5xx 与网络错误被逐条 catch 后丢弃，
 *   循环结束时 fetchSanctions() 返回 [] —— 上游无法区分
 *   「Chainalysis 判定这些地址是干净的」与「Chainalysis API 挂了 / key 错了 / 端点变了」，
 *   并且空数组会被 provenance 记成 accepted:0（污染跨轮次基线）。
 *   现改为：全部查询失败 → 抛错（拒绝给出空名单）；部分失败 → 标记 degraded 并告警。
 */

'use strict';

const axios = require('axios');
const { screeningMatches } = require('./chainalysisScreening');
const { createLogger } = require('../utils/logger');
const logger = createLogger('chainalysisAdapter');

const {
  CANONICAL_SANCTIONED_ADDRESSES,
  assertValidAddress,
} = require('./canonicalAddresses');

class ChainalysisAdapter {
  constructor(apiKey) {
    this.name = 'Chainalysis';
    this.apiKey = typeof apiKey === 'string' ? apiKey.trim() : '';
    this.baseURL = 'https://reactor.chainalysis.com/v1';

    // 如果提供了API Key，创建axios实例
    if (this.apiKey) {
      this.client = axios.create({
        baseURL: this.baseURL,
        headers: {
          'Authorization': `Token ${this.apiKey}`,
          'Content-Type': 'application/json',
        },
        timeout: 30000,
        maxRedirects: 0,
      });
    }

    // 已知的制裁地址列表 —— 统一取自规范地址表（单一权威来源）。
    // [Audit-Fix #18] These addresses are from public sanctions sources.
    // last_verified: 2024-08-08 — Re-verify against official OFAC/Chainalysis sources periodically.
    // [FIX 2026-12-08] 原列表里的 Tornado Cash router 字面量只有 39 hex → 永远无法匹配/入库；
    // 现统一到 canonicalAddresses.js（Tornado Cash Router = 40 hex）。
    this.knownSanctionedAddresses = CANONICAL_SANCTIONED_ADDRESSES.map((e) => e.address);

    // 启动即校验：畸形字面量必须立刻暴露，不能等到入库时被静默丢行
    for (const addr of this.knownSanctionedAddresses) {
      assertValidAddress(addr, 'Chainalysis knownSanctionedAddresses');
    }

    // 上一轮筛查统计（供调用方判断本轮是否可信）
    this.lastRun = null;
  }

  isAvailable() {
    return Boolean(this.client);
  }

  /**
   * 获取制裁名单
   * 逐个筛查本地候选地址，结果只覆盖这批查询。
   *
   * @throws {Error} 全部地址查询失败时抛出（拒绝返回「成功的空名单」）
   */
  async fetchSanctions({ requireComplete = false } = {}) {
    console.log(`[${this.name}] 开始获取制裁名单...`);

    const addresses = [];
    let failures = 0;
    const failureDetails = [];

    // 本地地址仅用于指定筛查范围，不能证明供应商本轮命中。
    this.lastRun = null;
    if (!this.client) throw new Error('Chainalysis API key not configured');
    for (const addr of this.knownSanctionedAddresses) {
      try {
        const result = await this.checkAddress(addr);
        if (result && result.isSanctioned) {
          addresses.push(result);
        }
      } catch (err) {
        // [FIX 2026-12-08] 失败必须被计数并上报，而不是静默丢弃
        failures++;
        failureDetails.push({ address: addr, error: err.message });
        logger.warn(`[${this.name}] check failed ${addr}: ${err.message}`);
      }
    }

    // 全部失败 → API 不可用，绝不能返回空名单冒充「查过了，都不制裁」
    if (failures === this.knownSanctionedAddresses.length) {
      const detail = failureDetails[0] ? ` (${failureDetails[0].error})` : '';
      throw new Error(
        `Chainalysis: all ${failures} address lookups failed${detail} — refusing to report an empty sanctions list`
      );
    }

    this.lastRun = {
      requested: this.knownSanctionedAddresses.length,
      sanctioned: addresses.length,
      failures,
      failureDetails,
      degraded: failures > 0,
    };

    // 部分失败时给每行打上 degraded 标记（下游可据此拒绝信任本轮结果）
    if (failures > 0) {
      const message = `Chainalysis screening incomplete: ${failures}/${this.lastRun.requested} lookups failed`;
      if (requireComplete || !addresses.length) throw new Error(message);
      logger.error(message);
      for (const row of addresses) {
        const meta = JSON.parse(row.metadata);
        meta.degraded = true;
        meta.failed_lookups = failures;
        row.metadata = JSON.stringify(meta);
        row.degraded = true;
      }
    }

    console.log(`[${this.name}] 获取完成: ${addresses.length} 个制裁地址${failures ? ` (${failures} 次查询失败)` : ''}`);
    return addresses;
  }

  /**
   * 检查单个地址
   */
  async checkAddress(address) {
    if (!this.client) {
      throw new Error('API Key not configured');
    }

    const response = await this.client.post('/screening/addresses', { address, network: 'Ethereum' });
    const sanctions = screeningMatches(response, address, 'sanctions');
    if (!sanctions.length) return null;

    return {
      address: address.toLowerCase(),
      chain: 'ethereum',
      category: 'BLACKLIST',
      label: 'sanctioned',
      riskScore: 100,
      isSanctioned: true,
      tags: JSON.stringify(sanctions.map(s => s.list)),
      sources: JSON.stringify([this.name]),
      metadata: JSON.stringify({
        sanctions,
        entity: sanctions[0].entity,
        addedDate: sanctions[0].added_date,
        degraded: false,
        low_confidence: false,
      }),
    };
  }

  /**
   * 批量检查地址（Chainalysis API限制）
   */
  async batchCheck(addresses) {
    const results = [];

    for (const addr of addresses) {
      const result = await this.checkAddress(addr);
      if (result) results.push(result);

      // 限流：每秒最多1个请求
      await this.sleep(1000);
    }

    return results;
  }

  sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }
}

module.exports = { ChainalysisAdapter };
