import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { recoverAddress } from 'ethers';
import {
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

// Do not commit signatures. Supply the output of apps/contracts/scripts/rehearse-pilot.js.
const path = process.env.FIDES_PILOT_VECTOR;
if (path) {
  const vector = JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
  describe('Hardhat EDR rehearsal', () => {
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
