const test = require('node:test');
const assert = require('node:assert/strict');

process.env.AUTH_REQUIRED = 'true';
process.env.REDIS_URL = 'redis://127.0.0.1:1';

const MODULE = require.resolve('../lib/public/onchain-profiles');

// 模块级缓存与失败冷却按实例保留；每个用例都从干净状态开始。
function load() {
  delete require.cache[MODULE];
  return require(MODULE);
}

function request(method = 'GET') {
  return {
    method,
    query: {},
    headers: { 'content-type': 'application/json' },
    socket: { remoteAddress: '127.0.0.1' },
  };
}

function response() {
  return {
    statusCode: 200,
    headers: {},
    body: undefined,
    setHeader(name, value) { this.headers[name.toLowerCase()] = value; },
    status(code) { this.statusCode = code; return this; },
    json(data) { this.body = data; return this; },
    end() { return this; },
  };
}

function page(ids) {
  return new Response(JSON.stringify({ data: { riskProfiles: ids.map(id => ({ id })) } }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

function fullPage(prefix, lastId) {
  const ids = Array.from({ length: 1000 }, (_, index) => `${prefix}-${index}`);
  if (lastId) ids[ids.length - 1] = lastId;
  return page(ids);
}

test('advances the cursor and returns the exact total', async () => {
  const calls = [];
  global.fetch = async (url, init) => {
    calls.push(JSON.parse(init.body));
    return calls.length === 1 ? fullPage('a') : page(['b-0', 'b-1']);
  };
  const res = response();
  await load()(request(), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.onchain_profiles_total, 1002);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].variables.lastId, 'a-999');
  assert.equal(res.headers['cache-control'], 'public, max-age=60, stale-while-revalidate=300');
});

test('rejects a missing cursor instead of issuing an unbounded loop', async () => {
  global.fetch = async () => page(Array.from({ length: 1000 }, () => undefined));
  const res = response();
  await load()(request(), res);
  assert.equal(res.statusCode, 503);
  assert.equal(res.body.code, 'ONCHAIN_PROFILES_UNAVAILABLE');
  assert.equal(res.headers['cache-control'], 'no-store');
});

test('rejects a non-consecutive repeated cursor', async () => {
  let call = 0;
  global.fetch = async () => {
    call += 1;
    if (call === 1) return fullPage('a', 'cursor-a');
    if (call === 2) return fullPage('b', 'cursor-b');
    return fullPage('c', 'cursor-a');
  };
  const res = response();
  await load()(request(), res);
  assert.equal(res.statusCode, 503);
});

test('serves the cached value without a second upstream query', async () => {
  let calls = 0;
  global.fetch = async () => {
    calls += 1;
    return page(['only']);
  };
  const handler = load();
  const first = response();
  await handler(request(), first);
  const second = response();
  await handler(request(), second);
  assert.equal(first.body.onchain_profiles_total, 1);
  assert.equal(second.body.onchain_profiles_total, 1);
  assert.equal(calls, 1);
});

test('concurrent profile readers share a single pagination pass', async () => {
  let calls = 0;
  global.fetch = async () => {
    calls += 1;
    await new Promise(resolve => setImmediate(resolve));
    return page(['one', 'two']);
  };
  const handler = load();
  const replies = [response(), response(), response()];
  await Promise.all(replies.map(res => handler(request(), res)));
  assert.deepEqual(replies.map(res => res.body.onchain_profiles_total), [2, 2, 2]);
  assert.equal(calls, 1);
});

test('a failed upstream is not retried inside the cooldown window', async () => {
  let calls = 0;
  global.fetch = async () => {
    calls += 1;
    return new Response('Too many requests', { status: 429 });
  };
  const handler = load();
  const first = response();
  await handler(request(), first);
  const second = response();
  await handler(request(), second);
  assert.equal(first.statusCode, 503);
  assert.equal(second.statusCode, 503);
  assert.equal(calls, 1);
});

test('rejects non-GET methods', async () => {
  let called = false;
  global.fetch = async () => { called = true; return page([]); };
  const res = response();
  // 用 DELETE：POST/PUT/PATCH 会先被中间件的 JSON body 解析拦下，测不到处理函数自身的方法约束。
  await load()(request('DELETE'), res);
  assert.equal(res.statusCode, 405);
  assert.equal(called, false);
});
