import decision from '../../api/lib/decision.js';

// The browser also checks membership proofs before displaying the score.
function issuerScope(value, address) {
  if (value?.transaction_authorized !== false) return false;
  const { status, evidence } = value;
  const hit = status === 'match';
  if (value.action !== (hit ? 'review' : null) || value.risk_score !== (hit ? 75 : null)) return false;
  if (status === 'unavailable') return evidence === null;
  return (hit || status === 'no_match') && evidence?.chain === 'eip155:1' &&
    evidence.address === address.toLowerCase() && evidence.transaction_authorized === false &&
    evidence.stale === false && Array.isArray(evidence.labels) && (evidence.labels.length > 0) === hit;
}

// The automation context is discarded after this lookup. Never release a
// rejected request to the ordinary page endpoint, even on a deployment error.
export async function observeReleaseRisk(page, base, address, submit, request = fetch) {
  const failure = new Error('Read-only UI observation failed');
  const origin = new URL(base).origin;
  if (new URL(page.url()).origin !== origin || !/^0x[0-9a-f]{40}$/i.test(address)) throw failure;
  const result = Promise.withResolvers();
  let started = false;
  let failed = false;
  await page.context().route('**/*', async route => {
    try {
      const original = route.request();
      const url = new URL(original.url());
      // Allow static assets, never another lookup or an alternate API call.
      if (original.method() === 'GET' && !['fetch', 'xhr'].includes(original.resourceType()) &&
          !url.searchParams.has('address') && !url.pathname.includes('/api/')) return route.fallback();
      // These two page counters can finish loading after the form is ready.
      if (original.method() === 'GET' && !url.username && !url.password &&
          [origin + '/api/v1/public/stats', origin + '/api/v1/public/onchain-profiles'].includes(url.href)) {
        return route.fallback();
      }
      const query = url.searchParams;
      const includeIssuer = query.get('include_issuer') === 'true';
      if (started || failed || original.method() !== 'GET' || url.origin !== origin ||
          url.username || url.password || url.hash ||
          url.pathname !== '/api/v1/public/risk-check' ||
          query.size !== (includeIssuer ? 4 : 3) ||
          query.get('address') !== address || query.get('chainId') !== '11155111' ||
          !['en', 'cn', 'tw', 'jp'].includes(query.get('lang'))) throw failure;
      started = true;
      // Construct a fresh request without browser credentials, cookies,
      // custom headers or arbitrary query parameters.
      const target = new URL('/api/v1/public/risk-observation', origin);
      target.search = new URLSearchParams({
        address, chainId: '11155111', lang: query.get('lang'), operation: 'screen', read_only: 'true',
        ...(includeIssuer && { include_issuer: 'true' }),
      });
      const response = await request(target.href, {
        method: 'GET', redirect: 'error', signal: AbortSignal.timeout(60_000),
        headers: { Accept: 'application/json', 'Cache-Control': 'no-cache' },
      });
      const cache = (response.headers.get('cache-control') ?? '').replace(/"(?:[^"\\]|\\.)*(?:"|$)/g, '""');
      if (response.status !== 200 || response.redirected || (response.url && response.url !== target.href) ||
          response.headers.get('X-FidesOrigin-Read-Only') !== 'true' ||
          !cache.split(',').some(value => value.trim().toLowerCase() === 'no-store')) throw failure;
      const body = await response.text();
      const payload = JSON.parse(body);
      if (!payload?.screening || payload.error_code != null || !decision.matchesScope(payload, address, {
        chain: 'sepolia', fields: { operation: 'screen' },
      })) throw failure;
      if (includeIssuer && !issuerScope(payload.issuer_screening, address)) throw failure;
      await route.fulfill({
        status: 200, contentType: 'application/json', body,
        headers: { 'Cache-Control': 'no-store', 'X-FidesOrigin-Read-Only': 'true' },
      });
      result.resolve(payload);
    } catch {
      failed = true;
      await route.abort('blockedbyclient').catch(() => {});
      result.reject(failure);
    }
  });
  const timer = setTimeout(() => result.reject(failure), 60_000);
  try {
    const [payload] = await Promise.all([result.promise, submit()]);
    if (failed) throw failure;
    return payload;
  } catch {
    throw failure;
  } finally {
    clearTimeout(timer);
  }
}
