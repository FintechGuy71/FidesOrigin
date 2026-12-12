const fs = require('fs');
const path = require('path');
const { StandardMerkleTree } = require('@openzeppelin/merkle-tree');

// [AUDIT 2026-12-07 03-P3-6] 原实现校验并打印 tree.root，但生成的更新脚本却从
// 另一个文件 ./data-sync/cache/merkle-root-v11.txt 读取要上链的 root，两者从未被
// 断言一致 —— 陈旧或分叉的 txt 会静默发布与已验证树不符的 root，且未校验 root
// 是否为 bytes32(0)。两个路径还都是 CWD 相对。
// 现改为：由树本身派生 root、断言格式与非零、路径相对仓库根。
const REPO_ROOT = path.resolve(__dirname, '..');
const treePath = path.join(REPO_ROOT, 'data-sync', 'cache', 'merkle-tree-v11.json');
const treeDump = JSON.parse(fs.readFileSync(treePath, 'utf8'));
const tree = StandardMerkleTree.load(treeDump);

const merkleRoot = tree.root;
if (!/^0x[0-9a-fA-F]{64}$/.test(merkleRoot) || merkleRoot === '0x' + '0'.repeat(64)) {
  throw new Error(`Refusing to publish: computed merkle root is malformed or zero (${merkleRoot}).`);
}

console.log('v11.0 Merkle Tree Stats:');
console.log('Root:', merkleRoot);
console.log('Leaves:', tree.values.length);
console.log('Tree loaded successfully ✅');

// 写入部署脚本 —— root 直接内联，不再从外部文本文件读取。
const updateScript = `const { ethers } = require('ethers');

async function updateMerkleRoot() {
  const rpcUrl = process.env.RPC_URL || 'https://ethereum-sepolia-rpc.publicnode.com';
  const privateKey = process.env.PRIVATE_KEY;
  const contractAddress = process.env.CONTRACT_ADDRESS;

  if (!privateKey || !contractAddress) {
    console.log('Missing PRIVATE_KEY or CONTRACT_ADDRESS');
    return;
  }

  // 由 verify_v11.js 从已验证的树直接派生，不从外部文件读取。
  const merkleRoot = '${merkleRoot}';
  console.log('Updating Merkle Root to:', merkleRoot);

  const provider = new ethers.JsonRpcProvider(rpcUrl);
  const wallet = new ethers.Wallet(privateKey, provider);

  const abi = [
    'function updateMerkleRoot(bytes32 newRoot) external',
    'function merkleRoot() view returns (bytes32)',
    'event MerkleRootUpdated(bytes32 indexed oldRoot, bytes32 indexed newRoot)'
  ];

  const contract = new ethers.Contract(contractAddress, abi, wallet);

  const oldRoot = await contract.merkleRoot();
  console.log('Current root:', oldRoot);

  const tx = await contract.updateMerkleRoot(merkleRoot);
  console.log('Transaction:', tx.hash);

  const receipt = await tx.wait();
  console.log('Confirmed in block:', receipt.blockNumber);

  const newRoot = await contract.merkleRoot();
  console.log('New root:', newRoot);

  if (newRoot !== merkleRoot) {
    throw new Error('On-chain root does not match the published root.');
  }
}

updateMerkleRoot().catch(console.error);
`;

const outPath = path.join(__dirname, 'scripts', 'update-merkle-root-v11.js');
fs.writeFileSync(outPath, updateScript);
console.log('Created scripts/update-merkle-root-v11.js ✅');
