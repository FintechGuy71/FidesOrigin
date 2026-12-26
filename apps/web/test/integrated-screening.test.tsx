import { render, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { webcrypto } from 'node:crypto';
import HeroScreen from '@/components/HeroScreen';
import AddressCheck from '@/components/legacy/AddressCheck';
import DemoExperience from '@/components/legacy/DemoExperience';
import { getDictionary } from '@/i18n/dictionaries';
import { fetchPublicRisk } from '@/lib/risk-check';

vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

const address = '0x' + '81'.repeat(20);
const expiry = new Date(Date.now() + 600000).toISOString();
const generated = new Date().toISOString();
const screening = {
  address,
  chain: 'sepolia',
  operation: 'screen',
  asset: null,
  list_status: 'no_match',
  action: 'allow',
  quality: 'valid',
  community_listed: false,
  data_version: 'sepolia-v1',
  policy_version: 'screening-v1',
  covered_sources: ['ofac'],
  transaction_authorized: false,
  sources: [],
  reason_codes: [],
  evidence_at: generated,
  read_at: generated,
  expires_at: expiry,
  risk_score: '2',
};
const base = {
  address,
  chain: 'sepolia',
  risk_score: 2,
  risk_level: 'LOW',
  known_address: true,
  screening,
};
const labels = ['USDC', 'USDT'].map((asset, index) => ({
  address,
  asset,
  idx: 257 + index,
  tx: '0x' + (index ? 'ab' : 'cd').repeat(32),
  state_block: 180,
  block: 120,
  code: 'ISSUER_RESTRICTED',
  action: 'REVIEW',
  proof: [
    '0x' +
      (index
        ? 'aba47ee2c47df0cff7a20c1884b5b95f5087e07593241fd7a6895a463df926c8'
        : '229f80c95b5907f36c431d3edc68d8569341fd34d7ae00db39b5b4d4c84e1f29'),
  ],
}));
const evidence = {
  address,
  chain: 'eip155:1',
  stale: false,
  generated,
  sha256: 'a1'.repeat(32),
  coverage: { end: 200, latest: generated },
  transaction_authorized: false,
  issuer_labels: {
    schema: 1,
    chain: 'eip155:1',
    active: 2,
    addresses: 1,
    usdc: 1,
    usdt: 1,
    root: '0x' + '40b8e3d9f9bc8a3b83dbb97ce23ed4efd8a7ef3d99a9ab82c9a55309fe063b08',
    as_of_block: 200,
    expires_at: expiry,
    anchor: {
      chain: 'eip155:11155111',
      contract: '0x5ad0a4ebfb918a06e9ae2eeb6761aa6872c467a7',
      block: 300,
      source_block: 200,
      valid_until: expiry,
    },
  },
  labels,
  events: labels.map(({ tx, idx, block, asset }) => ({
    address,
    tx,
    idx,
    block,
    asset,
    at: generated,
    kind: 'restricted',
  })),
  statuses: labels.map(({ asset }) => ({
    address,
    asset,
    block: 180,
    at: generated,
    restricted: true,
  })),
};
const issuer = {
  status: 'match',
  risk_score: 75,
  action: 'review',
  transaction_authorized: false,
  evidence,
};
const reply = { ...base, issuer_screening: issuer };
it('keeps a confirmed Sepolia block if the issuer chunk is unavailable after deployment', async () => {
  const block = {
    ...screening,
    action: 'block',
    list_status: 'match',
    sources: ['ofac'],
    risk_score: '95',
  };
  respond({ ...reply, risk_score: 95, risk_level: 'CRITICAL', screening: block });
  vi.doMock('@/lib/issuer-assessment', () => {
    throw new Error('ChunkLoadError');
  });
  try {
    expect(await fetchPublicRisk(address, 'en')).toMatchObject({
      screening: block,
      issuer: { status: 'unavailable', rating: { risk_score: 95, risk_level: 'CRITICAL' } },
    });
  } finally {
    vi.doUnmock('@/lib/issuer-assessment');
  }
});
function respond(payload: unknown) {
  const get = vi.fn(async (url: string) =>
    url.includes('risk-check') ? Response.json(payload) : new Response(null, { status: 503 })
  );
  vi.stubGlobal('fetch', get);
  return get;
}

beforeEach(() => vi.stubGlobal('crypto', webcrypto));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('opts into one address check and keeps the original Sepolia score beside verified Ethereum evidence', async () => {
  const get = respond(reply);
  const risk = await fetchPublicRisk(address, 'cn');
  expect(get.mock.calls).toHaveLength(1);
  expect(
    new URL(get.mock.calls[0][0], 'https://fidesorigin.com').searchParams.get('include_issuer')
  ).toBe('true');
  expect(risk).toMatchObject({
    risk_score: 2,
    screening,
    issuer: { status: 'match', rating: { risk_score: 75, risk_level: 'MEDIUM' } },
  });
});

function hero(payload: unknown) {
  const get = respond(payload);
  const ui = render(<HeroScreen lang="cn" d={getDictionary('cn').home.hero.screen} />);
  const field = ui.getByRole('textbox');
  fireEvent.change(field, { target: { value: address } });
  fireEvent.submit(field.closest('form')!);
  return { result: ui.getByRole('status'), get };
}
it('shows a single combined score, both assets and review on the compact form', async () => {
  const { result, get } = hero(reply);
  await waitFor(() => expect(result.textContent).toContain('MEDIUM'));
  expect(result.textContent).toContain('75/100');
  expect(result.textContent).toContain('Sepolia 2/100');
  expect(result.textContent).toContain('Ethereum 主网发行方限制');
  expect(result.textContent).toContain('USDC / USDT');
  expect(result.textContent).toContain('需要复核');
  expect(result.textContent).not.toMatch(/LOW|筛查通过|阻止/);
  expect(get.mock.calls).toHaveLength(1);
});

it('uses the verified issuer tags and event links in the checker and both demo tabs', async () => {
  const get = respond(reply);
  const dict = getDictionary('en');
  const checker = render(<AddressCheck dict={dict.addressCheck} lang="en" />, {
    container: document.createElement('div'),
  });
  fireEvent.change(checker.getByRole('textbox'), { target: { value: address } });
  fireEvent.click(checker.getByRole('button', { name: dict.addressCheck.checkBtn }));
  const result = checker.container.querySelector('.ac-result');
  await waitFor(() => expect(result?.textContent).toContain('Ethereum mainnet issuer restriction'));
  expect(result?.textContent).toContain('Review required');
  expect(result?.textContent).not.toContain('Screening passed');
  expect(
    Array.from(result?.querySelectorAll('.detail-value') ?? []).filter((el) =>
      el.textContent?.includes('USDC / USDT')
    )
  ).toHaveLength(2);
  expect(result?.querySelectorAll('a[href^="https://etherscan.io/tx/"]')).toHaveLength(2);
  expect(result?.querySelector('.risk-safe')).toBeNull();
  checker.unmount();

  const demo = render(<DemoExperience dict={dict.demo} lang="en" />, {
    container: document.createElement('div'),
  });
  fireEvent.change(demo.getByRole('textbox'), { target: { value: address } });
  fireEvent.click(demo.getByRole('button', { name: dict.demo.screenBtn }));
  for (const tab of demo.getAllByRole('tab')) {
    fireEvent.click(tab);
    const status = demo.getByRole('status');
    await waitFor(() => expect(status.textContent).toContain('Review required'));
    expect(status.textContent).toContain('MEDIUM');
    expect(status.textContent).toContain('USDC / USDT');
    expect(status.textContent?.match(/USDC \/ USDT/g)).toHaveLength(2);
    expect(status.textContent).not.toContain('Screening passed');
  }
  expect(get.mock.calls.filter(([url]) => url.includes('risk-check'))).toHaveLength(2);
});
it('keeps an existing block and a higher Sepolia rating on a simultaneous issuer hit', async () => {
  const { result } = hero({
    ...reply,
    risk_level: 'CRITICAL',
    risk_score: 95,
    screening: {
      ...screening,
      risk_score: '95',
      action: 'block',
      list_status: 'match',
      sources: ['ofac'],
    },
  });
  await waitFor(() => expect(result.textContent).toContain('CRITICAL'));
  expect(result.textContent).toContain('95/100');
  expect(result.textContent).toContain('指定范围内命中');
  expect(result.textContent).toContain('阻止');
  expect(result.textContent).toContain('USDC / USDT');
  expect(result.textContent).not.toContain('筛查通过');
});

it('revokes the composite rating on the earlier issuer expiry even when Sepolia is still current', async () => {
  const expires_at = new Date(Date.now() + 90_000).toISOString();
  const { result } = hero({
    ...reply,
    issuer_screening: {
      ...issuer,
      evidence: { ...evidence, issuer_labels: { ...evidence.issuer_labels, expires_at } },
    },
  });
  await waitFor(() => expect(result.textContent).toContain('MEDIUM'));
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.parse(expires_at));
  try {
    fireEvent.focus(window);
    expect(result.textContent).toContain('证据已过期');
    expect(result.textContent).not.toMatch(/MEDIUM|USDC|75\/100/);
  } finally {
    clock.mockRestore();
  }
});

it.each([
  ['missing issuer assessment', undefined],
  ['missing finality time', { ...issuer, evidence: { ...evidence, coverage: { end: 200 } } }],
  [
    'old finalized block',
    {
      ...issuer,
      evidence: {
        ...evidence,
        coverage: { end: 200, latest: new Date(Date.now() - 10800000).toISOString() },
      },
    },
  ],
  [
    'expired state',
    {
      ...issuer,
      evidence: {
        ...evidence,
        events: evidence.events.map((e) => ({
          ...e,
          at: new Date(Date.now() - 28 * 3600000).toISOString(),
        })),
        statuses: evidence.statuses.map((s) => ({
          ...s,
          at: new Date(Date.now() - 27 * 3600000).toISOString(),
        })),
      },
    },
  ],
  [
    'later release',
    {
      ...issuer,
      evidence: {
        ...evidence,
        events: [...evidence.events, { ...evidence.events[0], kind: 'released', block: 170 }],
      },
    },
  ],
  [
    'issuer reader unavailable',
    {
      status: 'unavailable',
      risk_score: null,
      action: null,
      transaction_authorized: false,
      evidence: null,
    },
  ],
  ['wrong scope', { ...issuer, evidence: { ...evidence, chain: 'eip155:11155111' } }],
  [
    'expired',
    {
      ...issuer,
      evidence: {
        ...evidence,
        issuer_labels: { ...evidence.issuer_labels, expires_at: '2000-01-01T00:00:00Z' },
      },
    },
  ],
  [
    'proof changed',
    { ...issuer, evidence: { ...evidence, labels: [labels[0], { ...labels[1], proof: [] }] } },
  ],
  [
    'premature publication',
    {
      ...issuer,
      evidence: { ...evidence, issuer_labels: { ...evidence.issuer_labels, anchor: null } },
    },
  ],
  ['unsolicited approval', { ...issuer, transaction_authorized: true }],
  ['additive score', { ...issuer, risk_score: 100 }],
  ['stale version', { ...issuer, evidence: { ...evidence, stale: true } }],
])('requires review without displaying a formal restriction or a pass for %s', async (_, bad) => {
  const { result } = hero({ ...reply, issuer_screening: bad });
  await waitFor(() => expect(result.textContent).toContain('暂时无法核实'));
  expect(result.textContent).toContain('需要复核');
  expect(result.textContent).not.toMatch(/LOW|筛查通过|USDC|75\/100/);
});

it('removes the issuer floor after release and retains the independent base score', async () => {
  const statuses = evidence.statuses.map((s) => ({ ...s, restricted: false }));
  const releases = evidence.events.map((r) => ({ ...r, kind: 'released', block: 140 }));
  const { result } = hero({
    ...reply,
    issuer_screening: {
      ...issuer,
      status: 'no_match',
      risk_score: null,
      action: null,
      evidence: { ...evidence, labels: [], events: [...evidence.events, ...releases], statuses },
    },
  });
  await waitFor(() => expect(result.textContent).toContain('LOW'));
  expect(result.textContent).toContain('未命中发行方限制');
  expect(result.textContent).toContain('2/100');
  expect(result.textContent).not.toContain('75/100');
  expect(result.textContent).toContain('本次查询不授予交易权限');
});

it.each([
  ['retained active event', { ...evidence, labels: [], statuses: [] }],
  [
    'conflicting state',
    {
      ...evidence,
      labels: [],
      statuses: evidence.statuses.map((s) => ({ ...s, restricted: false })),
    },
  ],
  [
    'foreign address',
    {
      ...evidence,
      labels: [],
      events: [],
      statuses: [{ ...evidence.statuses[0], address: '0x' + '11'.repeat(20), restricted: false }],
    },
  ],
  ['invalid snapshot', { ...evidence, sha256: 'missing', labels: [], events: [], statuses: [] }],
])('does not surface a pass with an invalid no-match (%s)', async (_, bad) => {
  const { result } = hero({
    ...reply,
    issuer_screening: {
      ...issuer,
      status: 'no_match',
      risk_score: null,
      action: null,
      evidence: bad,
    },
  });
  await waitFor(() => expect(result.textContent).not.toContain('筛查中'));
  expect(result.textContent).toContain('需要复核');
  expect(result.textContent).not.toMatch(/LOW|筛查通过/);
});
