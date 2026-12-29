import { render, fireEvent, cleanup } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useRef } from 'react';
import PublicEvidence from '@/components/PublicEvidence';
import { webcrypto } from 'node:crypto';
import AddressCheck from '@/components/legacy/AddressCheck';
import { getDictionary } from '@/i18n/dictionaries';
import { verifiedSnapshotLabels } from '@/lib/issuer-proofs.mjs';
import { verifyIssuerEvidence } from '@/lib/issuer-labels';

vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

const address = '0x' + '81'.repeat(20);
const tx = '0x' + 'ab'.repeat(32);
const contract = '0x5ad0a4ebfb918a06e9ae2eeb6761aa6872c467a7';
const expiry = new Date(Date.now() + 120000).toISOString();
const generated = new Date().toISOString();
const summary = {
  schema: 1,
  chain: 'eip155:1',
  active: 3,
  addresses: 2,
  usdt: 2,
  usdc: 1,
  root: '0x' + '01'.repeat(32),
  as_of_block: 200,
  expires_at: expiry,
  anchor: {
    chain: 'eip155:11155111',
    contract,
    block: 300,
    source_block: 200,
    valid_until: expiry,
  },
};
const manifest = {
  schema: 1,
  generated,
  stale: false,
  transaction_authorized: false,
  coverage: { end: 200, latest: generated },
  totals: { facts: 23, issuer_events: 12, chain_addresses: 17 },
  audit: { verified_facts: 23, events: 12 },
  sources: [{ name: 'ethereum', ok: true }],
  issuer_labels: summary,
};
function Panel() {
  const details = useRef<HTMLDetailsElement>(null);
  return (
    <details open ref={details}>
      <PublicEvidence lang="cn" details={details} />
    </details>
  );
}
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const root = '0x' + 'b0f63f1c661fd5b9beba19de6aad6070d0bb40a58bb750356c8b1fe6812c89cb';
const record = {
  asset: 'USDT',
  address,
  tx,
  block: 120,
  idx: 258,
  state_block: 180,
  proof: ['0x' + 'da'.repeat(32), '0x' + '02'.repeat(32)],
  code: 'ISSUER_RESTRICTED',
  action: 'REVIEW',
};
const lookup = {
  ...manifest,
  chain: 'eip155:1',
  address,
  issuer_labels: { ...summary, root },
  labels: [record],
  events: [
    {
      asset: 'USDT',
      address,
      tx,
      idx: 258,
      block: 120,
      at: manifest.generated,
      kind: 'restricted',
    },
  ],
  statuses: [{ asset: 'USDT', address, block: 180, at: manifest.generated, restricted: true }],
};
function singleLabelSnapshot() {
  const one = {
    ...summary,
    active: 1,
    usdt: 1,
    usdc: 0,
    addresses: 1,
    root: '0x' + '229f80c95b5907f36c431d3edc68d8569341fd34d7ae00db39b5b4d4c84e1f29',
  };
  const doc = { ...manifest, issuer_labels: one };
  const snapshot = { ...lookup, issuer_labels: one };
  return { doc, snapshot };
}
it.each([
  ['one second inside', 1, true],
  ['exactly at', 0, true],
  ['one second outside', -1, false],
  ['one hour outside', -3600, false],
] as const)(
  'checks snapshot and address evidence %s the 27-hour limit at release expiry',
  async (_, offset, valid) => {
    vi.stubGlobal('crypto', webcrypto);
    const { doc, snapshot } = singleLabelSnapshot();
    const at = new Date(Date.parse(expiry) - 27 * 3600000 + offset * 1000).toISOString();
    const evidence = {
      ...snapshot,
      events: [{ ...lookup.events[0], at }],
      statuses: [{ ...lookup.statuses[0], at }],
    };
    const verified = await verifiedSnapshotLabels(doc, evidence);
    const scoped = verifyIssuerEvidence(address, {
      ...lookup,
      events: evidence.events,
      statuses: evidence.statuses,
    });
    if (valid) {
      expect(verified?.expiresAt).toBe(Date.parse(expiry));
      await expect(scoped).resolves.toMatchObject({ labels: [record] });
    } else {
      expect(verified).toBeNull();
      await expect(scoped).rejects.toThrow('Inconsistent issuer evidence');
    }
  }
);
it('checks the local snapshot tree and only trusts the matching anchored manifest', async () => {
  vi.stubGlobal('crypto', webcrypto);
  const { doc, snapshot } = singleLabelSnapshot();
  const one = doc.issuer_labels;
  expect((await verifiedSnapshotLabels(doc, snapshot))?.rows).toHaveLength(1);
  expect(
    await verifiedSnapshotLabels(doc, { ...snapshot, labels: [{ ...record, idx: 3 }] })
  ).toBeNull();
  expect(await verifiedSnapshotLabels({ ...doc, stale: true }, snapshot)).toBeNull();
  expect(
    await verifiedSnapshotLabels({ ...doc, issuer_labels: { ...one, anchor: null } }, snapshot)
  ).toBeNull();
  expect(
    await verifiedSnapshotLabels(doc, { ...snapshot, issuer_labels: { ...one, anchor: null } })
  ).toBeNull();
});
it('reconciles the last decision for assets outside the supplied label set', async () => {
  vi.stubGlobal('crypto', webcrypto);
  const { doc, snapshot } = singleLabelSnapshot();
  const event = { ...lookup.events[0], asset: 'USDC', block: 145, idx: 261 };
  const state = { ...lookup.statuses[0], asset: 'USDC', block: 150 };
  const verify = (kind: string, restricted: boolean, block = 150) =>
    verifiedSnapshotLabels(doc, {
      ...snapshot,
      events: [...snapshot.events, { ...event, kind }],
      statuses: [...snapshot.statuses, { ...state, restricted, block }],
    });
  expect(await verify('restricted', true)).toBeNull();
  expect(await verify('restricted', false)).toBeNull();
  expect(await verify('released', false, 140)).toBeNull();
  expect(await verify('released', false, 201)).toBeNull();
  expect(await verify('released', false)).toMatchObject({ rows: [record] });
});
it('retains burn-only history without creating a label or clearing a restricted account', async () => {
  vi.stubGlobal('crypto', webcrypto);
  const { doc, snapshot } = singleLabelSnapshot();
  const other = '0x' + '34'.repeat(20);
  const burn = { ...lookup.events[0], address: other, kind: 'destroyed', idx: 300 };
  const state = { ...lookup.statuses[0], address: other };
  expect(
    await verifiedSnapshotLabels(doc, {
      ...snapshot,
      events: [...snapshot.events, burn],
      statuses: [...snapshot.statuses, state],
    })
  ).toMatchObject({ rows: [record] });
  await expect(
    verifyIssuerEvidence(other, {
      ...snapshot,
      address: other,
      events: [burn],
      statuses: [state],
      labels: [],
    })
  ).rejects.toThrow('Inconsistent issuer evidence');
});
it('rejects missing or contradictory timestamps even for an otherwise valid tree', async () => {
  vi.stubGlobal('crypto', webcrypto);
  const { doc, snapshot } = singleLabelSnapshot();
  const before = new Date(Date.parse(generated) - 1000).toISOString();
  const after = new Date(Date.parse(generated) + 1000).toISOString();
  const event = lookup.events[0];
  const state = lookup.statuses[0];
  const stale = new Date(Date.parse(generated) - 28 * 3600000).toISOString();
  for (const bad of [
    {
      events: [{ ...event, at: before }],
      statuses: [{ ...state, block: 200, at: before }],
      labels: [{ ...record, state_block: 200 }],
    },
    { coverage: { end: 200 } },
    { coverage: { end: 200, latest: after } },
    { statuses: [{ ...state, at: undefined }] },
    { statuses: [{ ...state, at: before }] },
    { statuses: [{ ...state, at: after }] },
    { events: [{ ...event, at: undefined }] },
    { events: [{ ...event, at: 'not UTC' }] },
    { events: [{ ...event, at: after }] },
    {
      statuses: [state, { ...state, asset: 'USDC', at: stale, restricted: false }],
      events: [event, { ...event, asset: 'USDC', at: stale, kind: 'released', idx: 259 }],
    },
  ]) {
    expect(
      await verifiedSnapshotLabels(doc, { ...snapshot, ...bad }),
      JSON.stringify(bad)
    ).toBeNull();
  }
  // A historical restriction still counts when the state was freshly confirmed.
  expect(
    await verifiedSnapshotLabels(doc, { ...snapshot, events: [{ ...event, at: stale }] })
  ).toMatchObject({ rows: [record] });
});
async function check(payload: unknown) {
  vi.stubGlobal('crypto', webcrypto);
  const get = vi.fn(async (url: string) =>
    url.includes('intelligence') ? Response.json(payload) : new Response(null, { status: 503 })
  );
  vi.stubGlobal('fetch', get);
  const ui = render(<AddressCheck lang="cn" dict={getDictionary('cn').addressCheck} />, {
    container: document.createElement('div'),
  });
  const requests = () => get.mock.calls.filter(([url]) => url.includes('intelligence'));
  fireEvent.change(ui.getByRole('textbox'), { target: { value: address } });
  expect(requests()).toHaveLength(0);
  fireEvent.click(await ui.findByText('Ethereum 主网 · 发行方限制'));
  const field = ui.getByRole('searchbox');
  expect((field as HTMLInputElement).value).toBe('');
  fireEvent.change(field, { target: { value: address } });
  expect(requests()).toHaveLength(0);
  fireEvent.submit(field.closest('form')!);
  expect(requests().map(([url]) => url)).toEqual([
    '/api/v1/public/intelligence?chain=eip155%3A1&address=' + address,
  ]);
  return ui;
}
it('checks a mainnet address only on request and verifies its proof before showing a label', async () => {
  const ui = await check(lookup);
  await ui.findByText('USDT · 发行方限制');
  expect(ui.container.querySelector('a[href="https://etherscan.io/tx/' + tx + '"]')).toBeTruthy();
  expect(ui.container.querySelector('.ac-result')).toBeNull();
  expect(ui.getByText(root)).toBeTruthy();
  fireEvent.change(ui.getByRole('searchbox'), { target: { value: '' } });
  expect(ui.queryByText(root)).toBeNull();
});
it('separates anchored Ethereum labels and unique addresses from the multichain evidence', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json(manifest))
  );
  const ui = render(<Panel />);
  await ui.findByText('23');
  await ui.findByText('正式限制标签');
  const details = ui.container.querySelector('#issuer-labels');
  expect(details?.textContent).toContain('正式限制标签3');
  expect(details?.textContent).toContain('去重地址2');
  expect(details?.textContent).toContain('USDT2');
  expect(details?.textContent).toContain('USDC1');
  expect(details?.querySelector('a[href="/cn/address-check#issuer-restrictions"]')).toBeTruthy();
  expect(details?.querySelector('a')?.href).toContain(
    'https://sepolia.etherscan.io/address/' + contract
  );
});
it('revokes issuer counts on snapshot expiry even after a tab is restored', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json(manifest))
  );
  const ui = render(<Panel />);
  await ui.findByText(summary.root);
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse(expiry));
  fireEvent(window, new Event('pageshow'));
  expect(ui.queryByText(summary.root)).toBeNull();
  expect(ui.getByText(/暂时无法确认有效的链上版本/)).toBeTruthy();
  expect(ui.container.querySelector('#issuer-labels dl')?.textContent).toContain('正式限制标签—');
});
it('does not promote unanchored candidates when public counts remain available', async () => {
  const candidate = { ...summary, anchor: null };
  const response = {
    ...manifest,
    issuer_labels: candidate,
    steps: [{ name: 'states', ok: false }],
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json(response))
  );
  const ui = render(<Panel />);
  await ui.findByText(/部分来源待复核/);
  await ui.findByText(/暂时无法确认有效的链上版本/);
  expect(ui.queryByText(candidate.root)).toBeNull();
  expect(ui.getByText('23')).toBeTruthy();
});
it.each([
  ['missing source list', { ...manifest, sources: undefined }],
  ['inconsistent totals', { ...manifest, audit: { ...manifest.audit, events: 0 } }],
  ['missing authorization field', { ...manifest, transaction_authorized: undefined }],
])('fails closed on %s in public evidence', async (_, response) => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json(response))
  );
  const ui = render(<Panel />);
  await ui.findByText(/暂时无法核验/);
  expect(ui.queryByText(summary.root)).toBeNull();
  expect(ui.queryByText('23')).toBeNull();
});
it('withdraws a previous address match at expiry and keeps malformed queries local', async () => {
  const ui = await check(lookup);
  await ui.findByText(root);
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse(expiry));
  fireEvent.focus(window);
  expect(ui.queryByText(root)).toBeNull();
  expect(ui.getByText(/暂时无法确认有效的链上版本/)).toBeTruthy();
  const field = ui.getByRole('searchbox');
  fireEvent.change(field, { target: { value: '0x123' } });
  fireEvent.submit(field.closest('form')!);
  expect(ui.getByText(/请填写完整的 Ethereum 地址/)).toBeTruthy();
  expect(
    vi.mocked(fetch).mock.calls.filter(([url]) => String(url).includes('intelligence'))
  ).toHaveLength(1);
});
it('does not treat a missing match as permission to transfer', async () => {
  const ui = await check({ ...lookup, labels: [], events: [], statuses: [] });
  await ui.findByText(/未命中正式标签，不代表地址安全/);
});
it.each([
  ['stale', { ...lookup, stale: true }],
  ['malformed proof', { ...lookup, labels: [{ ...record, proof: ['0xbad'] }] }],
  ['missing issuer summary', { ...lookup, issuer_labels: undefined }],
  ['missing event index', { ...lookup, events: [{ ...lookup.events[0], idx: undefined }] }],
  ['unknown event kind', { ...lookup, events: [{ ...lookup.events[0], kind: 'pending' }] }],
  ['duplicate event', { ...lookup, events: [...lookup.events, ...lookup.events] }],
  ['wrong issuer code', { ...lookup, labels: [{ ...record, code: 'APPROVED' }] }],
  ['wrong address', { ...lookup, address: '0x' + 'cc'.repeat(20) }],
  ['wrong scope', { ...lookup, chain: 'eip155:11155111' }],
  ['unconfirmed', { ...lookup, issuer_labels: { ...summary, anchor: null } }],
  [
    'expired',
    { ...lookup, issuer_labels: { ...lookup.issuer_labels, expires_at: '2000-01-01T00:00:00Z' } },
  ],
  [
    'expired anchor',
    {
      ...lookup,
      issuer_labels: {
        ...lookup.issuer_labels,
        anchor: { ...summary.anchor, valid_until: '2000-01-01T00:00:00Z' },
      },
    },
  ],
  ['tampered proof', { ...lookup, labels: [{ ...record, proof: record.proof.slice(1) }] }],
  [
    'future anchor',
    {
      ...lookup,
      issuer_labels: { ...lookup.issuer_labels, anchor: { ...summary.anchor, source_block: 210 } },
    },
  ],
  ['excessive scope', { ...lookup, transaction_authorized: true }],
  ['coverage mismatch', { ...lookup, coverage: { end: 199 } }],
  [
    'withdrawn',
    {
      ...lookup,
      events: [{ ...lookup.events[0], kind: 'released', block: 154 }, ...lookup.events],
    },
  ],
  ['unrestricted', { ...lookup, statuses: [{ ...lookup.statuses[0], restricted: false }] }],
])('hides formal results for %s', async (_, payload) => {
  const ui = await check(payload);
  await ui.findByText(/暂时无法确认有效的链上版本/);
  expect(ui.queryByText(/USDT · 发行方限制/)).toBeNull();
  expect(ui.queryByText(/未命中正式标签/)).toBeNull();
});
