'use strict';

// Fixed public read paths only. Never log addresses, payloads, or API headers.
const assert = require('node:assert/strict');
const { matchesScope } = require('../apps/api/lib/decision');

const routes = [
  'https://fidesorigin.com/api/v1/public/risk-observation',
  'https://api.fidesorigin.com/v1/public/risk-observation',
];
const address = '0x101ce0cedd142f199c9ef61739ae59b6611a0fc0';

async function verify(request = fetch) {
  const observations = [];
  const answers = new Map();
  let consistent = true;
  const get = async url => request(url, {
    redirect: 'error', signal: AbortSignal.timeout(65000),
    headers: { Accept: 'application/json', 'Cache-Control': 'no-cache' },
  });
  for (const [endpoint, status] of [['health', 'healthy'], ['ready', 'ready']]) {
    const response = await get('https://fidesorigin-backend.onrender.com/' + endpoint);
    assert.equal(response.status, 200, 'Backend health request failed');
    assert.equal((await response.json()).status, status, 'Backend not ready');
  }
  for (const base of routes) {
    // Older deployments can ignore query parameters on a normal lookup.
    // The dedicated endpoint must exist at both layers before any probe succeeds.
    const params = new URLSearchParams({ address, chainId: '11155111', operation: 'transfer', read_only: 'true' });
    const observe = async () => {
      const response = await get(base + '?' + params);
      assert.ok(response.status !== 404, 'Read-only observation endpoint unavailable');
      return response;
    };
    const missing = await observe();
    // A rate-limited probe is a failed probe. Name that cause instead of
    // reporting a gateway defect that was never observed.
    assert.ok(missing.status === 400 && (await missing.json()).code === 'MISSING_CONTEXT',
      missing.status === 429 ? 'Public screening gateway rate limited this probe'
        : 'Gateway accepts unscoped transfer screening');
    for (const operation of ['transfer', 'screen']) {
      const started = performance.now();
      params.set('operation', operation);
      if (operation === 'transfer') params.set('asset', 'native');
      else params.delete('asset');
      const response = await observe();
      assert.equal(response.status, 200,
        response.status === 429 ? 'Public screening gateway rate limited this probe' : 'Screening unavailable');
      assert.ok(response.headers.get('X-FidesOrigin-Read-Only') === 'true', 'Read-only screening unconfirmed');
      // Commas inside quoted directive values do not separate directives.
      const cacheControl = (response.headers.get('Cache-Control') || '').replace(/"(?:[^"\\]|\\.)*(?:"|\\?$)/g, '""');
      assert.ok(/(?:^|,)[ \t]*no-store[ \t]*(?:,|$)/i.test(cacheControl), 'Read-only screening requires no-store');
      const body = await response.json();
      const s = body.screening;
      const fields = operation === 'transfer' ? { operation, asset: 'native' } : { operation };
      assert.ok(matchesScope(body, address, { chain: 'sepolia', fields }), 'Invalid screening decision or scope');
      if (operation === 'transfer' || s.community_listed || s.registry_flag || body.risk_score >= 80) {
        assert.ok(['block', 'review'].includes(s.action), 'Reference signal was ignored');
      }
      if (s.list_status === 'match' || s.registry_flag || body.risk_score >= 80) {
        assert.equal(s.action, 'block', 'A hard policy block is missing');
      }
      const now = Date.now();
      const age = now - Date.parse(s.evidence_at);
      const answer = JSON.stringify([s.list_status, s.action, s.quality, s.registry_flag, s.community_listed, body.risk_score]);
      if (answers.has(operation) && answers.get(operation) !== answer) consistent = false;
      answers.set(operation, answer);
      observations.push({
        path: new URL(base).host, operation, ms: Math.round(performance.now() - started),
        ageSeconds: Number.isFinite(age) && age >= 0 ? Math.floor(age / 1000) : null,
        cache: response.headers.get('x-vercel-cache'),
        quality: s.quality, list: s.list_status, action: s.action,
        snapshot: s.data_version, policy: s.policy_version, block: s.block_number, blockHash: s.block_hash,
        root: s.root, evidenceMs: Date.parse(s.evidence_at), expiryMs: Date.parse(s.expires_at),
        current: s.quality === 'valid' && s.list_status !== 'unknown' && s.degraded === false &&
          typeof s.registry_flag === 'boolean' && typeof s.community_listed === 'boolean' && !!s.data_version && !!s.policy_version &&
          Number.isSafeInteger(s.block_number) && s.block_number > 0 &&
          [s.block_hash, s.root].every(value => /^0x[0-9a-f]{64}$/i.test(value) && !/^0x0+$/i.test(value)) &&
          ['ofac', 'hmt', 'openSanctions'].every(source => s.covered_sources?.includes(source)) &&
          Date.parse(s.evidence_at) <= now && now < Date.parse(s.expires_at),
      });
    }
  }
  const same = key => new Set(observations.map(row => row[key])).size === 1;
  const finished = Date.now();
  const shared = consistent &&
    ['snapshot', 'policy', 'block', 'blockHash', 'root', 'evidenceMs', 'expiryMs'].every(same);
  const first = observations[0];
  return {
    protocolReady: true,
    releaseReady: shared && observations.every(row => row.current && row.expiryMs > finished),
    // An expired snapshot can still be identified when the decision is degraded.
    releaseExpired: shared && typeof first.snapshot === 'string' && first.snapshot.length > 0 &&
      first.evidenceMs < first.expiryMs && first.expiryMs <= finished,
    observations,
  };
}

module.exports = { verify };
if (require.main === module) {
  verify().then(report => {
    console.log(JSON.stringify(report, null, 2));
    if (!report.releaseReady && !process.argv.includes('--protocol-only')) process.exitCode = 2;
  }).catch(error => {
    console.error(error instanceof assert.AssertionError ? error.message : 'Public endpoint unavailable');
    process.exitCode = 1;
  });
}
