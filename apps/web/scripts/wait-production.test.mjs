import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { checkRelease, homeRiskMetric, readRiskCount, waitForRelease } from './wait-production.mjs';

const current = 'a'.repeat(40);
const old = 'b'.repeat(40);

test('new main pushes may supersede a release wait without cancelling manual checks', () => {
  const file = new URL('../../../.github/workflows/production-ui-verification.yml', import.meta.url);
  const workflow = readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
  const mainPush = "github.event_name == 'push' && github.ref == 'refs/heads/main'";
  assert.ok(workflow.includes("group: production-ui-verification-${{ " + mainPush + " && 'release' || 'other' }}"));
  assert.ok(workflow.includes("cancel-in-progress: ${{ " + mainPush + " }}"));
  assert.ok(workflow.includes("if: " + mainPush + "\n        working-directory: apps/web\n        run: node scripts/wait-production.mjs"));
});

function page(revision, url = 'https://fidesorigin.com/') {
  const { pathname } = new URL(url);
  const lang = { '/': 'en', '/cn': 'zh-CN', '/tw': 'zh-TW', '/jp': 'ja' }[pathname] || 'en';
  const canonical = url.replace(/\/$/, '');
  return new Response('<html lang="' + lang + '"><head><link rel="canonical" href="' + canonical +
    '"/><meta name="fidesorigin-revision" content="' + revision + '"/></head></html>', {
    headers: { 'Content-Type': 'text/html; charset=utf-8' },
  });
}

test('requires the target revision on all four public homepages without cache busting', async () => {
  const seen = [];
  await checkRelease(current, async (url) => {
    seen.push(url);
    return page(current, url);
  });
  assert.deepEqual(seen.sort(), ['https://fidesorigin.com/', 'https://fidesorigin.com/cn', 'https://fidesorigin.com/jp', 'https://fidesorigin.com/tw']);
});

test('only the homepage uses the localized union while both releases are current', () => {
  const now = Date.now();
  const daily = { risk_addresses_total: 144 };
  const union = { total: 3457, expires_at: new Date(now + 5000).toISOString() };
  const evidence = { ...daily, risk_union: union };
  for (const [locale, label, listLabel] of [
    ['/', 'Unique risk addresses', 'Addresses in screening data'],
    ['/cn', '风险地址 · 去重', '筛查名单收录地址'],
    ['/tw', '風險地址 · 去重', '篩查名單收錄地址'],
    ['/jp', 'リスクアドレス（重複除外）', '審査リストのアドレス数'],
  ]) {
    assert.deepEqual(homeRiskMetric(locale, { releaseStatus: 'current', evidence }), { label, count: 3457 });
    for (const metrics of [
      { releaseStatus: 'expired', evidence },
      { releaseStatus: 'unverified', evidence },
      { releaseStatus: 'current', evidence: daily },
      { releaseStatus: 'current', evidence: { ...daily, risk_union: null } },
      { releaseStatus: 'current', evidence: {
        ...daily, risk_union: { ...union, expires_at: new Date(now).toISOString() },
      } },
    ]) assert.deepEqual(homeRiskMetric(locale, metrics), { label: listLabel, count: 144 });
  }
  assert.equal(evidence.risk_addresses_total, 144);
});

test('the live address count must finish animating to the total in its own response', async (t) => {
  const metric = { textContent: '0', getClientRects: () => [1] };
  const document = { querySelector: selector => selector === '.origin-metrics .origin-metric:first-child .fio-num'
    ? metric : { textContent: '8,999', getClientRects: () => [1] } };
  const page = {
    async waitForFunction(check, state) {
      assert.equal(state.target, '5,361');
      for (const text of ['0', '724', '2,154', '5,348']) {
        metric.textContent = text;
        assert.equal(check(state), false);
      }
      metric.textContent = state.target;
      assert.equal(check(state), false);
      state.since -= 201;
      return { jsonValue: () => check(state) };
    },
  };
  const previous = globalThis.document;
  globalThis.document = document;
  t.after(() => {
    if (previous === undefined) delete globalThis.document;
    else globalThis.document = previous;
  });
  assert.equal(await readRiskCount(page, 5361), '5,361');
  await assert.rejects(readRiskCount(page, undefined), /Invalid live/);
  await assert.rejects(readRiskCount(page, null), /Invalid live/);
});

test('small live counts are valid, but a transient match is not final', async (t) => {
  const metric = { textContent: '724', getClientRects: () => [1] };
  const previous = globalThis.document;
  globalThis.document = { querySelector: () => metric };
  t.after(() => {
    if (previous === undefined) delete globalThis.document;
    else globalThis.document = previous;
  });
  const page = {
    async waitForFunction(check, state) {
      assert.equal(state.target, '724');
      assert.equal(check(state), false);
      metric.textContent = '725';
      assert.equal(check(state), false);
      assert.equal(state.since, null);
      metric.textContent = state.target;
      assert.equal(check(state), false);
      state.since -= 201;
      return { jsonValue: () => check(state) };
    },
  };
  assert.equal(await readRiskCount(page, 724), '724');
});

test('a stale localized page delays the browser audit, then a fresh set passes', async () => {
  let polls = 0;
  const fetchPage = async (url) => page(url.endsWith('/cn') && !polls ? old : current, url);
  await waitForRelease(current, { fetchPage, sleep: async () => { polls++; }, attempts: 2 });
  assert.equal(polls, 1);
});

test('the current release on another page or in another language does not satisfy the gate', async () => {
  await assert.rejects(checkRelease(current, () => page(current)), /wrong page/);
  await assert.rejects(checkRelease(current, () => page(current, 'https://fidesorigin.com/docs')), /wrong page/);
  await assert.rejects(checkRelease(current, async url => {
    const html = await page(current, url).text();
    return new Response(html.replace('lang="zh-CN"', 'lang="en"'), { headers: { 'Content-Type': 'text/html' } });
  }), /wrong page/);
});

test('does not pass an error, a partial SHA, a missing revision or a stale cache on timeout', async () => {
  await assert.rejects(checkRelease('abc', () => page('abc')), /Expected/);
  for (const mock of [
    () => new Response('error', { status: 503 }),
    () => new Response(current, { headers: { 'Content-Type': 'text/html' } }),
    () => page(old),
    () => { throw new Error('request timed out'); },
  ]) {
    await assert.rejects(waitForRelease(current, { fetchPage: mock, attempts: 1 }), /Production revision/);
  }
});
