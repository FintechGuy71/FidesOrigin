/**
 * OFAC SDN 简化适配器（自由文本正则抓取）
 *
 * ⚠️ 定位说明（[FIX 2026-12-08]）：
 *   本适配器只从 OFAC 自由文本里用正则抓取地址，可信度【低于】结构化 XML 解析器
 *   （src/adapters/ofacAdapter.js）。审查确认生产路径此前错误地使用了本适配器，
 *   导致 XML 加固（SAX 解析 / 链维度去重 / SSRF 防护 / 体积上限）全部落空。
 *   现生产路径（src/syncService.js）改用加固版 OFACAdapter；
 *   本适配器降级为【仅辅助】，其产出必须一律标注 low_confidence，
 *   供下游（provenance / riskGrading）识别与过滤。
 *
 * 本次修复的三项 P1：
 *   1. 抓取失败不再静默替换为 11 条硬编码地址并冒充实时 OFAC 数据 → 直接抛错；
 *      兜底名单只能通过显式接口获取，且带 OFAC_SDN_FALLBACK 来源与 degraded/stale 标记。
 *   2. [Audit-Fix #2] 的 low_confidence 标记曾是 no-op（地址在比对 checksum 前就被
 *      toLowerCase，混合大小写分支永不进入）→ 现在保留原始大小写做 EIP-55 校验，
 *      且所有正则抓取行一律标 low_confidence（未经结构化名单交叉验证）。
 *   3. BTC/TRON 正则未锚定且接受非 base58 字符 → 任意文本都会被当作受制裁地址入库。
 */

'use strict';

const axios = require('axios');
const crypto = require('crypto');
const { createLogger } = require('../utils/logger');
const logger = createLogger('ofacSimpleAdapter');

const { ethers } = require('ethers');

const {
  CANONICAL_SANCTIONED_ADDRESSES,
  findCanonical,
  toAdapterRow,
} = require('./canonicalAddresses');

/** 兜底名单的来源标识（与实时抓取严格区分） */
const FALLBACK_SOURCE = 'OFAC_SDN_FALLBACK';

/** Wrapper to get checksummed address (EIP-55) */
function ethersGetChecksumAddress(addr) {
  return ethers.getAddress(addr);
}

// ==================== base58 / base58check 校验 ====================

const BASE58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const BASE58_INDEX = new Map([...BASE58_ALPHABET].map((c, i) => [c, i]));

/** base58 解码（返回 Buffer，非法字符返回 null） */
function base58Decode(str) {
  if (typeof str !== 'string' || str.length === 0) return null;
  let num = 0n;
  for (const ch of str) {
    const idx = BASE58_INDEX.get(ch);
    if (idx === undefined) return null;
    num = num * 58n + BigInt(idx);
  }
  let hex = num.toString(16);
  if (hex.length % 2) hex = '0' + hex;
  let bytes = hex.length ? Buffer.from(hex, 'hex') : Buffer.alloc(0);
  let leading = 0;
  while (leading < str.length && str[leading] === '1') leading++;
  return Buffer.concat([Buffer.alloc(leading), bytes]);
}

/**
 * base58check 校验（BTC legacy/P2SH 与 TRON 共用同一套 4 字节双 SHA256 校验和）。
 * 校验失败说明该字符串只是普通文本/编号，不是链上地址 → 不得入库。
 */
function isBase58CheckValid(str) {
  const buf = base58Decode(str);
  if (!buf || buf.length < 5) return false;
  const payload = buf.subarray(0, buf.length - 4);
  const checksum = buf.subarray(buf.length - 4);
  const digest = crypto.createHash('sha256')
    .update(crypto.createHash('sha256').update(payload).digest())
    .digest();
  return digest.subarray(0, 4).equals(checksum);
}

/** TRON 地址：base58check 解码后首字节必须是 0x41 */
function isTronAddress(str) {
  const buf = base58Decode(str);
  if (!buf || buf.length !== 25) return false;
  return buf[0] === 0x41 && isBase58CheckValid(str);
}

/** BTC legacy/P2SH：base58check 合法且长度为 25 字节（P2PKH/P2SH） */
function isBitcoinAddress(str) {
  const buf = base58Decode(str);
  if (!buf || buf.length !== 25) return false;
  return isBase58CheckValid(str);
}

class OFACSimpleAdapter {
  constructor() {
    this.name = 'OFAC_SDN';
    // OFAC的CSV格式更轻量
    this.csvUrl = 'https://www.treasury.gov/ofac/downloads/sdn.csv';
    this.altUrl = 'https://www.treasury.gov/ofac/downloads/sdnlist.txt';
  }

  /**
   * 获取制裁名单。
   *
   * [FIX 2026-12-08 P1] 抓取失败不再返回兜底名单冒充实时数据。
   * 「没有制裁」与「抓不到」必须可区分：失败一律抛错，由调用方决定停摆还是降级。
   */
  async fetchSanctions() {
    console.log(`[${this.name}] 开始获取SDN名单...`);

    try {
      // 使用文本格式（更轻量）
      const data = await this.downloadText(this.altUrl);
      const addresses = this.extractCryptoAddresses(data);

      console.log(`[${this.name}] 获取完成: ${addresses.length} 个加密货币地址（均为正则抓取，low_confidence）`);
      return addresses;

    } catch (error) {
      console.error(`[${this.name}] 获取失败:`, error.message);
      logger.error(`[${this.name}] OFAC SDN 抓取失败，拒绝以兜底名单冒充实时数据: ${error.message}`);
      throw new Error(
        `OFAC SDN fetch failed (${error.message}); refusing to substitute a stale local list`
      );
    }
  }

  /**
   * 显式获取【兜底/降级】名单（人工维护，非实时 OFAC 抓取结果）。
   *
   * 只能由调用方显式调用；产出会带 OFAC_SDN_FALLBACK 来源与 degraded/stale 标记，
   * 下游可据此拒绝把它当作实时名单。
   */
  async fetchFallbackAddresses() {
    logger.warn(`[${this.name}] 使用降级兜底名单（非实时 OFAC 抓取结果）`);
    return this.getKnownAddresses();
  }

  /**
   * 下载文本文件
   */
  async downloadText(url) {
    console.log(`[${this.name}] 下载: ${url}`);
    const response = await axios.get(url, {
      timeout: 30000,
      responseType: 'text',
    });
    return response.data;
  }

  /**
   * 提取加密货币地址（自由文本正则抓取 —— 全部标注 low_confidence）
   */
  extractCryptoAddresses(text) {
    const addresses = [];
    if (typeof text !== 'string' || text.length === 0) return addresses;

    // 以太坊地址正则（锚定：前后不得再接十六进制字符，避免抓到长串的一部分）
    const ethRegex = /(?<![0-9a-fA-Fx])0x[0-9a-fA-F]{40}(?![0-9a-fA-F])/g;
    const ethMatches = text.match(ethRegex) || [];

    // 比特币地址正则（锚定 + base58 字符集）
    const btcRegex = /(?<![1-9A-HJ-NP-Za-km-z])[13][1-9A-HJ-NP-Za-km-z]{25,34}(?![1-9A-HJ-NP-Za-km-z])/g;
    const btcMatches = text.match(btcRegex) || [];

    // TRON地址正则（锚定 + base58 字符集）
    const tronRegex = /(?<![1-9A-HJ-NP-Za-km-z])T[1-9A-HJ-NP-Za-km-z]{33}(?![1-9A-HJ-NP-Za-km-z])/g;
    const tronMatches = text.match(tronRegex) || [];

    // 处理以太坊地址
    const uniqueEth = [...new Set(ethMatches)];
    for (const raw of uniqueEth) {
      const addr = raw.toLowerCase();

      // [FIX 2026-12-08] 保留原始大小写做 EIP-55 校验：
      // 原实现先 toLowerCase 再判断混合大小写 → 分支永不进入 → low_confidence 恒为 false。
      let checksumVerified = false;
      if (raw !== raw.toLowerCase() && raw !== raw.toUpperCase()) {
        try {
          checksumVerified = ethersGetChecksumAddress(raw) === raw;
        } catch {
          checksumVerified = false;
        }
      }

      // 正则抓取 ≠ 结构化名单交叉验证：除非命中规范地址表，否则一律低置信。
      const canonical = findCanonical(addr);
      const lowConfidence = !canonical;

      addresses.push({
        address: addr,
        chain: 'ethereum',
        category: 'BLACKLIST',
        label: 'ofac_sanctioned',
        riskScore: 100,
        tags: JSON.stringify(['OFAC', 'SDN', 'Sanctioned']),
        sources: JSON.stringify([this.name]),
        low_confidence: lowConfidence,
        metadata: JSON.stringify({
          source: 'OFAC_SDN',
          listType: 'SDN',
          addedAt: new Date().toISOString(),
          // [Audit-Fix #2] 正则抓取地址一律标注低置信（未经 idType="Digital Currency Address" 交叉验证）
          low_confidence: lowConfidence,
          checksum_verified: checksumVerified,
          canonical_entry: Boolean(canonical),
          extraction_method: 'regex_text_scan',
        }),
      });
    }

    // 处理比特币地址
    const uniqueBtc = [...new Set(btcMatches)];
    for (const raw of uniqueBtc.slice(0, 50)) { // 限制数量
      if (!isBitcoinAddress(raw)) continue; // 非 base58check 合法 → 普通文本，不入库
      addresses.push({
        address: raw,
        chain: 'bitcoin',
        category: 'BLACKLIST',
        label: 'ofac_sanctioned',
        riskScore: 100,
        tags: JSON.stringify(['OFAC', 'SDN', 'Sanctioned', 'Bitcoin']),
        sources: JSON.stringify([this.name]),
        low_confidence: true,
        metadata: JSON.stringify({
          source: 'OFAC_SDN',
          listType: 'SDN',
          low_confidence: true,
          checksum_verified: true,
          extraction_method: 'regex_text_scan',
        }),
      });
    }

    // 处理TRON地址
    const uniqueTron = [...new Set(tronMatches)];
    for (const raw of uniqueTron.slice(0, 50)) { // 限制数量
      if (!isTronAddress(raw)) continue; // base58check / 0x41 前缀校验失败 → 不入库
      addresses.push({
        address: raw,
        chain: 'tron',
        category: 'BLACKLIST',
        label: 'ofac_sanctioned',
        riskScore: 100,
        tags: JSON.stringify(['OFAC', 'SDN', 'Sanctioned', 'TRON']),
        sources: JSON.stringify([this.name]),
        low_confidence: true,
        metadata: JSON.stringify({
          source: 'OFAC_SDN',
          listType: 'SDN',
          low_confidence: true,
          checksum_verified: true,
          extraction_method: 'regex_text_scan',
        }),
      });
    }

    return addresses;
  }

  /**
   * 已知的OFAC制裁地址（兜底 - 手动维护，【非实时】抓取结果）
   *
   * [FIX 2026-12-08] 统一取自规范地址表（单一权威来源），并显式标注
   * OFAC_SDN_FALLBACK 来源 + degraded/stale 标记 —— 不再与实时抓取数据无法区分。
   */
  getKnownAddresses() {
    return CANONICAL_SANCTIONED_ADDRESSES.map((entry) => ({
      ...toAdapterRow(entry, {
        source: FALLBACK_SOURCE,
        label: 'ofac_sanctioned',
        sources: [FALLBACK_SOURCE],
      }),
      // 显式降级标记：上游必须能识别「这不是实时 OFAC 数据」
      degraded: true,
      stale: true,
      fallback: true,
      metadata: JSON.stringify({
        source: FALLBACK_SOURCE,
        listType: 'SDN',
        entity: entry.entity,
        program: entry.program,
        addedDate: entry.addedDate,
        canonical: true,
        degraded: true,
        stale: true,
        fallback: true,
        note: 'Static fallback list — NOT a live OFAC fetch; coverage is incomplete',
        extraction_method: 'embedded_static_list',
      }),
    }));
  }
}

module.exports = { OFACSimpleAdapter, FALLBACK_SOURCE, isBase58CheckValid, isTronAddress, isBitcoinAddress };
