// Deploy an ephemeral 2-of-3 Safe on Sepolia and execute a harmless read-only call.
// Default is preflight only. WRITE=true deploys and executes the test transaction.
require('dotenv').config();
const { ethers } = require('ethers');
const fs = require('fs');
const path = require('path');

const WRITE = process.env.WRITE === 'true';
// [AUDIT FIX 2026-12-07] 与 deploy-gnosis-safe.js 共用同一套 Safe 常量，从结构上消除漂移。
const { SAFE_ADDRESSES } = require('./lib/safe-constants.cjs');
const SEPOLIA_SAFE = SAFE_ADDRESSES[11155111];
const SINGLETON = ethers.getAddress(SEPOLIA_SAFE.singleton);
const FACTORY = ethers.getAddress(SEPOLIA_SAFE.proxyFactory);
const FALLBACK = ethers.getAddress(SEPOLIA_SAFE.fallbackHandler);
const results = [];
const add = (name, status, detail = '', receipt = null) => {
  const item = { name, status, detail };
  if (receipt) item.receipt = { hash: receipt.hash, blockNumber: receipt.blockNumber, status: receipt.status, gasUsed: receipt.gasUsed?.toString(), explorer: `https://sepolia.etherscan.io/tx/${receipt.hash}` };
  results.push(item);
  console.log(`${status.toUpperCase()}  ${name}${detail ? ` — ${detail}` : ''}${receipt ? ` — ${receipt.hash}` : ''}`);
};

async function main() {
  if (!process.env.ADMIN_PRIVATE_KEY) throw new Error('ADMIN_PRIVATE_KEY is required');
  const provider = new ethers.JsonRpcProvider(process.env.SEPOLIA_RPC || 'https://ethereum-sepolia-rpc.publicnode.com');
  // [AUDIT FIX 2026-12-07] 本脚本自行构造 signer，绕过了 hardhat.config.ts 的
  // deploymentAccount()，因此必须在这里同样拒绝公开已知的测试私钥。
  const { assertDeployerKey } = require('./lib/deployer-key.cjs');
  const deployer = new ethers.Wallet(assertDeployerKey(process.env.ADMIN_PRIVATE_KEY), provider);
  if ((await provider.getNetwork()).chainId !== 11155111n) throw new Error('Not Sepolia');
  const codes = {};
  for (const [name, address] of Object.entries({ SINGLETON, FACTORY, FALLBACK })) {
    codes[name] = (await provider.getCode(address)).length > 2;
  }
  add('Safe canonical contract code', Object.values(codes).every(Boolean) ? 'passed' : 'failed', JSON.stringify(codes));
  if (!Object.values(codes).every(Boolean)) throw new Error('Safe preflight failed; no transaction submitted');
  add('Sepolia deployer balance', (await provider.getBalance(deployer.address)) > 0n ? 'passed' : 'failed', `${ethers.formatEther(await provider.getBalance(deployer.address))} ETH`);
  if (!WRITE) return { codes, signer: deployer.address };

  // One existing test signer plus two in-memory random signers. Keys are never persisted.
  const owner2 = ethers.Wallet.createRandom();
  const owner3 = ethers.Wallet.createRandom();
  const owners = [deployer.address, owner2.address, owner3.address].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
  const setupInterface = new ethers.Interface(['function setup(address[],uint256,address,bytes,address,address,uint256,address)']);
  const initializer = setupInterface.encodeFunctionData('setup', [owners, 2, ethers.ZeroAddress, '0x', FALLBACK, ethers.ZeroAddress, 0, ethers.ZeroAddress]);
  const factory = new ethers.Contract(FACTORY, ['function createProxyWithNonce(address,bytes,uint256) returns(address)', 'function proxyCreationCode() view returns(bytes)', 'event ProxyCreation(address indexed proxy,address singleton)'], deployer);
  const saltNonce = BigInt(Date.now());
  const deploymentTransaction = await factory.createProxyWithNonce(SINGLETON, initializer, saltNonce);
  console.log(`SUBMITTED  Safe deployment — ${deploymentTransaction.hash}`);
  let receipt = await deploymentTransaction.wait();
  if (receipt.status !== 1) throw new Error('Safe deployment transaction failed');
  const event = receipt.logs.find(log => log.address.toLowerCase() === FACTORY.toLowerCase());
  if (!event) throw new Error('Safe deployment event is missing');
  const safeAddress = factory.interface.parseLog(event).args.proxy;
  if ((await provider.getCode(safeAddress)) === '0x') throw new Error('Safe proxy code is missing');
  add('Deploy ephemeral 2-of-3 Safe', 'passed', `safe=${safeAddress} · owners=${owners.join(',')}`, receipt);

  const safe = new ethers.Contract(safeAddress, [
    'function getThreshold() view returns(uint256)', 'function getOwners() view returns(address[])',
    'function isOwner(address) view returns(bool)', 'function nonce() view returns(uint256)',
    'function getTransactionHash(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,uint256) view returns(bytes32)',
    'function execTransaction(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,bytes) returns(bool)',
  ], deployer);
  const onchainOwners = await safe.getOwners();
  const threshold = Number(await safe.getThreshold());
  if (threshold !== 2 || onchainOwners.length !== 3 || !onchainOwners.every(address => owners.includes(address))) throw new Error('Safe owner/threshold readback mismatch');
  add('Read back Safe owners and threshold', 'passed', `threshold=${threshold}/3`);

  // Safe itself is the target, and getThreshold() has no state-changing effect.
  const data = safe.interface.encodeFunctionData('getThreshold');
  const nonce = await safe.nonce();
  const hash = await safe.getTransactionHash(safeAddress, 0, data, 0, 0, 0, 0, ethers.ZeroAddress, ethers.ZeroAddress, nonce);
  // Exactly two distinct owners sign the Safe transaction hash; signatures are owner-sorted.
  const signers = [deployer, owner2].sort((a, b) => a.address.toLowerCase().localeCompare(b.address.toLowerCase()));
  const signatures = ethers.concat(signers.map(signer => ethers.Signature.from(signer.signingKey.sign(ethers.getBytes(hash))).serialized));
  receipt = await (await safe.execTransaction(safeAddress, 0, data, 0, 0, 0, 0, ethers.ZeroAddress, ethers.ZeroAddress, signatures)).wait();
  const finalNonce = await safe.nonce();
  if (receipt.status !== 1 || finalNonce !== nonce + 1n) throw new Error('Safe execution or nonce readback failed');
  add('Execute Safe call with exactly two owner signatures', 'passed', `nonce=${nonce}→${finalNonce} · signers=${signers.map(signer => signer.address).join(',')}`, receipt);
  const balance = await provider.getBalance(safeAddress);
  if (balance !== 0n) throw new Error('Ephemeral Safe unexpectedly holds assets');
  add('Safe remains unfunded', 'passed', '0 ETH');
  return { safeAddress, owners, threshold, nonce: finalNonce.toString(), balanceWei: balance.toString() };
}

(async () => {
  let details = null;
  let fatal = null;
  try { details = await main(); } catch (error) { fatal = error.shortMessage || error.message; console.error('FATAL', fatal); console.error(error.stack); }
  const report = {
    network: 'sepolia', chainId: 11155111, generatedAt: new Date().toISOString(), writeEnabled: WRITE,
    details, fatal, results,
    summary: { passed: results.filter(item => item.status === 'passed').length, failed: results.filter(item => item.status === 'failed').length + (fatal ? 1 : 0), blocked: 0 },
    note: 'Ephemeral test Safe only. No assets, production roles or owner private keys are retained.',
  };
  const reportName = WRITE ? 'sepolia-safe-multisig-acceptance-latest.json' : 'sepolia-safe-multisig-preflight-latest.json';
  const target = path.join(__dirname, '..', 'deployments', reportName);
  fs.writeFileSync(target, JSON.stringify(report, null, 2));
  console.log(`REPORT  ${target}`);
  console.log(`SUMMARY  ${JSON.stringify(report.summary)}`);
  if (fatal || report.summary.failed > 0) process.exit(1);
})();
