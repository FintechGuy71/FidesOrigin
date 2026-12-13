// Only for public, request-independent metrics. Each HTTP request must pass its
// own middleware and quota checks before joining an in-flight upstream read.
function aggregateCache(load, ttlMs = 60000) {
  let cached;
  let pending;

  return async function read() {
    if (cached && Date.now() < cached.expiresAt) return cached;
    if (!pending) {
      pending = Promise.resolve().then(load).then(value => {
        cached = { value, expiresAt: Date.now() + ttlMs };
        return cached;
      }).finally(() => { pending = undefined; });
    }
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
