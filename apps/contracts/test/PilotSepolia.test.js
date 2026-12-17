'use strict';

const { expect } = require('chai');
const e = require('ethers');
const fs = require('node:fs');
const path = require('node:path');
const { plan, policy, checkContext } = require('../scripts/lib/pilot-sepolia.cjs');

// Import no live sync process, Redis client or credential. Cross-check the published allowlist.
const permissions = fs.readFileSync(
  path.join(__dirname, '../../../data-sync/src/sepoliaPermissions.js'),
  'utf8'
);
const owner = permissions.match(/const OWNER = '([^']+)'/)[1];
const {
  ComplianceEngine: diamond,
  RiskRegistry: registry,
  MerkleRiskRegistry: roots,
} = require('../../../packages/config/deployments.json').networks.sepolia.current;
const env = { PILOT_DEPLOYER: owner, PILOT_START_NONCE: '49' };
const simulated = Array.from({ length: 7 }, (_, i) => e.getAddress(e.toBeHex(i + 1000, 20)));
const [verifier, payer, issuer, pauser, ...witnesses] = simulated;

const submitEnv = {
  ...env,
  GITHUB_ACTIONS: 'true',
  GITHUB_REPOSITORY: 'FintechGuy71/FidesOrigin',
  GITHUB_WORKFLOW_REF:
    'FintechGuy71/FidesOrigin/.github/workflows/deploy-pilot-sepolia.yml@refs/heads/main',
  GITHUB_EVENT_NAME: 'workflow_dispatch',
  GITHUB_REF: 'refs/heads/main',
  GITHUB_RUN_ATTEMPT: '1',
  CONFIRM_DEPLOY: '11155111',
  PILOT_CONFIRM: 'CREATE_FROZEN_PILOT',
};

function network(options = {}) {
  const calls = [];
  const rpc = async (method, params = []) => {
    calls.push([method, ...params]);
    const [arg, tag] = params;
    switch (method) {
      case 'eth_chainId':
        return e.toQuantity(options.chain ?? 11155111);
      case 'eth_getBalance':
        return e.toQuantity(options.balance ?? e.parseEther('0.01'));
      case 'eth_getBlockByNumber':
        return {
          baseFeePerGas: e.toQuantity(options.base ?? 1473099n),
          gasLimit: e.toQuantity(options.blockGas ?? 200000000),
        };
      case 'eth_getCode':
        return arg === owner || (![diamond, registry, roots].includes(arg) && !options.collision)
          ? '0x'
          : '0x1234';
      case 'eth_getTransactionCount': {
        if (arg === owner)
          return e.toQuantity((tag === 'pending' ? options.pending : options.nonce) ?? 49);
        return '0x0';
      }
      case 'eth_call': {
        if (arg.to === diamond) return e.zeroPadValue(options.risk ?? registry, 32);
        if (!arg.to) return runtime(0, policy(env), {});
        throw new Error('unexpected call');
      }
      case 'eth_estimateGas':
        if (params.length === 3) {
          if (options.overrideError) throw options.overrideError;
          return e.toQuantity(options.estimateAsset ?? 23137017);
        }
        return e.toQuantity(options.estimate ?? 3626141);
      default:
        throw new Error('unexpected ' + method);
    }
  };
  return { rpc, calls };
}
async function refused(run, message) {
  const error = await run.then(
    () => null,
    (error) => error
  );
  expect(error?.message).to.equal(message);
}

describe('Sepolia frozen pilot deployment', function () {
  it('retries only transient read failures, never submissions, invalid data or mismatched responses', async function () {
    const { transport } = require('../scripts/deploy-pilot-sepolia.js');
    const { rejects } = require('node:assert/strict');
    const call = async (method, responses, expectedCalls, error) => {
      let count = 0;
      const rpc = transport(
        'https://example.invalid',
        true,
        async () => {
          const item = responses[count++];
          if (item instanceof Error) throw item;
          if (typeof item === 'number') return new Response(null, { status: item });
          return Response.json(item);
        },
        async () => {}
      );
      if (error) await rejects(rpc(method, []), error);
      else expect(await rpc(method, [])).to.equal('0xaa36a7');
      expect(count).to.equal(expectedCalls);
    };
    const valid = { jsonrpc: '2.0', id: 1, result: '0xaa36a7' };
    await call('eth_chainId', [429, 502, valid], 3);
    await call('eth_chainId', [new Error('offline'), valid], 2);
    await call('eth_chainId', [503, 503, 503, valid], 3, /RPC unavailable/);
    await call('eth_chainId', [403, valid], 1, /RPC unavailable/);
    await call('eth_chainId', [{ ...valid, id: 2 }, valid], 1, /invalid RPC response/);
    await call('eth_sendRawTransaction', [503, valid], 1, /RPC unavailable/);
    await call('eth_sendRawTransaction', [new Error('offline'), valid], 1, /RPC unavailable/);
  });

  it('independently reconstructs type-2 transaction hashes and senders before accepting RPC rows', function () {
    const { authenticatedTransaction } = require('../scripts/deploy-pilot-sepolia.js');
    // Fixed mathematical inputs, no wallet or signing operation. The oracle uses typed RLP.
    const fields = [
      e.toBeHex(11155111),
      '0x',
      e.toBeHex(2000000),
      e.toBeHex(250000000),
      e.toBeHex(5000000),
      '0x',
      '0x',
      '0x00',
      [],
    ];
    const digest = (values) => e.keccak256(e.concat(['0x02', e.encodeRlp(values)]));
    const hash = digest([...fields, '0x', '0x01', '0x02']);
    const from = e.recoverAddress(digest(fields), { r: '0x01', s: '0x02', v: 27 });
    const row = {
      chainId: fields[0],
      type: '0x2',
      nonce: '0x0',
      maxPriorityFeePerGas: fields[2],
      maxFeePerGas: fields[3],
      gas: fields[4],
      to: null,
      value: '0x0',
      input: '0x00',
      accessList: [],
      hash,
      from,
      r: '0x1',
      s: '0x2',
      v: '0x0',
    };
    for (const fields of [{}, { v: '0x1b' }, { v: undefined, yParity: '0x0' }]) {
      const verified = authenticatedTransaction({ ...row, ...fields }, hash);
      expect(verified).to.include({ from, hash, signatureVerified: true });
      for (const field of ['r', 's', 'v', 'yParity']) expect(verified).not.to.have.property(field);
    }
    for (const changed of [
      { from: owner },
      { hash: e.ZeroHash },
      { input: '0xab' },
      { r: undefined },
      { s: '0x3' },
      { yParity: '0x1' },
      { v: '0x2' },
      { value: '0x1' },
    ])
      expect(() =>
        authenticatedTransaction({ ...row, ...changed, signatureVerified: true }, hash)
      ).to.throw('transaction signature mismatch');
    expect(() => authenticatedTransaction(row, e.ZeroHash)).to.throw(
      'transaction signature mismatch'
    );
  });

  it('only normalizes exactly 64 bare hex digits before applying the existing signer policy', function () {
    const { deployerKey } = require('../scripts/deploy-pilot-sepolia.js');
    const sample = 'A5'.repeat(32);
    expect(deployerKey(sample)).to.equal('0x' + sample);
    expect(deployerKey('0x' + sample)).to.equal('0x' + sample);
    for (const bad of [sample + '1', sample.slice(1), sample + ' ', '0'.repeat(64), 'Z'.repeat(64)])
      expect(() => deployerKey(bad)).to.throw();
  });

  it('defers only unsupported overrides while refusing failed or over-budget asset simulation', async function () {
    const { run } = require('../scripts/deploy-pilot-sepolia.js');
    const unsupported = Object.assign(new Error('too many arguments'), { code: -32602 });
    const summary = await run(['--plan'], env, network({ overrideError: unsupported }).rpc);
    expect(summary.deferred).to.deep.equal(['PilotAsset']);
    await refused(
      run(['--plan'], env, network({ estimateAsset: 30000001 }).rpc),
      'gas estimate exceeds limit'
    );
    await refused(
      run(['--plan'], env, network({ overrideError: new Error('reverted') }).rpc),
      'reverted'
    );
  });
  it('reads a single finalized anchor, waits without falling back to latest, then pins all checks', async function () {
    const { recover } = require('../scripts/lib/pilot-sepolia.cjs');
    const waiting = receipts({ finalized: '0xf9' });
    const partial = await recover(waiting.record, waiting.hashes, waiting.rpc, true);
    expect(partial.status).to.equal('awaiting-finality');
    expect(
      waiting.calls.some(([method, arg]) => method === 'eth_getBlockByNumber' && arg === 'latest')
    ).to.equal(false);
    const complete = receipts({ finalized: '0xfa' });
    const report = await recover(complete.record, complete.hashes, complete.rpc, true);
    expect(report).to.include({
      status: 'verified-frozen',
      finality: 'finalized',
      block: '0xfa',
      blockHash: e.id('fixture block'),
    });
    const reads = complete.calls.filter(
      ([method]) => method === 'eth_call' || method === 'eth_getCode'
    );
    expect(reads.every(([, _, tag]) => tag === '0xfa')).to.equal(true);
    expect(
      complete.calls.filter(
        ([method, arg]) => method === 'eth_getBlockByNumber' && arg === 'finalized'
      )
    ).to.have.length(1);
  });
  it('executes both pinned constructors with eth_call on an empty in-process EDR chain', async function () {
    this.timeout(30000);
    const hre = (await import('hardhat')).default;
    const local = hre.config.networks.hardhat;
    expect(local.type).to.equal('edr-simulated');
    expect(local.forking?.enabled).not.to.equal(true);
    const conn = await hre.network.create({ network: 'hardhat', override: { chainId: 11155111 } });
    try {
      expect(conn.networkConfig.type).to.equal('edr-simulated');
      expect(conn.networkConfig.forking?.enabled).not.to.equal(true);
      const read = (method, params) => conn.provider.request({ method, params });
      const scope = policy(env);
      const { transactions } = plan(scope, simulated);
      const returnsAddress = (address) => '0x73' + address.slice(2) + '60005260206000f3';
      const overrides = {
        [diamond]: { code: returnsAddress(registry) },
        [registry]: { code: '0x00' },
        [roots]: { code: '0x00' },
      };
      for (const [i, tx] of transactions.entries()) {
        overrides[owner] = {
          balance: e.toQuantity(e.parseEther('0.01')),
          nonce: e.toQuantity(tx.nonce),
        };
        const request = {
          from: owner,
          data: tx.data,
          gas: e.toQuantity(8000000),
          nonce: e.toQuantity(tx.nonce),
          value: '0x0',
        };
        const code = await read('eth_call', [request, 'latest', overrides]);
        expect(e.keccak256(code)).to.equal(e.keccak256(runtime(i, scope, {})));
        if (i === 0) {
          overrides[scope.addresses[0]] = {
            code,
            nonce: '0x1',
            stateDiff: { [e.ZeroHash]: e.toBeHex((1n << 160n) | BigInt(verifier), 32) },
          };
          for (const [fn, expected] of [
            ['verifier()', BigInt(verifier)],
            ['verifierEpoch()', 1n],
          ]) {
            const value = await read('eth_call', [
              { to: scope.addresses[0], data: e.id(fn).slice(0, 10) },
              'latest',
              overrides,
            ]);
            expect(BigInt(value)).to.equal(expected);
          }
        }
        expect(await read('eth_getCode', [scope.addresses[i], 'latest'])).to.equal('0x');
      }
    } finally {
      await conn.close();
    }
  });
  it('defaults to keyless dry run and never accesses the signing environment for reads', async function () {
    const { run } = require('../scripts/deploy-pilot-sepolia.js');
    const noSigner = {
      ...env,
      get ADMIN_PRIVATE_KEY() {
        throw new Error('key access');
      },
    };
    const { calls, rpc } = network();
    const summary = await run([], noSigner, rpc);
    expect(summary).to.include({
      status: 'planned',
      chainId: 11155111,
      maximumWei: String(e.parseEther('0.00875')),
    });
    expect(summary.addresses).to.deep.equal(policy(env).addresses);
    expect(summary.estimatedGas).to.deep.equal({
      PilotEligibility: '3626141',
      PilotAsset: '23137017',
    });
    expect(summary.deferred).to.deep.equal([]);
    const [first, second] = calls.filter(([method]) => method === 'eth_estimateGas');
    expect(second[1]).to.include({ nonce: e.toQuantity(50), gas: e.toQuantity(30000000) });
    expect(second[2]).to.equal('latest');
    expect(second[3][owner]).to.deep.equal({ nonce: e.toQuantity(50) });
    expect(second[3][summary.addresses[0]]).to.deep.equal({
      code: runtime(0, policy(env), {}),
      nonce: '0x1',
      stateDiff: {
        [e.ZeroHash]: e.toBeHex((1n << 160n) | BigInt('0x' + first[1].data.slice(-40)), 32),
      },
    });
    expect(JSON.stringify(summary)).not.to.contain(owner);
    expect(calls.some(([method]) => method.startsWith('eth_send'))).to.equal(false);
    await refused(run(['--submit'], noSigner, rpc), 'unapproved workflow');
    await refused(run(['--recover', '--submit'], noSigner, rpc), 'invalid mode');
    await refused(run(['--plan'], noSigner, network({ pending: 50 }).rpc), 'nonce mismatch');
  });

  it('syncs only the original hash before any send and opens no signing interface on recovery', async function () {
    const { run, journal, withRecordedHash } = require('../scripts/deploy-pilot-sepolia.js');
    const os = require('node:os');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fo-frozen-journal-'));
    const { record, hashes, rpc } = receipts();
    try {
      const log = journal(dir);
      log.begin(record);
      expect(() => log.begin(record)).to.throw();
      let attempts = 0;
      const lost = async () => {
        attempts++;
        expect(log.read().hashes).to.deep.equal([hashes[0]]);
        throw new Error('response lost');
      };
      const emitted = [];
      await refused(
        withRecordedHash(log, 0, hashes[0], (x) => emitted.push(x), lost),
        'response lost'
      );
      expect(emitted[0].hash).to.equal(hashes[0]);
      await withRecordedHash(log, 0, hashes[0], () => {}, lost).catch(() => {});
      expect(attempts).to.equal(1);
      const noKey = {
        PILOT_JOURNAL_DIR: dir,
        get ADMIN_PRIVATE_KEY() {
          throw new Error('key access');
        },
      };
      expect((await run(['--recover'], noKey, rpc)).status).to.equal('incomplete');
      await withRecordedHash(
        log,
        1,
        hashes[1],
        () => {},
        async () => hashes[1]
      );
      expect((await run(['--recover'], noKey, rpc)).status).to.equal('verified-frozen');
      log.complete(await run(['--recover'], noKey, rpc));
      noKey.PILOT_REQUIRE_FINALIZED = 'true';
      expect(
        (await run(['--recover'], noKey, receipts({ finalized: '0xfb' }).rpc)).finality
      ).to.equal('finalized');
      for (const file of fs.readdirSync(dir)) {
        const contents = fs.readFileSync(path.join(dir, file), 'utf8');
        expect(contents).not.to.match(
          /private|"signature"|serialized|"raw"|mnemonic|"(r|s|v|yParity)":/i
        );
        for (const address of simulated) expect(contents).not.to.contain(address);
      }
    } finally {
      for (const file of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir, file));
      fs.rmdirSync(dir);
    }
  });
  it('recovers only original receipts and verifies runtime, constructor, balances and both frozen denials', async function () {
    const { recover } = require('../scripts/lib/pilot-sepolia.cjs');
    const { rpc, record, hashes, calls } = receipts();
    const result = await recover(record, hashes, rpc);
    expect(result).to.include({
      status: 'verified-frozen',
      frozen: true,
      transfers: 0,
      payerBalance: '1000',
      remaining: '120',
    });
    expect(result.denials).to.deep.equal({ expired: 'Inactive', unsigned: 'Inactive' });
    expect(result.paidWei).to.equal(String(2n * 510000n * 25000001n));
    for (const [i, entry] of result.contracts.entries()) {
      expect(entry).to.include({
        blockHash: e.id('fixture block'),
        gasUsed: '510000',
        effectiveGasPrice: '25000001',
        paidWei: String(510000n * 25000001n),
        signatureVerified: true,
        nonce: 49 + i,
        dataHash: record.targets[i].dataHash,
      });
    }
    expect(calls.some(([method]) => method.startsWith('eth_send'))).to.equal(false);
    for (const [options, message] of [
      [{ status: '0x0' }, 'creation failed'],
      [{ code: true }, 'runtime mismatch'],
      [{ immutable: true }, 'immutable mismatch'],
      [{ wrongTarget: true }, 'unexpected receipt'],
      [{ nonce: '0xff' }, 'transaction mismatch'],
      [{ alterData: true }, 'transaction mismatch'],
      [{ value: '0x1' }, 'transaction mismatch'],
      [{ unfrozen: true }, 'state mismatch'],
      [{ wrongRevert: true }, 'expected Inactive'],
      [{ permitted: true }, 'expected Inactive'],
      [{ wrongBalance: true }, 'state mismatch'],
      [{ wrongBlock: true }, 'receipt block changed'],
      [{ unsigned: true }, 'transaction signature mismatch'],
    ]) {
      const mock = receipts(options);
      await refused(recover(mock.record, mock.hashes, mock.rpc), message);
    }
  });

  it('keeps partial and unmined recovery explicit and never requests a new transaction', async function () {
    const { recover } = require('../scripts/lib/pilot-sepolia.cjs');
    const { rpc, record, hashes } = receipts();
    expect((await recover(record, [hashes[0]], rpc)).status).to.equal('incomplete');
    expect((await recover(record, hashes, receipts({ pending: true }).rpc)).status).to.equal(
      'unconfirmed'
    );
    await refused(recover({ ...record, start: 50 }, hashes, rpc), 'invalid journal');
  });
  it('accepts only the first approved dispatch on main and a pinned public deployer', function () {
    expect(() => checkContext(submitEnv)).not.to.throw();
    for (const field of Object.keys(submitEnv).filter(
      (field) => !field.startsWith('PILOT_START') && field !== 'PILOT_DEPLOYER'
    )) {
      expect(() => checkContext({ ...submitEnv, [field]: 'unexpected' })).to.throw(
        'unapproved workflow'
      );
    }
    expect(() => policy({ ...env, PILOT_DEPLOYER: payer })).to.throw('unexpected deployer');
    for (const nonce of ['', '-1', '03', '3.0', '1e6', '9007199254740991', undefined])
      expect(() => policy({ ...env, PILOT_START_NONCE: nonce })).to.throw('invalid expected nonce');
    expect(() => plan(policy(env), [owner, ...simulated.slice(1)])).to.throw(
      'invalid synthetic roles'
    );
  });

  it('stops before any signing on network, registry, nonce, fees, balance, gas or address drift', async function () {
    const { preflight } = require('../scripts/lib/pilot-sepolia.cjs');
    const scope = policy(env);
    const { transactions } = plan(scope, simulated);
    for (const [opts, reason] of [
      [{ chain: 1 }, 'unexpected chain'],
      [{ risk: payer }, 'registry changed'],
      [{ pending: 50 }, 'nonce mismatch'],
      [{ nonce: 48 }, 'nonce mismatch'],
      [{ balance: e.parseEther('0.00875') - 1n }, 'insufficient balance'],
      [{ blockGas: 29999999 }, 'block gas limit too low'],
      [{ base: 2000000000n }, 'base fee too high'],
      [{ collision: true }, 'CREATE address occupied'],
      [{ estimate: 5000001 }, 'gas estimate exceeds limit'],
    ]) {
      const { rpc, calls } = network(opts);
      await refused(preflight(scope, transactions, 0, rpc), reason);
      expect(calls.some(([method]) => method.startsWith('eth_send'))).to.equal(false);
    }
    const { rpc, calls } = network();
    await preflight(scope, transactions, 0, rpc);
    const estimates = calls.filter(([method]) => method === 'eth_estimateGas');
    expect(estimates).to.have.length(1);
    expect(estimates[0][1]).to.include({ from: owner, value: '0x0', data: transactions[0].data });
    expect(estimates[0][1]).not.to.have.property('to');
  });
  it('rebuilds exactly two CREATE transactions from pinned bytecode, addresses and nonce', function () {
    const scope = policy(env);
    const { transactions, record } = plan(scope, simulated);
    expect(transactions).to.have.length(2);
    const eligibility = e.getCreateAddress({ from: owner, nonce: 49 });
    const asset = e.getCreateAddress({ from: owner, nonce: 50 });
    const args = [[verifier], [diamond, roots, eligibility, payer, issuer, pauser, witnesses]];
    let total = 0n;
    for (const [i, tx] of transactions.entries()) {
      const name = ['PilotEligibility', 'PilotAsset'][i];
      const artifact = require('../artifacts/contracts/pilot/' + name + '.sol/' + name + '.json');
      const expectedData = e.concat([
        artifact.bytecode,
        new e.Interface(artifact.abi).encodeDeploy(args[i]),
      ]);
      expect(tx).to.include({
        type: 2,
        maxFeePerGas: 250000000n,
        maxPriorityFeePerGas: 2000000n,
        gasLimit: [5000000n, 30000000n][i],
        chainId: 11155111n,
        nonce: 49 + i,
        to: null,
        value: 0n,
        data: expectedData,
      });
      expect(record.targets[i]).to.include({
        name,
        address: [eligibility, asset][i],
        dataHash: e.keccak256(expectedData),
      });
      total += tx.gasLimit * tx.maxFeePerGas;
    }
    expect(total).to.be.greaterThan(0n);
    expect(total <= e.parseEther('0.01')).to.equal(true);
    for (const value of simulated) expect(JSON.stringify(record)).not.to.contain(value);
    expect(JSON.stringify(record)).not.to.contain('bytecode');
  });
});
// Synthetic RPC responses use the compiler artifact's own immutable references and ABI.
// They require no provider, account key, signature or live transaction.
function runtime(index, scope, options) {
  const name = ['PilotEligibility', 'PilotAsset'][index];
  const artifact = require('../artifacts/contracts/pilot/' + name + '.sol/' + name + '.json');
  const bytes = e.getBytes(artifact.deployedBytecode);
  const short = (s) => e.concat([e.zeroPadBytes(e.toUtf8Bytes(s), 31), e.toBeHex(s.length, 1)]);
  const domain = {
    chainId: 11155111,
    name: 'FidesOrigin Pilot',
    version: '1',
    verifyingContract: scope.addresses[1],
  };
  const words =
    index === 0
      ? [owner]
      : [
          e.TypedDataEncoder.hashDomain(domain),
          e.toBeHex(11155111),
          scope.addresses[1],
          e.id(domain.name),
          e.id('1'),
          short(domain.name),
          short('1'),
          diamond,
          registry,
          roots,
          scope.addresses[0],
          owner,
          pauser,
        ];
  Object.values(artifact.immutableReferences).forEach((refs, i) => {
    for (const { start } of refs) bytes.set(e.getBytes(e.zeroPadValue(words[i], 32)), start);
  });
  if (options.code) bytes[1] ^= 1;
  if (options.immutable) bytes[Object.values(artifact.immutableReferences)[0][0].start] ^= 1;
  return e.hexlify(bytes);
}

function receipts(options = {}) {
  const scope = policy(env);
  const { transactions, record } = plan(scope, simulated);
  const hashes = [e.id('fixture tx 1'), e.id('fixture tx 2')];
  const calls = [];
  const blockHash = e.id('fixture block');
  const interfaces = ['PilotEligibility', 'PilotAsset'].map(
    (name) =>
      new e.Interface(
        require('../artifacts/contracts/pilot/' + name + '.sol/' + name + '.json').abi
      )
  );
  const rpc = async (method, params = []) => {
    calls.push([method, ...params]);
    const [arg] = params;
    const i = hashes.indexOf(arg);
    const j = scope.addresses.indexOf(arg?.to ?? arg);
    switch (method) {
      case 'eth_chainId':
        return e.toQuantity(11155111);
      case 'eth_getBlockByNumber':
        return {
          hash: options.wrongBlock ? e.id('other') : blockHash,
          number: arg === 'latest' ? '0x100' : arg === 'finalized' ? options.finalized : arg,
          timestamp: e.toQuantity(1900000000),
        };
      case 'eth_getTransactionReceipt':
        return options.pending
          ? null
          : {
              transactionHash: arg,
              blockNumber: '0xfa',
              blockHash,
              from: owner,
              to: null,
              contractAddress: options.wrongTarget ? owner : scope.addresses[i],
              status: options.status ?? '0x1',
              gasUsed: e.toQuantity(510000),
              effectiveGasPrice: e.toQuantity(25000001n),
            };
      case 'eth_getTransactionByHash': {
        const tx = transactions[i];
        return {
          // The RPC adapter authenticates the envelope before passing a row to the verifier.
          signatureVerified: !options.unsigned,
          hash: arg,
          blockHash,
          blockNumber: '0xfa',
          from: owner,
          to: null,
          value: options.value ?? '0x0',
          type: '0x2',
          chainId: e.toQuantity(tx.chainId),
          nonce: options.nonce ?? e.toQuantity(tx.nonce),
          input: options.alterData ? '0x01' : tx.data,
          gas: e.toQuantity(tx.gasLimit),
          maxFeePerGas: e.toQuantity(tx.maxFeePerGas),
          maxPriorityFeePerGas: e.toQuantity(tx.maxPriorityFeePerGas),
          accessList: [],
        };
      }
      case 'eth_getCode':
        return runtime(j, scope, options);
      case 'eth_call': {
        const api = interfaces[j];
        const { name, args } = api.parseTransaction({ data: arg.data });
        if (name === 'executeTransfer') {
          expect(args[0].from).to.equal(payer);
          expect(args[0].to).not.to.equal(payer);
          expect(args[1]).to.equal('0x');
          expect(args[2]).to.equal('0x');
          if (options.permitted) return '0x';
          throw Object.assign(new Error('reverted'), {
            data: api.getError(options.wrongRevert ? 'InvalidPermit' : 'Inactive').selector,
          });
        }
        const value = {
          GOVERNOR: owner,
          verifier,
          verifierEpoch: 1,
          qualification: 0,
          DIAMOND: diamond,
          ROOTS: roots,
          REGISTRY: registry,
          ELIGIBILITY: scope.addresses[0],
          PAUSER: pauser,
          issuer,
          issuerEpoch: 1,
          isWitness: witnesses.includes(args.at(0)),
          frozen: !options.unfrozen,
          round: 1,
          totalSupply: 1000,
          balanceOf: args.at(0) === payer && !options.wrongBalance ? 1000 : 0,
          remaining: 120,
          nonceUsed: false,
        }[name];
        return api.encodeFunctionResult(name, [value]);
      }
      default:
        throw new Error('unexpected ' + method);
    }
  };
  return { rpc, calls, hashes, record };
}
