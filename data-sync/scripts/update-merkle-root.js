const { ethers } = require('ethers');
const fs = require('fs');
const path = require('path');

/**
 * 手动发布 Merkle 根。
 *
 * [FIX 2026-12-09 P1] 原实现不可用：
 *   1. 调 `contract.owner()` —— MerkleRiskRegistry 继承的是 AccessControl，没有 owner()，调用直接 revert；
 *   2. 用的是 `updateMerkleRoot(bytes32)`（onlyRole(ADMIN_ROLE)），而管道实际被授予的角色是 ORACLE_ROLE，
 *      对应入口是 `updateMerkleRootFromOracle`（MerkleRiskRegistry.sol:177-180）；
 *   即便删掉 owner() 检查，ORACLE-only 的运维钱包仍会在真正写入时 revert。
 *
 * [FIX 2026-12-09 P2] 另外两处：
 *   - 根文件路径是 CWD 相对的 `data-sync/cache/merkle-root-v91.txt`，与管道实际写出的
 *     `cache/merkle-root-latest.txt` 不符，换个目录执行就 ENOENT；
 *   - 顶层 `.catch(console.error)` 吞掉所有失败后仍以 0 退出，CI/运维会误判为成功。
 */

const ROOT_FILE = process.env.MERKLE_ROOT_FILE
  || path.join(__dirname, '..', 'cache', 'merkle-root-latest.txt');

function fail(msg) {
  console.error('❌ ' + msg);
  process.exit(1);
}

async function updateMerkleRoot() {
  // 与 daily-sync.js 的 CONFIG.rpcUrl 默认值保持一致。
  const rpcUrl = process.env.RPC_URL || 'https://rpc.sepolia.org';
  const privateKey = process.env.SYNC_PRIVATE_KEY || process.env.PRIVATE_KEY;
  const contractAddress = process.env.MERKLE_REGISTRY_ADDRESS || process.env.CONTRACT_ADDRESS;

  if (!privateKey) fail('缺少 SYNC_PRIVATE_KEY（或 PRIVATE_KEY）');
  if (!contractAddress) fail('缺少 MERKLE_REGISTRY_ADDRESS（或 CONTRACT_ADDRESS）');
  if (!fs.existsSync(ROOT_FILE)) fail(`找不到根文件: ${ROOT_FILE}（先跑一次 daily-sync 生成）`);

  const newRoot = fs.readFileSync(ROOT_FILE, 'utf8').trim();
  if (!/^0x[0-9a-fA-F]{64}$/.test(newRoot)) fail(`根文件内容不是合法的 bytes32: ${newRoot}`);
  console.log('New Merkle Root:', newRoot);

  const provider = new ethers.JsonRpcProvider(rpcUrl);
  const wallet = new ethers.Wallet(privateKey, provider);

  const abi = [
    'function updateMerkleRootFromOracle(bytes32 newRoot) external',
    'function merkleRoot() view returns (bytes32)',
    'function lastOracleRootUpdate() view returns (uint256)',
    'function ORACLE_ROLE() view returns (bytes32)',
    'function hasRole(bytes32 role, address account) view returns (bool)',
  ];

  const contract = new ethers.Contract(contractAddress, abi, wallet);
  console.log('Wallet address:', wallet.address);

  // 用链上真实授权判定，而不是原实现那个不存在的 owner()。
  const oracleRole = await contract.ORACLE_ROLE();
  const authorized = await contract.hasRole(oracleRole, wallet.address);
  if (!authorized) {
    fail(`钱包 ${wallet.address} 未被授予 ORACLE_ROLE，无法调用 updateMerkleRootFromOracle`);
  }
  console.log('✅ 钱包持有 ORACLE_ROLE');

  const currentRoot = await contract.merkleRoot();
  console.log('Current Merkle Root:', currentRoot);
  if (currentRoot.toLowerCase() === newRoot.toLowerCase()) {
    console.log('ℹ️  链上根已是该值，无需推送。');
    return;
  }

  console.log('Updating Merkle Root...');
  const tx = await contract.updateMerkleRootFromOracle(newRoot);
  console.log('Transaction:', tx.hash);

  const receipt = await tx.wait();
  if (receipt.status !== 1) fail(`交易回执 status=${receipt.status}`);
  console.log('Confirmed! Block:', receipt.blockNumber);

  const updatedRoot = await contract.merkleRoot();
  console.log('Updated Merkle Root:', updatedRoot);
  if (updatedRoot.toLowerCase() !== newRoot.toLowerCase()) {
    fail('链上根与预期不一致 —— 请人工核对。');
  }
  console.log('Match: ✅ YES');
}

updateMerkleRoot().catch((e) => {
  // [FIX 2026-12-09 P2] 任何失败都必须以非零码退出。
  fail(e && e.message ? e.message : String(e));
});