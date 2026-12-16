import { getAddress, isHexString } from 'ethers';
import {
  buildPilotIntent,
  pilotInterface,
  pilotUInt,
  PILOT_TRANSFER_SELECTOR,
  type PilotDomain,
  type PilotInteger,
} from './pilot-data';

/** One direct call, with no outer operation, batch, authorization list or delegation. */
export interface PilotCall {
  chainId: number;
  from: string;
  to: string;
  value: PilotInteger;
  data: string;
}

/** Supply from a wallet's independent local configuration, never from a proposed call. */
export interface PilotCallLimits extends PilotDomain {
  executor: string;
  payer: string;
  recipient: string;
  issuer: string;
  issuerEpoch: PilotInteger;
  maxAmount: string | bigint;
  dataVersion: PilotInteger;
  policyVersion: PilotInteger;
  validAfter: PilotInteger;
  validUntil: PilotInteger;
}

const keys = ['chainId', 'from', 'to', 'value', 'data'];
function reject(reasonCode: string) {
  return { matches: false, transactionAuthorized: false, reasonCode } as const;
}

/**
 * Read-only constraints for a wallet or agent. Signature bytes are opaque ABI fields.
 * PilotAsset must enforce signatures, nonce, eligibility, limits and balances at execution.
 */
export function checkPilotCall(call: PilotCall, limits: PilotCallLimits, now: PilotInteger) {
  try {
    if (
      ![null, Object.prototype].includes(Object.getPrototypeOf(call)) ||
      Reflect.ownKeys(call).length !== keys.length ||
      !keys.every((key) => Object.getOwnPropertyDescriptor(call, key)?.value !== undefined)
    )
      return reject('unsupported_envelope');
    const { from, to, value, chainId, data } = call;
    if (
      chainId !== limits.chainId ||
      getAddress(to) !== getAddress(limits.verifyingContract) ||
      getAddress(from) !== getAddress(limits.executor) ||
      pilotUInt(value) !== 0n
    )
      return reject('wrong_context');
    if (!isHexString(data, true) || data.slice(0, 10).toLowerCase() !== PILOT_TRANSFER_SELECTOR)
      return reject('wrong_selector');
    const args = pilotInterface.decodeFunctionData('executeTransfer', data);
    if (pilotInterface.encodeFunctionData('executeTransfer', args) !== data.toLowerCase())
      return reject('noncanonical_calldata');
    const intent = buildPilotIntent(limits, args[0]).message;
    if (
      intent.executor !== getAddress(from) ||
      intent.from !== getAddress(limits.payer) ||
      intent.to !== getAddress(limits.recipient) ||
      intent.issuer !== getAddress(limits.issuer)
    )
      return reject('wrong_parties');
    if (
      (typeof limits.maxAmount !== 'bigint' && typeof limits.maxAmount !== 'string') ||
      BigInt(intent.amount) > pilotUInt(limits.maxAmount, 256, true)
    )
      return reject('amount_limit');
    if (
      BigInt(intent.dataVersion) !== pilotUInt(limits.dataVersion, 64) ||
      BigInt(intent.policyVersion) !== pilotUInt(limits.policyVersion, 64) ||
      BigInt(intent.issuerEpoch) !== pilotUInt(limits.issuerEpoch, 64)
    )
      return reject('version_mismatch');
    const time = pilotUInt(now, 64);
    if (
      BigInt(intent.validAfter) < pilotUInt(limits.validAfter, 64) ||
      BigInt(intent.deadline) > pilotUInt(limits.validUntil, 64) ||
      time < BigInt(intent.validAfter) ||
      time >= BigInt(intent.deadline)
    )
      return reject('outside_window');
    return { matches: true, transactionAuthorized: false, reasonCode: 'within_limits' } as const;
  } catch {
    return reject('malformed_input');
  }
}
