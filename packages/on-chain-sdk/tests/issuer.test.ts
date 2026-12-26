import { creation } from '../../../ops/intelligence/registry.json';
import { Interface, sha256 } from 'ethers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FidesOriginSDK, SEPOLIA_ADDRESSES } from '../src/index';
import { MockProvider } from '../src/mock-provider';

// Public two-leaf vector computed independently from the ABI domain.
const address = '0x' + '44'.repeat(20);
const tx = '0x' + '55'.repeat(32);
const sibling = '0x' + '66'.repeat(32);
const root = '0x' + '83d243348bc13ce996953ee3025b5a14de7db3eb821a19ec3e14b95426316cbc';
const contract = '0x5ad0a4ebfb918a06e9ae2eeb6761aa6872c467a7';
const token = '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48';
const abi = new Interface(['function snapshot() view returns (bytes32,uint64,uint64,uint32)']);
const runtime = '0x' + creation.slice(-2552 * 2);
const now = Math.floor(Date.now() / 1000);
const time = (delta: number) => new Date((now + delta) * 1000).toISOString();

function sample() {
  const event = { asset: 'USDC', address, tx, idx: 9, block: 57 };
  return {
    address,
    chain: 'eip155:1',
    transaction_authorized: false,
    stale: false,
    generated: time(-20),
    coverage: { latest: time(-880), end: 78 },
    issuer_labels: {
      schema: 1,
      chain: 'eip155:1',
      as_of_block: 78,
      expires_at: time(6000),
      root,
      usdt: 1,
      usdc: 1,
      active: 2,
      addresses: 2,
      anchor: {
        chain: 'eip155:11155111',
        contract,
        block: 123,
        source_block: 64,
        valid_until: time(90000),
      },
    },
    statuses: [{ asset: 'USDC', address, restricted: true, block: 63, at: time(-1100) }],
    events: [{ ...event, kind: 'restricted', at: time(-1250) }],
    labels: [
      { ...event, code: 'ISSUER_RESTRICTED', action: 'REVIEW', state_block: 63, proof: [sibling] },
    ],
  };
}

function setup(options: { latest?: string; until?: number; code?: string; chain?: bigint } = {}) {
  const provider = new MockProvider(options.chain ?? 11155111n, ({ to, data, blockTag }) => {
    if (to.toLowerCase() !== contract || data !== abi.encodeFunctionData('snapshot'))
      throw Error('unexpected RPC');
    return abi.encodeFunctionResult('snapshot', [
      blockTag === 'latest' ? (options.latest ?? root) : root,
      64,
      options.until ?? now + 90000,
      2,
    ]);
  });
  const perform = provider._perform.bind(provider);
  provider._perform = async (req) => {
    if (req.method === 'getCode') return options.code ?? runtime;
    const result = await perform(req);
    return req.method === 'getBlock' ? { ...result, number: 125, timestamp: now - 800 } : result;
  };
  return { provider, sdk: new FidesOriginSDK(SEPOLIA_ADDRESSES, provider) };
}

describe('Ethereum issuer restrictions over the Sepolia commitment', () => {
  // The repository uses jsdom. Keep Node crypto's Buffer in the same realm as ethers.
  beforeAll(() => sha256.register((data) => Uint8Array.from(sha256._(data))));
  afterAll(() => sha256.register(sha256._));
  it('raises only the requested asset to review, without sending addresses to RPC', async () => {
    const { provider, sdk } = setup();
    const query = { chainId: 1 as const, token, address, evidence: sample(), riskScore: 23 };
    await expect(sdk.getIssuerRestriction(query)).resolves.toMatchObject({
      chainId: 1,
      asset: 'USDC',
      address,
      status: 'restricted',
      action: 'REVIEW',
      riskScore: 75,
      code: 'ISSUER_RESTRICTED',
      root,
      transactionAuthorized: false,
    });
    expect(provider.calls.map((c) => c.blockTag)).toEqual(['0x7d', 'latest']);
    expect(provider.calls.every((c) => c.data === abi.encodeFunctionData('snapshot'))).toBe(true);
  });

  it('checks both parties against one snapshot without lowering a higher score', async () => {
    const { provider, sdk } = setup();
    const from = { address, evidence: sample(), riskScore: 88.75 };
    const to = { address: '0x' + '77'.repeat(20), evidence: null, riskScore: 91 };
    const result = await sdk.precheckIssuerTransfer({ chainId: 1, token, from, to });
    expect(result).toMatchObject({
      from: { action: 'REVIEW', riskScore: 88.75 },
      to: { action: 'UNKNOWN', riskScore: 91 },
      riskScore: 91,
      action: 'REVIEW',
      transactionAuthorized: false,
    });
    expect(provider.calls.length).toBe(2);
  });

  it('rejects a superseded same-root receipt and accepts the renewed snapshot', async () => {
    const renewed = now + 100000;
    const { sdk } = setup({ until: renewed });
    const query = { chainId: 1 as const, address, token, evidence: sample() };
    await expect(sdk.getIssuerRestriction(query)).resolves.toMatchObject({
      status: 'unknown',
      transactionAuthorized: false,
    });
    query.evidence.issuer_labels.anchor.valid_until = time(100000);
    await expect(sdk.getIssuerRestriction(query)).resolves.toMatchObject({
      status: 'restricted',
      riskScore: 75,
      root,
      transactionAuthorized: false,
    });
  });
  it('does not manufacture a zero score on a pair of missing membership proofs', async () => {
    const party = { address, evidence: null };
    await expect(
      setup().sdk.precheckIssuerTransfer({ chainId: 1, token, from: party, to: party })
    ).resolves.toMatchObject({
      action: 'UNKNOWN',
      riskScore: null,
      transactionAuthorized: false,
    });
  });

  const cases: [string, (x: ReturnType<typeof sample>) => void][] = [
    ['cross-chain evidence', (x) => (x.chain = 'eip155:11155111')],
    ['different account', (x) => (x.address = '0x' + '99'.repeat(20))],
    ['expired evidence', (x) => (x.issuer_labels.expires_at = time(-1))],
    ['stale state', (x) => (x.statuses[0].at = time(-27 * 3600))],
    ['expired head', (x) => (x.coverage.latest = time(-10800))],
    ['wrong deployed registry', (x) => (x.issuer_labels.anchor.contract = address)],
    ['inconsistent totals', (x) => (x.issuer_labels.usdc = 0)],
    ['unexpected authorization', (x) => (x.transaction_authorized = true)],
    ['future settlement', (x) => (x.issuer_labels.anchor.block = 127)],
    ['missing receipt', (x) => (x.events = [])],
    ['replacement proof', (x) => (x.labels[0].proof = [tx])],
    ['conflicting state', (x) => (x.statuses[0].restricted = false)],
    ['wrong event time', (x) => (x.events[0].at = time(-100))],
    ['duplicated result', (x) => x.labels.push(x.labels[0])],
    ['later release', (x) => x.events.push({ ...x.events[0], block: 60, kind: 'released' })],
    ['missing label', (x) => (x.labels = [])],
  ];
  it.each(cases)('returns no clearance or score decrease for %s', async (_, mutate) => {
    const evidence = sample();
    mutate(evidence);
    await expect(
      setup().sdk.getIssuerRestriction({ chainId: 1, address, token, evidence, riskScore: 83 })
    ).resolves.toMatchObject({
      status: 'unknown',
      action: 'UNKNOWN',
      riskScore: 83,
      code: null,
      transactionAuthorized: false,
    });
  });
  it.each([{ latest: sibling }, { until: now - 1 }, { until: now + 90100 }, { code: '0x' }])(
    'refuses an unsettled, expired, renewed or replaced root %j',
    async (options) => {
      await expect(
        setup(options).sdk.getIssuerRestriction({ chainId: 1, address, token, evidence: sample() })
      ).resolves.toMatchObject({
        status: 'unknown',
        riskScore: null,
        transactionAuthorized: false,
      });
    }
  );
  it('validates both networks and the exact mainnet token without assuming a negative proof', async () => {
    const query = { chainId: 1 as const, address, token, evidence: sample() };
    await expect(setup({ chain: 1n }).sdk.getIssuerRestriction(query)).rejects.toMatchObject({
      code: 'CHAIN_ID_MISMATCH',
    });
    await expect(
      setup().sdk.getIssuerRestriction({ ...query, token: address })
    ).rejects.toMatchObject({ code: 'INVALID_ISSUER_SCOPE' });
    await expect(
      setup().sdk.getIssuerRestriction({
        ...query,
        token: '0xdac17f958d2ee523a2206206994597c13d831ec7',
      })
    ).resolves.toMatchObject({
      asset: 'USDT',
      status: 'unknown',
      riskScore: null,
      transactionAuthorized: false,
    });
  });
});
