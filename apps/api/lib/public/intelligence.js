// GET /v1/public/intelligence — public evidence only. No screening or backend writes.
// The Python publisher owns the evidence. As for public metrics, only disposable,
// request-independent upstream reads are shared. Never retain lookups or decisions.
const { createHash } = require('node:crypto');
const { promisify } = require('node:util');
const gunzip = promisify(require('node:zlib').gunzip);
const { withMiddleware, sendError, SCOPE, isValidEthereumAddress } = require('../../api/_lib/utils');
const { checkRateLimit } = require('../../api/_middleware/rateLimit');
const { aggregateCache } = require('./aggregate-cache');

const LIMIT = { max: 20, window: 60, prefix: 'ratelimit:public-intelligence' };
const BASE = 'https://github.com/FintechGuy71/FidesOrigin/releases/download/intelligence-data-v1/';
const STALE_MS = 3 * 60 * 60 * 1000;
const MAX_RESPONSE_BYTES = 3950000;
const MAX_JSON = 32 * 1024 * 1024;
const SHA256 = /^[a-f0-9]{64}$/;

// Only fixed pointers or a validated manifest filename reach this function.
async function download(file, limit, timeout) {
  const init = {
    redirect: /** @type {const} */ ('manual'),
    headers: { 'Accept-Encoding': 'identity' },
    signal: AbortSignal.timeout(timeout),
  };
  let response = await fetch(BASE + file, init);
  if ([301, 302, 303, 307, 308].includes(response.status)) {
    await response.body?.cancel();
    const url = new URL(response.headers.get('location'));
    if (url.protocol !== 'https:' || url.username || url.password
        || !['release-assets.githubusercontent.com', 'objects.githubusercontent.com'].includes(url.host)) {
      throw new Error('Unexpected release redirect');
    }
    response = await fetch(url.href, init);
  }
  if (response.status !== 200 || !response.body || Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel();
    throw new Error('Release asset unavailable');
  }
  const bytes = Buffer.alloc(limit);
  const reader = response.body.getReader();
  let length = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return bytes.subarray(0, length);
    if (length + value.length > limit) {
      await reader.cancel();
      throw new Error('Oversized release asset');
    }
    bytes.set(value, length);
    length += value.length;
  }
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function parseManifest(bytes) {
  const doc = JSON.parse(bytes.toString('utf8'));
  const { schema, generated, file, sha256, size, totals, coverage, audit, sources, run_id, steps } = doc;
  const time = Date.parse(generated);
  if (schema !== 1 || typeof sha256 !== 'string' || !SHA256.test(sha256)
      || file !== `evidence-${sha256}.json.gz`
      || !Number.isSafeInteger(size) || size < 1 || size > MAX_RESPONSE_BYTES
      || typeof generated !== 'string' || !Number.isFinite(time) || time > Date.now()
      || new Date(time).toISOString().replace('.000Z', 'Z') !== generated.replace('.000Z', 'Z')
      || ![totals, coverage, audit].every(isObject) || !Array.isArray(sources) || !sources.every(isObject)
      || (audit.generated !== undefined && audit.generated !== generated)
      || (steps !== undefined && (!Array.isArray(steps) || !steps.every(isObject)))
      || (doc.transaction_authorized !== undefined && doc.transaction_authorized !== false)
      || !(Number.isSafeInteger(run_id) && run_id > 0 || typeof run_id === 'string' && run_id.length)) {
    throw new Error('Invalid release manifest');
  }
  return {
    schema, generated, file, sha256, size, totals, coverage, audit, sources, run_id,
    ...(steps && { steps }), transaction_authorized: false,
  };
}

// Coalesce concurrent reads and cache failures for one minute to bound retries.
const readManifest = aggregateCache(async () => {
  for (const name of ['current.json', 'standby.json']) {
    try {
      return parseManifest(await download(name, 128 * 1024, 4000));
    } catch {
      // A pointer may be missing briefly during replacement. Never log signed URLs.
    }
  }
  return null;
});

// One cache slot per instance, independent of user input. Reuse the immutable
// artifact across manifest refreshes until the publisher changes the digest.
let artifact;
function getArtifact({ sha256, file, size }) {
  if (artifact?.sha256 === sha256 && artifact.size === size) return artifact;
  let retryAt = 0;
  const readBytes = aggregateCache(async () => {
    if (Date.now() < retryAt) throw new Error('Release unavailable');
    try {
      const bytes = await download(file, size, 12000);
      if (bytes.length !== size || bytes[0] !== 0x1f || bytes[1] !== 0x8b
          || createHash('sha256').update(bytes).digest('hex') !== sha256) {
        throw new Error('Invalid release bytes');
      }
      return bytes;
    } catch (error) {
      retryAt = Date.now() + 30000;
      throw error;
    }
  }, 3600000);
  // Only scoped reads need decompression. Cache public rows, never address queries.
  const readRows = aggregateCache(async () => {
    const { value: bytes } = await readBytes();
    const json = await gunzip(bytes, { maxOutputLength: MAX_JSON });
    const data = JSON.parse(json.toString('utf8'));
    for (const rows of [data.facts, data.statuses, data.events]) {
      if (!Array.isArray(rows) || !rows.every(row => typeof row?.address === 'string')) {
        throw new Error('Invalid evidence rows');
      }
    }
    if (!data.facts.every(fact => typeof fact.chain === 'string')) throw new Error('Missing chain');
    return data;
  }, 3600000);
  artifact = { sha256, size, readBytes, readRows };
  return artifact;
}

// Match run.py lookup normalization. The unscoped 'evm' bucket is separate
// from each explicit network and only mainnet carries issuer events/states.
function normalize(chain, address) {
  if (typeof chain !== 'string' || typeof address !== 'string') return null;
  if (chain === 'evm' || /^eip155:[1-9][0-9]{0,31}$/.test(chain)) {
    const normalized = address.toLowerCase();
    return isValidEthereumAddress(normalized) ? normalized : null;
  }
  if (chain === 'tron' && /^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(address)) return address;
  if (chain === 'bitcoin') {
    if (/^[13][1-9A-HJ-NP-Za-km-z]{25,34}$/.test(address)) return address;
    if (/^bc1[ac-hj-np-z02-9]{11,87}$/i.test(address)
        && (address === address.toLowerCase() || address === address.toUpperCase())) return address.toLowerCase();
  }
  return null;
}

function parseQuery({ query, url }) {
  const { action, ...params } = query;
  const raw = new URLSearchParams(url?.includes('?') ? url.slice(url.indexOf('?') + 1) : '');
  for (const [key, value] of raw) {
    if (raw.getAll(key).length !== 1 || query[key] !== value) return null;
  }
  const keys = Object.keys(params);
  if (keys.length === 0) return { mode: 'manifest' };
  if (keys.length !== 2) return null;
  if (params.format === 'gzip' && typeof params.sha256 === 'string' && SHA256.test(params.sha256)) {
    return { mode: 'gzip', sha256: params.sha256 };
  }
  const address = normalize(params.chain, params.address);
  if (address) return { mode: 'lookup', chain: params.chain, address };
  return null;
}

function unavailable(res) {
  return sendError(res, 503, 'INTELLIGENCE_UNAVAILABLE', 'Evidence unavailable');
}

function freshness(generated) {
  const remaining = Date.parse(generated) + STALE_MS - Date.now();
  return { stale: remaining < 0, remaining };
}

async function lookup(res, manifest, query) {
  const { chain, address } = query;
  const rows = await getArtifact(manifest).readRows().catch(() => null);
  if (!rows || rows.value.generated !== manifest.generated) return unavailable(res);
  const data = rows.value;
  const { generated, coverage, sources, audit, sha256 } = manifest;
  const issuerRow = row => chain === 'eip155:1' && row.address === address;
  const result = {
    chain, address, generated, coverage, sources, audit, sha256,
    stale: freshness(generated).stale,
    transaction_authorized: false,
    facts: data.facts.filter(row => row.chain === chain && row.address === address),
    statuses: data.statuses.filter(issuerRow),
    events: data.events.filter(issuerRow),
  };
  if (Buffer.byteLength(JSON.stringify(result)) > MAX_RESPONSE_BYTES) return unavailable(res);
  return res.status(200).json(result);
}

async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'GET') return sendError(res, 405, 'BAD_REQUEST', 'Method not allowed');
  if (!(await checkRateLimit(req, res, LIMIT))) return;
  const query = parseQuery(req);
  if (!query) return sendError(res, 400, 'BAD_REQUEST', 'Invalid intelligence query');

  const { value: manifest, expiresAt } = await readManifest();
  if (!manifest) return unavailable(res);
  if (query.mode === 'lookup') return lookup(res, manifest, query);
  if (query.mode === 'gzip') {
    if (query.sha256 !== manifest.sha256) {
      return sendError(res, 409, 'INTELLIGENCE_CHANGED', 'Reload the evidence manifest');
    }
    const bytes = await getArtifact(manifest).readBytes().catch(() => null);
    if (!bytes) return unavailable(res);
    res.setHeader('Content-Type', 'application/gzip');
    res.setHeader('Content-Length', manifest.size);
    res.setHeader('Cache-Control', 'public, max-age=86400, immutable, no-transform');
    res.setHeader('Vercel-CDN-Cache-Control', 'public, s-maxage=86400');
    return res.status(200).end(bytes.value);
  }
  const { stale, remaining } = freshness(manifest.generated);
  const cacheMs = expiresAt - Date.now();
  const ttl = Math.max(0, Math.floor((stale ? cacheMs : Math.min(cacheMs, remaining)) / 1000));
  res.setHeader('Cache-Control', `public, max-age=${ttl}`);
  res.setHeader('Vercel-CDN-Cache-Control', `public, s-maxage=${ttl}`);
  return res.status(200).json({ ...manifest, stale });
}

module.exports = withMiddleware(handler, SCOPE.PUBLIC);
