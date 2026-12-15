'use strict';

// Finding 89, Sepolia only. No private key or transaction submission in this module.
const assert = require('node:assert/strict');
const { Interface, id, keccak256, concat, ZeroAddress, ZeroHash, toQuantity } = require('ethers');
const {
  diamond,
  proposals,
  getter,
} = require('../../apps/contracts/scripts/lib/sepolia-overlap.cjs');
const { readOnly } = require('../src/sepoliaRead');
const owner = '0x5F6Ae278e7a62E64F9F467a91B693f372b84a374';
const nodes = ['https://ethereum-sepolia-rpc.publicnode.com', 'https://sepolia.drpc.org'];
const cuts = [
  [
    '0xa89d54C1bDB0129E816839E15D24a0424721EFaD',
    1,
    ['0x4fa565ff', '0xd98aa7da', '0x1f931c1c', '0x7ae326bf', '0xbbf2358e'],
  ],
  [
    '0xc39C71e3e905274f3935877ECd51A094412b99a9',
    1,
    [
      '0x75b238fc',
      '0xa217fddf',
      '0xc1066251',
      '0xf5b541a6',
      '0xf7a17eed',
      '0xf9edc8d4',
      '0xab01a76e',
      '0xe4e9bf74',
      '0xb670b273',
      '0xd869848d',
      '0x248a9ca3',
      '0x91d14854',
      '0x5c975abb',
      '0xb2207838',
    ],
  ],
  [
    '0x63B3cebaEDD6a8310ca03e572EF40FBf17A5f793',
    1,
    [
      '0x26feeef2',
      '0xa85e35de',
      '0x361cd696',
      '0x4c95da66',
      '0xdf592f7d',
      '0x656998e7',
      '0xf2b2b060',
      '0x6083d20e',
    ],
  ],
  [
    '0xf8c2A42A7756AE3652E1E453C1D801d2E8c1fADA',
    1,
    [
      '0xf8038c85',
      '0x8382c2a2',
      '0x71f7fff4',
      '0x3dcdee07',
      '0x7209975c',
      '0xc538fec0',
      '0x10ad0efe',
      '0xf911d30a',
    ],
  ],
  [
    '0x7225bc3EBCfe851B7F0f2c04308AB91304ebA183',
    1,
    [
      '0xffa1ad74',
      '0x0ebb172a',
      '0x35137c01',
      '0xdfa3db89',
      '0xeb29acb2',
      '0x2115be1b',
      '0x9061a57f',
      '0x649ac0d5',
      '0x7495ae08',
      '0x8ccc3709',
      '0x609ec9b0',
      '0xb5d56dfb',
      '0x6ecfc4e2',
      '0xf8fc35e2',
      '0x6259e448',
      '0x1f6c8236',
      '0x0d2d8a31',
      '0x8456cb59',
      '0x094b5db8',
      '0x2219e3a2',
      '0x2c5b1066',
      '0x14bad6ac',
      '0xb21ab01f',
      '0x927399a5',
      '0x27e3494d',
      '0x33f78215',
      '0x7126dfa6',
      '0x5613135e',
      '0xa00470c2',
      '0xbacd5623',
      '0x1c3f5b9e',
      '0x5bb13432',
      '0x07f2d0ee',
      '0x6135b085',
      '0xdcc1d8a6',
      '0x162e2264',
      '0x3f4ba83a',
      '0xaa6466cb',
      '0x4782f779',
    ],
  ],
  ['0x7225bc3EBCfe851B7F0f2c04308AB91304ebA183', 0, ['0xae27c441']],
];
const tuple = '(address facetAddress,uint8 action,bytes4[] functionSelectors)[]';
const abi = new Interface([
  getter,
  'function cancelDiamondCutProposal(bytes32)',
  'function diamondCut(' + tuple + ',address,bytes)',
  'event DiamondCutExecuted(bytes32 indexed proposalHash)',
  'event DiamondCut(' + tuple + ',address,bytes)',
  'function facets() view returns ((address facetAddress,bytes4[] functionSelectors)[])',
  'function riskRegistry() view returns (address)',
  'function policyEngine() view returns (address)',
  'function totalChecks() view returns (uint256)',
  'function blockedTransactions() view returns (uint256)',
  'function quarantinedTransactions() view returns (uint256)',
  'function quarantineNonce() view returns (uint256)',
  'function getCheckHistoryLength() view returns (uint256)',
  'function getQuarantineListLength() view returns (uint256)',
  'function pendingWithdrawalTo() view returns (address)',
  'function pendingWithdrawalAmount() view returns (uint256)',
  'function pendingWithdrawalExecuteAfter() view returns (uint256)',
  'function dailySpentByAsset(address,address,uint256) view returns (uint256)',
]);
const call = (method, args = [], gas = 1000000) => ({
  from: owner,
  to: diamond,
  gas: toQuantity(gas),
  value: '0x0',
  data: abi.encodeFunctionData(method, args),
});
const calls = Object.freeze([
  Object.freeze(call('cancelDiamondCutProposal', [proposals[0].hash], 250000)),
  Object.freeze(call('diamondCut', [cuts, ZeroAddress, '0x'], 5500000)),
]);
assert.equal(keccak256('0x' + calls[1].data.slice(10)), proposals[1].hash);
const stages = [
  [1797264108n, 0n, 1797264396n, 0n],
  [1797264108n, 1n, 1797264396n, 0n],
  [1797264108n, 1n, 0n, 0n],
];
// Hash the exact deployed runtimes including metadata. Last five match the
// compiled contracts at de0f647, in the same order as the replacements.
const codePins = [
  [diamond, '0x05451133c08767aa3aee0a79656ceb202b18907291647342db11077f06fd00e9'],
  [
    '0x19D3B58E62e6ba8469BA9FB0e02E61b792692621',
    '0xdd56fecb775767f3377d57ff43583fbf464e292c1b721d3f50964209e928f978',
  ],
  [
    '0x496A674FACE2722b7dD62b25d58F73BF7D141a99',
    '0x287413770d2981c608d1322e3e8d7453251baeb80513c79aa0bba17c806960c1',
  ],
  [
    '0x96cA1BD56bC5390Bac134Da165318f0C3e3FC20B',
    '0xc52396dd08ee10e1b25fd56834957a2c7c17622742a37c99beb570f3f7eb4fea',
  ],
  [
    '0x21c40C012729891431f8b111190f11fA6F7114eF',
    '0x7aa570890fdbfe9fe015e4be961f66b5bac1a43f08d259e2ce86dcf9ec86b094',
  ],
  [
    '0x012e3074325c324D69119eAeCA5911495fcf9D92',
    '0xb1dd53a78e0d18433006b16bbd2210e63edd0301826a24442ae57b1657ed5e69',
  ],
  [
    '0xdB06c51C26bc3e8fdF541EcC31b3669F4E5cD7A7',
    '0x8fb32b25d52174ea470960c6a00496dc65ffdc170ed9151b8e181ab9b1de9241',
  ],
  [cuts[0][0], '0x6f6e3ca27930876c83b430b702b4b07ba8d4be2bec4b4e2a5b409b3378ae010f'],
  [cuts[1][0], '0xc2418dbbcc28190d18b1a9378ff43c0f3102601c17a26a8df9e11b4389fa1665'],
  [cuts[2][0], '0xb482f0d648011cde9d13e3cb5b62435e154275f68c4202881eb1e64dd770f167'],
  [cuts[3][0], '0x721f92f4b56f5db064183404c3f278e1aff7c6eec4ff54deba9bc6284b14ba60'],
  [cuts[4][0], '0xdeb9195732708ed28f06b62f219f4e2df25bcf7317c9b175eb0d7b873270f986'],
];
function validateStorage(stage, legacy, unused) {
  assert.ok(stages[stage]);
  assert.deepEqual(legacy, stages[stage], 'legacy cancellation / execution state');
  assert.ok(
    unused.length && unused.every((v) => v === 0n),
    'unexpected withdrawal or namespaced proposal'
  );
}
function validateNonce(stage, latest, pending) {
  assert.ok(stage === 0 || stage === 1);
  assert.equal(latest, 3991 + stage, 'operator nonce changed');
  assert.equal(latest, pending, 'pending transaction');
  return latest;
}
function validateFacets(facets, stage) {
  const entries = facets.flatMap(([a, s]) => s.map((x) => x + ':' + a)).sort();
  assert.equal(facets.length, 6);
  assert.equal(entries.length, stage === 2 ? 80 : 79);
  assert.equal(
    id(JSON.stringify(entries)),
    stage === 2
      ? '0x29f34fe879ce5bca1136ddf2a6746e2e091a27ad4f33efde9758857e7cdcf489'
      : '0x6299867be0ff41677ecf0a12f5e629b1018765eeea5e39163bc5d5a43b7c7d9d',
    'selector ownership'
  );
}
function validateEvents(step, logs) {
  assert.equal(logs.length, step === 0 ? 0 : 2, 'unexpected event count');
  if (step === 0) return;
  for (const l of logs) assert.ok(l.address.toLowerCase() === diamond && !l.removed);
  const [execution, cut] = logs.map((l) => abi.parseLog(l));
  assert.equal(execution.name, 'DiamondCutExecuted');
  assert.equal(execution.args[0], proposals[1].hash);
  assert.equal(cut.name, 'DiamondCut');
  assert.equal(abi.encodeFunctionData('diamondCut', cut.args), calls[1].data);
}
function ensureViews(result, stage) {
  const values = result.map((row) => row.returnData);
  const decode = (n, m) => abi.decodeFunctionResult(m, values[n]);
  validateFacets(decode(0, 'facets')[0], stage);
  const expected = stage === 2 ? [0n, 0n, 0n, 0n] : stages[stage];
  assert.deepEqual(
    [1, 2].flatMap((i) => [...decode(i, 'diamondCutProposals')]),
    expected
  );
  assert.equal(BigInt(values[3]), BigInt('0x953f985f38f94d6159c0600d1f15D543895cE896'));
  assert.equal(BigInt(values[4]), BigInt('0xCA12BB2daD2a6D429277823366D8C88a490EDDeA'));
  for (const output of values.slice(5)) assert.match(output, /^0x[0-9a-f]{64}$/);
  assert.ok(
    values.slice(-3).every((v) => BigInt(v) === 0n),
    'pending withdrawal'
  );
  return values.slice(3);
}
const views = [
  call('facets'),
  ...proposals.map((p) => call('diamondCutProposals', [p.hash])),
  ...[
    'riskRegistry',
    'policyEngine',
    'totalChecks',
    'blockedTransactions',
    'quarantinedTransactions',
    'quarantineNonce',
    'getCheckHistoryLength',
    'getQuarantineListLength',
    'pendingWithdrawalTo',
    'pendingWithdrawalAmount',
    'pendingWithdrawalExecuteAfter',
  ].map((m) => call(m)),
];
async function simulate(read, stage, number, day) {
  const afterCancel = [
    call('diamondCutProposals', [proposals[0].hash]),
    call('diamondCutProposals', [proposals[1].hash]),
  ];
  const planned = [
    ...views,
    ...(stage === 0 ? [calls[0], ...afterCancel] : []),
    ...(stage < 2 ? [calls[1], ...views] : []),
    call('dailySpentByAsset', [owner, '0x5028Dc7DA99bf461ed60a226c7CEf0bf7f77BF9A', day]),
  ];
  const [block] = await read('eth_simulateV1', [
    { blockStateCalls: [{ calls: planned }], validation: false },
    number,
  ]);
  const result = block.calls;
  assert.equal(result.length, planned.length);
  result.forEach((r, i) =>
    assert.ok(
      r.status === '0x1' && BigInt(r.gasUsed) <= BigInt(planned[i].gas),
      'simulation failed at ' + i
    )
  );
  const before = ensureViews(result.splice(0, views.length), stage);
  if (stage === 0) {
    validateEvents(0, result.shift().logs);
    assert.deepEqual(
      result
        .splice(0, 2)
        .flatMap((r) => [...abi.decodeFunctionResult('diamondCutProposals', r.returnData)]),
      stages[1]
    );
  }
  if (stage < 2) {
    validateEvents(1, result.shift().logs);
    assert.deepEqual(
      ensureViews(result.splice(0, views.length), 2),
      before,
      'application state changed'
    );
  }
  assert.equal(result[0].returnData, ZeroHash);
  return before;
}
const slot = (name, offset = 0) => BigInt(id(name)) + BigInt(offset);
function proposalSlots(salt) {
  return proposals.flatMap((p) => {
    const first = BigInt(keccak256(concat([p.hash, salt])));
    return [first, first + 1n];
  });
}
async function inspect(url, stage, number) {
  const read = (m, p = []) => readOnly(url, m, p);
  assert.equal(BigInt(await read('eth_chainId')), 11155111n);
  const block = await read('eth_getBlockByNumber', [number, false]);
  assert.equal(block.number, number);
  assert.match(block.hash, /^0x[0-9a-f]{64}$/);
  assert.ok(BigInt(block.timestamp) >= 1797264396n);
  // Full storage commitment, including otherwise non-enumerable daily usage.
  // Only the legacy cancellation flag may change between the two signatures.
  if (stage < 2 && url === nodes[0]) {
    const proof = await read('eth_getProof', [diamond, [], number]);
    assert.equal(proof.address.toLowerCase(), diamond);
    assert.equal(
      proof.storageHash,
      stage === 0
        ? '0xd9627ce8999a133370628ed4b60bc828c628aae460b9da15c3e943dd9c50ef08'
        : '0x7ea608dea8a5357bd087e47c2fbd2c133c7df68406f1fb6f9064052934da0c4a',
      'unexpected Diamond storage change'
    );
  }
  const storage = (position) =>
    read('eth_getStorageAt', [diamond, toQuantity(position), number]).then(BigInt);
  assert.equal(await storage(slot('diamond.standard.diamond.storage', 2)), BigInt(owner));
  const legacy = await Promise.all(proposalSlots(ZeroHash).map(storage));
  const unused = [];
  for (const list of [
    [0n, 1n, 2n],
    [0, 1, 2].map((i) => slot('fidesorigin.admin.facet.withdrawal.storage', i)),
    proposalSlots(id('fidesorigin.diamond.cut.facet.storage')),
  ]) {
    unused.push(...(await Promise.all(list.map(storage))));
  }
  validateStorage(stage, legacy, unused);
  for (let i = 0; i < codePins.length; i += 3) {
    await Promise.all(
      codePins.slice(i, i + 3).map(async ([address, hash]) => {
        const runtime = await read('eth_getCode', [address, number]);
        assert.equal(keccak256(runtime), hash, 'runtime mismatch at ' + address);
      })
    );
  }
  const snapshot = await simulate(read, stage, number, BigInt(block.timestamp) / 86400n);
  return { hash: block.hash, snapshot };
}
async function verify(stage, tag = 'latest', minimum = 0) {
  assert.ok(stages[stage]);
  const tips = await Promise.all(
    nodes.map((url) => readOnly(url, 'eth_getBlockByNumber', [tag, false]))
  );
  const height = Math.min(...tips.map((b) => Number(b.number)));
  assert.ok(height >= minimum);
  if (tag === 'latest') {
    assert.ok(
      tips.every((b) => Math.abs(Number(b.timestamp) * 1000 - Date.now()) < 90000),
      'stale tip'
    );
    assert.ok(
      tips.every((b) => Number(b.number) - height <= 2),
      'reader lag'
    );
  }
  const [a, b] = await Promise.all(nodes.map((url) => inspect(url, stage, toQuantity(height))));
  assert.deepEqual(a, b, 'inconsistent Sepolia state');
  console.log('Verified stage', stage, 'at', height, a.hash);
  return { height, ...a };
}
if (require.main === module)
  verify(2, 'finalized', 12344402).catch((e) => {
    console.error(e.message.slice(0, 160));
    process.exitCode = 1;
  });
module.exports = {
  calls,
  validateStorage,
  validateFacets,
  validateEvents,
  validateNonce,
  stages,
  abi,
  owner,
  nodes,
  verify,
};
