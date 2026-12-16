'use strict';

const e = require('ethers');
const { createHash } = require('node:crypto');
const { sepolia } = require('../../../../packages/config/deployments.json').networks;
const {
  ComplianceEngine: diamond,
  RiskRegistry: registry,
  MerkleRiskRegistry: roots,
} = sepolia.current;

// Reviewed solc 0.8.26 / Cancun / viaIR outputs. Never accept creation data from an operator.
const templates = [
  {
    name: 'PilotEligibility',
    gasLimit: 5000000n,
    creation: 'm6Q0VnCxaeJ5T95zCKZHs3Oh7gca2KhVrOTJBuiSR0U=',
    runtime: '6bTVeNCjXPN6LCWiGVleRkp/ch2/LtZ6Mz5zb/5T/3U=',
    types: ['address'],
  },
  {
    name: 'PilotAsset',
    gasLimit: 30000000n,
    creation: 'lz+P9QoYY1XBJnBIVGkErx/ANR6xFwJRP7xcsLwdyf4=',
    runtime: 'DKlGfIq390W2nzAQIFlsSBcNFmHzohHjUX/8y7DKG9M=',
    types: ['address', 'address', 'address', 'address', 'address', 'address', 'address[3]'],
  },
];
const schema = 'fo-frozen-sepolia-pilot-v1';
const chainId = 11155111n;
const maxFeePerGas = 250000000n;
const maxPriorityFeePerGas = 2000000n;
const cap = e.parseEther('0.01');
const hash = (hex) => createHash('sha256').update(e.getBytes(hex)).digest('base64');
const coder = e.AbiCoder.defaultAbiCoder();

class PilotRefusal extends Error {}
function check(ok, reason) {
  if (!ok) throw new PilotRefusal(reason);
}

function policy(env) {
  const deployer = e.getAddress(env.PILOT_DEPLOYER);
  // SHA-256 of daily sepoliaPermissions.OWNER, then the three registered addresses in order.
  check(
    sepolia.chainId === Number(chainId) &&
      hash(e.concat([deployer, diamond, registry, roots])) ===
        'g7RZIKz9ljq8ljbk8N2j1U+B+3WUK8Jt/wxHiRetR8c=',
    'unexpected deployer or deployment'
  );
  const start = Number(env.PILOT_START_NONCE);
  check(
    /^(0|[1-9][0-9]*)$/.test(env.PILOT_START_NONCE) && Number.isSafeInteger(start + 2),
    'invalid expected nonce'
  );
  const addresses = [0, 1].map((i) => e.getCreateAddress({ from: deployer, nonce: start + i }));
  const maximum = templates.reduce((total, t) => total + t.gasLimit * maxFeePerGas, 0n);
  check(maximum <= cap, 'fee cap');
  return { deployer, start, addresses, maximum };
}

function checkRoles(scope, roles) {
  const all = [
    e.ZeroAddress,
    scope.deployer,
    ...scope.addresses,
    diamond,
    registry,
    roots,
    ...roles,
  ];
  check(
    roles.length === 7 && new Set(all.map(e.getAddress)).size === all.length,
    'invalid synthetic roles'
  );
}
function envelope(scope, index, data) {
  return {
    chainId,
    type: 2,
    value: 0n,
    to: null,
    data,
    nonce: scope.start + index,
    gasLimit: templates[index].gasLimit,
    maxPriorityFeePerGas,
    maxFeePerGas,
  };
}

function plan(scope, roles = Array.from({ length: 7 }, () => e.Wallet.createRandom().address)) {
  checkRoles(scope, roles);
  const [verifier, payer, issuer, pauser, ...witnesses] = roles;
  const args = [[verifier], [diamond, roots, scope.addresses[0], payer, issuer, pauser, witnesses]];
  const transactions = templates.map(({ name, types, creation }, i) => {
    const { bytecode } = require(
      '../../artifacts/contracts/pilot/' + name + '.sol/' + name + '.json'
    );
    check(hash(bytecode) === creation, 'unapproved bytecode');
    return envelope(scope, i, e.concat([bytecode, coder.encode(types, args[i])]));
  });
  // Persist only public commitments. Constructor roles can be recovered from the transaction.
  const record = {
    schema,
    chainId: Number(chainId),
    deployer: scope.deployer,
    start: scope.start,
    maximumWei: String(scope.maximum),
    targets: transactions.map((tx, i) => ({
      name: templates[i].name,
      address: scope.addresses[i],
      dataHash: e.keccak256(tx.data),
    })),
  };
  return { transactions, record };
}

function checkContext(env) {
  const repo = 'FintechGuy71/FidesOrigin',
    ref = 'refs/heads/main';
  check(
    env.GITHUB_ACTIONS === 'true' &&
      env.GITHUB_REPOSITORY === repo &&
      env.GITHUB_REF === ref &&
      env.GITHUB_WORKFLOW_REF === repo + '/.github/workflows/deploy-pilot-sepolia.yml@' + ref &&
      env.GITHUB_RUN_ATTEMPT === '1' &&
      env.GITHUB_EVENT_NAME === 'workflow_dispatch' &&
      env.CONFIRM_DEPLOY === '11155111' &&
      env.PILOT_CONFIRM === 'CREATE_FROZEN_PILOT',
    'unapproved workflow'
  );
}

const abi = new e.Interface([
  'function riskRegistry() view returns(address)',
  'function verifier() view returns(address)',
  'function verifierEpoch() view returns(uint64)',
  'function qualification(address,address) view returns(uint64)',
  ...['DIAMOND', 'ROOTS', 'ELIGIBILITY', 'REGISTRY', 'GOVERNOR', 'PAUSER', 'issuer'].map(
    (f) => 'function ' + f + '() view returns(address)'
  ),
  'function isWitness(address) view returns(bool)',
  'function issuerEpoch() view returns(uint64)',
  'function round() view returns(uint64)',
  'function frozen() view returns(bool)',
  'function totalSupply() view returns(uint256)',
  'function balanceOf(address) view returns(uint256)',
  'function remaining(address) view returns(uint256)',
  'function nonceUsed(address,uint256) view returns(bool)',
  'function executeTransfer((address,address,address,uint256,bytes4,uint64,uint64,uint64,uint64,uint256,address,uint64),bytes,bytes)',
  'error Inactive()',
]);
async function read(rpc, to, fn, args = [], block = 'latest') {
  const raw = await rpc('eth_call', [{ to, data: abi.encodeFunctionData(fn, args) }, block]);
  return abi.decodeFunctionResult(fn, raw)[0];
}

async function checkChain(rpc) {
  check(BigInt(await rpc('eth_chainId', [])) === chainId, 'unexpected chain');
}
async function checkNonce(scope, i, rpc) {
  const current = BigInt(scope.start + i);
  for (const tag of ['latest', 'pending']) {
    check(
      BigInt(await rpc('eth_getTransactionCount', [scope.deployer, tag])) === current,
      'nonce mismatch'
    );
  }
}
async function preflight(scope, transactions, i, rpc) {
  await checkChain(rpc);
  const from = scope.deployer;
  check((await rpc('eth_getCode', [from, 'latest'])) === '0x', 'deployer must be EOA');
  for (const address of [diamond, roots, registry]) {
    const code = await rpc('eth_getCode', [address, 'latest']);
    check(e.isHexString(code, true) && code !== '0x', 'registered contract missing');
  }
  check((await read(rpc, diamond, 'riskRegistry')) === registry, 'registry changed');
  for (const address of scope.addresses.slice(i)) {
    check(
      (await rpc('eth_getCode', [address, 'latest'])) === '0x' &&
        BigInt(await rpc('eth_getTransactionCount', [address, 'latest'])) === 0n,
      'CREATE address occupied'
    );
  }
  const remaining = transactions
    .slice(i)
    .reduce((sum, tx) => sum + tx.maxFeePerGas * tx.gasLimit, 0n);
  const balance = BigInt(await rpc('eth_getBalance', [from, 'latest']));
  check(remaining <= cap && balance >= remaining, 'insufficient balance');
  const { baseFeePerGas, gasLimit: blockGas } = await rpc('eth_getBlockByNumber', [
    'latest',
    false,
  ]);
  check(
    transactions.slice(i).every((tx) => tx.gasLimit <= BigInt(blockGas)),
    'block gas limit too low'
  );
  check(BigInt(baseFeePerGas) + maxPriorityFeePerGas <= maxFeePerGas, 'base fee too high');
  await checkNonce(scope, i, rpc);
  // This check always uses live state, including immediately before the second signature.
  return { blockGas: String(BigInt(blockGas)), gas: await estimate(scope, transactions[i], rpc) };
}

function request(scope, tx) {
  return {
    from: scope.deployer,
    value: '0x0',
    data: tx.data,
    gas: e.toQuantity(tx.gasLimit),
    nonce: e.toQuantity(tx.nonce),
  };
}

async function estimate(scope, tx, rpc, override) {
  const params = [request(scope, tx)];
  if (override) params.push('latest', override);
  const estimate = BigInt(await rpc('eth_estimateGas', params));
  const { gasLimit } = tx;
  check(estimate > 0n && estimate <= gasLimit, 'gas estimate exceeds limit');
  return String(estimate);
}

async function preview(scope, transactions, rpc) {
  const { blockGas, gas } = await preflight(scope, transactions, 0, rpc);
  const estimatedGas = { PilotEligibility: gas };
  const [eligibility, asset] = transactions;
  const code = await rpc('eth_call', [request(scope, eligibility), 'latest']);
  verifyRuntime(scope, 0, code);
  // PilotEligibility slot zero packs the verifier address below uint64 verifierEpoch = 1.
  const verifier = BigInt('0x' + eligibility.data.slice(-40));
  const override = {
    [scope.deployer]: { nonce: e.toQuantity(asset.nonce) },
    [scope.addresses[0]]: {
      code,
      nonce: '0x1',
      stateDiff: { [e.ZeroHash]: e.toBeHex((1n << 160n) | verifier, 32) },
    },
  };
  try {
    estimatedGas.PilotAsset = await estimate(scope, asset, rpc, override);
  } catch (error) {
    // Some RPCs reject the third parameter. Never mask execution failures or a high estimate.
    if (![-32602, -32004].includes(error?.code) && !error?.unsupportedOverride) throw error;
  }
  return {
    blockGas,
    estimatedGas,
    estimated: Object.keys(estimatedGas),
    deferred: estimatedGas.PilotAsset ? [] : ['PilotAsset'],
  };
}

// The recovery path uses the original public input and on-chain code. It can run without
// Hardhat artifacts, an active signer, an account nonce, a lock or a private environment.
function recoverScope(record, hashes) {
  const scope = policy({
    PILOT_DEPLOYER: record.deployer,
    PILOT_START_NONCE: String(record.start),
  });
  check(
    record.schema === schema &&
      record.chainId === Number(chainId) &&
      record.start === scope.start &&
      record.maximumWei === String(scope.maximum) &&
      record.targets.length === 2 &&
      record.targets.every(
        (entry, i) =>
          entry.address === scope.addresses[i] &&
          entry.name === templates[i].name &&
          e.isHexString(entry.dataHash, 32)
      ) &&
      hashes.length <= 2 &&
      new Set(hashes).size === hashes.length &&
      hashes.every((h) => e.isHexString(h, 32)),
    'invalid journal'
  );
  return scope;
}

function verifyInput(scope, i, tx, target, receipt, prior) {
  const { types, creation, gasLimit } = templates[i];
  check(
    tx.hash === receipt.transactionHash &&
      tx.blockHash === receipt.blockHash &&
      tx.blockNumber === receipt.blockNumber &&
      tx.to === null &&
      e.getAddress(tx.from) === scope.deployer &&
      BigInt(tx.nonce) === BigInt(scope.start + i) &&
      BigInt(tx.chainId) === chainId &&
      BigInt(tx.type) === 2n &&
      BigInt(tx.value) === 0n &&
      BigInt(tx.gas) === gasLimit &&
      BigInt(tx.maxFeePerGas) === maxFeePerGas &&
      BigInt(tx.maxPriorityFeePerGas) === maxPriorityFeePerGas &&
      Array.isArray(tx.accessList) &&
      tx.accessList.length === 0 &&
      e.keccak256(tx.input) === target.dataHash,
    'transaction mismatch'
  );
  const offset = e.dataLength(tx.input) - (i === 0 ? 32 : 288);
  check(offset > 0 && hash(e.dataSlice(tx.input, 0, offset)) === creation, 'unapproved bytecode');
  const suffix = e.dataSlice(tx.input, offset);
  const args = coder.decode(types, suffix);
  check(coder.encode(types, args) === suffix, 'invalid constructor');
  if (i === 0) return { verifier: args[0] };
  const [engine, merkle, eligibility, payer, issuer, pauser, witnesses] = args;
  check(
    engine === diamond && merkle === roots && eligibility === scope.addresses[0],
    'invalid constructor'
  );
  checkRoles(scope, [prior.verifier, payer, issuer, pauser, ...witnesses]);
  return { ...prior, payer, issuer, pauser, witnesses };
}

// The exact immutable slots emitted by the pinned compiler, in declaration order.
// Each word must match its value before clearing it to compare the template hash.
function verifyRuntime(scope, i, code, roles) {
  const bytes = e.getBytes(code);
  function word(value, ...slots) {
    const expected = e.zeroPadValue(value, 32);
    for (const slot of slots) {
      check(e.dataSlice(bytes, slot, slot + 32) === expected, 'immutable mismatch');
      bytes.fill(0, slot, slot + 32);
    }
  }
  if (i === 0) {
    word(scope.deployer, 439, 1554, 1883);
  } else {
    const name = 'FidesOrigin Pilot',
      version = '1',
      verifyingContract = scope.addresses[1];
    const short = (s) => e.concat([e.zeroPadBytes(e.toUtf8Bytes(s), 31), e.toBeHex(s.length, 1)]);
    word(e.TypedDataEncoder.hashDomain({ name, version, chainId, verifyingContract }), 12988);
    word(e.toBeHex(chainId), 13033);
    word(verifyingContract, 12938);
    word(e.id(name), 13637);
    word(e.id(version), 13604);
    word(short(name), 12839);
    word(short(version), 12883);
    word(diamond, 1611, 5536, 11620);
    word(registry, 1070, 11791, 11970, 12458, 12681);
    word(roots, 1135, 12115, 12260, 12548);
    word(scope.addresses[0], 2586, 5146, 8141, 11111);
    word(scope.deployer, 1925, 3172, 6670, 7668, 7952, 9521);
    word(roles.pauser, 2832, 3361, 6729, 7863, 8303);
  }
  check(hash(bytes) === templates[i].runtime, 'runtime mismatch');
}

async function verifyState(rpc, scope, i, roles, head) {
  const [eligibility, asset] = scope.addresses;
  const address = scope.addresses[i];
  const { verifier, payer, issuer, pauser, witnesses } = roles;
  const receiver = i === 1 ? e.getCreateAddress({ from: payer, nonce: 0 }) : undefined;
  const expected =
    i === 0
      ? [
          ['verifier', verifier],
          ['verifierEpoch', 1n],
        ]
      : [
          ['DIAMOND', diamond],
          ['ROOTS', roots],
          ['REGISTRY', registry],
          ['ELIGIBILITY', eligibility],
          ['PAUSER', pauser],
          ['issuer', issuer],
          ['issuerEpoch', 1n],
          ['frozen', true],
          ['round', 1n],
          ...witnesses.map((w) => ['isWitness', true, w]),
          ['totalSupply', 1000n],
          ['balanceOf', 1000n, payer],
          ['balanceOf', 0n, receiver],
          ['remaining', 120n, payer],
          ['nonceUsed', false, payer, 1n],
        ];
  for (const [fn, expectedValue, ...args] of [['GOVERNOR', scope.deployer], ...expected]) {
    check((await read(rpc, address, fn, args, head.number)) === expectedValue, 'state mismatch');
  }
  if (i === 0) return;
  for (const account of [payer, receiver]) {
    check(
      (await read(rpc, eligibility, 'qualification', [asset, account], head.number)) === 0n,
      'state mismatch'
    );
  }
  const now = BigInt(head.timestamp);
  const intent = [payer, receiver, payer, 1n, abi.getFunction('executeTransfer').selector, 1n, 1n];
  const denials = {};
  for (const [name, after, deadline] of [
    ['expired', now - 120n, now - 1n],
    ['unsigned', now, now + 120n],
  ]) {
    const value = [...intent, after, deadline, 1n, issuer, 1n];
    const data = abi.encodeFunctionData('executeTransfer', [value, '0x', '0x']);
    let revertData;
    try {
      await rpc('eth_call', [{ to: asset, from: payer, data }, head.number]);
    } catch (error) {
      revertData = error?.data;
    }
    check(revertData === abi.getError('Inactive').selector, 'expected Inactive');
    denials[name] = 'Inactive';
  }
  return { frozen: true, payerBalance: '1000', remaining: '120', transfers: 0, denials };
}

async function canonical(rpc, number, hash) {
  const block = await rpc('eth_getBlockByNumber', [number, false]);
  check(
    e.isHexString(hash, 32) && block?.number === number && block.hash === hash,
    'receipt block changed'
  );
}
async function recover(record, hashes, rpc, finalized = false) {
  const scope = recoverScope(record, hashes);
  await checkChain(rpc);
  const anchor = finalized ? 'finalized' : 'latest';
  const head = await rpc('eth_getBlockByNumber', [anchor, false]);
  check(head && e.isHexString(head.hash, 32) && e.isHexString(head.number), 'missing anchor');
  let roles,
    paid = 0n;
  const result = {
    status: 'incomplete',
    chainId: Number(chainId),
    contracts: [],
    finality: finalized ? 'finalized' : 'two-confirmations',
    block: head.number,
    blockHash: head.hash,
  };
  for (const [i, txHash] of hashes.entries()) {
    const receipt = await rpc('eth_getTransactionReceipt', [txHash]);
    if (!receipt) return { ...result, status: 'unconfirmed', hash: txHash };
    if (finalized && BigInt(head.number) < BigInt(receipt.blockNumber)) {
      return { ...result, status: 'awaiting-finality', hash: txHash };
    }
    if (!finalized && BigInt(head.number) < BigInt(receipt.blockNumber) + 1n) {
      return { ...result, status: 'unconfirmed', hash: txHash };
    }
    const target = record.targets[i];
    check(
      receipt.transactionHash === txHash &&
        receipt.to === null &&
        e.getAddress(receipt.from) === scope.deployer,
      'unexpected receipt'
    );
    check(BigInt(receipt.status) === 1n, 'creation failed');
    check(e.getAddress(receipt.contractAddress) === target.address, 'unexpected receipt');
    await canonical(rpc, receipt.blockNumber, receipt.blockHash);
    const gas = BigInt(receipt.gasUsed),
      price = BigInt(receipt.effectiveGasPrice);
    check(
      gas > 0n && gas <= templates[i].gasLimit && price > 0n && price <= maxFeePerGas,
      'unexpected fees'
    );
    paid += gas * price;
    check(paid <= cap, 'fee cap');
    const tx = await rpc('eth_getTransactionByHash', [txHash]);
    check(tx?.signatureVerified === true, 'transaction signature mismatch');
    roles = verifyInput(scope, i, tx, target, receipt, roles);
    const code = await rpc('eth_getCode', [target.address, head.number]);
    verifyRuntime(scope, i, code, roles);
    const state = await verifyState(rpc, scope, i, roles, head);
    result.contracts.push({
      name: target.name,
      address: target.address,
      hash: txHash,
      block: e.toQuantity(BigInt(receipt.blockNumber)),
      blockHash: receipt.blockHash.toLowerCase(),
      nonce: scope.start + i,
      dataHash: target.dataHash,
      gasUsed: String(gas),
      effectiveGasPrice: String(price),
      paidWei: String(gas * price),
      signatureVerified: true,
      codeHash: e.keccak256(code),
    });
    if (i === 1) Object.assign(result, state, { status: 'verified-frozen' });
  }
  await canonical(rpc, head.number, head.hash);
  return { ...result, paidWei: String(paid) };
}

module.exports = {
  PilotRefusal,
  check,
  policy,
  checkContext,
  checkChain,
  checkNonce,
  preflight,
  preview,
  plan,
  recover,
};
