import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { Interface, Wallet, id, recoverAddress } from 'ethers';
import {
  checkPilotCall,
  PILOT_ASSET_ABI,
  buildPilotIntent,
  buildPilotPermit,
  buildPilotRelease,
  verifyPilotEvidence,
} from '../src/index';

const domain = { chainId: 31337, verifyingContract: '0x' + '11'.repeat(20) };
const intent = {
  from: '0x' + '22'.repeat(20),
  to: '0x' + '33'.repeat(20),
  executor: '0x' + '44'.repeat(20),
  amount: '100',
  dataVersion: 1,
  policyVersion: 1,
  validAfter: 1700000000,
  deadline: 1700000240,
  nonce: '1',
  issuer: '0x' + '55'.repeat(20),
  issuerEpoch: 1,
};

describe('PilotAsset typed data', () => {
  it.each([
    { selector: '0xdeadbeef' },
    { amount: '0' },
    { amount: '1e2' },
    { amount: '0x64' },
    { amount: '2.5' },
    { amount: '0100' },
    { issuerEpoch: 0 },
    { dataVersion: 0 },
    { policyVersion: '18446744073709551616' },
    { nonce: -1 },
    { nonce: Number.MAX_SAFE_INTEGER + 1 },
    { deadline: 1700000301 },
    { deadline: intent.validAfter },
    { to: intent.from },
    { issuer: intent.to },
  ])('rejects unexpected selector, malformed units and invalid windows', (bad) => {
    expect(() => buildPilotIntent(domain, { ...intent, ...bad })).toThrow();
  });

  it('refuses mainnet or a mismatched pilot domain', () => {
    expect(() => buildPilotIntent({ ...domain, chainId: 1 }, intent)).toThrow();
    expect(() =>
      buildPilotIntent({ ...domain, verifyingContract: '0x' + '00'.repeat(20) }, intent)
    ).toThrow();
  });

  it('binds the sole transfer selector and the asset to the signed intent', () => {
    const request = buildPilotIntent(domain, intent);
    expect(request.domain).toEqual({ name: 'FidesOrigin Pilot', version: '1', ...domain });
    expect(request.message.selector).toBe('0x643cc0f7');
    expect(request.digest).not.toBe(
      buildPilotIntent({ ...domain, chainId: 11155111 }, intent).digest
    );
  });
});

const limits = {
  ...domain,
  executor: intent.executor,
  payer: intent.from,
  recipient: intent.to,
  issuer: intent.issuer,
  issuerEpoch: 1,
  maxAmount: '100',
  dataVersion: 1,
  policyVersion: 1,
  validAfter: intent.validAfter,
  validUntil: intent.deadline,
};

describe('read-only wallet constraints', () => {
  const abi = new Interface(PILOT_ASSET_ABI);
  const message = buildPilotIntent(domain, intent).message;
  // Opaque placeholders. Matching a local policy does not validate signatures.
  const encode = (fields = {}) =>
    abi.encodeFunctionData('executeTransfer', [{ ...message, ...fields }, '0x01', '0x02']);
  const call = {
    from: intent.executor,
    to: domain.verifyingContract,
    chainId: domain.chainId,
    value: 0,
    data: encode(),
  };
  const now = intent.validAfter;

  it('reports only a local match for the exact single call', () => {
    expect(checkPilotCall(call, limits, now)).toEqual({
      matches: true,
      transactionAuthorized: false,
      reasonCode: 'within_limits',
    });
  });

  it('rejects a wrapper, batch, re-delegation, wrong executor, asset, chain, or native value', () => {
    for (const change of [
      { calls: [call] },
      { delegatecall: true },
      { authorizationList: [] },
      { operation: 1 },
      { to: intent.from },
      { from: intent.to },
      { chainId: 11155111 },
      { value: 1 },
      { data: '0xdeadbeef' + call.data.slice(10) },
      { data: call.data + '00' },
      { data: call.data.slice(0, -2) + '01' },
      { data: encode({ selector: '0xdeadbeef' }) },
    ])
      expect(checkPilotCall({ ...call, ...change }, limits, now).matches).toBe(false);
  });

  it('rejects altered calldata fields or expired or looser limits', () => {
    for (const field of [
      { to: intent.executor },
      { from: intent.executor },
      { executor: intent.to },
      { amount: '101' },
      { issuer: intent.executor },
      { issuerEpoch: 2 },
      { dataVersion: 2 },
      { policyVersion: 2 },
      { deadline: intent.deadline + 1 },
    ])
      expect(checkPilotCall({ ...call, data: encode(field) }, limits, now).matches).toBe(false);
    for (const time of [now - 1, intent.deadline])
      expect(checkPilotCall(call, limits, time).matches).toBe(false);
    expect(checkPilotCall(call, { ...limits, maxAmount: '99' }, now).matches).toBe(false);
    expect(checkPilotCall(call, { ...limits, validAfter: now + 1 }, now + 2).matches).toBe(false);
  });
});

it('29: an indexer checkpoint cannot establish receipt indexing or finality', async () => {
  // Standalone offline fixture. These synthetic identities exist only during this test.
  const identity = () => new Wallet(randomBytes(32).toString('hex'));
  const payer = identity();
  const issuer = identity();
  const witnesses = [identity(), identity()];
  const request = buildPilotIntent(domain, {
    ...intent,
    from: payer.address,
    issuer: issuer.address,
  });
  const permit = buildPilotPermit(domain, {
    intentHash: request.digest,
    fromRevision: 1,
    toRevision: 1,
  });
  const release = buildPilotRelease(domain, {
    dataVersion: 1,
    policyVersion: 1,
    root: id('scenario-29:root'),
    profileUpdatedAt: intent.validAfter,
    profileCount: 2,
    rootIndex: 1,
    validAfter: intent.validAfter,
    validUntil: intent.deadline,
    round: 1,
  });
  const payerSignature = await payer.signTypedData(request.domain, request.types, request.message);
  const issuerSignature = await issuer.signTypedData(permit.domain, permit.types, permit.message);
  const abi = new Interface(PILOT_ASSET_ABI);
  const tx = {
    blockNumber: 16,
    blockHash: id('scenario-29:block'),
    transactionHash: id('scenario-29:tx'),
    transactionIndex: 0,
    address: domain.verifyingContract,
  };
  const evidence = {
    domain: request.domain,
    chainId: domain.chainId,
    intent: request.message,
    ...permit.message,
    release: release.message,
    witnesses: witnesses.map((w) => w.address),
    approvals: await Promise.all(
      witnesses.map((w) => w.signTypedData(release.domain, release.types, release.message))
    ),
    payerSignature,
    issuerSignature,
    blockTime: intent.validAfter + 1,
    calldata: abi.encodeFunctionData('executeTransfer', [
      request.message,
      payerSignature,
      issuerSignature,
    ]),
    before: { payer: 100, receiver: 0, remaining: 120, used: false, hookSpent: 0 },
    after: { payer: 0, receiver: 100, remaining: 20, used: true, hookSpent: 0 },
    receipt: {
      blockNumber: tx.blockNumber,
      blockHash: tx.blockHash,
      hash: tx.transactionHash,
      from: intent.executor,
      to: tx.address,
      status: 1,
      index: 0,
      logs: [
        { ...tx, index: 0, ...abi.encodeEventLog('Transfer', [payer.address, intent.to, 100]) },
        {
          ...tx,
          index: 1,
          ...abi.encodeEventLog('IntentConsumed', [
            request.digest,
            payer.address,
            intent.nonce,
            20,
          ]),
        },
      ],
    },
  };

  for (const [indexedThrough, indexing] of [
    [undefined, 'unknown'],
    [-1, 'unknown'],
    [15.5, 'unknown'],
    [15, 'lagging'],
    [16, 'height-reached'],
    [17, 'height-reached'],
  ] as const) {
    const report = verifyPilotEvidence(evidence, { indexedThrough });
    expect(report).toMatchObject({
      consistent: true,
      execution: 'transferred',
      indexing,
      finality: 'unverified',
      transactionAuthorized: false,
      amount: '100',
      remaining: '20',
    });
    expect(report.unverified).toContain('receipt_inclusion');
  }
  const invalid = { ...evidence, after: { ...evidence.after, payer: evidence.before.payer } };
  expect(verifyPilotEvidence(invalid, { indexedThrough: 17 })).toMatchObject({
    consistent: false,
    execution: 'unverified',
    indexing: 'unknown',
    reasonCode: 'balance_mismatch',
  });
});

// Do not commit signatures. Supply the output of apps/contracts/scripts/rehearse-pilot.js.
const path = process.env.FIDES_PILOT_VECTOR;
if (path) {
  const vector = JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
  describe('Hardhat EDR rehearsal', () => {
    it('accepts only the exact direct EDR transaction within wallet constraints', () => {
      const { chainId, receipt, intent, calldata: data, blockTime, release } = vector;
      const call = { chainId, from: receipt.from, to: receipt.to, value: 0, data };
      const expected = {
        ...vector.domain,
        executor: intent.executor,
        payer: intent.from,
        recipient: intent.to,
        issuer: intent.issuer,
        issuerEpoch: intent.issuerEpoch,
        maxAmount: '100',
        dataVersion: release.dataVersion,
        policyVersion: release.policyVersion,
        validAfter: release.validAfter,
        validUntil: release.validUntil,
      };
      expect(checkPilotCall(call, expected, blockTime)).toMatchObject({
        matches: true,
        transactionAuthorized: false,
      });
      expect(checkPilotCall({ ...call, data: data + '00' }, expected, blockTime).matches).toBe(
        false
      );
    });
    it('checks issuer epoch, witnesses, release and qualifications against an independent snapshot', () => {
      const snapshot = {
        chainId: vector.chainId,
        verifyingContract: vector.domain.verifyingContract,
        blockHash: vector.receipt.blockHash,
        issuer: vector.intent.issuer,
        issuerEpoch: vector.intent.issuerEpoch,
        fromRevision: vector.fromRevision,
        toRevision: vector.toRevision,
        witnesses: vector.witnesses,
        releaseDigest: buildPilotRelease(vector.domain, vector.release).digest,
        paused: false,
      };
      expect(verifyPilotEvidence(vector, { snapshot }).consistent).toBe(true);
      for (const replacement of [
        { paused: true },
        { issuerEpoch: 2 },
        { issuer: vector.intent.to },
        { toRevision: 2 },
        { chainId: 11155111 },
        { witnesses: [] },
        { releaseDigest: vector.intentHash },
        { blockHash: vector.intentHash },
        { verifyingContract: vector.intent.to },
      ]) {
        const changed = { ...snapshot, ...replacement };
        expect(verifyPilotEvidence(vector, { snapshot: changed })).toMatchObject({
          consistent: false,
          execution: 'unverified',
          reasonCode: 'snapshot_conflict',
        });
      }
    });

    it.each([
      ['return false', { returned: false }],
      ['HOLD', { decision: 3 }],
      ['bad asset', { receipt: { ...vector.receipt, to: vector.intent.to } }],
      ['missing movement', { receipt: { ...vector.receipt, logs: [vector.receipt.logs[1]] } }],
      [
        'extra movement',
        { receipt: { ...vector.receipt, logs: [...vector.receipt.logs, vector.receipt.logs[0]] } },
      ],
      ['wrong daily allowance', { after: { ...vector.after, remaining: '19' } }],
      ['changed payer', { after: { ...vector.after, payer: '899' } }],
      ['changed epoch', { intent: { ...vector.intent, issuerEpoch: '2' } }],
      ['updated qualification', { fromRevision: '2' }],
      ['duplicate witnesses', { witnesses: [vector.witnesses[0], vector.witnesses[0]] }],
      ['expired approval', { blockTime: Number(vector.intent.deadline) }],
      ['altered calldata', { calldata: vector.calldata + '00' }],
    ])('rejects inconsistent evidence for %s', (_, override) => {
      const check = verifyPilotEvidence({ ...vector, ...override });
      expect(check.consistent).toBe(false);
      expect(check.execution).not.toBe('transferred');
    });

    it('ignores any alleged logs when the receipt says the call reverted', () => {
      const receipt = { ...vector.receipt, status: 0 };
      expect(verifyPilotEvidence({ ...vector, receipt })).toMatchObject({
        execution: 'reverted',
        consistent: false,
        transactionAuthorized: false,
      });
    });

    it('replays the local execution with no provider or implicit finality claim', () => {
      const check = verifyPilotEvidence(vector, { indexedThrough: vector.receipt.blockNumber - 1 });
      expect(check).toMatchObject({
        consistent: true,
        execution: 'transferred',
        indexing: 'lagging',
        finality: 'unverified',
        transactionAuthorized: false,
        amount: '100',
        remaining: '20',
      });
      expect(check.unverified).toContain('signer_authority');
      expect(check.unverified).toContain('receipt_inclusion');
    });

    it('recovers both release witnesses and the issuer from the real EDR approval set', () => {
      const release = buildPilotRelease(vector.domain, vector.release);
      expect(release.message.manifestHash).toBe(vector.release.manifestHash);
      expect(
        vector.approvals.map((signature: string) => recoverAddress(release.digest, signature))
      ).toEqual(vector.witnesses);
      const permit = buildPilotPermit(vector.domain, {
        intentHash: vector.intentHash,
        fromRevision: vector.fromRevision,
        toRevision: vector.toRevision,
      });
      expect(recoverAddress(permit.digest, vector.issuerSignature)).toBe(vector.intent.issuer);
    });

    it('recomputes the intent hash emitted by the deployed contract', () => {
      const request = buildPilotIntent(vector.domain, vector.intent);
      expect(request.digest).toBe(vector.intentHash);
      expect(request.digest).toBe(vector.receipt.logs[1].topics[1]);
    });
  });
}
