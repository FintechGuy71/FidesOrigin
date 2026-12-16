import { getAddress, Interface, isHexString, ZeroAddress, ZeroHash } from 'ethers';
import { Decision } from './types';
import { pilotInterface, pilotUInt, type PilotInteger } from './pilot-data';
import type { PilotReceipt } from './pilot-evidence';

interface Balances {
  payer: PilotInteger;
  receiver: PilotInteger;
  vault?: PilotInteger;
}

export interface TransferEvidence {
  chainId: number;
  observedChainId: number;
  asset: string;
  from: string;
  to: string;
  amount: string | bigint;
  hash: string | null;
  receipt: PilotReceipt | null;
  decision: Decision;
  returned?: boolean;
  vault?: string;
  before: Balances;
  after: Balances;
}

export type TransferEffect =
  | 'not-submitted'
  | 'pending'
  | 'reverted'
  | 'not-executed'
  | 'unverified'
  | 'review-required'
  | 'escrowed'
  | 'transferred';

const vaultInterface = new Interface([
  'event FundsQuarantined(bytes32 indexed recordId,address indexed originalOwner,address token,uint256 amount,string reason,uint256 timestamp)',
]);

export function boundLogs(receipt: PilotReceipt): boolean {
  return (
    Number.isSafeInteger(receipt.blockNumber) &&
    receipt.blockNumber > 0 &&
    Number.isSafeInteger(receipt.index) &&
    receipt.index >= 0 &&
    isHexString(receipt.hash, 32) &&
    receipt.hash !== ZeroHash &&
    isHexString(receipt.blockHash, 32) &&
    receipt.blockHash !== ZeroHash &&
    Array.isArray(receipt.logs) &&
    receipt.logs.every(
      (log, index) =>
        log.transactionHash === receipt.hash &&
        log.transactionIndex === receipt.index &&
        log.blockHash === receipt.blockHash &&
        log.blockNumber === receipt.blockNumber &&
        !log.removed &&
        Number.isSafeInteger(log.index) &&
        log.index >= 0 &&
        (index === 0 || receipt.logs[index - 1].index + 1 === log.index)
    )
  );
}

/** Evaluate a single direct ERC-20 movement against transaction-scoped state changes. */
export function assessTransferEffect(input: TransferEvidence): TransferEffect {
  try {
    const { chainId, hash, receipt, before, after, decision, returned } = input;
    if (!Number.isSafeInteger(chainId) || chainId <= 0 || chainId !== input.observedChainId)
      return 'unverified';
    if (!hash && !receipt) return 'not-submitted';
    if (!isHexString(hash, 32) || hash === ZeroHash) return 'unverified';
    if (!receipt) return 'pending';
    if (receipt.hash !== hash) return 'unverified';
    if (receipt.status === 0) return 'reverted';
    if (receipt.status !== 1 || !boundLogs(receipt)) return 'unverified';
    const asset = getAddress(input.asset);
    const from = getAddress(input.from);
    const to = getAddress(input.to);
    const vault = input.vault && getAddress(input.vault);
    const amount = pilotUInt(input.amount, 256, true);
    if (from === to || [asset, from, to].includes(ZeroAddress)) return 'unverified';
    const debited = pilotUInt(before.payer) - pilotUInt(after.payer);
    const credited = pilotUInt(after.receiver) - pilotUInt(before.receiver);
    const movements = receipt.logs.filter(
      (log) =>
        getAddress(log.address) === asset &&
        log.topics[0] === pilotInterface.getEvent('Transfer')!.topicHash
    );
    const unchanged = debited === 0n && credited === 0n && !movements.length;
    if (returned === false || decision === Decision.BLOCK)
      return unchanged ? 'not-executed' : 'unverified';
    if (returned !== undefined && returned !== true) return 'unverified';
    if (decision === Decision.HOLD && unchanged) return 'review-required';
    if (movements.length !== 1 || debited !== amount) return 'unverified';
    const transfer = pilotInterface.parseLog(movements[0]);
    if (transfer?.args.from !== from || transfer.args.amount !== amount) return 'unverified';
    if (decision === Decision.ALLOW || decision === Decision.FLAG) {
      return transfer.args.to === to && credited === amount ? 'transferred' : 'unverified';
    }
    if (
      decision !== Decision.HOLD ||
      !vault ||
      [from, to, ZeroAddress].includes(vault) ||
      transfer.args.to !== vault ||
      credited !== 0n ||
      before.vault === undefined ||
      after.vault === undefined ||
      pilotUInt(after.vault) - pilotUInt(before.vault) !== amount
    )
      return 'unverified';
    const deposits = receipt.logs.filter(
      (log) =>
        getAddress(log.address) === vault &&
        log.topics[0] === vaultInterface.getEvent('FundsQuarantined')!.topicHash
    );
    if (deposits.length !== 1 || deposits[0].index <= movements[0].index) return 'unverified';
    const deposit = vaultInterface.parseLog(deposits[0]);
    return deposit?.args.originalOwner === from &&
      deposit.args.amount === amount &&
      deposit.args.token === asset &&
      deposit.args.recordId !== ZeroHash
      ? 'escrowed'
      : 'unverified';
  } catch {
    return 'unverified';
  }
}
