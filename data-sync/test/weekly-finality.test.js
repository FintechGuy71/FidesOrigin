'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const {
  encodeBytes32String: tag,
  id,
  keccak256,
  getAddress,
  toBeHex,
  toQuantity,
} = require('ethers');
const { batches, digest } = require('../src/weeklyFatf');
const { OWNER, RISK } = require('../src/sepoliaPermissions');
const { verifyWeekly } = require('../scripts/weekly-finality');

// Offline equivalents of the collector, preview and receipt files.
function fixture(changed = 1, count = changed + 1) {
  const checkedAt = '2026-12-16T04:00:00.000Z';
  const rows = Array.from({ length: count }, (_, i) => ({
    address: getAddress(toBeHex(i + 1, 20)),
    iso2: i < changed ? 'US' : null,
    level: 'none',
  }));
  const verification = {
    source: 'fatf-index',
    asOf: '2026-10-30',
    checkedAt,
    validUntil: '2027-02-22T00:00:00.000Z',
    documents: [
      {
        url: 'https://www.fatf-gafi.org/en/countries/black-and-grey-lists.html',
        date: checkedAt,
        sha256: '1'.repeat(64),
      },
    ],
  };
  const ofac = {
    version: '20261216021143-dcp',
    checkedAt,
    bytes: 55488241,
    checksum: '2'.repeat(40),
    sha256: '3'.repeat(64),
  };
  const input = { rows, onlineVerified: true, verification, ofac };
  const timestamp = Date.parse(checkedAt) / 1000 + 24;
  const before = rows.map(({ address }) => ({
    address,
    score: 100,
    tier: 4,
    confidence: 100,
    exists: true,
    sanctioned: true,
    updated: timestamp - 9000,
    tags: [tag('OFAC_SDN')],
  }));
  const updated = before
    .slice(0, changed)
    .map((p) => ({ ...p, tags: [...p.tags, tag('country:US')] }));
  const sets = batches(updated);
  const report = {
    mode: 'simulation',
    checkedAt,
    chainId: 11155111,
    operator: OWNER,
    registry: RISK,
    verification,
    ofac,
    nonce: 7,
    inputs: count,
    changed,
    unresolved: count - changed,
    readers: ['ethereum-sepolia-rpc.publicnode.com', 'sepolia.gateway.tenderly.co'].map((host) => ({
      host,
      block: 98,
      hash: id('block98'),
    })),
    inputSha256: createHash('sha256').update(JSON.stringify(rows)).digest('hex'),
    digest: digest(sets),
    maximumWei: String(BigInt(sets.length) * 600000000000000n),
    batches: sets.map(({ rows, data }) => ({
      count: rows.length,
      dataHash: keccak256(data),
      gasLimit: '6000000',
      maximumWei: '600000000000000',
    })),
  };
  const signed = report.batches.map(({ dataHash, maximumWei }, i) => ({
    dataHash,
    maximumWei,
    kind: 'profiles',
    hash: id('tx' + i),
    nonce: 7 + i,
    attemptedAt: checkedAt,
  }));
  const mined = signed.map(({ hash }, i) => ({
    hash,
    block: 100 + i,
    blockHash: id('block' + (100 + i)),
    timestamp: timestamp + 12 * i,
    gasUsed: 5000000,
    feeWei: '55000000000000',
  }));
  return { input, before, report, signed, mined };
}

function readers(data) {
  const blocks = structuredClone(data.mined);
  const receipts = new Map(
    blocks.map(({ timestamp, ...receipt }) => [
      receipt.hash,
      { ...receipt, kind: 'profiles', finalized: true },
    ])
  );
  return {
    finalize: async (rows) =>
      rows.map((row) => {
        const receipt = receipts.get(row.hash);
        if (!receipt) throw Error('missing receipt');
        return receipt;
      }),
    read: async (url, method, args) => {
      if (method === 'eth_chainId') return '0xaa36a7';
      if (method === 'eth_getBlockByNumber') {
        const h = args[0] === 'finalized' ? 110 : Number(args[0]);
        return {
          number: toQuantity(h),
          hash: id('block' + h),
          parentHash: id('block' + (h - 1)),
          timestamp: toQuantity(blocks[0].timestamp + (h - 100) * 12),
        };
      }
      const n = Number(args[1]) - 99;
      if (method === 'eth_getTransactionCount') return toQuantity(7 + n);
      if (method === 'eth_getBalance')
        return toQuantity(1000000000000000000n - BigInt(n) * 55000000000000n);
      assert.fail('unexpected RPC');
    },
    index: async (hash) => {
      const { block } = receipts.get(hash);
      const n = data.report.batches[block - 100].count;
      return {
        hash,
        block,
        finalized: 110,
        signatureVerified: true,
        updated: n,
        indexed: n,
        indexHeight: 109,
      };
    },
    profiles: async (url, rows, height) =>
      rows.map(({ iso2 }, i) => {
        const p = data.before[i];
        const block = blocks[Math.floor(i / 20)];
        if (!iso2 || block.block > Number(height)) return { ...p };
        return { ...p, tags: [...p.tags, tag('country:US')], updated: block.timestamp };
      }),
  };
}

test('an empty journal cannot certify any release or start a read', async () => {
  const fail = () => assert.fail('unexpected read');
  const result = await verifyWeekly(
    { signed: [], mined: [] },
    { read: fail, finalize: fail, index: fail }
  );
  assert.equal(result.complete, false);
  assert.deepEqual(result.verified, []);
  assert.deepEqual(result.errors, ['signed journal']);
});

test('the original input and preview must authorize the entire plan before certification', async () => {
  for (const change of [
    (x) => {
      x.report.digest = id('other plan');
    },
    (x) => {
      x.report.inputSha256 = '0'.repeat(64);
    },
    (x) => {
      x.report.changed++;
    },
    (x) => {
      x.report.batches[0].count++;
    },
    (x) => {
      x.report.maximumWei = '3000000000000001';
    },
    (x) => {
      x.report.checkedAt = '2026-12-16T04:30:00Z';
    },
    (x) => {
      x.input.onlineVerified = false;
    },
  ]) {
    const data = fixture();
    change(data);
    const result = await verifyWeekly(data, { finalize: () => assert.fail('unexpected read') });
    assert.equal(result.complete, false);
    assert.deepEqual(result.errors, ['preview']);
  }
});

test('reconcile the total fee and operator nonce at both canonical boundaries', async () => {
  const data = fixture(21);
  const options = readers(data);
  const result = await verifyWeekly(data, options);
  assert.equal(result.feeWei, '110000000000000');
  assert.equal(result.checks[0].balanceWei, '999890000000000000');
  for (const method of ['eth_getBalance', 'eth_getTransactionCount']) {
    const stale = await verifyWeekly(data, {
      ...options,
      read: async (url, name, args) =>
        name === method && args[1] === '0x65' && url.includes('tenderly')
          ? '0x1'
          : options.read(url, name, args),
    });
    assert.equal(stale.complete, false);
    assert(stale.errors.includes('archive'));
  }
});

test('loss of the last hash or receipt leaves the finalized prefix and its cost available', async () => {
  for (const last of [
    (x) => {
      x.signed.pop();
    },
    (x) => {
      x.signed[1].hash = id('unknown hash');
    },
    (x) => {
      x.signed[1].nonce++;
    },
    (x) => {
      x.signed[1].dataHash = x.signed[0].dataHash;
    },
    (x) => {
      x.signed[1].maximumWei = '10';
    },
    (x) => {
      x.signed[1].kind = 'delist';
    },
    (x) => {
      x.signed[1].attemptedAt = '2026-12-16T04:31:00.000Z';
    },
    (x) => {
      x.signed[1].attemptedAt = '2026-12-16T03:59:00.000Z';
    },
    (x) => {
      x.signed[1] = null;
    }, // truncated journal
  ]) {
    const data = fixture(21);
    const options = readers(data);
    data.mined.pop();
    last(data);
    const result = await verifyWeekly(data, options);
    assert.equal(result.complete, false);
    assert.deepEqual(
      result.verified.map((v) => v.hash),
      [data.signed[0].hash]
    );
    assert.equal(result.feeWei, '55000000000000');
  }
});

test('a failed first lookup still verifies and indexes the second signed batch in its own slot', async () => {
  const data = fixture(21);
  const options = readers(data);
  const result = await verifyWeekly(data, {
    ...options,
    finalize: async (rows) => {
      if (rows[0].nonce === 7) throw Error('unavailable');
      return options.finalize(rows);
    },
  });
  assert.equal(result.complete, false);
  assert(result.errors.includes('finality 1'));
  assert.deepEqual(
    result.verified.map((v) => v.hash),
    [data.signed[1].hash]
  );
  assert.deepEqual(
    result.indexChecks.map((c) => c.hash),
    [data.signed[1].hash]
  );
  assert.equal(result.indexed, 1);
  assert.equal(result.feeWei, '55000000000000');
  assert.deepEqual(result.checks, []);
  assert.equal(result.remaining, null);
});

test('a middle gap restricts state and balance reconciliation to the prefix but preserves later evidence', async () => {
  const data = fixture(41);
  const options = readers(data);
  data.mined[2].blockHash = id('reorg');
  const result = await verifyWeekly(data, {
    ...options,
    finalize: async (rows) => {
      if (rows[0].nonce === 8) throw Error('unavailable');
      return options.finalize(rows);
    },
  });
  assert.equal(result.complete, false);
  assert.deepEqual(
    result.verified.map((v) => v.block),
    [100, 102]
  );
  assert.equal(result.indexed, 21);
  assert.equal(result.remaining, 21);
  assert.equal(result.feeWei, '110000000000000');
  assert.equal(result.checks[0].block, 100);
  assert.equal(result.checks[0].balanceWei, '999945000000000000');
  assert(result.errors.includes('inclusion 3'));
});

test('reconcile the complete archive at the last block of the confirmed prefix', async () => {
  const data = fixture(77, 127);
  const options = readers(data);
  data.signed.pop();
  data.mined.pop();
  const result = await verifyWeekly(data, options);
  assert.equal(result.complete, false);
  assert.equal(result.remaining, 17);
  assert.equal(result.indexed, 60);
  assert.equal(new Set(result.checks.map((c) => c.host)).size, 2);
  for (const check of result.checks) {
    assert.equal(check.beforeBlock, 99);
    assert.equal(check.block, 102);
    assert.equal(check.profiles, 127);
    assert.equal(check.remaining, 17);
  }
});

test('a complete release proves every input and index record without exposing accounts', async () => {
  const data = fixture(77, 127);
  const result = await verifyWeekly(data, readers(data));
  assert.deepEqual(result.errors, []);
  assert.equal(result.complete, true);
  assert.equal(result.verified.length, 4);
  assert.equal(result.recovered, 0);
  assert.equal(result.indexed, 77);
  assert.equal(result.remaining, 0);
  assert.equal(result.feeWei, '220000000000000');
  assert(!JSON.stringify(result).includes(data.before[0].address));
});

test('reject an inconsistent height or a changed unresolved profile at either archive boundary', async () => {
  const data = fixture(1, 2);
  const options = readers(data);
  const shifted = await verifyWeekly(data, {
    ...options,
    read: async (url, method, args) => {
      const block = await options.read(url, method, args);
      if (method === 'eth_getBlockByNumber' && args[0] === '0x63') block.number = '0x62';
      return block;
    },
  });
  assert.equal(shifted.complete, false);
  for (const height of ['0x63', '0x64']) {
    const result = await verifyWeekly(data, {
      ...options,
      profiles: async (url, rows, h) => {
        const actual = await options.profiles(url, rows, h);
        if (h === height && url.includes('tenderly')) actual[1].updated--;
        return actual;
      },
    });
    assert.equal(result.complete, false);
    assert.deepEqual(result.errors, ['archive']);
  }
});

test('recover a missing last receipt only for the same signed hash', async () => {
  const data = fixture(21);
  const options = readers(data);
  const last = data.mined.pop();
  const result = await verifyWeekly(data, options);
  assert.equal(result.complete, true);
  assert.equal(result.recovered, 1);
  assert.equal(result.verified.at(-1).hash, last.hash);
  assert.equal(result.verified.at(-1).timestamp, last.timestamp);
});

test('an initially unrecorded receipt cannot move to another block during finalization', async () => {
  const data = fixture();
  const options = readers(data);
  const { hash, blockHash } = data.mined.pop();
  let first = true;
  const result = await verifyWeekly(data, {
    ...options,
    read: async (url, name, args) => {
      if (name !== 'eth_getTransactionReceipt') return options.read(url, name, args);
      const receipt = {
        transactionHash: hash,
        blockHash: first ? id('orphan') : blockHash,
        blockNumber: '0x64',
        status: '0x1',
      };
      first = false;
      return receipt;
    },
    finalize: async (rows, read) => {
      await read('https://sepolia.drpc.org', 'eth_getTransactionReceipt', [hash]);
      await read('https://sepolia.drpc.org', 'eth_getTransactionReceipt', [hash]);
      return options.finalize(rows);
    },
  });
  assert.equal(result.complete, false);
  assert.deepEqual(result.verified, []);
});

test('a changed first inclusion or an extra receipt remains an error after finality', async () => {
  const data = fixture();
  const options = readers(data);
  for (const changes of [
    { hash: id('replacement') },
    { block: 99 },
    { blockHash: id('reorg') },
    { timestamp: 10 },
    { gasUsed: 0 },
    { feeWei: '0' },
  ]) {
    const mined = [{ ...data.mined[0], ...changes }];
    const result = await verifyWeekly({ ...data, mined }, options);
    assert.equal(result.complete, false);
    assert(result.errors.includes('inclusion 1'));
    assert.equal(result.verified.length, 1);
  }
  const mined = [...data.mined, ...data.mined];
  assert.equal((await verifyWeekly({ ...data, mined }, options)).complete, false);
});

test('only transient index lag is retried, within a finite window, for the original hash', async () => {
  const data = fixture();
  const options = readers(data);
  const hashes = [];
  const pause = async () => {};
  const lag = () => assert.fail('Subgraph behind receipt');
  const result = await verifyWeekly(data, {
    ...options,
    pause,
    index: async (hash) => {
      hashes.push(hash);
      if (hashes.length === 1) lag();
      return options.index(hash);
    },
  });
  assert.equal(result.complete, true);
  assert.deepEqual(hashes, [data.signed[0].hash, data.signed[0].hash]);
  let attempts = 0;
  const stuck = await verifyWeekly(data, {
    ...options,
    pause,
    index: async () => {
      attempts++;
      if (attempts > 20) throw Error('excess retries');
      lag();
    },
  });
  assert.equal(stuck.complete, false);
  assert(attempts > 1 && attempts <= 20);
  const mismatch = await verifyWeekly(data, {
    ...options,
    index: async () => assert.fail('Indexed record differs from receipt'),
  });
  assert.deepEqual(mismatch.errors, ['index 1']);
  assert.equal(mismatch.indexed, 0);
});

test('a reply after the shared deadline cannot complete acceptance', async (t) => {
  const clock = t.mock.method(Date, 'now', () => 1000);
  const data = fixture(1);
  const options = readers(data);
  const result = await verifyWeekly(data, {
    ...options,
    timeoutMs: 30000,
    index: async (hash) => {
      clock.mock.mockImplementation(() => 31001);
      return options.index(hash);
    },
  });
  assert.equal(result.complete, false);
  assert.equal(result.indexed, 0);
  assert.deepEqual(result.errors, ['index 1']);
});

test('a lost POST response may leave a briefly pending receipt, only the signed hash is queried', async () => {
  const data = fixture();
  const options = readers(data);
  const { hash, blockHash } = data.mined.pop();
  const attempts = [];
  const result = await verifyWeekly(data, {
    ...options,
    pause: async () => {},
    read: async (url, method, args) => {
      if (method !== 'eth_getTransactionReceipt') return options.read(url, method, args);
      attempts.push(args);
      if (attempts.length === 2) return null;
      return { transactionHash: hash, blockHash, blockNumber: '0x64', status: '0x1' };
    },
    finalize: async (rows, read) => {
      await read('https://sepolia.gateway.tenderly.co', 'eth_getTransactionReceipt', [hash]);
      const receipt = await read('https://sepolia.drpc.org', 'eth_getTransactionReceipt', [hash]);
      assert.equal(receipt.status, '0x1');
      return options.finalize(rows);
    },
  });
  assert.deepEqual(attempts, [[hash], [hash], [hash]]);
  assert.equal(result.recovered, 1);
  assert.equal(result.complete, true);
});

test('the signed gas limit, fee cap and tip must match the planned envelope independently', async () => {
  const data = fixture();
  const options = readers(data);
  for (const [gas, fee, tip, valid] of [
    [6000000, 100000000, 10000000, true],
    [3000000, 200000000, 10000000, false], // same maximum charge
    [6000000, 100000000, 9000000, false],
  ]) {
    const result = await verifyWeekly(data, {
      ...options,
      read: async (url, method, args) =>
        method === 'eth_getTransactionByHash'
          ? {
              gas: toQuantity(gas),
              maxFeePerGas: toQuantity(fee),
              maxPriorityFeePerGas: toQuantity(tip),
            }
          : options.read(url, method, args),
      finalize: async (rows, read) => {
        await read('https://sepolia.drpc.org', 'eth_getTransactionByHash', [rows[0].hash]);
        return options.finalize(rows);
      },
    });
    assert.equal(result.complete, valid);
  }
});

test('a finalized prefix is checkpointed before waiting for later inclusion or indexing', async () => {
  const data = fixture(21);
  const options = readers(data);
  let saved;
  const result = await verifyWeekly(data, {
    ...options,
    checkpoint: (result) => {
      saved = structuredClone(result);
    },
    index: async (hash) => {
      assert.equal(saved.complete, false);
      assert.deepEqual(
        saved.verified.map((v) => v.hash),
        data.signed.map((r) => r.hash)
      );
      return options.index(hash);
    },
  });
  assert.equal(result.complete, true);
});
