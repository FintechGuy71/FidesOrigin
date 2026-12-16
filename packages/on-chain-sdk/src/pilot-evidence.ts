import { getAddress, recoverAddress } from 'ethers';
import { boundLogs } from './transfer-effect';
import { Decision } from './types';
import {
  buildPilotIntent,
  buildPilotPermit,
  buildPilotRelease,
  dailyLimit,
  pilotInterface,
  pilotUInt,
  type PilotDomain,
  type PilotInteger,
  type PilotIntent,
  type PilotPermit,
  type PilotRelease,
} from './pilot-data';

export interface PilotBalances {
  payer: PilotInteger;
  receiver: PilotInteger;
  remaining: PilotInteger;
  used: boolean;
  hookSpent: PilotInteger;
}

export interface PilotReceipt {
  blockNumber: number;
  blockHash: string;
  hash: string;
  index: number;
  from: string;
  to: string;
  status: number;
  logs: ReadonlyArray<{
    address: string;
    blockHash: string;
    blockNumber: number;
    transactionHash: string;
    transactionIndex: number;
    index: number;
    topics: readonly string[];
    data: string;
    removed?: boolean;
  }>;
}

/** Format emitted by apps/contracts/scripts/rehearse-pilot.js. */
export interface PilotEvidence extends PilotPermit {
  chainId: number;
  domain: Required<PilotDomain>;
  release: Required<PilotRelease>;
  witnesses: string[];
  approvals: string[];
  intent: Required<PilotIntent>;
  payerSignature: string;
  issuerSignature: string;
  calldata: string;
  blockTime: PilotInteger;
  before: PilotBalances;
  after: PilotBalances;
  receipt: PilotReceipt;
  /** Optional outer call observations. PilotAsset itself returns no boolean. */
  returned?: boolean;
  decision?: Decision;
}

export interface PilotVerification {
  consistent: boolean;
  execution: 'transferred' | 'unverified' | 'reverted' | 'pending' | 'not-submitted';
  indexing: 'unknown' | 'lagging' | 'height-reached';
  finality: 'unverified';
  transactionAuthorized: false;
  reasonCode: string;
  unverified: string[];
  amount?: string;
  remaining?: string;
}

/** Supply independently of the evidence. This snapshot is a trust input, not a state proof. */
export interface PilotAuthoritySnapshot {
  chainId: number;
  verifyingContract: string;
  blockHash: string;
  issuer: string;
  issuerEpoch: PilotInteger;
  fromRevision: PilotInteger;
  toRevision: PilotInteger;
  witnesses: readonly string[];
  releaseDigest: string;
  paused: boolean;
}

function snapshotMatches(e: PilotEvidence, snapshot: PilotAuthoritySnapshot): boolean {
  const witnesses = new Set(snapshot.witnesses.map((address) => getAddress(address)));
  return (
    snapshot.paused === false &&
    snapshot.chainId === e.chainId &&
    getAddress(snapshot.verifyingContract) === getAddress(e.domain.verifyingContract) &&
    snapshot.blockHash === e.receipt.blockHash &&
    getAddress(snapshot.issuer) === getAddress(e.intent.issuer) &&
    pilotUInt(snapshot.issuerEpoch) === pilotUInt(e.intent.issuerEpoch) &&
    pilotUInt(snapshot.fromRevision) === pilotUInt(e.fromRevision) &&
    pilotUInt(snapshot.toRevision) === pilotUInt(e.toRevision) &&
    snapshot.releaseDigest === buildPilotRelease(e.domain, e.release).digest &&
    e.witnesses.every((address) => witnesses.has(getAddress(address)))
  );
}

function signaturesMatch(e: PilotEvidence): boolean {
  const intent = buildPilotIntent(e.domain, e.intent);
  const permit = buildPilotPermit(e.domain, e);
  const release = buildPilotRelease(e.domain, e.release);
  const time = pilotUInt(e.blockTime);
  if (
    e.chainId !== e.domain.chainId ||
    e.domain.name !== intent.domain.name ||
    e.domain.version !== intent.domain.version ||
    e.intent.selector !== intent.message.selector ||
    e.release.manifestHash !== release.message.manifestHash ||
    intent.message.dataVersion !== release.message.dataVersion ||
    intent.message.policyVersion !== release.message.policyVersion ||
    time < BigInt(release.message.validAfter) ||
    time >= BigInt(release.message.validUntil) ||
    time < BigInt(intent.message.validAfter) ||
    time >= BigInt(intent.message.deadline) ||
    BigInt(intent.message.deadline) > BigInt(release.message.validUntil) ||
    intent.digest !== e.intentHash ||
    recoverAddress(intent.digest, e.payerSignature) !== intent.message.from ||
    recoverAddress(permit.digest, e.issuerSignature) !== intent.message.issuer ||
    !Array.isArray(e.witnesses) ||
    !Array.isArray(e.approvals) ||
    e.witnesses.length !== 2 ||
    e.approvals.length !== 2 ||
    getAddress(e.witnesses[0]) === getAddress(e.witnesses[1]) ||
    !e.witnesses.every(
      (address, i) => getAddress(address) === recoverAddress(release.digest, e.approvals[i])
    )
  )
    return false;
  const calldata = pilotInterface.encodeFunctionData('executeTransfer', [
    intent.message,
    e.payerSignature,
    e.issuerSignature,
  ]);
  return calldata === e.calldata.toLowerCase();
}

function receiptMatches({ receipt, domain, intent, intentHash, after }: PilotEvidence): boolean {
  const asset = getAddress(domain.verifyingContract);
  const payer = getAddress(intent.from);
  if (
    receipt.status !== 1 ||
    getAddress(receipt.to) !== asset ||
    getAddress(receipt.from) !== getAddress(intent.executor) ||
    !boundLogs(receipt) ||
    receipt.logs.length !== 2 ||
    !receipt.logs.every((log) => getAddress(log.address) === asset)
  )
    return false;
  // Re-encode complete logs to reject surplus topics, trailing data or logs from a different transfer.
  const expected = [
    pilotInterface.encodeEventLog('Transfer', [payer, getAddress(intent.to), intent.amount]),
    pilotInterface.encodeEventLog('IntentConsumed', [
      intentHash,
      payer,
      intent.nonce,
      after.remaining,
    ]),
  ];
  return receipt.logs.every(
    ({ topics, data }, i) =>
      data === expected[i].data &&
      Array.isArray(topics) &&
      topics.length === expected[i].topics.length &&
      topics.every((topic, j) => topic === expected[i].topics[j])
  );
}

function balancesMatch({ intent, before, after }: PilotEvidence): boolean {
  const amount = pilotUInt(intent.amount);
  return (
    before.used === false &&
    after.used === true &&
    pilotUInt(before.payer) - pilotUInt(after.payer) === amount &&
    pilotUInt(after.receiver) - pilotUInt(before.receiver) === amount &&
    pilotUInt(before.remaining) <= dailyLimit &&
    pilotUInt(before.remaining) - pilotUInt(after.remaining) === amount &&
    pilotUInt(before.hookSpent) === pilotUInt(after.hookSpent)
  );
}

/** Replays the supplied synthetic execution, without a node, wallet or trusted finality proof. */
export function verifyPilotEvidence(
  input: unknown,
  options: { indexedThrough?: number; snapshot?: PilotAuthoritySnapshot } = {}
): PilotVerification {
  const e = input as PilotEvidence;
  const report: PilotVerification = {
    consistent: false,
    execution: 'unverified',
    indexing: 'unknown',
    finality: 'unverified',
    transactionAuthorized: false,
    reasonCode: 'invalid_evidence',
    unverified: [
      'signer_authority',
      'active_versions',
      'eligibility_state',
      'source_records',
      'contract_state',
      'receipt_inclusion',
      'state_inclusion',
      'prior_transactions',
      'finality',
    ],
  };
  try {
    if (!signaturesMatch(e)) return { ...report, reasonCode: 'signed_data_mismatch' };
    if (e.receipt?.status === 0) {
      return { ...report, execution: 'reverted', reasonCode: 'transaction_reverted' };
    }
    if (
      (e.returned !== undefined && e.returned !== true) ||
      (e.decision !== undefined && ![Decision.ALLOW, Decision.FLAG].includes(e.decision))
    )
      return { ...report, reasonCode: 'decision_conflict' };
    if (!receiptMatches(e)) return { ...report, reasonCode: 'receipt_mismatch' };
    if (!balancesMatch(e)) return { ...report, reasonCode: 'balance_mismatch' };
    if (options.snapshot !== undefined) {
      if (!snapshotMatches(e, options.snapshot))
        return { ...report, reasonCode: 'snapshot_conflict' };
      report.unverified = [
        'snapshot_authenticity',
        'source_records',
        'contract_state',
        'receipt_inclusion',
        'state_inclusion',
        'prior_transactions',
        'finality',
      ];
    }
    const height = options.indexedThrough;
    if (height !== undefined && Number.isSafeInteger(height) && height >= 0) {
      report.indexing = height < e.receipt.blockNumber ? 'lagging' : 'height-reached';
    }
    return {
      ...report,
      consistent: true,
      execution: 'transferred',
      reasonCode: 'evidence_consistent',
      amount: String(e.intent.amount),
      remaining: String(e.after.remaining),
    };
  } catch {
    // Never echo malformed evidence, signature bytes or provider data.
    return report;
  }
}
