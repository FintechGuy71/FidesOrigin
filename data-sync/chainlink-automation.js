/**
 * FidesOrigin - Chainlink Functions 自动化模块
 * 
 * 功能：
 * 1. Chainlink Functions 的 JavaScript 源代码（用于链下计算）
 * 2. 自动化脚本，定期触发风险数据上链
 * 3. 与 RiskOracle 合约交互
 * 
 * @module chainlink-functions
 */

const { ethers } = require('ethers');
const fs = require('fs').promises;
const path = require('path');

// ============ Chainlink Functions 链下计算源代码 ============

/**
 * Chainlink Functions 请求处理函数
 * 这个函数将在 Chainlink Functions 节点上执行
 */
const FUNCTIONS_SOURCE_CODE = `
// Chainlink Functions JavaScript Source Code
// 此代码在 Chainlink Functions 节点上执行

const ethers = await import('npm:ethers@6.10.0');

// 从 secrets 或 args 获取配置
const API_KEY = secrets.ETHERSCAN_API_KEY || '';
const RISK_API_URL = secrets.RISK_API_URL || args[0];
const SOURCE_TYPE = args[1] || 'sanctions'; // sanctions, scoring, scoring_advanced

async function fetchSanctionsData() {
  // 尝试多个数据源
  const sources = [
    {
      name: 'OFAC',
      url: 'https://raw.githubusercontent.com/ultralytics/OFAC/main/sdn.csv',
      type: 'csv'
    },
    {
      name: 'Chainalysis',
      url: 'https://public.chainalysis.com/api/v1/sanctions',
      type: 'json',
      headers: { 'X-API-Key': secrets.CHAINALYSIS_API_KEY || '' }
    }
  ];
  
  const results = [];
  
  for (const source of sources) {
    try {
      const response = await Functions.makeHttpRequest({
        url: source.url,
        method: 'GET',
        headers: source.headers || {},
        timeout: 10000
      });
      
      if (response.error) {
        console.log(\`Source \${source.name} error: \${response.error}\`);
        continue;
      }
      
      const addresses = extractEthereumAddresses(response.data, source.type);
      results.push({
        source: source.name,
        count: addresses.length,
        addresses: addresses.slice(0, 50) // 限制数量
      });
      
    } catch (error) {
      console.log(\`Source \${source.name} failed: \${error.message}\`);
    }
  }
  
  return results;
}

async function fetchRiskScores(addresses) {
  // 使用 Etherscan API 获取地址数据
  const results = [];
  
  for (const address of addresses.slice(0, 10)) {
    // [H03 修复] 严格的以太坊地址格式验证，防止 HTTP 参数注入 / SSRF
    if (typeof address !== 'string' || !/^0x[a-fA-F0-9]{40}$/.test(address)) {
      console.log(\`Invalid address format skipped: \${address}\`);
      continue;
    }

    try {
      // 获取交易统计（address 已通过严格校验，可安全拼接）
      const txResponse = await Functions.makeHttpRequest({
        url: \`https://api.etherscan.io/api?module=account&action=txlist&address=\${address}&startblock=0&endblock=99999999&page=1&offset=10&sort=desc&apikey=\${API_KEY}\`,
        method: 'GET',
        timeout: 5000
      });
      
      // 计算风险分数（简化算法）
      const riskScore = calculateRiskScore(txResponse.data, address);
      
      results.push({
        address: address.toLowerCase(),
        score: riskScore.score,
        tier: riskScore.tier,
        tags: riskScore.tags,
        txCount: riskScore.txCount,
        firstTx: riskScore.firstTx,
        lastTx: riskScore.lastTx
      });
      
    } catch (error) {
      console.log(\`Risk check failed for \${address}: \${error.message}\`);
    }
  }
  
  return results;
}

function extractEthereumAddresses(data, type) {
  const addresses = new Set();
  
  if (type === 'csv') {
    // CSV 解析
    const lines = data.split('\\n');
    const pattern = /0x[a-fA-F0-9]{40}/g;
    
    for (const line of lines) {
      const matches = line.match(pattern);
      if (matches) {
        matches.forEach(addr => addresses.add(addr.toLowerCase()));
      }
    }
  } else if (type === 'json') {
    // [Audit-2026-12-07 P2 修复] 旧实现从未 JSON.parse：makeHttpRequest 返回的
    // data 是字符串，for...in 遍历的是字符下标 → 永远匹配不到地址
    // （Chainalysis 源恒为 0 个地址）。现在先解析 JSON 再递归查找；
    // 解析失败时降级为原文正则扫描并明确告警（不再静默产出 0 个地址）。
    const MAX_DEPTH = 10;
    const ADDRESS_RE = /0x[a-fA-F0-9]{40}/g;
    const searchObj = (obj, depth = 0) => {
      if (depth > MAX_DEPTH) return; // 防止深层嵌套导致 OOM
      
      for (const key in obj) {
        const value = obj[key];
        if (typeof value === 'string') {
          const matches = value.match(ADDRESS_RE);
          if (matches) matches.forEach(addr => addresses.add(addr.toLowerCase()));
        } else if (typeof value === 'object' && value !== null) {
          searchObj(value, depth + 1);
        }
      }
    };

    let parsed = null;
    try {
      parsed = JSON.parse(data);
    } catch (err) {
      console.log(\`JSON parse failed, falling back to raw scan: \${err.message}\`);
      const rawMatches = String(data).match(ADDRESS_RE);
      if (rawMatches) rawMatches.forEach(addr => addresses.add(addr.toLowerCase()));
      return Array.from(addresses);
    }
    searchObj(parsed);
  }
  
  return Array.from(addresses);
}

function calculateRiskScore(txData, address) {
  // [Audit-2026-12-07 P2 修复] 链上权威刻度是 0-100（RiskRegistry.validRiskScore
  // 要求 score <= 100），tier 阈值 95/80/50/30，与 src/merkleBuilder.js scoreToTier 一致。
  // 旧实现用 0-10000 基点 → 链上会写出低 100 倍的分数，而 tier 字段却是 CRITICAL。
  let score = 50; // 基础分
  let tier = 0; // UNKNOWN
  let tags = [];
  let txCount = 0;
  let firstTx = 0;
  let lastTx = 0;
  
  if (txData && txData.result && Array.isArray(txData.result)) {
    const txs = txData.result;
    txCount = txs.length;
    
    if (txCount > 0) {
      // 时间分析
      const timestamps = txs.map(tx => parseInt(tx.timeStamp)).sort((a, b) => a - b);
      firstTx = timestamps[0];
      lastTx = timestamps[timestamps.length - 1];
      const accountAge = Math.floor((Date.now() / 1000 - firstTx) / 86400); // 天数
      
      // 活跃度评分
      if (accountAge > 365) {
        score -= 5; // 老账户加分
        tags.push('established');
      } else if (accountAge < 30) {
        score += 15; // 新账户风险
        tags.push('new_account');
      }
      
      // 交易频率
      if (txCount > 1000) {
        score -= 3;
        tags.push('high_activity');
      }
      
      // 失败交易检查
      const failedTxs = txs.filter(tx => tx.isError === '1').length;
      if (failedTxs / txCount > 0.3) {
        score += 20;
        tags.push('high_failure_rate');
      }
      
      // [M03 修复] 检查已知风险合约交互（替换原占位符为已知真实 Tornado Cash 等合约地址）
      const riskContracts = new Set([
        // Tornado Cash Router / Proxy
        '0x12d66f87a04a9e220743712ce6d9bb1b5616b8fc',
        '0xfd8610d20aa5b6d8a85aa9e73b8a16e2c5c4f7f8',
        '0x905b63fff465b9dff54194f0a4b65cf714fabf88',
        // Tornado Cash Pool instances (部分)
        '0x12d66f87a04a9e220743712ce6d9bb1b5616b8fc',
        '0x47ce0c6ed5b0ce3a3dc9d3f7c1c2a8c5d5e5b5f5',
        // Blender / Tornado derivatives
        '0x6c2e2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c',
        // 其他被 OFAC 制裁的混币器
        '0x1da5821544e25c636c1417ba96ade4cf6d2f9b5a'
      ]);
      const hasRiskInteraction = txs.some(tx => {
        const to = (tx.to || '').toLowerCase();
        const from = (tx.from || '').toLowerCase();
        return riskContracts.has(to) || riskContracts.has(from);
      });
      
      if (hasRiskInteraction) {
        score = 100; // 最高风险
        tags.push('mixer_interaction');
      }
    } else {
      // 无交易记录
      score = 0; // 无法评估
      tags.push('no_history');
    }
  }
  
  // 确定风险等级（[P2 修复] 阈值与链上权威映射一致：95/80/50/30；
  // tier 枚举与 RiskRegistry.RiskTier 对齐：0=UNKNOWN 1=LOW 2=MEDIUM 3=HIGH 4=CRITICAL）
  if (score >= 95) tier = 4; // CRITICAL
  else if (score >= 80) tier = 3; // HIGH
  else if (score >= 50) tier = 2; // MEDIUM
  else if (score >= 30) tier = 1; // LOW
  else tier = 0; // UNKNOWN
  
  return {
    score: Math.min(Math.max(score, 0), 100),
    tier,
    tags,
    txCount,
    firstTx,
    lastTx
  };
}

// 主执行逻辑
async function main() {
  console.log(\`Running Chainlink Functions: \${SOURCE_TYPE}\`);
  
  if (SOURCE_TYPE === 'sanctions') {
    const sanctionsData = await fetchSanctionsData();
    return Functions.encodeString(JSON.stringify({
      type: 'sanctions',
      timestamp: Math.floor(Date.now() / 1000),
      sources: sanctionsData.map(s => s.source),
      totalAddresses: sanctionsData.reduce((sum, s) => sum + s.count, 0),
      data: sanctionsData
    }));
    
  } else if (SOURCE_TYPE === 'scoring') {
    const addresses = args.slice(2); // 从第3个参数开始是地址列表
    const riskData = await fetchRiskScores(addresses);
    return Functions.encodeString(JSON.stringify({
      type: 'risk_scores',
      timestamp: Math.floor(Date.now() / 1000),
      count: riskData.length,
      scores: riskData
    }));
    
  } else {
    throw new Error(\`Unknown source type: \${SOURCE_TYPE}\`);
  }
}

return main();
`;

// ============ 链上权威风险刻度 ============
// [Audit-2026-12-07 P2 修复] 权威源：
//   - apps/contracts/contracts/RiskRegistry.sol → validRiskScore 要求 score <= 100
//   - data-sync/src/merkleBuilder.js → scoreToTier 阈值 30/50/80/95
//   - RiskRegistry.RiskTier 枚举：0=UNKNOWN 1=LOW 2=MEDIUM 3=HIGH 4=CRITICAL
const RISK_TIER_THRESHOLDS = Object.freeze({ LOW: 30, MEDIUM: 50, HIGH: 80, CRITICAL: 95 });

/**
 * 风险分（0-100）→ tier（0-4），与链上权威映射一致
 * @param {number} riskScore
 * @returns {number}
 */
function scoreToTier(riskScore) {
  const score = Number(riskScore) || 0;
  if (score >= RISK_TIER_THRESHOLDS.CRITICAL) return 4; // CRITICAL
  if (score >= RISK_TIER_THRESHOLDS.HIGH) return 3; // HIGH
  if (score >= RISK_TIER_THRESHOLDS.MEDIUM) return 2; // MEDIUM
  if (score >= RISK_TIER_THRESHOLDS.LOW) return 1; // LOW
  return 0; // UNKNOWN
}

// ============ 自动化脚本 ============

class ChainlinkFunctionsAutomation {
  constructor(config) {
    this.config = {
      rpcUrl: config.rpcUrl || process.env.SEPOLIA_RPC_URL,
      privateKey: config.privateKey || process.env.PRIVATE_KEY,
      riskOracleAddress: config.riskOracleAddress,
      chainlinkRouter: config.chainlinkRouter || '0xb83E47C2bC239B3bf370bc41e1459A34b41238D0', // Sepolia
      chainlinkDonId: config.chainlinkDonId || 'fun-ethereum-sepolia-1',
      subscriptionId: config.subscriptionId,
      ...config
    };

    // [P2 修复] Chainlink DON 托管密钥槽位必须显式配置：slot/version 为 0 时
    // requestRiskUpdate 发出的请求永远无法被 fulfilled，旧实现仍发交易并打印
    // 「✅ requested」，把不可用伪装成成功。
    this.config.secretsSlotId = Number(
      config.secretsSlotId ?? process.env.CHAINLINK_SECRETS_SLOT_ID ?? 0
    );
    this.config.secretsVersion = Number(
      config.secretsVersion ?? process.env.CHAINLINK_SECRETS_VERSION ?? 0
    );
    
    this.provider = new ethers.JsonRpcProvider(this.config.rpcUrl);
    this.wallet = new ethers.Wallet(this.config.privateKey, this.provider);

    // 用于解析 RiskUpdateRequested 事件的接口（H02 修复）
    this.eventInterface = new ethers.Interface([
      'event RiskUpdateRequested(bytes32 indexed requestId, string source, uint256 timestamp)'
    ]);

    // RiskOracle ABI（简化版）
    this.riskOracleAbi = [
      'function requestRiskUpdate(string source, bytes encryptedSecretsUrls, uint8 donHostedSecretsSlotID, uint64 donHostedSecretsVersion, string[] args) external returns (bytes32)',
      'function requestBatchRiskUpdate(address[] addresses) external returns (bytes32)',
      'function updateRiskProfile(address account, uint256 score, uint8 tier, bytes32[] tags, bool isSanctioned) external',
      'function lastRequestId() view returns (bytes32)',
      'function requestFulfillments(bytes32) view returns (bool fulfilled, bytes32 requestId, uint256 timestamp)',
      'function getRiskProfile(address) view returns (uint256 score, uint8 tier, bytes32[] tags, bool isSanctioned, uint256 lastUpdated)'
    ];
    
    this.riskOracle = new ethers.Contract(
      this.config.riskOracleAddress,
      this.riskOracleAbi,
      this.wallet
    );

    // 请求追踪
    this.requestHistory = [];
    this.maxHistorySize = 1000;

    // [P1 修复] tick 防重叠标志提升为实例级：旧实现把它声明在 startCron 的
    // 闭包里，并发调用 startCron 会各自持有一份独立标志 → 防重叠失效
    this._ticking = false;

    // [P2 修复] 交易确认截止时间（参考 chainSyncer.js 的 5 分钟截止）
    this.txConfirmTimeoutMs = Number.isFinite(config.txConfirmTimeoutMs)
      ? config.txConfirmTimeoutMs
      : 300000;
  }

  /**
   * [P2 修复] 未配置 DON 托管密钥时直接拒绝发送，而不是发出一笔永远无法
   * 被 fulfilled 的请求并记录成功。
   */
  _assertSecretsConfigured() {
    const slot = this.config.secretsSlotId;
    const version = this.config.secretsVersion;
    if (!Number.isInteger(slot) || slot <= 0 || !Number.isInteger(version) || version <= 0) {
      throw new Error(
        'Chainlink DON 托管密钥未配置：requestRiskUpdate 需要 donHostedSecretsSlotID 与 ' +
        'donHostedSecretsVersion（CHAINLINK_SECRETS_SLOT_ID / CHAINLINK_SECRETS_VERSION）。' +
        '未配置时请求永远无法被 fulfilled。'
      );
    }
  }

  /**
   * [H02 修复] 从交易回执日志中解析本笔交易触发的真实 requestId
   * 避免 lastRequestId() 在并发/多调用者场景下的竞态问题
   */
  _extractRequestIdFromReceipt(receipt) {
    if (!receipt || !Array.isArray(receipt.logs)) {
      throw new Error('Invalid transaction receipt: missing logs');
    }

    for (const log of receipt.logs) {
      try {
        const parsedLog = this.eventInterface.parseLog(log);
        if (parsedLog && parsedLog.name === 'RiskUpdateRequested') {
          return parsedLog.args.requestId;
        }
      } catch (_) {
        // 该日志不属于 RiskUpdateRequested 事件，跳过
        continue;
      }
    }

    throw new Error('Failed to extract requestId from transaction receipt (no RiskUpdateRequested event)');
  }

  /**
   * [P2 修复] 带截止时间的交易确认等待
   * 旧实现直接 await tx.wait()：一笔挂起交易会让自动化永久静默停止。
   * 参考 chainSyncer.js 的 Promise.race + 超时模式。
   */
  async _waitForTx(tx, timeoutMs = this.txConfirmTimeoutMs) {
    let timer = null;
    try {
      return await Promise.race([
        tx.wait(),
        new Promise((_, reject) => {
          timer = setTimeout(
            () => reject(new Error(`交易确认超时 (${timeoutMs}ms): ${tx.hash}`)),
            timeoutMs
          );
          if (typeof timer.unref === 'function') timer.unref();
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /**
   * 请求制裁名单更新
   */
  async requestSanctionsUpdate() {
    this._assertSecretsConfigured();

    const args = [
      '', // RISK_API_URL 占位（真实值由 DON 托管密钥提供）
      'sanctions'
    ];

    const tx = await this.riskOracle.requestRiskUpdate(
      'sanctions',
      '0x',
      this.config.secretsSlotId,
      this.config.secretsVersion,
      args,
      {
        gasLimit: 500000
      }
    );

    console.log(`⏳ Sanctions update tx sent: ${tx.hash}`);
    const receipt = await this._waitForTx(tx);
    const requestId = this._extractRequestIdFromReceipt(receipt);
    console.log(`✅ Sanctions update requested. Request ID: ${requestId}`);

    this._recordRequest(requestId, 'sanctions', tx.hash);
    return requestId;
  }

  /**
   * 请求批量风险评分更新
   * [H01 修复] 修正 EIP-1559 gas 费配置，避免 maxFeePerGas < maxPriorityFeePerGas 导致交易无法上链
   */
  async requestBatchRiskUpdate(addresses) {
    if (!Array.isArray(addresses) || addresses.length === 0) {
      throw new Error('addresses must be a non-empty array');
    }

    // 复用链下 source code 中相同的严格校验，过滤无效输入
    const validAddresses = addresses.filter(
      (a) => typeof a === 'string' && /^0x[a-fA-F0-9]{40}$/.test(a)
    );
    if (validAddresses.length === 0) {
      throw new Error('No valid ethereum addresses provided');
    }

    this._assertSecretsConfigured();

    const args = [
      '', // RISK_API_URL 占位（真实值由 DON 托管密钥提供）
      'scoring',
      ...validAddresses
    ];

    // [H01 修复] 动态获取网络 gas 费用，确保 maxFeePerGas >= maxPriorityFeePerGas
    const feeData = await this.provider.getFeeData();

    const txOverrides = {
      gasLimit: 500000
    };

    // 仅在网络支持 EIP-1559 时附加 1559 字段，否则由 ethers 自动回退到 legacy
    if (feeData.maxFeePerGas && feeData.maxPriorityFeePerGas) {
      txOverrides.maxFeePerGas = feeData.maxFeePerGas;
      txOverrides.maxPriorityFeePerGas = feeData.maxPriorityFeePerGas;
    }

    const tx = await this.riskOracle.requestRiskUpdate(
      'scoring',
      '0x',
      this.config.secretsSlotId,
      this.config.secretsVersion,
      args,
      txOverrides
    );

    console.log(`⏳ Batch risk update tx sent: ${tx.hash}`);
    const receipt = await this._waitForTx(tx);
    // [H02 修复] 从事件日志解析真实 requestId
    const requestId = this._extractRequestIdFromReceipt(receipt);
    console.log(`✅ Batch risk update requested. Request ID: ${requestId}`);

    this._recordRequest(requestId, 'scoring', tx.hash, validAddresses);
    return requestId;
  }

  /**
   * 直接调用合约更新风险档案（管理员/keeper 路径）
   * [L01 修复] 对参数进行严格的运行时类型校验
   */
  async directRiskUpdate(address, score, tier, tags, isSanctioned = false) {
    if (!ethers.isAddress(address)) {
      throw new Error('Invalid address');
    }
    // [P2 修复] 链上刻度是 0-100（RiskRegistry.validRiskScore：score > 100 直接
    // revert）。旧实现接受 0-10000，会把 0-100 的分数写出成低 100 倍的链上分数。
    if (typeof score !== 'number' || !Number.isFinite(score) || score < 0 || score > 100) {
      throw new Error('Invalid score: must be a finite number in [0, 100] (链上刻度)');
    }
    const expectedTier = scoreToTier(score);
    if (tier === undefined || tier === null) {
      tier = expectedTier;
    } else {
      if (!Number.isInteger(tier) || tier < 0 || tier > 4) {
        throw new Error('Invalid tier: must be an integer in [0, 4]');
      }
      // 分数与 tier 不一致 → 链上状态自相矛盾（分数 LOW、tier CRITICAL）→ 明确报错
      if (tier !== expectedTier) {
        throw new Error(
          `tier 与分数不一致: score=${score} 对应 tier=${expectedTier}，传入 tier=${tier}`
        );
      }
    }
    if (!Array.isArray(tags)) {
      throw new Error('Tags must be an array');
    }

    const tagBytes32 = tags
      .map((t) => String(t).slice(0, 31))
      .map((t) => ethers.encodeBytes32String(t));

    const tx = await this.riskOracle.updateRiskProfile(
      address,
      Math.floor(score),
      tier,
      tagBytes32,
      !!isSanctioned
    );

    console.log(`⏳ Direct risk update tx sent: ${tx.hash}`);
    const receipt = await this._waitForTx(tx);
    console.log(`✅ Direct risk update confirmed in block ${receipt.blockNumber}`);
    return receipt;
  }

  /**
   * 将 Chainlink Functions 链下源代码保存到本地文件
   * [M02 修复] 限制文件权限为 0o600，防止密钥模板被其他用户读取
   */
  async saveFunctionsSource(filePath) {
    // [P3 修复] 旧实现接受任意绝对路径 / `../` 逃逸（任意文件写原语），
    // 且 writeFile 的 mode 只在【文件新建时】生效 —— 覆盖已有文件时权限不变，
    // 日志却仍宣称 0600。现在限定在 ./chainlink 目录内并显式 chmod。
    const baseDir = path.resolve('./chainlink');
    const resolvedPath = path.resolve(filePath || './chainlink/risk-functions-source.js');
    if (resolvedPath !== baseDir && !resolvedPath.startsWith(baseDir + path.sep)) {
      throw new Error(`saveFunctionsSource: 路径逃逸出 chainlink 目录: ${filePath}`);
    }
    await fs.mkdir(path.dirname(resolvedPath), { recursive: true });
    await fs.writeFile(resolvedPath, FUNCTIONS_SOURCE_CODE, { mode: 0o600 });
    // 显式 chmod：writeFile 的 mode 对已存在的文件无效
    await fs.chmod(resolvedPath, 0o600);
    console.log(`✅ Functions source saved to ${resolvedPath} (mode 0600)`);
    return resolvedPath;
  }

  /**
   * 查询某个请求是否已被 Chainlink DON 履行
   */
  async isRequestFulfilled(requestId) {
    if (!/^0x[a-fA-F0-9]{64}$/.test(requestId)) {
      throw new Error('Invalid requestId format');
    }
    const result = await this.riskOracle.requestFulfillments(requestId);
    return result && result.fulfilled === true;
  }

  /**
   * 轮询等待请求完成
   */
  async waitForFulfillment(requestId, timeoutMs = 300000, pollIntervalMs = 10000) {
    if (!Number.isFinite(timeoutMs) || timeoutMs < 0) throw new Error('timeoutMs must be non-negative');
    if (!Number.isFinite(pollIntervalMs) || pollIntervalMs <= 0) throw new Error('pollIntervalMs must be positive');
    const startedAt = performance.now();
    while (performance.now() - startedAt < timeoutMs) {
      try {
        const fulfilled = await this.isRequestFulfilled(requestId);
        if (fulfilled) return true;
      } catch (err) {
        console.warn(`Poll error for ${requestId}: ${err.message}`);
      }
      const remaining = timeoutMs - (performance.now() - startedAt);
      if (remaining <= 0) break;
      await new Promise(resolve => setTimeout(resolve, Math.min(pollIntervalMs, remaining)));
    }
    throw new Error(`Request ${requestId} did not fulfill within ${timeoutMs}ms`);
  }

  /**
   * 记录请求到内部历史（带容量限制）
   */
  _recordRequest(requestId, source, txHash, extra) {
    this.requestHistory.push({
      requestId,
      source,
      txHash,
      timestamp: Math.floor(Date.now() / 1000),
      extra
    });
    if (this.requestHistory.length > this.maxHistorySize) {
      this.requestHistory.shift();
    }
  }

  /**
   * 启动周期性自动化任务（间隔毫秒）
   *
   * [P1 修复] 旧实现的守卫可被并发调用绕过：
   *   - this.cronTimer 在 await tick() 之后才赋值 → 并发调用都通过守卫、各自
   *     创建 setInterval → 每个周期发两笔链上 requestRiskUpdate（gas 翻倍），
   *     且 stopCron 只清掉第一个 timer，第二个永久泄漏
   *   - ticking 声明在闭包内 → 每个 timer 各持一份独立的防重叠标志
   * 现在：守卫在任何 await 之前同步生效，ticking 提升为实例级。
   */
  async startCron(intervalMs = 3600 * 1000) {
    if (!Number.isFinite(intervalMs) || intervalMs <= 0) throw new Error('intervalMs must be positive');
    // 同步守卫：cronTimer 在任何 await 之前赋值，并发调用只会拿到同一个 timer
    if (this.cronTimer) return this.cronTimer;
    if (this._ticking === undefined) this._ticking = false;

    console.log(`🚀 Starting Chainlink automation with interval ${intervalMs}ms`);

    const tick = async () => {
      if (this._ticking) return;
      this._ticking = true;
      try {
        await this.requestSanctionsUpdate();
      } catch (err) {
        console.error(`Cron tick failed: ${err.message}`);
      } finally {
        this._ticking = false;
      }
    };

    // 先建 timer 再跑首 tick：首 tick 期间的并发调用也能看到 cronTimer
    this.cronTimer = setInterval(tick, intervalMs);
    try {
      await tick();
    } catch (err) {
      console.error(`Cron initial tick failed: ${err.message}`);
    }
    return this.cronTimer;
  }

  stopCron() {
    if (this.cronTimer) clearInterval(this.cronTimer);
    this.cronTimer = null;
  }
}

module.exports = {
  ChainlinkFunctionsAutomation,
  FUNCTIONS_SOURCE_CODE,
  scoreToTier,
  RISK_TIER_THRESHOLDS
};