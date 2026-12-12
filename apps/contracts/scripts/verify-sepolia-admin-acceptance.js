// Sepolia admin acceptance with explicit write opt-in and automatic restoration.
// Preflight: node scripts/verify-sepolia-admin-acceptance.js
// Write: WRITE=true node scripts/verify-sepolia-admin-acceptance.js
require('dotenv').config();
const { ethers } = require('ethers');
const fs = require('fs');
const path = require('path');

const registry = require('../../../packages/config/deployments.json');
const CURRENT = registry.networks.sepolia.current;
const WRITE = process.env.WRITE === 'true';
const results = [];
const add = (name, status, detail = '', receipt = null) => {
  const item = { name, status, detail };
  if (receipt) item.receipt = {
    hash: receipt.hash,
    blockNumber: receipt.blockNumber,
    status: receipt.status,
    gasUsed: receipt.gasUsed?.toString(),
    explorer: `https://sepolia.etherscan.io/tx/${receipt.hash}`,
  };
  results.push(item);
  console.log(`${status.toUpperCase()}  ${name}${detail ? ` — ${detail}` : ''}${receipt ? ` — ${receipt.hash}` : ''}`);
};

function artifact(name) {
  return JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'artifacts', 'contracts', `${name}.sol`, `${name}.json`), 'utf8')).abi;
}

async function main() {
  if (!process.env.ADMIN_PRIVATE_KEY) throw new Error('ADMIN_PRIVATE_KEY is required');
  const request = new ethers.FetchRequest(process.env.SEPOLIA_RPC || 'https://ethereum-sepolia-rpc.publicnode.com');
  request.setHeader('User-Agent', 'FidesOrigin-Sepolia-Acceptance');
  const provider = new ethers.JsonRpcProvider(request);
  // [AUDIT FIX 2026-12-07] 本脚本自行构造 signer，绕过了 hardhat.config.ts 的
  // deploymentAccount()，因此必须在这里同样拒绝公开已知的测试私钥。
  const { assertDeployerKey } = require('./lib/deployer-key.cjs');
  const wallet = new ethers.Wallet(assertDeployerKey(process.env.ADMIN_PRIVATE_KEY), provider);
  const network = await provider.getNetwork();
  if (network.chainId !== 11155111n) throw new Error(`Wrong network: ${network.chainId}`);

  const testUsd = new ethers.Contract(CURRENT.TestUSD, artifact('TestUSD'), wallet);
  const timelock = new ethers.Contract(CURRENT.FidesOriginTimelock, artifact('FidesOriginTimelock'), wallet);
  const roles = {
    operator: await testUsd.OPERATOR_ROLE(),
    admin: await testUsd.ADMIN_ROLE(),
    proposer: await timelock.PROPOSER_ROLE(),
    canceller: await timelock.CANCELLER_ROLE(),
  };
  const preflight = {
    chainId: Number(network.chainId),
    signer: wallet.address,
    balanceEth: ethers.formatEther(await provider.getBalance(wallet.address)),
    testUsd: CURRENT.TestUSD,
    timelock: CURRENT.FidesOriginTimelock,
    paused: await testUsd.paused(),
    operator: await testUsd.hasRole(roles.operator, wallet.address),
    admin: await testUsd.hasRole(roles.admin, wallet.address),
    proposer: await timelock.hasRole(roles.proposer, wallet.address),
    canceller: await timelock.hasRole(roles.canceller, wallet.address),
    minDelaySeconds: Number(await timelock.getMinDelay()),
    safeConfigured: Boolean(process.env.SAFE_ADDRESS),
    ownerKeysConfigured: Boolean(process.env.OWNER_KEYS),
  };
  add('Sepolia chain and signer', 'passed', `chain=11155111 · signer=${wallet.address} · balance=${preflight.balanceEth} ETH`);
  add('TestUSD roles', preflight.operator && preflight.admin ? 'passed' : 'failed', `operator=${preflight.operator} · admin=${preflight.admin}`);
  add('Timelock roles', preflight.proposer && preflight.canceller ? 'passed' : 'failed', `proposer=${preflight.proposer} · canceller=${preflight.canceller}`);
  add('Safe multisig prerequisite', preflight.safeConfigured && preflight.ownerKeysConfigured ? 'passed' : 'blocked', 'SAFE_ADDRESS / OWNER_KEYS are not both configured; no multisig transaction was simulated');

  if (!WRITE) return preflight;

  // 1. Address tag write + readback + cleanup.
  if (preflight.operator) {
    const target = ethers.Wallet.createRandom().address;
    let receipt = null;
    try {
      receipt = await (await testUsd.tagAddress(target, 1, 'Sepolia admin acceptance')).wait();
      if (receipt.status !== 1 || Number(await testUsd.getRiskLevel(target)) !== 1) throw new Error('Tag readback failed');
      add('Tag address and read back VIP', 'passed', target, receipt);
      receipt = await (await testUsd.untagAddress(target)).wait();
      if (receipt.status !== 1 || Number(await testUsd.getRiskLevel(target)) !== 0) throw new Error('Untag readback failed');
      add('Remove tag and restore UNKNOWN', 'passed', target, receipt);
    } catch (error) {
      add('Tag write lifecycle', 'failed', error.shortMessage || error.message, receipt);
    } finally {
      if (Number(await testUsd.getRiskLevel(target)) !== 0) {
        try {
          receipt = await (await testUsd.untagAddress(target)).wait();
          add('Safety cleanup: remove test tag', 'passed', target, receipt);
        } catch (error) { add('Safety cleanup: remove test tag', 'failed', error.shortMessage || error.message); }
      }
    }
  } else add('Tag write lifecycle', 'blocked', 'Missing OPERATOR_ROLE');

  // 2. Limit update + readback + exact restoration.
  if (preflight.admin) {
    const original = await testUsd.riskLimits(1);
    const originalDaily = BigInt(original.dailyLimit);
    const originalSingle = BigInt(original.singleLimit);
    let receipt = null;
    try {
      receipt = await (await testUsd.setRiskLimits(1, originalDaily + 1n, originalSingle)).wait();
      const changed = await testUsd.riskLimits(1);
      if (BigInt(changed.dailyLimit) !== originalDaily + 1n) throw new Error('Limit update readback failed');
      add('Update VIP daily limit and read back', 'passed', `+1 base unit · ${originalDaily}`, receipt);
    } catch (error) { add('Limit update', 'failed', error.shortMessage || error.message, receipt); }
    finally {
      try {
        const current = await testUsd.riskLimits(1);
        if (BigInt(current.dailyLimit) !== originalDaily || BigInt(current.singleLimit) !== originalSingle || current.enabled !== original.enabled) {
          receipt = await (await testUsd.setRiskLimits(1, originalDaily, originalSingle)).wait();
          if (current.enabled !== original.enabled) await (await testUsd.toggleLimit(1, original.enabled)).wait();
        }
        const restored = await testUsd.riskLimits(1);
        if (BigInt(restored.dailyLimit) !== originalDaily || BigInt(restored.singleLimit) !== originalSingle || restored.enabled !== original.enabled) throw new Error('Limit restoration mismatch');
        add('Restore exact VIP limit configuration', 'passed', `${originalDaily} / ${originalSingle} / ${original.enabled}`, receipt);
      } catch (error) { add('Restore VIP limit configuration', 'failed', error.shortMessage || error.message, receipt); }
    }
  } else add('Limit write lifecycle', 'blocked', 'Missing ADMIN_ROLE');

  // 3. Pause enforcement + guaranteed unpause.
  if (preflight.admin && !preflight.paused) {
    let receipt = null;
    try {
      receipt = await (await testUsd.pause()).wait();
      if (!(await testUsd.paused())) throw new Error('Pause readback failed');
      add('Pause TestUSD and read back paused=true', 'passed', '', receipt);
      let blocked = false;
      try { await (await testUsd.tagAddress(ethers.Wallet.createRandom().address, 1, 'must be blocked')).wait(); }
      catch { blocked = true; }
      add('Write operation blocked while paused', blocked ? 'passed' : 'failed', blocked ? 'tagAddress reverted as required' : 'unexpected success');
    } catch (error) { add('Pause lifecycle', 'failed', error.shortMessage || error.message, receipt); }
    finally {
      try {
        if (await testUsd.paused()) receipt = await (await testUsd.unpause()).wait();
        if (await testUsd.paused()) throw new Error('Unpause readback failed');
        add('Restore TestUSD paused=false', 'passed', '', receipt);
      } catch (error) { add('Restore TestUSD paused=false', 'failed', error.shortMessage || error.message, receipt); }
    }
  } else add('Pause / unpause lifecycle', 'blocked', preflight.paused ? 'Contract was already paused; existing state left untouched' : 'Missing ADMIN_ROLE');

  // 4. Timelock schedule + cancel; no execution and no management change.
  if (preflight.proposer && preflight.canceller) {
    const data = timelock.interface.encodeFunctionData('getMinDelay');
    const salt = ethers.hexlify(ethers.randomBytes(32));
    const id = await timelock.hashOperation(CURRENT.FidesOriginTimelock, 0, data, ethers.ZeroHash, salt);
    let receipt = null;
    try {
      receipt = await (await timelock.schedule(CURRENT.FidesOriginTimelock, 0, data, ethers.ZeroHash, salt, preflight.minDelaySeconds)).wait();
      if (!(await timelock.isOperationPending(id))) throw new Error('Scheduled operation is not pending');
      add('Schedule harmless timelock read operation', 'passed', `operation=${id}`, receipt);
    } catch (error) { add('Timelock schedule', 'failed', error.shortMessage || error.message, receipt); }
    finally {
      try {
        if (await timelock.isOperationPending(id)) receipt = await (await timelock.cancel(id)).wait();
        if (await timelock.isOperation(id)) throw new Error('Cancelled operation still exists');
        add('Cancel timelock operation and clear pending state', 'passed', `operation=${id}`, receipt);
      } catch (error) { add('Timelock cancellation', 'failed', error.shortMessage || error.message, receipt); }
    }
  } else add('Timelock schedule / cancel', 'blocked', 'Missing PROPOSER_ROLE or CANCELLER_ROLE');
}

(async () => {
  let preflight = null;
  let fatal = null;
  try { preflight = await main(); }
  catch (error) { fatal = error.shortMessage || error.message; console.error('FATAL', fatal); }
  const report = {
    network: 'sepolia',
    chainId: 11155111,
    generatedAt: new Date().toISOString(),
    writeEnabled: WRITE,
    preflight,
    fatal,
    results,
    summary: {
      passed: results.filter(item => item.status === 'passed').length,
      failed: results.filter(item => item.status === 'failed').length + (fatal ? 1 : 0),
      blocked: results.filter(item => item.status === 'blocked').length,
    },
  };
  const filename = WRITE ? 'sepolia-admin-acceptance-latest.json' : 'sepolia-admin-preflight-latest.json';
  const target = path.join(__dirname, '..', 'deployments', filename);
  fs.writeFileSync(target, JSON.stringify(report, null, 2));
  console.log(`REPORT  ${target}`);
  console.log(`SUMMARY  ${JSON.stringify(report.summary)}`);
  if (fatal || report.summary.failed > 0) process.exit(1);
})();
