#!/usr/bin/env node
'use strict';

/**
 * scripts/build-merkle-tree.js
 *
 * 从地址标签文件构建 **与链上 MerkleRiskRegistry 兼容** 的 Merkle 树。
 *
 * 为什么需要这个脚本：
 *   scripts/auto-update.sh 此前内联了一段 `node -e`，用
 *   @openzeppelin/merkle-tree 的 StandardMerkleTree over ['address','uint256','string']，
 *   算出来的 leaf 是 keccak256(abi.encode(...))（单哈希、string tier），
 *   与合约 MerkleRiskRegistry._leaf() 的
 *   keccak256(bytes.concat(keccak256(abi.encode(address,uint256,uint8)))) 完全不同 ——
 *   链上永远验证不过。现在统一走 scripts/lib/merkle.js 的规范实现。
 *
 * 产物：
 *   <cacheDir>/merkle-tree.json       树快照（root + 条目）
 *   <cacheDir>/merkle-root-latest.txt 根哈希（纯文本，单行）
 *
 * `merkle-root-latest.txt` 是仓库内的**权威文件名**：
 *   - data-sync/scripts/daily-sync.js:834 写它
 *   - .github/workflows/daily-sanctions-sync.yml:109 读它
 *   - scripts/update-merkle-root-v11.js 读它
 *
 * 用法:
 *   node scripts/build-merkle-tree.js
 *   node scripts/build-merkle-tree.js --input <labels.json> --cache-dir <dir>
 */

const fs = require('fs');
const path = require('path');

const { REPO_ROOT } = require('./lib/deps');
const { buildMerkleTree, entriesFromLabelFile } = require('./lib/merkle');
const { argValue } = require('./lib/ops');

const DEFAULT_CACHE_DIR = path.join(REPO_ROOT, 'data-sync', 'cache');
const DEFAULT_INPUT = path.join(DEFAULT_CACHE_DIR, 'address-labels-master.json');

/**
 * 读取标签文件并转成 (address, riskScore, tier) 三元组。
 *
 * 兼容两种输入形状：
 *   - 新 schema：{ addresses: [ { address, riskScore, riskTier, ... } ] }
 *   - 旧 schema：{ addressLabels: [ { address, riskScore, riskTier, ... } ] }
 *
 * @param {string} file
 * @returns {Array<{address: string, riskScore: number, tier: number}>}
 */
function loadEntries(file) {
  const payload = JSON.parse(fs.readFileSync(file, 'utf8'));

  let entries;
  if (payload && Array.isArray(payload.addressLabels)) {
    entries = entriesFromLabelFile({ addresses: payload.addressLabels });
  } else {
    entries = entriesFromLabelFile(payload);
  }

  if (entries.length === 0) {
    throw new Error(
      'No usable entries in ' + file +
      ' (expected a non-empty "addresses" array, or "addressLabels" for the legacy layout)'
    );
  }
  return entries;
}

function main() {
  const input = argValue('--input') || process.env.RISK_LABELS_FILE || DEFAULT_INPUT;
  const cacheDir = argValue('--cache-dir') || path.dirname(input);

  if (!fs.existsSync(input)) {
    throw new Error(
      'Label file not found: ' + input +
      ' (先运行 scripts/fetch-free-risk-data.js 生成，或用 --input 指定)'
    );
  }

  const entries = loadEntries(input);
  const tree = buildMerkleTree(entries);

  fs.mkdirSync(cacheDir, { recursive: true });
  fs.writeFileSync(
    path.join(cacheDir, 'merkle-tree.json'),
    JSON.stringify({
      root: tree.root,
      count: tree.count,
      generatedAt: new Date().toISOString(),
      entries: tree.entries.map((e) => ({
        address: e.address,
        riskScore: Number(e.riskScore) || 0,
        tier: Number.isInteger(e.tier) ? e.tier : undefined,
      })),
    }, null, 2),
    'utf8'
  );
  fs.writeFileSync(path.join(cacheDir, 'merkle-root-latest.txt'), tree.root, 'utf8');

  console.log('🌲 Merkle 树已生成');
  console.log('   输入:   ' + input);
  console.log('   条目:   ' + tree.count);
  console.log('   根:     ' + tree.root);
  console.log('   输出:   ' + path.join(cacheDir, 'merkle-root-latest.txt'));
}

try {
  main();
} catch (error) {
  console.error('❌ 构建 Merkle 树失败:', error.message);
  process.exit(1);
}
