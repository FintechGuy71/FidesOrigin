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

type Snapshot = [string, number, number, number];

function setup(
  options: {
    latest?: string;
    until?: number;
    code?: string;
    chain?: bigint;
    at?: (blockTag: string) => Snapshot;
  } = {}
) {
  const provider = new MockProvider(options.chain ?? 11155111n, ({ to, data, blockTag }) => {
    if (to.toLowerCase() !== contract || data !== abi.encodeFunctionData('snapshot'))
      throw Error('unexpected RPC');
    if (options.at) return abi.encodeFunctionResult('snapshot', options.at(blockTag));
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

  const old: Snapshot = [root, 64, now + 43000, 2];
  const next: Snapshot = [root, 78, now - 20 + 35 * 3600, 2];
  function signingRound() {
    const evidence = sample();
    evidence.issuer_labels.anchor.valid_until = time(43000);
    return evidence;
  }

  it('keeps the finalized proof during a pending same-root renewal', async () => {
    const { sdk } = setup({ at: (tag) => (tag === 'latest' ? next : old) });
    const from = { address, evidence: signingRound(), riskScore: 93 };
    const to = { address, evidence: signingRound() };
    await expect(
      sdk.precheckIssuerTransfer({ chainId: 1, token, from, to })
    ).resolves.toMatchObject({
      action: 'REVIEW',
      riskScore: 93,
      transactionAuthorized: false,
      from: { root, status: 'restricted', riskScore: 93, expiresAt: time(6000) },
      to: { root, status: 'restricted', riskScore: 75, expiresAt: time(6000) },
    });
  });

  it('checks the signing round against the previous commitment after finalization', async () => {
    const { provider, sdk } = setup({ at: (tag) => (tag === '0x7b' ? old : next) });
    const evidence = signingRound();
    const party = { address, evidence };
    await expect(
      sdk.precheckIssuerTransfer({ chainId: 1, token, from: party, to: party })
    ).resolves.toMatchObject({
      from: { status: 'restricted', riskScore: 75, root },
      to: { status: 'restricted', riskScore: 75, root },
      transactionAuthorized: false,
    });
    expect(provider.calls.map((call) => call.blockTag)).toEqual(['0x7d', 'latest', '0x7b']);
  });

  const rotated: Snapshot = [
    '0xd01b18c887d378d96dfc0b4b61c1f4054dcd0c0842c2f0361462fbb423d4c72c',
    78,
    now - 20 + 35 * 3600,
    2,
  ];
  function rotation() {
    return {
      ...signingRound(),
      generated: time(-90),
      issuer_transition: {
        root: rotated[0],
        active: 2,
        source_block: 78,
        generated: time(-20),
        expires_at: time(4800),
        proofs: [{ asset: 'USDC', proof: ['0x' + '77'.repeat(32)] }],
      },
    };
  }
  it('uses both paths for an unchanged leaf while a replacement is pending', async () => {
    const { sdk } = setup({ at: (tag) => (tag === 'latest' ? rotated : old) });
    const query = { chainId: 1 as const, address, token, evidence: rotation() };
    await expect(sdk.getIssuerRestriction(query)).resolves.toMatchObject({
      root,
      expiresAt: time(4800),
      action: 'REVIEW',
      riskScore: 75,
      transactionAuthorized: false,
    });
  });

  it('binds both paths to their actual snapshots after the new root finalizes', async () => {
    const { sdk, provider } = setup({ at: (tag) => (tag === '0x7b' ? old : rotated) });
    const query = { chainId: 1 as const, address, token, evidence: rotation(), riskScore: 96 };
    await expect(sdk.getIssuerRestriction(query)).resolves.toMatchObject({
      root: rotated[0],
      expiresAt: time(4800),
      action: 'REVIEW',
      riskScore: 96,
      transactionAuthorized: false,
    });
    expect(provider.calls.map((call) => call.blockTag)).toEqual(['0x7d', 'latest', '0x7b']);
  });

  it.each([
    ['unchanged source', [root, 64, next[2], 2]],
    ['source rollback', [root, 63, next[2], 2]],
    ['different count', [root, 78, next[2], 3]],
    ['premature renewal', [root, 78, now + 34 * 3600, 2]],
    ['future generation', [root, 78, now + 36 * 3600, 2]],
    ['shorter validity', [root, 78, now + 42000, 2]],
  ] satisfies [string, Snapshot][])('rejects a pending update with %s', async (_, invalid) => {
    const { sdk } = setup({ at: (tag) => (tag === 'latest' ? invalid : old) });
    await expect(
      sdk.getIssuerRestriction({ chainId: 1, address, token, evidence: signingRound() })
    ).resolves.toMatchObject({ status: 'unknown', riskScore: null, transactionAuthorized: false });
  });

  const invalidTransitions: [string, (r: ReturnType<typeof rotation>) => void][] = [
    ['old proof removed', (r) => (r.labels = [])],
    ['old receipt released', (r) => (r.events[0].kind = 'released')],
    ['old validity expired', (r) => (r.issuer_labels.anchor.valid_until = time(-1))],
    ['old proof altered', (r) => (r.labels[0].proof = [tx])],
    ['old source altered', (r) => (r.issuer_labels.anchor.source_block = 65)],
    ['old validity altered', (r) => (r.issuer_labels.anchor.valid_until = time(42000))],
    ['replacement lacks the leaf', (r) => (r.issuer_transition.proofs = [])],
    ['replacement proof altered', (r) => (r.issuer_transition.proofs[0].proof = [sibling])],
    ['wrong asset', (r) => (r.issuer_transition.proofs[0].asset = 'USDT')],
    ['ambiguous paths', (r) => r.issuer_transition.proofs.push(r.issuer_transition.proofs[0])],
    ['different count', (r) => (r.issuer_transition.active = 3)],
    ['different source', (r) => (r.issuer_transition.source_block = 79)],
    ['different root', (r) => (r.issuer_transition.root = sibling)],
    ['different deadline', (r) => (r.issuer_transition.generated = time(-19))],
    ['reversed generation', (r) => (r.generated = time(-15))],
    ['expired replacement', (r) => (r.issuer_transition.expires_at = time(-1))],
    ['overlong validity', (r) => (r.issuer_transition.expires_at = time(10800))],
  ];
  it.each(invalidTransitions)(
    'rejects rotation with %s before and after finality',
    async (_, mutate) => {
      const evidence = rotation();
      mutate(evidence);
      for (const at of [
        (tag: string) => (tag === 'latest' ? rotated : old),
        (tag: string) => (tag === '0x7b' ? old : rotated),
      ]) {
        await expect(
          setup({ at }).sdk.getIssuerRestriction({ chainId: 1, address, token, evidence })
        ).resolves.toMatchObject({
          status: 'unknown',
          riskScore: null,
          transactionAuthorized: false,
        });
      }
    }
  );

  it('does not reuse a different round or an unverifiable previous snapshot', async () => {
    const earlier = signingRound();
    earlier.generated = time(-21);
    const stale = signingRound();
    stale.issuer_labels.as_of_block = stale.coverage.end = 77;
    const unsigned = signingRound();
    unsigned.issuer_labels.anchor.source_block = 65;
    const { sdk } = setup({ at: (tag) => (tag === '0x7b' ? old : next) });
    for (const evidence of [earlier, stale, unsigned]) {
      await expect(
        sdk.getIssuerRestriction({ chainId: 1, address, token, evidence })
      ).resolves.toMatchObject({
        status: 'unknown',
        riskScore: null,
        transactionAuthorized: false,
      });
    }
    const missing = setup({
      at: (tag) => {
        if (tag === '0x7b') throw Error('history unavailable');
        return next;
      },
    });
    await expect(
      missing.sdk.getIssuerRestriction({ chainId: 1, address, token, evidence: signingRound() })
    ).resolves.toMatchObject({ status: 'unknown', riskScore: null, transactionAuthorized: false });
  });

  it('never borrows the renewed deadline to extend an older proof', async () => {
    const evidence = signingRound();
    evidence.issuer_labels.anchor.valid_until = time(1800);
    const original: Snapshot = [root, 64, now + 1800, 2];
    const { sdk } = setup({ at: (tag) => (tag === '0x7b' ? original : next) });
    await expect(
      sdk.getIssuerRestriction({ chainId: 1, address, token, evidence })
    ).resolves.toMatchObject({
      status: 'restricted',
      expiresAt: time(1800),
      transactionAuthorized: false,
    });
    evidence.issuer_labels.anchor.valid_until = time(-1);
    await expect(
      sdk.getIssuerRestriction({ chainId: 1, address, token, evidence })
    ).resolves.toMatchObject({ status: 'unknown', expiresAt: null, transactionAuthorized: false });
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
