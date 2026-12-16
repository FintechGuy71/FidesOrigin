'use strict';

// This command never loads signing credentials or broadcasts transactions.
const fs = require('node:fs');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { setTimeout: sleep } = require('node:timers/promises');
const { keccak256, toQuantity } = require('ethers');
const { readOnly, readPair, Unavailable } = require('../src/sepoliaRead');
const { RISK, OWNER, checkContracts } = require('../src/sepoliaPermissions');
const { abi, checkInput, plan, batches, digest, price, MAX_FEE, TIP } = require('../src/weeklyFatf');

function provider(url) {
  return {
    getNetwork: async () => ({ chainId: BigInt(await readOnly(url, 'eth_chainId')) }),
    getCode: a => readOnly(url, 'eth_getCode', [a, 'latest']),
    getStorage: (a, slot) => readOnly(url, 'eth_getStorageAt', [a, slot, 'latest']),
  };
}

async function view(url, block, name, args = []) {
  const data = abi.encodeFunctionData(name, args);
  const response = await readOnly(url, 'eth_call', [{ to: RISK, data }, block]);
  return abi.decodeFunctionResult(name, response);
}

async function authority(url) {
  await checkContracts(provider(url));
  const [role] = await view(url, 'latest', 'ORACLE_ROLE');
  assert((await view(url, 'latest', 'hasRole', [role, OWNER]))[0], 'missing role');
  assert.equal((await view(url, 'latest', 'MIN_UPDATE_INTERVAL'))[0], 3600n);
}

async function profiles(url, rows, block) {
  const result = [];
  for (let i = 0; i < rows.length; i += 4) {
    const group = rows.slice(i, i + 4);
    result.push(...await Promise.all(group.map(async ({ address }) => {
      const [score, account, updated, tier, confidence, sanctioned, exists, tags] =
        await view(url, block, 'getProfile', [address]);
      assert.equal(account, address, 'profile account mismatch');
      return { address, score: Number(score), tier: Number(tier), tags: [...tags], exists,
        confidence: Number(confidence),
        updated: Number(updated), sanctioned };
    })));
    if (i + 4 < rows.length) await sleep(180);
  }
  return result;
}

function simulationRequest(data, block, gasLimit) {
  assert(/^0x[0-9a-f]+$/i.test(block.number) && BigInt(block.baseFeePerGas) <= MAX_FEE,
    'invalid block or fee ceiling');
  const tx = { from: OWNER, to: RISK, value: '0x0', data, maxFeePerGas: toQuantity(MAX_FEE),
    maxPriorityFeePerGas: toQuantity(TIP) };
  if (gasLimit !== undefined) tx.gas = toQuantity(gasLimit);
  return [tx, block.number];
}

async function estimate(url, data, block) {
  const params = simulationRequest(data, block);
  for (let attempt = 0; attempt < 3; attempt++) {
    let body;
    try {
      const res = await fetch(url, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(25_000),
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_estimateGas',
          params }),
      });
      if (res.ok) body = await res.json();
    } catch { /* another read is safe */ }
    if (body?.error && /revert|insufficient funds/i.test(body.error.message)) throw Error('gas simulation failed');
    if (body?.id === 1 && !body.error && /^0x[0-9a-f]+$/i.test(body.result)) return BigInt(body.result);
    await sleep(1200);
  }
  throw new Unavailable('Gas estimate unavailable');
}

async function simulate(url, data, gasLimit, block) {
  const result = await readOnly(url, 'eth_call', simulationRequest(data, block, gasLimit));
  assert.equal(result, '0x', 'unexpected simulation result');
}

async function account(url) {
  const [mined, pending, balance, block] = await Promise.all([
    ...['latest', 'pending'].map(b => readOnly(url, 'eth_getTransactionCount', [OWNER, b])),
    readOnly(url, 'eth_getBalance', [OWNER, 'latest']),
    readOnly(url, 'eth_getBlockByNumber', ['latest', false]),
  ]);
  assert.equal(mined, pending, 'unresolved nonce');
  assert(Math.abs(Date.now() / 1000 - Number(block.timestamp)) < 240, 'stale RPC head');
  return { nonce: Number(mined), balance: BigInt(balance), block };
}

async function prepare(input) {
  checkInput(input);
  const pair = await readPair(async url => {
    await authority(url);
    const { nonce, balance, block } = await account(url);
    const before = await profiles(url, input.rows, block.number);
    const changes = plan(input.rows, before, Number(block.timestamp));
    const sets = batches(changes);
    const estimates = [];
    for (const { data } of sets) estimates.push(await estimate(url, data, block));
    return { url, nonce, balance, block, before, sets, estimates };
  });
  const [a, b] = pair;
  assert.deepEqual(a.before, b.before, 'RPC profile disagreement');
  assert.equal(a.nonce, b.nonce, 'RPC nonce disagreement');
  assert.equal(digest(a.sets), digest(b.sets), 'batch disagreement');
  const fees = price(a.estimates.map((n, i) => n > b.estimates[i] ? n : b.estimates[i]));
  const total = fees.reduce((sum, f) => sum + f.maximumWei, 0n);
  assert(pair.every(r => r.balance >= total), 'insufficient balance');
  await Promise.all(pair.map(async ({ url, block, sets }) => {
    for (const [i, { data }] of sets.entries()) await simulate(url, data, fees[i].gasLimit, block);
    const final = await readOnly(url, 'eth_getBlockByNumber', [block.number, false]);
    assert.equal(final.hash, block.hash, 'simulation block changed');
  }));
  checkInput(input);
  const report = {
    mode: 'simulation', chainId: 11155111, operator: OWNER, registry: RISK,
    verification: input.verification, ofac: input.ofac, checkedAt: new Date().toISOString(),
    inputSha256: createHash('sha256').update(JSON.stringify(input.rows)).digest('hex'),
    readers: pair.map(p => ({ host: new URL(p.url).hostname, block: Number(p.block.number), hash: p.block.hash })),
    inputs: input.rows.length, unresolved: input.rows.filter(r => r.iso2 === null).length,
    changed: a.sets.reduce((sum, s) => sum + s.rows.length, 0), nonce: a.nonce,
    digest: digest(a.sets), maximumWei: String(total),
    batches: a.sets.map((s, i) => ({ count: s.rows.length, dataHash: keccak256(s.data),
      gasLimit: String(fees[i].gasLimit), maximumWei: String(fees[i].maximumWei) })),
  };
  return { report, sets: a.sets, fees, before: a.before };
}

if (require.main === module) {
  const input = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
  prepare(input).then(({ report, before }) => {
    if (process.argv[3]) {
      fs.writeFileSync(process.argv[3], JSON.stringify(before), { flag: 'wx', mode: 0o600 });
    }
    fs.mkdirSync('logs', { recursive: true });
    fs.writeFileSync('logs/weekly-preview.json', JSON.stringify(report, null, 2));
    if (process.env.GITHUB_OUTPUT) {
      fs.appendFileSync(process.env.GITHUB_OUTPUT, 'changed=' + report.changed + '\n');
    }
    if (process.env.GITHUB_STEP_SUMMARY) {
      const decision = report.changed === 0 ? 'No change. Skipping signing and submission.'
        : report.changed + ' changes in ' + report.batches.length + ' simulated batches.';
      fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,
        '### Weekly FATF on Sepolia\n' + report.inputs + ' profiles checked, ' +
        report.unresolved + ' unresolved. ' + decision + '\n');
    }
    console.log(JSON.stringify(report));
  }).catch(err => {
    console.error('Weekly simulation stopped:', err.message.slice(0, 180));
    process.exitCode = 1;
  });
}
module.exports = { prepare, profiles, account, authority, simulate, simulationRequest };
