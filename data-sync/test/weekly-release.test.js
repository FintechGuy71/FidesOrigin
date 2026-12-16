'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { getAddress, encodeBytes32String: tag, keccak256 } = require('ethers');
const { RISK, OWNER } = require('../src/sepoliaPermissions');
const { plan, batches, digest, price } = require('../src/weeklyFatf');
const { rebuild } = require('../src/weeklyRelease');
const now = Date.parse('2026-12-21T04:17Z'),
  checkedAt = new Date(now).toISOString();

function fixture(n = 1, gas = 1800000n) {
  const rows = Array.from({ length: n }, (_, i) => ({
    address: getAddress('0x' + (i + 1).toString(16).padStart(40, '0')),
    iso2: 'IR',
    level: 'blacklist',
  }));
  const before = rows.map((r) => ({
    address: r.address,
    score: 100,
    tier: 4,
    updated: now / 1000 - 5000,
    confidence: 100,
    exists: true,
    sanctioned: true,
    tags: [tag('OFAC_SDN_ADVANCED')],
  }));
  const verification = {
    source: 'fatf-index',
    asOf: '2026-10-30',
    validUntil: '2027-02-22T00:00:00.000Z',
    checkedAt,
    documents: [
      {
        url: 'https://www.fatf-gafi.org/en/countries/black-and-grey-lists.html',
        date: new Date(now).toUTCString(),
        sha256: 'c'.repeat(64),
      },
    ],
  };
  const ofac = {
    checkedAt,
    version: '20261221022000-xyz',
    bytes: 55200123,
    checksum: 'a'.repeat(40),
    sha256: 'b'.repeat(64),
  };
  const input = { rows, onlineVerified: true, verification, ofac };
  const sets = batches(plan(rows, before, now / 1000)),
    fees = price(sets.map(() => gas));
  const report = {
    mode: 'simulation',
    chainId: 11155111,
    operator: OWNER,
    registry: RISK,
    verification,
    ofac,
    nonce: 4000,
    readers: ['ethereum-sepolia-rpc.publicnode.com', 'sepolia.gateway.tenderly.co'].map((host) => ({
      host,
      block: 12345,
      hash: '0x' + 'd'.repeat(64),
    })),
    inputSha256: createHash('sha256').update(JSON.stringify(rows)).digest('hex'),
    checkedAt,
    inputs: n,
    unresolved: 0,
    digest: digest(sets),
    changed: n,
    maximumWei: String(fees.reduce((sum, f) => sum + f.maximumWei, 0n)),
    batches: sets.map((s, i) => ({
      count: s.rows.length,
      dataHash: keccak256(s.data),
      gasLimit: String(fees[i].gasLimit),
      maximumWei: String(fees[i].maximumWei),
    })),
  };
  return { input, before, report };
}

test('rebuild four calls solely from the live input and current sanctioned profiles', () => {
  const a = fixture(77),
    calls = rebuild(a, now);
  assert.deepEqual(
    calls.map((c) => c.rows.length),
    [20, 20, 20, 17]
  );
  for (const [i, { tx, rows }] of calls.entries()) {
    assert.equal(keccak256(tx.data), a.report.batches[i].dataHash);
    assert(tx.data.startsWith('0xff7cc7f6'));
    assert.equal(tx.to, RISK);
    assert.equal(tx.value, 0n);
    assert.equal(tx.chainId, 11155111);
    assert.equal(tx.nonce, 4000 + i);
    assert.equal(tx.maxFeePerGas, 100000000n);
    assert.equal(tx.maxPriorityFeePerGas, 10000000n);
    assert(rows.every((p) => p.tags[0] === tag('OFAC_SDN_ADVANCED')));
  }
});

test('cap the entire release before signing, even if the preview accepted it', () => {
  assert.doesNotThrow(() => rebuild(fixture(77, 6250000n), now)); // exactly 0.003 ETH
  assert.throws(() => rebuild(fixture(77, 6250001n), now));
  assert.throws(() => rebuild(fixture(78), now));
  assert.throws(() => rebuild(fixture(81), now));
});

test('fail closed on a changed source, duplicate reader, order, nonce, time, amount or calldata', () => {
  const a = fixture(21);
  for (const change of [
    (x) => (x.report.chainId = 1),
    (x) => (x.report.operator = RISK),
    (x) => (x.report.registry = OWNER),
    (x) => (x.report.readers[1] = x.report.readers[0]),
    (x) => (x.report.readers[1].hash = '0x' + 'f'.repeat(64)),
    (x) => (x.report.nonce = -1),
    (x) => (x.report.batches[0].maximumWei = '0'),
    (x) => (x.report.batches[0].gasLimit = '21000'),
    (x) => x.report.batches.reverse(),
    (x) => x.before[0].tags.push(tag('new')),
    (x) => (x.before[3].score = 99),
    (x) => x.input.rows.reverse(),
    (x) => (x.input.rows[0].level = 'none'),
    (x) => (x.input.verification.documents[0].url = 'https://www.fatf-gafi.org/en/bogus'),
    (x) => (x.input.ofac.version = '20261201160000-abc'),
  ]) {
    const b = structuredClone(a);
    change(b);
    assert.throws(() => rebuild(b, now), String(change));
  }
  assert.throws(() => rebuild(a, now + 1800000));
});

test('zero changes yield no transactions, a zero ceiling and no updated timestamp', () => {
  const a = fixture(),
    p = a.before[0];
  p.tags.push(tag('fatf-blacklist'), tag('fatf-call-for-action'), tag('country:IR'));
  p.updated = now / 1000 - 12;
  Object.assign(a.report, { changed: 0, batches: [], maximumWei: '0', digest: digest([]) });
  assert.deepEqual(rebuild(a, now), []);
});

const { seal, authorizeCalls } = require('../src/weeklyRelease');
const permit = { runId: '8123', sha: 'e'.repeat(40), week: '2026-12-21', checkedAt };
const schedule = {
  GITHUB_ACTOR: 'FintechGuy71',
  GITHUB_RUN_ID: permit.runId,
  GITHUB_SHA: permit.sha,
  GITHUB_RUN_ATTEMPT: '1',
  GITHUB_EVENT_NAME: 'schedule',
  GITHUB_REPOSITORY: 'FintechGuy71/FidesOrigin',
  GITHUB_REF: 'refs/heads/main',
  GITHUB_WORKFLOW_REF: 'FintechGuy71/FidesOrigin/.github/workflows/weekly-fatf.yml@refs/heads/main',
  WEEKLY_CRON: '17 3 * * 1',
};
test('bind both collections, exact profiles including timestamps and the plan to this run', () => {
  const original = fixture(2);
  const repeat = structuredClone(original.input);
  repeat.ofac.checkedAt = new Date(now + 2000).toISOString();
  const approval = seal(original, repeat, permit, now + 2000);
  assert.equal(authorizeCalls(original, approval, schedule, now + 3000).length, 1);
  for (const mutation of [
    (x) => x.before[0].updated--,
    (x) => x.report.nonce++,
    (x) => x.input.rows.reverse(),
  ]) {
    const bad = structuredClone(original);
    mutation(bad);
    assert.throws(() => authorizeCalls(bad, approval, schedule, now + 3000));
  }
  assert.throws(() =>
    authorizeCalls(original, approval, { ...schedule, GITHUB_RUN_ATTEMPT: '2' }, now + 3000)
  );
  assert.throws(() =>
    authorizeCalls(original, approval, { ...schedule, GITHUB_EVENT_NAME: 'push' }, now + 3000)
  );
  assert.throws(() => authorizeCalls(original, approval, schedule, now + 1800000));
  repeat.ofac.sha256 = 'f'.repeat(64);
  assert.throws(() => seal(original, repeat, permit, now + 2000));
});

const { runBatches } = require('../scripts/weekly-publish');
function simulation(n = 21) {
  const snapshot = fixture(n);
  const approval = seal(snapshot, structuredClone(snapshot.input), permit, now);
  const journal = [],
    submitted = [];
  const io = {
    now: () => now,
    env: { ...schedule },
    held: async () => {},
    recheck: async () => {},
    check: async () => ({ block: 104, hash: '0x' + '9'.repeat(64) }),
    write: (name, row) => journal.push([name, row]),
    sign: async (tx) => ({ hash: '0x' + tx.nonce.toString(16).padStart(64, '0'), raw: 'offline' }),
    post: async (raw, hash) => {
      assert.equal(raw, 'offline');
      submitted.push(hash);
    },
    inclusion: async (row) => ({ timestamp: now / 1000 + 12, hash: row.hash }),
  };
  return { snapshot, approval, io, journal, submitted };
}
test('weekly release journals intent and hash before POST, and waits for each receipt', async () => {
  const { snapshot, approval, io, journal, submitted } = simulation();
  const result = await runBatches(snapshot, approval, io);
  assert.equal(submitted.length, 2);
  assert.deepEqual(
    journal.map(([name]) => name),
    ['intent', 'signed', 'mined', 'intent', 'signed', 'mined']
  );
  assert.deepEqual(
    journal.filter(([k]) => k === 'signed').map(([, r]) => r.hash),
    submitted
  );
  assert.equal(result.mined.length, 2);
});
test('a changed permit, a lost write lock, a failed simulation or changed state prevents signing', async () => {
  for (const change of [
    ({ io }) => (io.env.GITHUB_EVENT_NAME = 'workflow_dispatch'),
    ({ io }) => (io.env.GITHUB_RUN_ATTEMPT = '2'),
    ({ io }) =>
      (io.held = async () => {
        throw Error('lost');
      }),
    ({ io }) =>
      (io.check = async () => {
        throw Error('drift');
      }),
    ({ snapshot }) => snapshot.before[0].updated--,
    ({ io }) => (io.now = () => now + 31 * 60000),
  ]) {
    const run = simulation();
    change(run);
    await assert.rejects(runBatches(run.snapshot, run.approval, run.io));
    assert.equal(run.journal.length, 0);
    assert.equal(run.submitted.length, 0);
  }
});
test('lost reply or inclusion stops the sequence without repeating an ambiguous attempt', async () => {
  for (const stage of ['post', 'inclusion', 'lock']) {
    const { snapshot, approval, io, journal, submitted } = simulation();
    if (stage === 'post')
      io.post = async () => {
        submitted.push('sent');
        throw Error('timeout');
      };
    if (stage === 'inclusion')
      io.inclusion = async () => {
        throw Error('unknown receipt');
      };
    if (stage === 'lock')
      io.held = async () => {
        if (journal.length) throw Error('lost');
      };
    await assert.rejects(runBatches(snapshot, approval, io));
    assert.equal(submitted.length, stage === 'lock' ? 0 : 1);
    assert.deepEqual(
      journal.map(([k]) => k),
      ['intent', 'signed']
    );
  }
});

const { nextState, caughtUp, inspect } = require('../scripts/weekly-state');
test('a changed address, score, tag prefix or update time is outside the weekly permission', () => {
  const snapshot = fixture();
  const [{ rows }] = rebuild(snapshot, now);
  for (const modify of [
    (p) => (p.address = OWNER),
    (p) => p.score--,
    (p) => p.tags.shift(),
    (p) => p.updated--,
  ]) {
    const invalid = structuredClone(rows);
    modify(invalid[0]);
    assert.throws(() => nextState(snapshot.before, invalid, now / 1000));
  }
  assert.throws(() => nextState(snapshot.before, rows, snapshot.before[0].updated));
  const a = { number: '0x50', hash: 'hash' };
  assert(!caughtUp(a, a, [{ block: 81 }]));
  assert(!caughtUp(a, { ...a, number: '0x51' }, []));
  assert.throws(() => caughtUp(a, { ...a, hash: 'changed' }, []));
  assert(caughtUp(a, a, [{ block: 80 }]));
});

test('a successful simulation with a silent skip stops the release', async (t) => {
  const snapshot = fixture(2);
  const [next] = rebuild(snapshot, now);
  const { abi } = require('../src/weeklyFatf');
  const time = now / 1000 + 12;
  const encode = (p) => ({
    status: '0x1',
    returnData: abi.encodeFunctionResult('getProfile', [
      p.score,
      p.address,
      p.updated,
      p.tier,
      p.confidence,
      p.sanctioned,
      p.exists,
      p.tags,
    ]),
  });
  const result = [
    {
      parentHash: 'original',
      timestamp: time,
      calls: [
        ...snapshot.before.map(encode),
        { status: '0x1', gasUsed: '0x1' },
        ...nextState(snapshot.before, next.rows, time).map(encode),
      ],
    },
  ];
  let request;
  t.mock.method(global, 'fetch', async (_, init) => {
    request = JSON.parse(init.body);
    return Response.json({ result, id: 1 });
  });
  const check = () =>
    inspect(
      'https://sepolia.drpc.org',
      { number: '0x50', hash: 'original' },
      snapshot.before,
      next
    );
  await check();
  assert.equal(request.method, 'eth_simulateV1');
  const blocks = request.params[0].blockStateCalls;
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].calls.length, 5);
  assert.equal(blocks[0].calls[2].data, next.tx.data);
  result[0].calls[3] = result[0].calls[0];
  await assert.rejects(check(), /simulated skip/);
  result[0].parentHash = 'changed';
  await assert.rejects(check(), /original/);
});

test('an emergency main change before the next signature halts the sequence', async () => {
  const { snapshot, approval, io, submitted, journal } = simulation();
  let checks = 0;
  io.recheck = async () => {
    checks++;
    if (submitted.length) throw Error('new main');
  };
  await assert.rejects(runBatches(snapshot, approval, io), /new main/);
  assert.equal(checks, 2);
  assert.equal(submitted.length, 1);
  assert.equal(journal.filter(([key]) => key === 'signed').length, 1);
});

const { checkpoint } = require('../scripts/weekly-checkpoint');
const { sha } = require('../src/weeklyRelease');
test('bind the previous scheduled checkpoint, proof of continuity and plan to this run', () => {
  const snapshot = fixture();
  const location = { permit, reference: null };
  const check = (pointer, prior) =>
    checkpoint(snapshot, pointer, prior, { ...schedule, WEEKLY_LOCATOR_HASH: sha(pointer) }, now);
  const first = check(location, null);
  assert.equal(first.plan, sha(snapshot));
  assert(!JSON.stringify(first).includes(snapshot.before[0].address));
  const prior = { ...first, week: '2026-12-14', runId: '8012', sha: 'a'.repeat(40) };
  const linked = { permit, reference: { runId: prior.runId, sha: prior.sha } };
  assert.equal(check(linked, prior).previous.runId, prior.runId);
  assert.throws(() => check(linked, null));
  assert.throws(() => check(linked, { ...prior, runId: 'wrong' }));
  assert.throws(() => check(linked, { ...prior, sha: first.sha }));
  assert.throws(() => check(linked, { ...prior, week: permit.week }));
  assert.throws(() =>
    checkpoint(snapshot, location, null, { ...schedule, WEEKLY_LOCATOR_HASH: sha(linked) }, now)
  );
});

test('a missing last reply defers only that hash to finality without another send', async () => {
  const { Unavailable } = require('../src/sepoliaRead');
  for (const stage of ['post', 'inclusion']) {
    const { snapshot, approval, io, journal, submitted } = simulation(1);
    if (stage === 'post')
      io.post = async (raw, hash) => {
        submitted.push(hash);
        throw new Unavailable('reply');
      };
    else
      io.inclusion = async () => {
        throw new Unavailable('receipt');
      };
    const outcome = await runBatches(snapshot, approval, io);
    assert.deepEqual(submitted, [outcome.pending]);
    assert.equal(journal[1][1].hash, outcome.pending);
    assert.equal(outcome.mined.length, 0);
  }
  const { snapshot, approval, io } = simulation(1);
  io.post = async () => {
    throw Error('invalid hash');
  };
  await assert.rejects(runBatches(snapshot, approval, io), /invalid hash/);
});
