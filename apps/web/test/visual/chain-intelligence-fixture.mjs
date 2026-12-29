import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';

export const endpoint = '/api/v1/public/intelligence';
export const address = '0x' + 'ac'.repeat(20);
export const tx = '0x' + 'fe'.repeat(32);

export function snapshot(
  kind = 'restricted',
  statuses = [],
  includeLabels = false,
  { generated = new Date().toISOString(), eventAt = generated, minutes = 10, pending = false } = {}
) {
  const expiry = new Date(Date.parse(generated) + minutes * 60000).toISOString();
  const issuer = includeLabels
    ? {
        issuer_labels: {
          schema: 1,
          chain: 'eip155:1',
          active: 1,
          addresses: 1,
          usdt: 1,
          usdc: 0,
          root:
            '0x' +
            createHash('sha256')
              .update(Buffer.of(0))
              .update('FidesOrigin:issuer:v1:eip155:1:USDT')
              .update(Buffer.from(address.slice(2) + tx.slice(2) + '00000001', 'hex'))
              .digest('hex'),
          as_of_block: 150,
          expires_at: expiry,
          anchor: pending
            ? null
            : {
                chain: 'eip155:11155111',
                contract: '0x5ad0a4ebfb918a06e9ae2eeb6761aa6872c467a7',
                block: 300,
                source_block: 145,
                valid_until: expiry,
              },
        },
      }
    : {};
  const sources = ['ethereum', 'uksl'].map((name) => ({
    name,
    checked: generated,
    ok: true,
    count: 1,
    version: 'example',
    url: '',
    meta: {},
  }));
  const coverage = {
    start: 101,
    end: 150,
    head: 150,
    latest: generated,
    complete: false,
    segments: [[101, 150]],
  };
  const bytes = gzipSync(
    JSON.stringify({
      generated,
      sources,
      coverage,
      ...issuer,
      ...(includeLabels && {
        labels: [{ asset: 'USDT', address, tx, idx: 1, block: 125, state_block: 140 }],
      }),
      facts: [
        {
          address,
          chain: 'eip155:1',
          source: 'uksl',
          label: 'official_reference',
          entity: 'uksl:42',
          ref: 'uksl:42:1',
          asset: '',
          since: generated,
          until: null,
          details: {},
        },
      ],
      events: [{ address, asset: 'USDT', block: 125, kind, idx: 1, tx, at: eventAt }],
      statuses,
    })
  );
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const manifest = {
    schema: 1,
    transaction_authorized: false,
    ...issuer,
    generated,
    sources,
    coverage,
    stale: false,
    file: 'evidence-' + sha256 + '.json.gz',
    sha256,
    size: bytes.length,
    totals: { facts: 1, retired: 0, issuer_events: 1, states: statuses.length },
  };
  return { manifest, bytes };
}

export function mockIntelligence(page, current = snapshot()) {
  return page.route('**' + endpoint + '*', (route) => {
    const { pathname, search } = new URL(route.request().url());
    if (pathname === endpoint && !search) return route.fulfill({ json: current.manifest });
    if (pathname === endpoint && search === '?format=gzip&sha256=' + current.manifest.sha256) {
      return route.fulfill({ contentType: 'application/gzip', body: current.bytes });
    }
    return route.abort();
  });
}
