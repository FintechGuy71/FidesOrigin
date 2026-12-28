// Only for public, request-independent metrics. Each HTTP request must pass its
// own middleware and quota checks before joining an in-flight upstream read.
function aggregateCache(load, ttlMs = 60000, lifetime = (_value) => ttlMs) {
  let cached;
  let pending;
  let refreshAfter = 0;

  return async function read({ refresh = false } = {}) {
    const now = Date.now();
    if (pending) return pending;
    if (cached && now < cached.expiresAt && (!refresh || now < refreshAfter)) return cached;
    if (refresh) refreshAfter = now + 5000;
    pending = Promise.resolve().then(load).then(value => {
      const ttl = Math.max(0, Math.min(ttlMs, lifetime(value)));
      cached = { value, expiresAt: Date.now() + ttl };
      return cached;
    }).finally(() => { pending = undefined; });
    return pending;
  };
}

function sendAggregate(res, { value, expiresAt }) {
  // A late cache hit must not restart a second full freshness window downstream.
  const remaining = Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000));
  res.setHeader('Cache-Control', `public, max-age=${remaining}, stale-while-revalidate=300`);
  res.setHeader('Vercel-CDN-Cache-Control', `public, s-maxage=${remaining}, stale-while-revalidate=300`);
  return res.status(200).json(value);
}

module.exports = { aggregateCache, sendAggregate };
