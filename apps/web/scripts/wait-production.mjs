import { setTimeout as pause } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

// Probe the canonical cache keys a visitor actually hits. The browser audit
// then verifies the referenced bundles, live metrics and user journeys.
export async function checkRelease(sha, fetchPage = fetch) {
  if (!/^[a-f0-9]{40}$/.test(sha)) throw new Error('Expected a full production commit SHA');
  const locales = { '/': 'en', '/cn': 'zh-CN', '/tw': 'zh-TW', '/jp': 'ja' };
  const checks = await Promise.allSettled(Object.entries(locales).map(async ([path, lang]) => {
    const response = await fetchPage('https://fidesorigin.com' + path, {
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok || !response.headers.get('content-type')?.startsWith('text/html')) {
      throw new Error(path + ' returned HTTP ' + response.status);
    }
    const html = await response.text();
    const canonical = 'https://fidesorigin.com' + (path === '/' ? '' : path);
    if (!html.includes('<html lang="' + lang + '"') ||
        !html.includes('<link rel="canonical" href="' + canonical + '"')) {
      throw new Error(path + ' served the wrong page or language');
    }
    const revision = html.match(/<meta\s+name="fidesorigin-revision"\s+content="([a-f0-9]{40})"\s*\/?>/i)?.[1];
    if (revision !== sha) throw new Error(path + ' served ' + (revision || 'no release marker'));
  }));
  const errors = checks.filter((check) => check.status === 'rejected');
  if (errors.length) throw new Error(errors.map((error) => error.reason.message).join(', '));
}

export async function waitForRelease(sha, { fetchPage = fetch, sleep = pause, attempts = 25 } = {}) {
  for (let i = 1; i <= attempts; i++) {
    try {
      await checkRelease(sha, fetchPage);
      console.log('All four homepages serve ' + sha);
      return;
    } catch (error) {
      if (i === attempts) throw new Error('Production revision did not converge on ' + sha + '. ' + error.message);
      console.log('Waiting for production (' + i + '/' + attempts + '). ' + error.message);
      await sleep(12000);
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await waitForRelease(process.env.GITHUB_SHA);
}
