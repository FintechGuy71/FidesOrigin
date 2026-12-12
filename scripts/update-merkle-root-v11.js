#!/usr/bin/env node
'use strict';

/**
 * scripts/update-merkle-root-v11.js
 *
 * 把本地算好的 Merkle 根推送到链上 MerkleRiskRegistry。
 *
 * [P1-3 Fix] 原实现读的是 './data-sync/cache/merkle-root-v11.txt'，而
 * auto-update.sh 与 data-sync/scripts/daily-sync.js:834 写的是
 * 'merkle-root-latest.txt' —— 两个文件名从来对不上，脚本必然因读不到文件而失败。
 * 现在以 merkle-root-latest.txt 为准（可用 --root-file / MERKLE_ROOT_FILE 覆盖），
 * 并把路径解析为相对仓库根，不再依赖当前工作目录。
 *
 * [P1-9 Fix] require('ethers') 改为 scripts/lib/deps.js 的回退解析 ——
 * 仓库根没有 node_modules，ethers 只在 apps/contracts/node_modules 下。
 *
 * 环境变量:
 *   RPC_URL          节点地址
 *   PRIVATE_KEY      签名私钥
 *   CONTRACT_ADDRESS MerkleRiskRegistry 地址
 *   MERKLE_ROOT_FILE 根哈希文件路径（可选）
 */

const fs = require('fs');
const path = require('path');

const { REPO_ROOT, requireDep } = require('./lib/deps');
const { ethers } = requireDep('ethers');
const { argValue, assertExpectedChain, assertContractCode } = require('./lib/ops');

// 权威文件名优先；merkle-root-v11.txt 是历史命名（apps/contracts/verify_v11.js 仍引用它）
const ROOT_FILE_CANDIDATES = [
  'merkle-root-latest.txt',
  'merkle-root-v11.txt',
];

/**
 * 定位 Merkle 根文件。
 * @returns {string} 绝对路径
 */
function resolveRootFile() {
  const explicit = argValue('--root-file') || process.env.MERKLE_ROOT_FILE;
  if (explicit) {
    return path.isAbsolute(explicit) ? explicit : path.join(REPO_ROOT, explicit);
  }

  const cacheDir = process.env.FIDES_CACHE_DIR || path.join(REPO_ROOT, 'data-sync', 'cache');
  for (const name of ROOT_FILE_CANDIDATES) {
    const candidate = path.join(cacheDir, name);
    if (fs.existsSync(candidate)) return candidate;
  }

  throw new Error(
    'Merkle root file not found. Looked for:\n  ' +
    ROOT_FILE_CANDIDATES.map((n) => path.join(cacheDir, n)).join('\n  ') +
    '\n先运行 scripts/build-merkle-tree.js，或设置 MERKLE_ROOT_FILE=<path>。'
  );
}

async function updateMerkleRoot() {
  const rpcUrl = process.env.RPC_URL || 'https://ethereum-sepolia-rpc.publicnode.com';
  const privateKey = process.env.PRIVATE_KEY;
  const contractAddress = process.env.CONTRACT_ADDRESS;

  if (!privateKey || !contractAddress) {
    throw new Error('Missing PRIVATE_KEY or CONTRACT_ADDRESS');
  }

  const rootFile = resolveRootFile();
  const merkleRoot = fs.readFileSync(rootFile, 'utf8').trim();

  // 校验合约地址
  if (!ethers.isAddress(contractAddress)) {
    throw new Error('❌ Invalid CONTRACT_ADDRESS: ' + contractAddress);
  }

  // 校验 merkle root 格式（32 字节十六进制哈希）
  if (!/^0x[0-9a-fA-F]{64}$/.test(merkleRoot)) {
    throw new Error('❌ Invalid merkle root format (expected 32-byte hex hash): ' + merkleRoot);
  }

  console.log('Merkle root file:', rootFile);
  console.log('Updating Merkle Root to:', merkleRoot);

  const provider = new ethers.JsonRpcProvider(rpcUrl);

  // [P2 Fix] 本脚本会写入**线上** Merkle root：必须先确认链与合约地址都对，
  // 否则 RPC_URL 配错就会把测试网操作变成主网操作。默认 Sepolia，可用 EXPECTED_CHAIN_ID 覆盖。
  await assertExpectedChain(provider);
  await assertContractCode(provider, contractAddress, 'MerkleRiskRegistry');
  const wallet = new ethers.Wallet(privateKey, provider);

  const abi = [
    'function updateMerkleRoot(bytes32 newRoot) external',
    'function merkleRoot() view returns (bytes32)',
    'event MerkleRootUpdated(bytes32 indexed oldRoot, bytes32 indexed newRoot)'
  ];

  const contract = new ethers.Contract(contractAddress, abi, wallet);

  const oldRoot = await contract.merkleRoot();
  console.log('Current root:', oldRoot);

  if (oldRoot.toLowerCase() === merkleRoot.toLowerCase()) {
    console.log('Root unchanged, nothing to publish.');
    return;
  }

  const tx = await contract.updateMerkleRoot(merkleRoot);
  console.log('Transaction:', tx.hash);

  const receipt = await tx.wait();
  console.log('Confirmed in block:', receipt.blockNumber);

  const newRoot = await contract.merkleRoot();
  console.log('New root:', newRoot);
}

updateMerkleRoot().catch((error) => {
  console.error('❌ 更新 Merkle 根失败:', error.message);
  process.exit(1);
});
