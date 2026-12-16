'use strict';

// Sepolia only. No deployment loader, signer, private-key file or writable RPC method.
const fs = require('node:fs');
const path = require('node:path');
const { ethers } = require('ethers');
const { networks } = require('../../../packages/config/deployments.json');
const { auditGovernance } = require('./lib/governance-audit.cjs');
const { address, addresses } = require('./lib/governance-state.cjs');

function readPolicy(env) {
  const policy = env.GOVERNANCE_POLICY
    ? JSON.parse(fs.readFileSync(path.resolve(env.GOVERNANCE_POLICY), 'utf8'))
    : {};
  if (
    env.GOVERNANCE_POLICY &&
    (policy.schema !== 'fidesorigin-governance-policy-v1' || policy.chainId !== 11155111)
  ) {
    throw new Error('Invalid governance policy');
  }
  const list = (value) =>
    value
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);
  if (env.GOVERNANCE_SAFE_ADDRESS) policy.safe = address(env.GOVERNANCE_SAFE_ADDRESS);
  if (env.GOVERNANCE_SAFE_OWNERS) policy.owners = addresses(list(env.GOVERNANCE_SAFE_OWNERS));
  if (env.GOVERNANCE_SAFE_THRESHOLD) policy.threshold = Number(env.GOVERNANCE_SAFE_THRESHOLD);
  if (env.GOVERNANCE_LEGACY_ADMINS)
    policy.legacyAdmins = addresses(list(env.GOVERNANCE_LEGACY_ADMINS));
  if (env.GOVERNANCE_HISTORY_START_BLOCK)
    policy.historyStartBlock = Number(env.GOVERNANCE_HISTORY_START_BLOCK);
  return policy;
}

function readOnlyRpc(endpoint) {
  if (new URL(endpoint).protocol !== 'https:') throw new Error('HTTPS required');
  const methods = new Set([
    'eth_chainId',
    'eth_getBlockByNumber',
    'eth_getCode',
    'eth_getStorageAt',
    'eth_getLogs',
    'eth_call',
  ]);
  let sequence = 0;
  return async (method, params) => {
    if (!methods.has(method)) throw new Error('Unsupported method');
    const request = new ethers.FetchRequest(endpoint);
    request.timeout = 15000;
    request.setHeader('User-Agent', 'FidesOrigin-Governance-Preflight/2.0');
    const id = ++sequence;
    request.body = { jsonrpc: '2.0', id, method, params };
    const response = await request.send();
    response.assertOk();
    const data = response.bodyJson;
    if (data.id !== id || data.jsonrpc !== '2.0' || data.error || data.result == null) {
      throw new Error('Governance read unavailable');
    }
    return data.result;
  };
}

async function main() {
  if (networks.sepolia.chainId !== 11155111) throw new Error('Invalid network');
  const policy = readPolicy(process.env);
  const send = readOnlyRpc(
    process.env.SEPOLIA_RPC || 'https://ethereum-sepolia-rpc.publicnode.com'
  );
  const report = await auditGovernance({ send, deployment: networks.sepolia, policy });
  const target = path.resolve(
    process.env.GOVERNANCE_REPORT ||
      path.join(__dirname, '../deployments/sepolia-governance-preflight-latest.json')
  );
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const temporary = target + '.' + process.pid + '.tmp';
  fs.writeFileSync(temporary, JSON.stringify(report, null, 2), { mode: 0o600, flag: 'wx' });
  fs.renameSync(temporary, target);
  console.log(
    JSON.stringify({
      status: report.status,
      block: report.block,
      contracts: report.contracts.length,
      checks: report.checks.length,
      unknown: report.checks.filter((c) => c.status === 'unknown').length,
      blocked: report.checks.filter((c) => c.status === 'blocked').length,
      transactionSubmitted: false,
      writeAuthorized: false,
    })
  );
  if (report.status !== 'pass') process.exitCode = 2;
}

main().catch(() => {
  console.error(
    'Governance audit unavailable. No current evidence, no authorization and no transaction.'
  );
  process.exitCode = 1;
});
