/* global byId, button, el, init, verifiedSnapshotLabels */
// Inlined only in the web export, after the shared read-only viewer.
async function loadIntelligence() {
  const home = el('a');
  home.href = '/cn';
  home.setAttribute('aria-label', 'FidesOrigin 首页');
  document.querySelector('.brand').before(home);
  home.append(document.querySelector('.brand'));
  byId('snapshot').append(button('刷新快照', () => location.reload()));
  const stamp = byId('stamp');
  if (!window.crypto?.subtle || !window.DecompressionStream) {
    stamp.textContent = '此浏览器无法校验或解压快照，请使用新版浏览器通过 HTTPS 打开。';
    return;
  }
  stamp.textContent = '正在下载并校验公开快照…';
  const endpoint = '/api/v1/public/intelligence';
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 30000);
  async function get(suffix, type, cache = 'default') {
    const response = await fetch(endpoint + suffix, {
      mode: 'same-origin',
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      signal: controller.signal,
      cache,
    });
    if (suffix && response.status === 409) {
      await response.body?.cancel();
      return null;
    }
    if (!response.ok || response.headers.get('content-type')?.split(';')[0] !== type) {
      throw Error('Snapshot unavailable');
    }
    return response.body;
  }
  async function bounded(stream, limit) {
    const reader = stream.getReader();
    const chunks = [];
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel();
        throw Error('Snapshot size exceeded');
      }
      chunks.push(value);
    }
    return new Blob(chunks);
  }
  async function download(retry = false) {
    const body = await get('', 'application/json', retry ? 'reload' : 'default');
    const manifestBody = await bounded(body, 256 * 1024);
    const manifest = JSON.parse(await manifestBody.text());
    const { sha256, size, generated, stale } = manifest;
    if (
      manifest.schema !== 1 ||
      typeof stale !== 'boolean' ||
      typeof sha256 !== 'string' ||
      !/^[a-f0-9]{64}$/.test(sha256) ||
      !Number.isSafeInteger(size) ||
      size < 1 ||
      size > 3_950_000 ||
      typeof generated !== 'string' ||
      !Number.isFinite(Date.parse(generated)) ||
      Date.parse(generated) > Date.now() + 300000
    )
      throw Error('Invalid manifest');
    const raw = await get('?format=gzip&sha256=' + sha256, 'application/gzip');
    // During rotation an edge may still have the previous manifest.
    if (!raw && !retry) return download(true);
    if (!raw) throw Error('Snapshot changed');
    const archive = await bounded(raw, size);
    if (archive.size !== size) throw Error('Truncated snapshot');
    const hash = await crypto.subtle.digest('SHA-256', await archive.arrayBuffer());
    const digest = Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join(
      ''
    );
    if (digest !== sha256) throw Error('Invalid digest');
    const expanded = archive.stream().pipeThrough(new DecompressionStream('gzip'));
    const json = await bounded(expanded, 32 * 1024 * 1024);
    const snapshot = JSON.parse(await json.text());
    if (
      snapshot.generated !== generated ||
      !Array.isArray(snapshot.coverage?.segments) ||
      !Array.isArray(snapshot.sources) ||
      !snapshot.sources.length ||
      !Array.isArray(snapshot.facts) ||
      !Array.isArray(snapshot.events) ||
      !Array.isArray(snapshot.statuses) ||
      !snapshot.statuses.every((row) => typeof row?.restricted === 'boolean')
    )
      throw Error('Invalid snapshot');
    // Match the public gateway cutoff even when the tab stays open.
    const expiresAt = Date.parse(generated) + 3 * 3600000;
    // A missing or invalid label proof must never hide the raw evidence.
    const formal = await verifiedSnapshotLabels(manifest, snapshot).catch(() => null);
    return { data: { ...snapshot, stale: stale || Date.now() > expiresAt, expiresAt }, formal };
  }
  try {
    const { data, formal } = await download();
    init(data, formal);
  } catch {
    controller.abort();
    stamp.textContent = '快照获取或校验失败，暂时无法查询。请稍后刷新快照。';
  } finally {
    clearTimeout(timeout);
  }
}
loadIntelligence();
