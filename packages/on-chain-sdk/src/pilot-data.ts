import {
  getAddress,
  Interface,
  isHexString,
  keccak256,
  TypedDataEncoder,
  ZeroAddress,
  ZeroHash,
} from 'ethers';

export interface PilotDomain {
  chainId: number;
  verifyingContract: string;
  name?: 'FidesOrigin Pilot';
  version?: '1';
}

export type PilotInteger = bigint | number | string;
export interface PilotRelease {
  dataVersion: PilotInteger;
  policyVersion: PilotInteger;
  root: string;
  manifestHash?: string;
  profileUpdatedAt: PilotInteger;
  profileCount: PilotInteger;
  rootIndex: PilotInteger;
  validAfter: PilotInteger;
  validUntil: PilotInteger;
  round: PilotInteger;
}

export interface PilotPermit {
  intentHash: string;
  fromRevision: PilotInteger;
  toRevision: PilotInteger;
}

export interface PilotIntent {
  from: string;
  to: string;
  executor: string;
  amount: string | bigint;
  selector?: string;
  dataVersion: PilotInteger;
  policyVersion: PilotInteger;
  validAfter: PilotInteger;
  deadline: PilotInteger;
  nonce: PilotInteger;
  issuer: string;
  issuerEpoch: PilotInteger;
}

// Matches PilotAsset.sol. Keep the typed-data fields and Solidity tuple in the same order.
const intentFields =
  'address from,address to,address executor,uint256 amount,bytes4 selector,' +
  'uint64 dataVersion,uint64 policyVersion,uint64 validAfter,uint64 deadline,uint256 nonce,' +
  'address issuer,uint64 issuerEpoch';

export const PILOT_ASSET_ABI = [
  `function executeTransfer((${intentFields}) intent,bytes payerSignature,bytes issuerSignature)`,
  'event Transfer(address indexed from,address indexed to,uint256 amount)',
  'event IntentConsumed(bytes32 indexed intentHash,address indexed from,uint256 indexed nonce,uint256 remaining)',
  'error PendingReview(uint256 eligibleAt)',
] as const;

export const pilotInterface = new Interface(PILOT_ASSET_ABI);
export const PILOT_TRANSFER_SELECTOR = pilotInterface.getFunction('executeTransfer')!.selector;
export const dailyLimit = 120n;
const cooldown = 60n;

export function pilotUInt(value: PilotInteger, bits = 256, positive = false): bigint {
  if (
    typeof value !== 'bigint' &&
    !(typeof value === 'number' && Number.isSafeInteger(value)) &&
    !(typeof value === 'string' && value.length <= 78 && /^(0|[1-9][0-9]*)$/.test(value))
  )
    throw new Error('Expected an unsigned base-10 integer');
  const n = BigInt(value);
  if (n < (positive ? 1n : 0n) || n >= 1n << BigInt(bits)) throw new Error('Integer out of range');
  return n;
}

function account(input: string): string {
  const address = getAddress(input);
  if (address === ZeroAddress) throw new Error('Zero address');
  return address;
}

function nonzeroHash(value: string): string {
  if (!isHexString(value, 32) || value === ZeroHash) throw new Error('Expected a nonzero bytes32');
  return value.toLowerCase();
}

function fields(signature: string) {
  return signature.split(',').map((field) => {
    const [type, name] = field.split(' ');
    return { type, name };
  });
}

function typedData<T extends object>(
  input: PilotDomain,
  primaryType: string,
  definition: string,
  message: T
) {
  if (
    ![31337, 11155111].includes(input.chainId) ||
    (input.name !== undefined && input.name !== 'FidesOrigin Pilot') ||
    (input.version !== undefined && input.version !== '1')
  )
    throw new Error('Unsupported PilotAsset domain');
  const domain = {
    name: 'FidesOrigin Pilot' as const,
    version: '1' as const,
    chainId: input.chainId,
    verifyingContract: account(input.verifyingContract),
  };
  const types = { [primaryType]: fields(definition) };
  const digest = TypedDataEncoder.hash(domain, types, message);
  return { domain, types, primaryType, message, digest };
}

/** Build EIP-712 material for an external payer. No signing or network access occurs here. */
export function buildPilotIntent(domain: PilotDomain, intent: PilotIntent) {
  const from = account(intent.from);
  const to = account(intent.to);
  const issuer = account(intent.issuer);
  if (from === to || from === issuer || to === issuer) throw new Error('Invalid intent parties');
  if (intent.selector !== undefined && intent.selector !== PILOT_TRANSFER_SELECTOR) {
    throw new Error('Unexpected transfer selector');
  }
  if (typeof intent.amount !== 'string' && typeof intent.amount !== 'bigint') {
    throw new Error('Use a decimal string or bigint in base units');
  }
  const validAfter = pilotUInt(intent.validAfter, 64);
  const deadline = pilotUInt(intent.deadline, 64);
  if (deadline <= validAfter || deadline - validAfter > 300n)
    throw new Error('Invalid intent window');
  return typedData(domain, 'Intent', intentFields, {
    from,
    to,
    executor: account(intent.executor),
    amount: String(pilotUInt(intent.amount, 256, true)),
    selector: PILOT_TRANSFER_SELECTOR,
    dataVersion: String(pilotUInt(intent.dataVersion, 64, true)),
    policyVersion: String(pilotUInt(intent.policyVersion, 64, true)),
    validAfter: String(validAfter),
    deadline: String(deadline),
    nonce: String(pilotUInt(intent.nonce)),
    issuer,
    issuerEpoch: String(pilotUInt(intent.issuerEpoch, 64, true)),
  });
}

export function buildPilotPermit(domain: PilotDomain, permit: PilotPermit) {
  return typedData(domain, 'Permit', 'bytes32 intentHash,uint64 fromRevision,uint64 toRevision', {
    intentHash: nonzeroHash(permit.intentHash),
    fromRevision: String(pilotUInt(permit.fromRevision, 64, true)),
    toRevision: String(pilotUInt(permit.toRevision, 64, true)),
  });
}

/** Recompute the synthetic v1 manifest, including the protocol's daily limit and cooldown. */
export function buildPilotRelease(domain: PilotDomain, release: PilotRelease) {
  const validAfter = pilotUInt(release.validAfter, 64);
  const validUntil = pilotUInt(release.validUntil, 64);
  const updated = pilotUInt(release.profileUpdatedAt, 256, true);
  if (updated > validAfter || validUntil <= validAfter || validUntil - validAfter > 26n * 3600n) {
    throw new Error('Invalid release window');
  }
  const dataVersion = String(pilotUInt(release.dataVersion, 64, true));
  const policyVersion = String(pilotUInt(release.policyVersion, 64, true));
  const root = nonzeroHash(release.root);
  const profileCount = String(pilotUInt(release.profileCount));
  const rootIndex = String(pilotUInt(release.rootIndex));
  const manifestHash = keccak256(
    pilotInterface
      .getAbiCoder()
      .encode(
        [
          'string',
          'address',
          'uint64',
          'uint64',
          'bytes32',
          'uint256',
          'uint256',
          'uint256',
          'uint256',
          'uint256',
        ],
        [
          'fidesorigin-synthetic-v1',
          domain.verifyingContract,
          dataVersion,
          policyVersion,
          root,
          rootIndex,
          updated,
          profileCount,
          dailyLimit,
          cooldown,
        ]
      )
  );
  if (release.manifestHash !== undefined && manifestHash !== nonzeroHash(release.manifestHash)) {
    throw new Error('Manifest does not match the synthetic release');
  }
  return typedData(
    domain,
    'Release',
    'uint64 dataVersion,uint64 policyVersion,bytes32 root,bytes32 manifestHash,' +
      'uint256 profileUpdatedAt,uint256 profileCount,uint256 rootIndex,uint64 validAfter,uint64 validUntil,uint64 round',
    {
      dataVersion,
      policyVersion,
      root,
      manifestHash,
      profileUpdatedAt: String(updated),
      profileCount,
      rootIndex,
      validAfter: String(validAfter),
      validUntil: String(validUntil),
      round: String(pilotUInt(release.round, 64, true)),
    }
  );
}
