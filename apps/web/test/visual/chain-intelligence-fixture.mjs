import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';

export const endpoint = '/api/v1/public/intelligence';
export const address = '0x' + 'ac'.repeat(20);
export const tx = '0x' + 'fe'.repeat(32);

export function snapshot(kind = 'restricted', statuses = []) {
  const generated = new Date().toISOString();
  const sources = ['ethereum', 'uksl'].map((name) => ({
    name,
    checked: generated,
    ok: true,
    count: 1,
    version: 'example',
    url: '',
    meta: {},
  }));
  const coverage = { start: 101, end: 150, head: 150, complete: false, segments: [[101, 150]] };
  const bytes = gzipSync(
    JSON.stringify({
      generated,
      sources,
      coverage,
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
      events: [{ address, asset: 'USDT', block: 125, kind, idx: 1, tx, at: generated }],
      statuses,
    })
  );
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const manifest = {
    schema: 1,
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
