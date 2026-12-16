// Regression tests use RPC fakes and a disposable journal. No wallet or network.
jest.mock('../dist/src/config', () => ({
  config: {
    publisher: { dryRun: false, gasLimit: 300000, batchSize: 10, txInterval: 0, chainId: 11155111 },
    fatf: { dryRun: false, gasLimit: 270000 },
  },
}));
jest.mock('../dist/src/kms-key-manager', () => ({ createKeyManager: jest.fn() }));
jest.mock('redis', () => ({ createClient: jest.fn() }));
jest.mock('../dist/src/logger', () => ({
  info: jest.fn(), log: jest.fn(), warn: jest.fn(), debug: jest.fn(), error: jest.fn(),
}));
jest.mock('ethers', () => ({
  ...jest.requireActual('ethers'),
  JsonRpcProvider: jest.fn(),
  Contract: jest.fn(),
  // Stand-ins for deployed bytecode. The hashes match data-sync/sepoliaPermissions.
  keccak256: code => ({
    '0x01': '0x864cc9ad53b338b82da1f7cab85ab0b3d5c8861acb422b6fec63cf36234f36a6',
    '0x02': '0xbe57da64766a07cd6fdf39dd9be6fc19c877670a43a4eb4a58b992b328b74350',
  })[code],
}));

const { FATFPublisher } = require('../dist/src/fatf-publisher');
const { FATFScheduler } = require('../dist/src/fatf-scheduler');
const { createKeyManager } = require('../dist/src/kms-key-manager');
const { createClient } = require('redis');
const { encodeBytes32String: tag, Interface } = require('ethers');
const fs = require('node:fs');
const path = require('node:path');
const { config } = require('../dist/src/config');
beforeEach(() => {
  createClient.mockReset();
  config.fatf.stateDir = fs.mkdtempSync(path.join(__dirname, '../dist/fatf-test-'));
});
afterEach(() => {
  fs.rmSync(config.fatf.stateDir, { recursive: true, force: true });
});
const abi = new Interface(['event RiskProfileUpdated(address indexed addr,uint256 score,uint8 tier,bool sanctioned)']);
const hash = '0x' + '55'.repeat(32);
const address = n => '0x' + n.toString(16).padStart(40, '0');
const record = (n) => ({
  address: address(n), boostedTier: 'CRITICAL', source: 'OpenSanctions-OFAC-SDN', iso2: 'IR', onlineVerified: true,
});
const current = () => ({
  riskScore: 100n, tier: 4n, tags: [tag('OFAC_SDN_ADVANCED'), tag('sanctioned')],
  lastUpdated: 1n, isSanctioned: true,
});

function publisher(opts = {}) {
  // General write-path tests use a simulated development chain. Sepolia gets
  // its own tests with the pinned deployment and Redis lease below.
  const p = new FATFPublisher(config.fatf.only ? opts : {
    chainId: 31337, registryAddress: address(99), ...opts,
  });
  let nonce = 9;
  const written = new Map();
  p.signer = { getAddress: jest.fn(async () => address(88)) };
  p.provider.getTransactionCount = jest.fn(async () => nonce);
  p.contract.getAddress = jest.fn(async () => address(99));
  p.contract.interface = abi;
  p.contract.getRiskProfile = jest.fn(async addr => written.get(addr) ?? current());
  p.contract.MIN_UPDATE_INTERVAL = jest.fn(async () => 3600n);
  p.provider.getBlock = jest.fn(async () => ({ timestamp: 4000, baseFeePerGas: 100n }));
  p.contract.updateRiskProfile = Object.assign(jest.fn(async (addr, score, tier, tags, sanctioned) => ({
    hash, wait: jest.fn(async () => {
      written.set(addr, { riskScore: BigInt(score), tier: BigInt(tier), tags, lastUpdated: 4001n, isSanctioned: sanctioned });
      nonce++;
      const log = abi.encodeEventLog('RiskProfileUpdated', [addr, score, tier, sanctioned]);
      return { hash, status: 1, blockNumber: 123, logs: [{ ...log, address: address(99) }] };
    }),
  })), { staticCall: jest.fn(), estimateGas: jest.fn(async () => 225000n) });
  p.provider.getFeeData = jest.fn(async () => ({}));
  return p;
}

const one = () => new Map([[address(1), record(1)]]);

test('standard mode cannot construct a live Sepolia FATF writer, even with a Redis URL', () => {
  config.fatf.chainWriteRedisUrl = 'redis://shared.invalid';
  try {
    expect(() => new FATFPublisher()).toThrow(/PUBLISHER_FATF_ONLY/);
    expect(() => new FATFPublisher({ dryRun: true })).not.toThrow();
    expect(createKeyManager).not.toHaveBeenCalled();
  } finally {
    delete config.fatf.chainWriteRedisUrl;
  }
});

test('weekly enrichment of 75 medium and 42 critical hits preserves all 117 sanctioned profiles', async () => {
  const p = publisher();
  const source = [tag('OFAC_SDN_ADVANCED'), tag('sanctioned'), '0x' + 'ff'.repeat(32)];
  const read = p.contract.getRiskProfile.getMockImplementation();
  p.contract.getRiskProfile.mockImplementation(async (addr, opts) =>
    opts?.blockTag ? read(addr) : { ...current(), tags: source });
  const rows = Array.from({ length: 117 }, (_, i) => [
    address(i + 1), i < 75 ? { ...record(i + 1), boostedTier: 'MEDIUM' } : record(i + 1),
  ]);
  const results = await p.publish(new Map(rows));
  expect(results.filter(r => r.status === 'success')).toHaveLength(117);
  expect(p.contract.updateRiskProfile).toHaveBeenCalledTimes(117);
  expect(createClient).not.toHaveBeenCalled();
  for (const [, score, tier, tags, sanctioned] of p.contract.updateRiskProfile.mock.calls) {
    expect([score, tier, sanctioned]).toEqual([100, 4, true]);
    expect(tags).toEqual([...source, tag('country:IR')]);
  }
});

const black = ['fatf-blacklist', 'fatf-call-for-action'];
const grey = ['fatf-greylist', 'fatf-increased-monitoring'];
test.each([
  ['greylist', 'IQ', 'IR', black, grey],
  ['blacklist', 'IR', 'IQ', grey, black],
  ['none', 'BG', 'BG', grey, []],
])('refreshes the weekly classification to %s without changing any other source', async (fatfLevel, iso2, was, old, next) => {
  const p = publisher();
  const keep = [...current().tags, tag('scam'), tag('HMT_OFSI'), tag('entity:A'), '0x' + 'ff'.repeat(32)];
  p.contract.getRiskProfile.mockResolvedValueOnce({
    ...current(), tags: [...keep, ...old.map(tag), tag('country:' + was)],
  });
  const inputs = new Map([[address(1), { ...record(1), iso2, fatfLevel }]]);
  const [result] = await p.publish(inputs);
  expect(result.status).toBe('success');
  expect(p.contract.updateRiskProfile.mock.calls[0].slice(1, 5)).toEqual([
    100, 4, [...keep, ...next.map(tag), tag('country:' + iso2)], true,
  ]);
  expect((await p.publish(inputs))[0]).toMatchObject({ status: 'skipped', reason: 'unchanged' });
});

test('a missing country is not evidence that an existing FATF classification ended', async () => {
  const p = publisher();
  p.contract.getRiskProfile.mockResolvedValueOnce({
    ...current(), tags: [...current().tags, ...black.map(tag), tag('country:IR')],
  });
  const inputs = new Map([[address(1), { ...record(1), iso2: undefined, fatfLevel: 'none' }]]);
  expect((await p.publish(inputs))[0]).toMatchObject({ status: 'skipped', reason: 'unresolved' });
  expect(p.contract.getRiskProfile).not.toHaveBeenCalled();
  expect(p.contract.updateRiskProfile).not.toHaveBeenCalled();
});

test.each([
  ['revoked', { isSanctioned: false }, 'skipped'],
  ['absent', { lastUpdated: 0n, isSanctioned: false, tags: [] }, 'skipped'],
  ['different source', { tags: [tag('sanctioned'), tag('HMT_OFSI')] }, 'skipped'],
  ['static source', { tags: [tag('OFAC_SDN_ADVANCED_STATIC'), tag('sanctioned')] }, 'skipped'],
  ['duplicate enrichment', { tags: [tag('country:IR'), ...current().tags] }, 'skipped'],
  ['frequency window', { lastUpdated: 3500n }, 'skipped'],
  ['future timestamp', { lastUpdated: 4999n }, 'skipped'],
  ['full tag slots', { tags: [...current().tags, ...'abcdefgh'.split('').map(tag)] }, 'failed'],
  ['incomplete profile', { riskScore: undefined }, 'failed'],
  ['malformed bytes32', { tags: [...current().tags, '0x1234'] }, 'failed'],
])('no update for %s', async (_, changes, status) => {
  const p = publisher();
  p.contract.getRiskProfile.mockResolvedValue({ ...current(), ...changes });
  expect((await p.publish(one()))[0].status).toBe(status);
  expect(p.contract.updateRiskProfile.staticCall).not.toHaveBeenCalled();
  expect(p.contract.updateRiskProfile).not.toHaveBeenCalled();
});

test.each(['execution reverted', 'RPC unavailable'])('blocks a failed preflight (%s)', async reason => {
  const p = publisher();
  const update = p.contract.updateRiskProfile;
  update.staticCall.mockRejectedValueOnce(new Error(reason));
  const [result] = await p.publish(one());
  expect(result).toMatchObject({ status: 'failed', txHash: '' });
  expect(result.error).toContain('preflight failed at gas limit 270000');
  expect(p.provider.getFeeData).not.toHaveBeenCalled();
  expect(update).not.toHaveBeenCalled();
});

test('preflights identical arguments with a bounded gas limit', async () => {
  const p = publisher({ gasLimit: 400000 });
  const update = p.contract.updateRiskProfile;
  expect((await p.publish(one()))[0].status).toBe('success');
  expect(update.staticCall.mock.calls).toEqual(update.mock.calls);
  expect(update.mock.calls[0].at(-1)).toMatchObject({
    gasLimit: 270000, type: 2, value: 0n, nonce: 9, maxFeePerGas: 1000000000n,
  });
  expect(update.staticCall.mock.invocationCallOrder[0]).toBeLessThan(update.mock.invocationCallOrder[0]);
});

test('estimates the merged update and simulates with the same rounded 20% margin and fees sent', async () => {
  const p = publisher();
  const update = p.contract.updateRiskProfile;
  update.estimateGas.mockResolvedValue(175001n);
  expect((await p.publish(one()))[0].status).toBe('success');
  expect(update.estimateGas).toHaveBeenCalledWith(...update.mock.calls[0].slice(0, 5));
  expect(update.staticCall.mock.calls).toEqual(update.mock.calls);
  expect(update.mock.calls[0].at(-1).gasLimit).toBe(210002);
});

test('a pending nonce halts this run before any signature, even if it resolves later', async () => {
  const p = publisher();
  p.provider.getTransactionCount.mockResolvedValueOnce(9).mockResolvedValueOnce(10);
  const rows = new Map([...one(), [address(2), record(2)]]);
  expect((await p.publish(rows)).map(r => r.status)).toEqual(['failed', 'failed']);
  expect(p.contract.updateRiskProfile).not.toHaveBeenCalled();
});

test.each([225001n, 300001n, 0n, null])('blocks unsafe or over-budget gas estimate %s', async estimate => {
  const p = publisher();
  const update = p.contract.updateRiskProfile;
  update.estimateGas.mockResolvedValue(estimate);
  expect((await p.publish(one()))[0]).toMatchObject({ status: 'failed', txHash: '' });
  expect(update).not.toHaveBeenCalled();
});

test.each(['getRiskProfile', 'MIN_UPDATE_INTERVAL', 'estimateGas'])('fail closed on an RPC error in %s', async method => {
  const p = publisher();
  const rpc = method === 'estimateGas' ? p.contract.updateRiskProfile.estimateGas : p.contract[method];
  rpc.mockRejectedValue(new Error('upstream unavailable'));
  expect((await p.publish(one()))[0]).toMatchObject({ status: 'failed', txHash: '' });
  expect(p.contract.updateRiskProfile).not.toHaveBeenCalled();
});

test.each(['timeout', 'reverted', 'missing event', 'post-state mismatch', 'broadcast unknown'])(
  '%s preserves the original intent across restart and stops later transactions', async failure => {
    const p = publisher();
    const send = p.contract.updateRiskProfile.getMockImplementation();
    p.contract.updateRiskProfile.mockImplementationOnce(async (...args) => {
      if (failure === 'broadcast unknown') throw new Error('lost RPC response');
      const tx = await send(...args);
      return { hash, wait: async () => {
        if (failure === 'timeout') throw new Error('timeout');
        const receipt = await tx.wait();
        if (failure === 'reverted') receipt.status = 0;
        if (failure === 'missing event') receipt.logs = [];
        if (failure === 'post-state mismatch') p.contract.getRiskProfile.mockResolvedValue(current());
        return receipt;
      } };
    });
    const rows = new Map([...one(), [address(2), record(2)]]);
    const results = await p.publish(rows);
    expect(results[0]).toMatchObject({ status: 'failed', txHash: failure === 'broadcast unknown' ? '' : hash });
    expect(p.contract.updateRiskProfile).toHaveBeenCalledTimes(1);
    const restarted = publisher();
    expect((await restarted.publish(one()))[0].status).toBe('failed');
    expect(restarted.contract.updateRiskProfile).not.toHaveBeenCalled();
  }
);

test('receipt and post-state confirmed once, identical input is skipped', async () => {
  const p = publisher();
  expect((await p.publish(one()))[0]).toMatchObject({
    status: 'success', txHash: hash, receiptBlock: 123, finalityVerified: false,
  });
  const submitted = await p.contract.updateRiskProfile.mock.results[0].value;
  expect(submitted.wait).toHaveBeenCalledWith(1, 120000);
  expect((await p.publish(one()))[0]).toMatchObject({ status: 'skipped', reason: 'unchanged' });
  expect(p.contract.updateRiskProfile).toHaveBeenCalledTimes(1);
});

test('a dry run requires neither signing nor RPC, even with a conflicting option', async () => {
  const { config } = require('../dist/src/config');
  config.fatf.dryRun = true;
  const p = publisher({ dryRun: false });
  config.fatf.dryRun = false;
  await p.initialize();
  expect((await p.publish(one()))[0].status).toBe('dry-run');
  expect(createKeyManager).not.toHaveBeenCalled();
  expect(p.contract.getRiskProfile).not.toHaveBeenCalled();
  expect(p.contract.updateRiskProfile.staticCall).not.toHaveBeenCalled();
  expect(p.contract.updateRiskProfile).not.toHaveBeenCalled();
});

test('weekly-only dry-run readiness does not need a key, queue or network', async () => {
  const p = publisher({ dryRun: true });
  await p.initialize();
  expect(await p.healthCheck()).toEqual({ healthy: true });
  expect(createKeyManager).not.toHaveBeenCalled();
  expect(await p.getAddress()).toBeUndefined();
});

const owner = '0x5F6Ae278e7a62E64F9F467a91B693f372b84a374';
const implementation = '0x3F2856D2C0Ed2FeBf6ae20AFfD488F2588bea817';
function sepoliaPublisher() {
  const p = publisher({ dryRun: false });
  p.signer.getAddress.mockResolvedValue(owner);
  p.provider.getNetwork = jest.fn(async () => ({ chainId: 11155111n }));
  p.provider.getStorage = jest.fn(async () => implementation);
  p.provider.getCode = jest.fn(async addr => addr === implementation ? '0x02' : '0x01');
  return p;
}

describe('keyless Sepolia read-only preview', () => {
  beforeEach(() => {
    Object.assign(config.fatf, { only: true, readOnly: true, dryRun: true });
    config.publisher.dryRun = true;
  });
  afterEach(() => {
    delete config.fatf.only;
    delete config.fatf.readOnly;
    config.fatf.dryRun = false;
    config.publisher.dryRun = false;
  });
  function preview() {
    const p = sepoliaPublisher();
    delete p.signer;
    return p;
  }

  test('simulates a merged update from the approved account without a signer, transaction or journal', async () => {
    const p = preview();
    await p.initialize();
    const update = p.contract.updateRiskProfile;
    const [planned] = await p.publish(one());
    expect(planned).toMatchObject({
      status: 'dry-run', txHash: '', tier: 'CRITICAL',
      preview: { riskScore: 100, tagCount: 3, estimatedGas: 225000, gasLimit: 270000, maximumWei: '270000000000000' },
    });
    const args = [address(1), 100, 4, [...current().tags, tag('country:IR')], true];
    expect(update.estimateGas).toHaveBeenCalledWith(...args, { from: owner });
    expect(update.staticCall).toHaveBeenCalledWith(...args, expect.objectContaining({
      from: owner, gasLimit: 270000, value: 0n, maxFeePerGas: 1000000000n,
    }));
    expect(createKeyManager).not.toHaveBeenCalled();
    expect(createClient).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
    expect(fs.readdirSync(config.fatf.stateDir)).toEqual([]);
  });

  test('a changed deployment blocks the whole preview before reading any profiles', async () => {
    const p = preview();
    p.provider.getStorage.mockResolvedValue('0x00');
    await expect(p.publish(one())).rejects.toThrow(/deployment changed/);
    expect(p.contract.getRiskProfile).not.toHaveBeenCalled();
    expect(p.contract.updateRiskProfile).not.toHaveBeenCalled();
  });

  test('a fallback preview shows that the classification could not be verified online', async () => {
    const p = preview();
    const input = { ...record(1), fatfLevel: 'none', iso2: 'BG', onlineVerified: false };
    const [result] = await p.publish(new Map([[input.address, input]]));
    expect(result).toMatchObject({ status: 'dry-run', preview: { onlineVerified: false } });
    expect(p.contract.updateRiskProfile).not.toHaveBeenCalled();
  });

  test.each(['ZZ', 'XX', 'EU', 'UK', 'CS', '00'])(
    'an unassigned country %s and placeholder name cannot overwrite confirmed labels',
    async iso2 => {
      const p = preview();
      p.contract.getRiskProfile.mockResolvedValue({
        ...current(), tags: [...current().tags, ...black.map(tag), tag('country:IR'), tag('entity:Known')],
      });
      const input = { ...record(1), iso2, fatfLevel: 'none', entityName: ' Unknown ' };
      expect((await p.publish(new Map([[input.address, input]])))[0]).toMatchObject({
        status: 'skipped', reason: 'unresolved',
      });
      expect(p.contract.getRiskProfile).not.toHaveBeenCalled();
      expect(p.contract.updateRiskProfile.estimateGas).not.toHaveBeenCalled();
    }
  );

  test('the scheduler stops on a verified FTM failure without falling back to unverified CSV', async () => {
    const legacy = jest.fn().mockResolvedValue([record(1)]);
    const publish = jest.fn();
    const scheduler = new FATFScheduler({
      fatfCollector: { collectOnline: async () => [] },
      openSanctions: { collectVerifiedFTM: async () => { throw Error('FTM rejected'); }, collectCryptoAddresses: legacy },
      publisher: { publish },
    });
    expect(await scheduler.runPipeline()).toMatchObject({ status: 'failed', published: 0 });
    expect(legacy).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
  });

  test('the scheduled preview labels a simulated fallback batch as unverified', async () => {
    const p = preview();
    const scheduler = new FATFScheduler({
      fatfCollector: { collectOnline: async () => [{ iso2: 'IR', listType: 'blacklist', riskTier: 'CRITICAL', onlineVerified: false }] },
      openSanctions: { collectVerifiedFTM: async () => ({ entries: [{
        countries: ['IR'], dataSource: 'OpenSanctions-OFAC-SDN', cryptoAddresses: [{ address: address(1) }],
      }] }) },
      publisher: p,
    });
    expect(await scheduler.runPipeline()).toMatchObject({ simulated: 1, published: 0, onlineVerified: false });
    expect(p.contract.updateRiskProfile).not.toHaveBeenCalled();
  });

  test.each([
    ['ir', '    '], ['I', ''], ['USA', '\u3000'], ['1R', 'bad\nname'], ['IR ', 'bad\u0085name'],
    ['伊朗', '\u0000'], ['RB\t', 'x'.repeat(25) + '\u007f'],
  ])('omits malformed country %j and invalid entity %j', async (iso2, entityName) => {
    const p = preview();
    const row = { ...record(1), iso2, entityName };
    expect((await p.publish(new Map([[row.address, row]])))[0]).toMatchObject({
      status: 'skipped', reason: 'unresolved',
    });
    expect(p.contract.getRiskProfile).not.toHaveBeenCalled();
    expect(p.contract.updateRiskProfile.estimateGas).not.toHaveBeenCalled();
  });

  test('keeps two uppercase letters and up to 24 whole UTF-8 bytes of a nonblank entity name', async () => {
    const p = preview();
    const row = { ...record(1), iso2: 'IR', entityName: '  示例实体名称测试长名  ' };
    const [result] = await p.publish(new Map([[row.address, row]]));
    expect(result.status).toBe('dry-run');
    expect(p.contract.updateRiskProfile.staticCall.mock.calls[0][3]).toEqual([
      ...current().tags, tag('country:IR'), tag('entity:示例实体名称测试'),
    ]);
  });

  test('reports an unchanged profile, an over-budget update and a failed simulation without submitting', async () => {
    const p = preview();
    p.contract.getRiskProfile.mockResolvedValueOnce({ ...current(), tags: [...current().tags, tag('country:IR')] });
    p.contract.updateRiskProfile.estimateGas.mockResolvedValueOnce(300001n);
    p.contract.updateRiskProfile.staticCall.mockRejectedValueOnce(new Error('revert'));
    const rows = new Map([1, 2, 3].map(i => [address(i), record(i)]));
    const results = await p.publish(rows);
    expect(results.map(r => r.status)).toEqual(['skipped', 'failed', 'failed']);
    expect(results[0].reason).toBe('unchanged');
    expect(results[1].error).toContain('360002');
    expect(results[2].error).toContain('preflight');
    expect(p.contract.updateRiskProfile).not.toHaveBeenCalled();
    expect(fs.readdirSync(config.fatf.stateDir)).toEqual([]);
  });
});

test('fee and priority fee can never exceed one gwei', async () => {
  for (const field of ['maxFeePerGas', 'maxPriorityFeePerGas']) {
    config.publisher[field] = '1.000000001';
    const p = publisher();
    try {
      expect((await p.publish(one()))[0].status).toBe('failed');
      expect(p.contract.updateRiskProfile).not.toHaveBeenCalled();
    } finally {
      delete config.publisher[field];
    }
  }
});

test('the isolated writer refuses other chains, registries and signers before granting readiness', async () => {
  config.fatf.only = true;
  config.fatf.chainWriteRedisUrl = 'redis://shared.invalid';
  try {
    expect(() => publisher({ chainId: 1 })).toThrow(/Sepolia/);
    expect(() => publisher({ registryAddress: address(2) })).toThrow(/Sepolia/);
    const p = publisher();
    createKeyManager.mockResolvedValueOnce({
      getAddress: async () => address(88), getSigner: async () => p.signer,
    });
    await expect(p.initialize()).rejects.toThrow(/signer/);
    expect(p.contract.updateRiskProfile).not.toHaveBeenCalled();
  } finally {
    delete config.fatf.only;
    delete config.fatf.chainWriteRedisUrl;
    createKeyManager.mockReset();
  }
});

describe('weekly-only shared chain lock', () => {
  const url = 'redis://shared.invalid/1';
  const key = 'fides:lock:chain:write';
  const rows = () => new Map([...one(), [address(2), record(2)]]);
  let redis;
  let holder;

  beforeEach(() => {
    Object.assign(config.fatf, { only: true, chainWriteRedisUrl: url });
    holder = null;
    redis = {
      isOpen: true, on: jest.fn(), connect: jest.fn(), quit: jest.fn(),
      set: jest.fn(async (_, token) => {
        if (holder) return null;
        holder = token;
        return 'OK';
      }),
      eval: jest.fn(async (script, { arguments: [token] }) => {
        if (holder !== token) return 0;
        if (script.includes('"del"')) holder = null;
        return 1;
      }),
    };
    createClient.mockReturnValue(redis);
  });
  afterEach(() => {
    delete config.fatf.only;
    delete config.fatf.chainWriteRedisUrl;
  });

  test('missing lock configuration blocks signer initialization', () => {
    delete config.fatf.chainWriteRedisUrl;
    expect(() => sepoliaPublisher()).toThrow(/CHAIN_WRITE_REDIS_URL/);
    expect(createKeyManager).not.toHaveBeenCalled();
  });

  function withManager(managerAddress, signerAddress) {
    const p = sepoliaPublisher();
    p.signer.getAddress.mockResolvedValue(signerAddress);
    p.contract.connect = jest.fn(() => p.contract);
    p.contract.ORACLE_ROLE = jest.fn(async () => hash);
    p.contract.hasRole = jest.fn(async () => true);
    createKeyManager.mockResolvedValueOnce({
      getAddress: async () => managerAddress, getSigner: async () => p.signer,
    });
    return p;
  }

  test('the approved lowercase KMS address passes both startup and per-update checks', async () => {
    const p = withManager(owner.toLowerCase(), owner.toLowerCase());
    await p.initialize();
    expect(p.contract.hasRole).toHaveBeenCalledWith(hash, owner);
    expect((await p.publish(one()))[0].status).toBe('success');
    expect(p.provider.getTransactionCount).toHaveBeenCalledWith(owner, 'pending');
    expect(p.contract.updateRiskProfile).toHaveBeenCalledTimes(1);
  });

  const invalidChecksum = owner.replace('5F6', '5f6');
  test('an incorrectly checksummed Sepolia registry is rejected even if all digits match', () => {
    const registryAddress = '0x953F985f38f94d6159c0600d1f15D543895cE896';
    expect(() => publisher({ registryAddress })).toThrow(/checksum|Sepolia/);
    expect(() => publisher({ registryAddress: registryAddress.toLowerCase() })).not.toThrow();
  });

  test.each([[invalidChecksum, owner], [owner, invalidChecksum]])(
    'a bad checksum from either the manager or signer fails startup', async (managerAddress, signerAddress) => {
      const p = withManager(managerAddress, signerAddress);
      await expect(p.initialize()).rejects.toThrow(/checksum|signer/);
      expect(p.contract.hasRole).not.toHaveBeenCalled();
    }
  );

  test('an invalid mixed-case signer after startup prevents simulation and send', async () => {
    const p = withManager(owner, owner);
    await p.initialize();
    p.signer.getAddress.mockResolvedValue(invalidChecksum);
    expect((await p.publish(one()))[0].status).toBe('failed');
    expect(p.contract.updateRiskProfile.staticCall).not.toHaveBeenCalled();
    expect(p.contract.updateRiskProfile).not.toHaveBeenCalled();
  });

  test.each([false, undefined])('unverified FATF data (%s) cannot change a live profile', async onlineVerified => {
    const p = sepoliaPublisher();
    const input = { ...record(1), fatfLevel: 'none', iso2: 'BG', onlineVerified };
    const [result] = await p.publish(new Map([[input.address, input]]));
    expect(result).toMatchObject({ status: 'failed', error: expect.stringMatching(/online verification/) });
    expect(redis.set).not.toHaveBeenCalled();
    expect(p.contract.updateRiskProfile).not.toHaveBeenCalled();
    expect(fs.readdirSync(config.fatf.stateDir)).toEqual([]);
  });

  test.each(['busy', 'offline'])('a %s lock stops the run before reading a profile or sending', async reason => {
    if (reason === 'busy') holder = 'daily-sync';
    else redis.connect.mockRejectedValue(new Error('offline'));
    const p = sepoliaPublisher();
    expect((await p.publish(rows())).map(r => r.status)).toEqual(['failed', 'failed']);
    expect(createClient).toHaveBeenCalledTimes(1);
    expect(p.contract.getRiskProfile).not.toHaveBeenCalled();
    expect(p.contract.updateRiskProfile).not.toHaveBeenCalled();
    expect(redis.eval).not.toHaveBeenCalled();
  });

  test('holds the daily key through read-back and renews only its own token immediately before send', async () => {
    const p = sepoliaPublisher();
    const update = p.contract.updateRiskProfile;
    expect((await p.publish(one()))[0].status).toBe('success');
    expect(createClient).toHaveBeenCalledWith(expect.objectContaining({
      url, disableOfflineQueue: true, socket: expect.objectContaining({ reconnectStrategy: false }),
    }));
    const [, token, options] = redis.set.mock.calls[0];
    expect(redis.set).toHaveBeenCalledWith(key, expect.any(String), { NX: true, EX: expect.any(Number) });
    expect(redis.eval).toHaveBeenNthCalledWith(1, expect.stringContaining('"expire"'),
      { keys: [key], arguments: [token, String(options.EX)] });
    expect(redis.eval).toHaveBeenNthCalledWith(2, expect.stringContaining('"del"'),
      { keys: [key], arguments: [token] });
    const steps = [redis.set.mock.invocationCallOrder[0], p.contract.getRiskProfile.mock.invocationCallOrder[0],
      update.staticCall.mock.invocationCallOrder[0], redis.eval.mock.invocationCallOrder[0],
      update.mock.invocationCallOrder[0], p.contract.getRiskProfile.mock.invocationCallOrder[1],
      redis.eval.mock.invocationCallOrder[1], redis.quit.mock.invocationCallOrder[0]];
    expect(steps).toEqual([...steps].sort((a, b) => a - b));
    expect(holder).toBeNull();
    expect(fs.readdirSync(config.fatf.stateDir)).toEqual([]);
  });

  test('releases on skip and preflight exception before locking the next address', async () => {
    const p = sepoliaPublisher();
    p.contract.getRiskProfile.mockResolvedValueOnce({ ...current(), isSanctioned: false });
    p.contract.updateRiskProfile.staticCall.mockRejectedValueOnce(new Error('revert'));
    const inputs = rows().set(address(3), record(3));
    expect((await p.publish(inputs)).map(r => r.status)).toEqual(['skipped', 'failed', 'success']);
    expect(holder).toBeNull();
    expect(p.contract.updateRiskProfile).toHaveBeenCalledTimes(1);
    expect(redis.set).toHaveBeenCalledTimes(3);
    expect(redis.quit).toHaveBeenCalledTimes(1);
  });

  test('an implementation change during the second simulation stops this run before another send', async () => {
    const p = sepoliaPublisher();
    const update = p.contract.updateRiskProfile;
    update.staticCall.mockResolvedValueOnce(undefined).mockImplementationOnce(async () => {
      p.provider.getStorage.mockResolvedValueOnce('0x00');
    });
    const inputs = rows().set(address(3), record(3));
    const results = await p.publish(inputs);
    expect(results.map(r => r.status)).toEqual(['success', 'failed', 'failed']);
    expect(results[1].error).toMatch(/deployment changed/);
    expect(update).toHaveBeenCalledTimes(1);
    expect(holder).toBeNull();
    expect(fs.readdirSync(config.fatf.stateDir)).toEqual([]);
  });

  test.each(['before send', 'after send'])('watchdog loss %s cannot be undone by a later Redis recovery', async when => {
    jest.useFakeTimers();
    try {
      const p = sepoliaPublisher();
      const update = p.contract.updateRiskProfile;
      const loseLease = async () => {
        redis.eval.mockResolvedValueOnce(0);
        await jest.advanceTimersByTimeAsync(10000);
      };
      if (when === 'before send') update.staticCall.mockImplementationOnce(loseLease);
      else {
        const send = update.getMockImplementation();
        update.mockImplementationOnce(async (...args) => {
          await loseLease();
          return send(...args);
        });
      }
      const results = await p.publish(rows());
      expect(results.map(r => r.status)).toEqual(['failed', 'failed']);
      expect(update).toHaveBeenCalledTimes(when === 'before send' ? 0 : 1);
      expect((await p.healthCheck()).healthy).toBe(false);
    } finally {
      jest.useRealTimers();
    }
  });

  test.each(['confirmed', 'rejected', 'lost'])(
    'release waits for an in-flight watchdog renewal that is %s', async outcome => {
      jest.useFakeTimers();
      try {
        const p = sepoliaPublisher();
        let resolveRenewal, rejectRenewal, started;
        const renewal = new Promise((resolve, reject) => {
          resolveRenewal = resolve;
          rejectRenewal = reject;
        });
        const inFlight = new Promise(resolve => { started = resolve; });
        const update = p.contract.updateRiskProfile;
        const send = update.getMockImplementation();
        update.mockImplementationOnce(async (...args) => {
          // The pre-send extension succeeded. Keep the next timer's request
          // outstanding while the receipt and profile read-back complete.
          redis.eval.mockImplementationOnce(() => renewal);
          await jest.advanceTimersByTimeAsync(10000);
          started();
          return send(...args);
        });
        const publishing = p.publish(rows());
        await inFlight;
        await jest.advanceTimersByTimeAsync(0);
        const holderDuringRenewal = holder;
        if (outcome === 'rejected') rejectRenewal(new Error('renewal response lost'));
        else resolveRenewal(outcome === 'confirmed' ? 1 : 0);
        const results = await publishing;
        const ok = outcome === 'confirmed';
        expect(results.map(r => r.status)).toEqual(ok ? ['success', 'success'] : ['failed', 'failed']);
        expect(holderDuringRenewal).not.toBeNull();
        expect(holder).toBeNull();
        expect(update).toHaveBeenCalledTimes(ok ? 2 : 1);
        expect(fs.existsSync(path.join(config.fatf.stateDir, 'pending.jsonl'))).toBe(!ok);
      } finally {
        jest.useRealTimers();
      }
    }
  );

  test.each(['before send', 'after send', 'release error'])(
    'loss %s fails the whole run and leaves a durable halt across restart', async when => {
      const p = sepoliaPublisher();
      const update = p.contract.updateRiskProfile;
      if (when === 'before send') update.staticCall.mockImplementation(() => { holder = 'daily-sync'; });
      else {
        const send = update.getMockImplementation();
        update.mockImplementation(async (...args) => {
          if (when === 'after send') holder = 'daily-sync';
          else redis.eval.mockRejectedValueOnce(new Error('Redis unavailable'));
          return send(...args);
        });
      }
      const results = await p.publish(rows());
      expect(results.map(r => r.status)).toEqual(['failed', 'failed']);
      expect(results[0].txHash).toBe(when === 'before send' ? '' : hash);
      expect(update).toHaveBeenCalledTimes(when === 'before send' ? 0 : 1);
      if (when !== 'release error') expect(holder).toBe('daily-sync');
      holder = null;
      const restarted = sepoliaPublisher();
      expect((await restarted.healthCheck()).healthy).toBe(false);
      expect((await restarted.publish(one()))[0].status).toBe('failed');
      expect(restarted.contract.updateRiskProfile).not.toHaveBeenCalled();
    }
  );
});

test('a run cannot exceed 0.05 ETH', async () => {
  const saved = { ...config.fatf };
  const previousCap = config.publisher.gasLimit;
  try {
    config.publisher.gasLimit = 500000;
    config.fatf.gasLimit = 500000;
    const p = publisher();
    p.contract.updateRiskProfile.estimateGas.mockResolvedValue(416666n);
    const rows = new Map(Array.from({ length: 101 }, (_, i) => [address(i + 1), record(i + 1)]));
    const results = await p.publish(rows);
    expect(results.filter(r => r.status === 'success')).toHaveLength(100);
    expect(results[100].error).toContain('budget');
    expect(p.contract.updateRiskProfile).toHaveBeenCalledTimes(100);
  } finally {
    Object.assign(config.fatf, saved);
    config.publisher.gasLimit = previousCap;
  }
});

async function run(statuses, rewrite = rows => rows) {
  const rows = statuses.map((status, i) => ({ address: address(i + 1), status }));
  const scheduler = new FATFScheduler({
    fatfCollector: { collectOnline: async () => [] },
    openSanctions: { collectVerifiedFTM: async () => ({ entries: [record(1)] }) },
    enricher: { enrich: () => new Map(rows.map((r, i) => [r.address, record(i + 1)])) },
    publisher: { publish: async () => rewrite(rows) },
  });
  return scheduler.runPipeline();
}

test('a batch with 117 failures and 10 skips is reported as failed', async () => {
  const report = await run([...Array(117).fill('failed'), ...Array(10).fill('skipped')]);
  expect(report).toMatchObject({ status: 'failed', published: 0, failed: 117, skipped: 10, simulated: 0 });
  expect(report.error).toContain('117');
});

test('separates confirmed, failed, skipped and simulated results', async () => {
  expect(await run(['success', 'failed', 'skipped', 'dry-run'])).toMatchObject({
    status: 'failed', published: 1, failed: 1, skipped: 1, simulated: 1,
  });
  expect(await run(['success'])).toMatchObject({ status: 'success', published: 1 });
  expect(await run(['dry-run'])).toMatchObject({ status: 'success', published: 0, simulated: 1 });
  expect(await run(['skipped'])).toMatchObject({ status: 'skipped', published: 0 });
});

test('incomplete, extra or duplicate results cannot be a successful weekly run', async () => {
  for (const rewrite of [r => r.slice(1), r => [...r, r[0]], r => [r[0], r[0]]]) {
    const report = await run(['success', 'success'], rewrite);
    expect(report.status).toBe('failed');
    expect(report.error).toContain('do not match');
  }
});
