import { describe, expect, it } from 'vitest';
import { Interface } from 'ethers';
import { assessTransferEffect, Decision } from '../src/index';

const from = '0x' + '11'.repeat(20);
const to = '0x' + '22'.repeat(20);
const asset = '0x' + '33'.repeat(20);
const vault = '0x' + '44'.repeat(20);
const record = '0x' + '55'.repeat(32);
const hash = '0x' + '66'.repeat(32);
const blockHash = '0x' + '77'.repeat(32);
const chainId = 31337;
const receipt = {
  hash,
  blockHash,
  blockNumber: 16,
  from,
  to: asset,
  status: 1,
  index: 0,
  logs: [],
};
const before = { payer: 10n, receiver: 0n, vault: 0n };
const input = {
  chainId,
  observedChainId: chainId,
  hash,
  from,
  to,
  asset,
  amount: 5n,
  vault,
  receipt,
  before,
  after: before,
  decision: Decision.HOLD,
};

const abi = new Interface([
  'event Transfer(address indexed from,address indexed to,uint256 amount)',
  'event FundsQuarantined(bytes32 indexed recordId,address indexed originalOwner,address token,uint256 amount,string reason,uint256 timestamp)',
]);
const log = (address: string, index: number, name: string, args: unknown[]) => ({
  address,
  index,
  transactionHash: hash,
  transactionIndex: 0,
  blockHash,
  blockNumber: 16,
  ...abi.encodeEventLog(name, args),
});

describe('transfer outcome with a successful receipt', () => {
  it('22: a successful receipt with a false result cannot establish a payment', () => {
    const failed = { ...input, decision: Decision.ALLOW, returned: false };
    expect(assessTransferEffect(failed)).toBe('not-executed');
    const movement = {
      receipt: { ...receipt, logs: [log(asset, 0, 'Transfer', [from, to, 5n])] },
      after: { payer: 5n, receiver: 5n, vault: 0n },
    };
    expect(assessTransferEffect({ ...failed, ...movement })).toBe('unverified');
    expect(assessTransferEffect({ ...failed, ...movement, returned: true })).toBe('transferred');
  });

  it('23: HOLD with a true return and a vault event but no deposit still requires review', () => {
    const event = log(vault, 0, 'FundsQuarantined', [
      record,
      from,
      asset,
      5n,
      'Cooldown',
      1700000000,
    ]);
    const held = { ...input, returned: true, receipt: { ...receipt, logs: [event] } };
    expect(assessTransferEffect(held)).toBe('review-required');
    const transfer = log(asset, 0, 'Transfer', [from, vault, 5n]);
    expect(
      assessTransferEffect({
        ...held,
        receipt: { ...receipt, logs: [transfer, { ...event, index: 1 }] },
        after: { payer: 5n, receiver: 0n, vault: 0n },
      })
    ).toBe('unverified');
  });

  it('does not report execution on a false return or HOLD without a deposit', () => {
    expect(assessTransferEffect({ ...input, decision: Decision.ALLOW, returned: false })).toBe(
      'not-executed'
    );
    expect(assessTransferEffect(input)).toBe('review-required');
    expect(assessTransferEffect({ ...input, receipt: null })).toBe('pending');
    expect(assessTransferEffect({ ...input, hash: null, receipt: null })).toBe('not-submitted');
  });

  it('requires both a vault event and actual movement to the expected vault', () => {
    const logs = [
      log(asset, 0, 'Transfer', [from, vault, 5n]),
      log(vault, 1, 'FundsQuarantined', [record, from, asset, 5n, 'Cooldown', 1700000000]),
    ];
    const held = {
      ...input,
      receipt: { ...receipt, logs },
      after: { payer: 5n, receiver: 0n, vault: 5n },
    };
    expect(assessTransferEffect(held)).toBe('escrowed');
    expect(assessTransferEffect({ ...held, after: before })).not.toBe('escrowed');
    expect(
      assessTransferEffect({ ...held, receipt: { ...receipt, logs: logs.slice(0, 1) } })
    ).not.toBe('escrowed');
    expect(assessTransferEffect({ ...held, receipt: { ...held.receipt, status: 0 } })).toBe(
      'reverted'
    );
  });

  it('binds the transfer event and both balance deltas to the intended chain and transaction', () => {
    const logs = [log(asset, 0, 'Transfer', [from, to, 5n])];
    const paid = {
      ...input,
      decision: Decision.FLAG,
      receipt: { ...receipt, logs },
      after: { payer: 5n, receiver: 5n, vault: 0n },
    };
    expect(assessTransferEffect(paid)).toBe('transferred');
    expect(assessTransferEffect({ ...paid, observedChainId: 1 })).toBe('unverified');
    expect(assessTransferEffect({ ...paid, hash: record })).toBe('unverified');
    expect(assessTransferEffect({ ...paid, after: before })).toBe('unverified');
    expect(assessTransferEffect({ ...paid, returned: false })).not.toBe('transferred');
  });
});
