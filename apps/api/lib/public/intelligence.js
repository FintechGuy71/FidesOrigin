// GET /v1/public/intelligence — public evidence only. No screening or backend writes.
// The Python publisher owns the evidence. As for public metrics, only disposable,
// request-independent upstream reads are shared. Never retain lookups or decisions.
const { createHash } = require('node:crypto');
const { promisify } = require('node:util');
const gunzip = promisify(require('node:zlib').gunzip);
const { withMiddleware, sendError, SCOPE, isValidEthereumAddress } = require('../../api/_lib/utils');
const { checkRateLimit } = require('../../api/_middleware/rateLimit');
const { aggregateCache } = require('./aggregate-cache');
const { labelSummary, labelTree, lookupLabels, transitionTree } = require('./issuer-labels');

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
    // Pointer assets are replaced in place. Revalidate after our minute cache.
    ...(file.endsWith('.json') && { cache: /** @type {const} */ ('no-store') }),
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
  if (response.status === 404 && file === 'current.json') {
    await response.body?.cancel();
    throw Object.assign(new Error('Pointer being replaced'), { rotating: true });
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

function parseManifest(doc, current) {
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
  // A backup can keep raw evidence available during publication. It may
  // describe a superseded commitment, so never publish its label summary.
  const issuer_labels = current && labelSummary(doc);
  return {
    schema, generated, file, sha256, size, totals, coverage, audit, sources, run_id,
    ...(issuer_labels && { issuer_labels }),
    ...(steps && { steps }), transaction_authorized: false,
  };
}

// Coalesce concurrent reads and cache failures for one minute to bound retries.
const readManifest = aggregateCache(async () => {
  for (const name of ['current.json', 'standby.json']) {
    try {
      const bytes = await download(name, 128 * 1024, 4000).catch(async error => {
        if (!error.rotating) throw error;
        await new Promise(resolve => setTimeout(resolve, 750));
        return download(name, 128 * 1024, 2500);
      });
      const doc = JSON.parse(bytes.toString('utf8'));
      const current = name === 'current.json';
      const manifest = parseManifest(doc, current);
      return { manifest, ...artifactReaders(manifest, current ? doc.staged : undefined) };
    } catch {
      // A pointer may be missing briefly during replacement. Never log signed URLs.
    }
  }
  return null;
}, 60000, value => value?.manifest.issuer_labels?.anchor ? 60000 : 5000);

async function readTransition(manifest, staged) {
  const { file, size, sha256 } = staged.membership;
  if (typeof sha256 !== 'string' || !SHA256.test(sha256) || file !== `membership-${sha256}.json.gz`
      || !Number.isSafeInteger(size) || size < 1 || size > 1000000) throw new Error('Invalid membership');
  const raw = await download(file, size, 5000);
  if (raw.length !== size || createHash('sha256').update(raw).digest('hex') !== sha256) {
    throw new Error('Membership digest mismatch');
  }
  const decoded = await gunzip(raw, { maxOutputLength: 4000000 });
  return transitionTree(manifest, staged, JSON.parse(decoded.toString('utf8')));
}

// Readers share the public manifest's one-minute lifetime. Nothing is keyed by a visitor.
function groupByAddress(items, key) {
  const groups = new Map();
  for (const item of items) {
    const address = key(item);
    if (!groups.has(address)) groups.set(address, []);
    groups.get(address).push(item);
  }
  return groups;
}

function artifactReaders(manifest, staged) {
  const { sha256, file, size } = manifest;
  const readBytes = aggregateCache(async () => {
    try {
      const bytes = await download(file, size, 12000);
      if (bytes.length !== size || bytes[0] !== 0x1f || bytes[1] !== 0x8b
          || createHash('sha256').update(bytes).digest('hex') !== sha256) {
        throw new Error('Invalid release bytes');
      }
      return bytes;
    } catch {
      return null;
    }
  });
  // Only scoped reads need decompression. Cache public rows, never address queries.
  const readRows = aggregateCache(async () => {
    const [{ value: bytes }, transition] = await Promise.all([
      readBytes(), staged === undefined ? null : readTransition(manifest, staged).catch(() => false),
    ]);
    if (!bytes) throw new Error('Evidence unavailable');
    const json = await gunzip(bytes, { maxOutputLength: MAX_JSON });
    const data = JSON.parse(json.toString('utf8'));
    for (const rows of [data.facts, data.statuses, data.events]) {
      if (!Array.isArray(rows) || !rows.every(row => typeof row?.address === 'string')) {
        throw new Error('Invalid evidence rows');
      }
    }
    if (!data.facts.every(fact => typeof fact.chain === 'string')) throw new Error('Missing chain');
    const levels = labelTree(manifest, data);
    if (!levels) return { data, levels, transition };
    // Group public data once per release. Neither the keys nor the size of
    // these indexes depend on which addresses visitors choose to screen.
    return {
      data, levels, transition,
      byAccount: groupByAddress(data.labels.entries(), ([, row]) => row.address),
      events: groupByAddress(data.events, row => row.address),
      statuses: groupByAddress(data.statuses, row => row.address),
    };
  });
  return { readBytes, readRows };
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
    if (/^bc1[ac-hj-np-z02-9]{11,71}$/i.test(address)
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
  return { stale: remaining <= 0, remaining };
}

async function lookup(res, { manifest, readRows }, query) {
  const { chain, address } = query;
  const rows = await readRows().catch(() => null);
  if (!rows || rows.value.data.generated !== manifest.generated) return unavailable(res);
  const { data } = rows.value;
  const { generated, coverage, sources, audit, sha256 } = manifest;
  // Suppress the summary on verification failure so clients can distinguish
  // unavailable evidence from a verified empty result.
  const issuer_labels = rows.value.levels || !manifest.issuer_labels?.anchor ? manifest.issuer_labels : null;
  const { stale } = freshness(generated);
  const issuerRow = row => chain === 'eip155:1' && row.address === address;
  const labels = lookupLabels(issuer_labels, rows.value, chain, address, stale);
  const transition = chain === 'eip155:1' && rows.value.transition;
  if (chain === 'eip155:1' && rows.value.transition === false) return unavailable(res);
  const next = transition && transition(address, labels);
  if (transition && !next) return unavailable(res);
  const result = {
    chain, address, generated, coverage, sources, audit, sha256,
    stale,
    ...(issuer_labels && { issuer_labels }),
    labels, ...(next && { issuer_transition: next }),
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

  const { value: snapshot, expiresAt } = await readManifest();
  if (!snapshot) return unavailable(res);
  const { manifest, readBytes } = snapshot;
  if (query.mode === 'lookup') return lookup(res, snapshot, query);
  if (query.mode === 'gzip') {
    if (query.sha256 !== manifest.sha256) {
      return sendError(res, 409, 'INTELLIGENCE_CHANGED', 'Reload the evidence manifest');
    }
    const bytes = await readBytes().catch(() => null);
    if (!bytes?.value) return unavailable(res);
    res.setHeader('Content-Type', 'application/gzip');
    res.setHeader('Content-Length', manifest.size);
    res.setHeader('Cache-Control', 'public, max-age=86400, immutable, no-transform');
    res.setHeader('Vercel-CDN-Cache-Control', 'public, s-maxage=86400');
    return res.status(200).end(bytes.value);
  }
  const { stale, remaining } = freshness(manifest.generated);
  const now = Date.now();
  const info = manifest.issuer_labels;
  const deadline = info?.anchor && Math.min(Date.parse(info.expires_at), Date.parse(info.anchor.valid_until));
  const cacheMs = (deadline > now ? Math.min(expiresAt, deadline) : expiresAt) - now;
  const ttl = Math.max(0, Math.floor((stale ? cacheMs : Math.min(cacheMs, remaining)) / 1000));
  res.setHeader('Cache-Control', `public, max-age=${ttl}`);
  res.setHeader('Vercel-CDN-Cache-Control', `public, s-maxage=${ttl}`);
  return res.status(200).json({ ...manifest, stale });
}

// Share the immutable artifact and one audited tree across a whole batch.
// Never cache the requesting address or send it to a third-party data provider.
async function readIssuerSnapshot() {
  const { value } = await readManifest();
  const info = value?.manifest.issuer_labels;
  if (!value || !info?.anchor) return null;
  const { generated, sha256, coverage } = value.manifest;
  const deadline = Math.min(Date.parse(generated) + STALE_MS, Date.parse(info.expires_at),
    Date.parse(info.anchor.valid_until));
  if (!(Date.now() < deadline)) return null;
  const rows = await value.readRows().catch(() => null);
  if (!rows?.value.levels || rows.value.transition === false
      || rows.value.data.generated !== generated || Date.now() >= deadline) return null;
  const { events, statuses } = rows.value;
  return {
    summary: info,
    lookup(input) {
      const address = normalize('eip155:1', input);
      if (!address || Date.now() >= deadline) return null;
      const labels = lookupLabels(info, rows.value, 'eip155:1', address, false);
      const next = rows.value.transition?.(address, labels);
      if (rows.value.transition && !next) return null;
      if (Date.now() >= deadline) return null;
      return {
        chain: 'eip155:1', address, generated, sha256,
        coverage: { end: coverage.end, latest: coverage.latest },
        stale: false, transaction_authorized: false, issuer_labels: info, labels,
        ...(next && { issuer_transition: next }),
        events: events.get(address) || [], statuses: statuses.get(address) || [],
      };
    },
  };
}

module.exports = withMiddleware(handler, SCOPE.PUBLIC);
module.exports.readIssuerSnapshot = readIssuerSnapshot;
module.exports.readIssuerManifest = async (options = {}) => (await readManifest(options)).value?.manifest ?? null;
