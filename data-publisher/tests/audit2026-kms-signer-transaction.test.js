/**
 * Regression test for the AWS KMS signer transaction path.
 *
 * [Audit 2026-12-08 P0] AbstractSigner.populateTransaction() always injects
 * "from"; ethers' Transaction.from() asserts "unsigned transaction cannot
 * define '.from'" for an unsigned transaction — so the KMS signing path threw
 * before a single byte was signed and the publisher could never write on-chain
 * in KMS mode.
 *
 * The test signs a real transaction with a local key (the KMS transport is
 * irrelevant for the transaction construction) and asserts:
 *   - the raw transaction parses again with ethers.Transaction.from()
 *   - the recovered "from" equals the signer address
 *   - signature.serialized is always 65 bytes (r||s||parity)
 */
'use strict';

process.env.RISK_REGISTRY_ADDRESS = '0x953f985f38f94d6159c0600d1f15D543895cE896';
process.env.FATF_RISK_REGISTRY_ADDRESS = process.env.RISK_REGISTRY_ADDRESS;
process.env.PUBLISHER_PRIVATE_KEY = '0x' + '11'.repeat(32);

const { ethers, SigningKey } = require('ethers');
const { KMSAbstractSigner } = require('../dist/src/kms-key-manager.js');

const TEST_PK = '0x' + '11'.repeat(32);
const KEY = new SigningKey(TEST_PK);
const ADDRESS = new ethers.Wallet(TEST_PK).address;

function fakeProvider(chainId) {
  return {
    _isProvider: true,
    getNetwork: async () => ({ chainId: BigInt(chainId), name: 'test' }),
    getTransactionCount: async () => 7,
    getFeeData: async () => ({
      maxFeePerGas: 1000000000n,
      maxPriorityFeePerGas: 1000000000n,
      gasPrice: 1000000000n,
    }),
    estimateGas: async () => 21000n,
    resolveName: async (name) => name,
  };
}

function signer(chainId, address = ADDRESS) {
  return new KMSAbstractSigner(
    { send: async () => ({}) },
    address,
    fakeProvider(chainId),
    chainId,
    async (msgHash) => KEY.sign(msgHash).serialized
  );
}

const TX = {
  to: '0x' + '33'.repeat(20),
  value: 1n,
  nonce: 0,
  gasLimit: 21000n,
  maxFeePerGas: 1000000000n,
  maxPriorityFeePerGas: 1000000000n,
  type: 2,
};

describe('audit2026: AWS KMS signer transaction path', () => {
  it('signs a real transaction that ethers can parse again', async () => {
    const raw = await signer(31337).signTransaction(TX);

    const parsed = ethers.Transaction.from(raw);
    expect(parsed.from).toBe(ADDRESS);
    expect(parsed.to).toBe(TX.to);
    expect(parsed.chainId).toBe(31337n);

    // The flat signature must always be 65 bytes (r || s || parity).
    const serialized = parsed.signature.serialized;
    expect(serialized).toMatch(/^0x[0-9a-f]{130}$/);
    expect((serialized.length - 2) / 2).toBe(65);
  });

  it('produces a 65 byte signature on a large chain id as well', async () => {
    const raw = await signer(11155111).signTransaction(TX);
    const parsed = ethers.Transaction.from(raw);
    expect((parsed.signature.serialized.length - 2) / 2).toBe(65);
    expect(parsed.from).toBe(ADDRESS);
  });

  it('rejects a non-positive chain id', async () => {
    await expect(signer(0).signTransaction(TX)).rejects.toThrow(/Invalid chainId/);
  });

  it('rejects a signature that recovers to a different address', async () => {
    const other = new ethers.Wallet('0x' + '22'.repeat(32)).address;
    await expect(signer(31337, other).signTransaction(TX)).rejects.toThrow(
      /Signature recovery mismatch/
    );
  });
});
