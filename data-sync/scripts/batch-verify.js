#!/usr/bin/env node
'use strict';

/**
 * 批量校验 Merkle 证明。
 *
 * [FIX 2026-12-09 P2] 原实现在三个维度上都是坏的：
 *   1. `require('@openzeppelin/merkle-tree')` —— 该包不在 data-sync/package.json 的依赖里，
 *      require 直接 MODULE_NOT_FOUND；
 *   2. 读 `cache/merkle-tree-v91.json` / `cache/address-labels-v91.json` —— 管道写的是
 *      `cache/merkle-tree.json`（dumpTree 格式），v91 两个文件在仓库里根本不存在；
 *   3. StandardMerkleTree 的 leaf 是单哈希 abi.encode，而链上 MerkleRiskRegistry._leaf 是
 *      【类型化双哈希】keccak256(bytes.concat(keccak256(abi.encode(addr, riskScore, tier))))，
 *      内部节点走 OZ MerkleProof._hashPair —— 用 StandardMerkleTree 校验的是「另一棵树」，
 *      即使跑通也只给出虚假保证。
 *
 * 现改为复用 src/merkleBuilder（与链上格式逐字节一致的权威实现）：
 *   - 读 cache/merkle-tree.json，重建树并断言 root 与文件里记录的一致；
 *   - 抽样条目，本地按 OZ MerkleProof 算法复算 root；
 *   - 配了 MERKLE_REGISTRY_ADDRESS + RPC_URL 时，再调合约 verifyAddress 交叉核对；
 *   - 任何不一致 / 缺文件 / 读链失败都以非零码退出（原实现失败也 exit 0）。
 */

const fs = require('fs');
const path = require('path');
const { ethers } = require('ethers');
const { buildMerkleTree, getProof, computeLeaf, scoreToTier } = require('../src/merkleBuilder');

const APP = path.resolve(__dirname, '..');
const TREE_FILE = process.env.MERKLE_TREE_FILE || path.join(APP, 'cache', 'merkle-tree.json');
const SAMPLE_SIZE = Number(process.env.BATCH_VERIFY_SAMPLE) || 100;
const CHAIN_ID = Number(process.env.CHAIN_ID) || 11155111;

function fail(msg) {
  console.error('❌ ' + msg);
  process.exit(1);
}

/** 本地按 OZ MerkleProof.verify 复算 root（与链上验证器同构）。 */
function rootFromProof(leaf, proof) {
  let computed = leaf;
  for (const sibling of proof) {
    const [a, b] = BigInt(computed) <= BigInt(sibling) ? [computed, sibling] : [sibling, computed];
    computed = ethers.keccak256(ethers.concat([a, b]));
  }
  return computed;
}

function pickIndices(total, count) {
  const n = Math.min(count, total);
  if (n === total) return [...Array(total).keys()];
  const picked = new Set();
  while (picked.size < n) picked.add(Math.floor(Math.random() * total));
  return [...picked].sort((x, y) => x - y);
}

async function main() {
  if (!fs.existsSync(TREE_FILE)) {
    fail(`找不到 Merkle 树文件: ${TREE_FILE}（先跑一次 daily-sync 生成）`);
  }

  let dumped;
  try {
    dumped = JSON.parse(fs.readFileSync(TREE_FILE, 'utf8'));
  } catch (e) {
    fail(`Merkle 树文件不是合法 JSON: ${e.message}`);
  }
  const entries = Array.isArray(dumped.entries) ? dumped.entries : [];
  if (entries.length === 0) fail('Merkle 树文件里没有 entries');

  const tree = buildMerkleTree(entries);
  if (String(tree.root).toLowerCase() !== String(dumped.root).toLowerCase()) {
    fail(`重建的 root 与文件记录不一致：rebuilt=${tree.root} file=${dumped.root}`);
  }
  console.log(`🌲 Tree: ${tree.count} leaves, root ${tree.root}`);

  let contract = null;
  const merkleAddress = process.env.MERKLE_REGISTRY_ADDRESS;
  if (merkleAddress && process.env.RPC_URL) {
    const provider = new ethers.JsonRpcProvider(process.env.RPC_URL);
    const net = await provider.getNetwork();
    if (Number(net.chainId) !== CHAIN_ID) {
      fail(`RPC chain id mismatch: expected ${CHAIN_ID}, got ${Number(net.chainId)}`);
    }
    contract = new ethers.Contract(merkleAddress, [
      'function merkleRoot() view returns (bytes32)',
      'function verifyAddress(address addr, uint256 riskScore, uint8 riskTier, bytes32[] proof) view returns (bool)',
    ], provider);
    const onchainRoot = await contract.merkleRoot();
    console.log(`⛓️  On-chain root: ${onchainRoot}`);
    if (String(onchainRoot).toLowerCase() !== String(tree.root).toLowerCase()) {
      console.warn('⚠️  链上 root 与本地树不一致 —— 本地证明无法通过链上验证（可能是尚未推送的新树）');
    }
  } else {
    console.log('ℹ️  未配置 MERKLE_REGISTRY_ADDRESS + RPC_URL，跳过链上交叉核对');
  }

  const indices = pickIndices(tree.count, SAMPLE_SIZE);
  let passed = 0;
  const failures = [];
  for (const idx of indices) {
    const entry = tree.entries[idx];
    const riskScore = Number(entry.riskScore) || 0;
    const tier = Number.isInteger(entry.tier) ? entry.tier : scoreToTier(riskScore);
    const leaf = computeLeaf(entry.address, riskScore, tier);
    const proof = getProof(tree, entry.address, riskScore, tier);
    if (!proof) {
      failures.push({ idx, address: entry.address, reason: 'getProof 返回 null（leaf 不在树中）' });
      continue;
    }
    if (rootFromProof(leaf, proof).toLowerCase() !== String(tree.root).toLowerCase()) {
      failures.push({ idx, address: entry.address, reason: '本地复算 root 不匹配' });
      continue;
    }
    if (contract) {
      let onchainOk;
      try {
        onchainOk = await contract.verifyAddress(entry.address, riskScore, tier, proof);
      } catch (e) {
        failures.push({ idx, address: entry.address, reason: 'verifyAddress 调用失败: ' + e.message });
        continue;
      }
      if (!onchainOk) {
        failures.push({ idx, address: entry.address, reason: '链上 verifyAddress 返回 false' });
        continue;
      }
    }
    passed++;
  }

  console.log(`\n📊 ${passed}/${indices.length} passed, ${failures.length} failed`);
  for (const f of failures.slice(0, 20)) {
    console.error(`   ❌ [${f.idx}] ${f.address}: ${f.reason}`);
  }
  if (failures.length > 0) fail(`${failures.length} 条证明校验失败`);
  console.log('✅ All tests passed!');
}

main().catch((e) => fail(e && e.message ? e.message : String(e)));
