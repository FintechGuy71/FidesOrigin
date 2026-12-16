'use strict';
const { createHash } = require('node:crypto');
const { Readable } = require('node:stream');
jest.mock('axios', () => ({ get: jest.fn() }));
jest.mock('../dist/src/logger', () => ({ info: jest.fn(), warn: jest.fn() }));
const axios = require('axios');
const { OpenSanctionsCollector } = require('../dist/src/opensanctions-collector');

const latest = 'https://data.opensanctions.org/datasets/latest/us_ofac_sdn/index.json';
const version = '20261216041143-jsy';
const base = 'https://data.opensanctions.org/artifacts/us_ofac_sdn/' + version + '/';
const indexUrl = base + 'index.json';
const url = base + 'entities.ftm.json';
const address = '0x' + 'ab'.repeat(20);
const wire = Buffer.from([
  JSON.stringify({ id: 'w1', schema: 'CryptoWallet', properties: { publicKey: [address], holder: ['p1'] } }),
  JSON.stringify({ id: 'p1', schema: 'Person', caption: '陈', properties: { country: ['ir'] } }),
  '',
].join('\r\n'));
const now = new Date('2026-12-16T05:40:00Z');
const digest = (body, algorithm) => createHash(algorithm).update(body).digest('hex');
const strict = () => new OpenSanctionsCollector({ timeout: 180000 }).collectVerifiedFTM();
test('all holder country fields contribute and missing references cannot erase known risk', async () => {
  const rows = [
    { id: 'w', schema: 'CryptoWallet', properties: { publicKey: [address], holder: ['a', 'b'] } },
    { id: 'a', schema: 'Person', properties: { country: ['nl'], countries: ['be'], nationality: ['ir'] } },
  ];
  serve({ body: Buffer.from(rows.map(r => JSON.stringify(r)).join('\n') + '\n') });
  const { entries } = await strict();
  expect(entries[0].countries.sort()).toEqual(['be', 'ir', 'nl']);
  expect(entries[0].unresolvedHolder).toBe(true);
});

test.each(['ZZ', ''])('a holder without usable codes cannot borrow another holder jurisdiction (%s)', async code => {
  const rows = [
    { id: 'w', schema: 'CryptoWallet', properties: { publicKey: [address], holder: ['a', 'b'] } },
    { id: 'a', schema: 'Person', properties: { country: ['ir'] } },
    { id: 'b', schema: 'Person', properties: { country: code ? [code] : [] } },
  ];
  serve({ body: Buffer.from(rows.map(r => JSON.stringify(r)).join('\n') + '\n'), meta: { entity_count: 3 } });
  const { entries } = await strict();
  expect(entries[0].countries).toContain('ir');
  expect(entries[0].unresolvedHolder).toBe(true);
});

test('duplicate FTM IDs never overwrite an earlier country', async () => {
  const body = Buffer.concat([wire, Buffer.from(JSON.stringify({
    id: 'p1', schema: 'Person', properties: { country: ['nl'] },
  }) + '\n')]);
  serve({ body, meta: { entity_count: 3 } });
  await expect(strict()).rejects.toThrow(/duplicate|malformed/i);
});
test('join every holder and EVM key independently of the FTM input order', async () => {
  const other = '0x' + 'cd'.repeat(20);
  const rows = [
    { id: 'w', schema: 'CryptoWallet', properties: { publicKey: [address, other], holder: ['a', 'b'] } },
    { id: 'b', schema: 'Person', properties: { country: ['ir'] } },
    { id: 'a', schema: 'Person', properties: { country: ['nl'] } },
  ];
  serve({ body: Buffer.from(rows.map(r => JSON.stringify(r)).join('\n') + '\n'), meta: { entity_count: 3 } });
  const { entries } = await strict();
  expect(entries.map(e => e.cryptoAddresses[0].address).sort()).toEqual([address, other]);
  for (const entry of entries) expect([...entry.countries].sort()).toEqual(['ir', 'nl']);
});
function serve({ body = wire, delivered = body, file = {}, meta = {}, redirect = indexUrl, status = 200 } = {}) {
  const resource = { name: 'entities.ftm.json', url, checksum: digest(body, 'sha1'), size: body.length, ...file };
  const index = {
    version, name: 'us_ofac_sdn', index_url: indexUrl, result: 'success', entity_count: 2,
    updated_at: '2026-12-16T04:11:43', last_export: '2026-12-16T04:11:43', resources: [resource], ...meta,
  };
  axios.get.mockImplementation(async target => {
    if (target === latest) return { status: 307, headers: { location: redirect } };
    if (target === indexUrl) return { status: 200, data: JSON.stringify(index) };
    if (target !== url) throw new Error('Unexpected URL');
    const split = Math.max(1, delivered.indexOf('陈') + 1);
    return { status, data: Readable.from([delivered.subarray(0, split), delivered.subarray(split)]) };
  });
}
beforeEach(() => {
  jest.resetAllMocks();
  jest.spyOn(Date, 'now').mockReturnValue(now.getTime());
});
afterEach(() => jest.restoreAllMocks());

test('pins the OFAC version and verifies raw FTM bytes across split UTF-8 and CRLF', async () => {
  serve();
  const { entries, evidence } = await strict();
  expect(entries).toHaveLength(1);
  expect(entries[0]).toMatchObject({ id: 'w1', name: '陈', countries: ['ir'], cryptoAddresses: [{ currency: 'ETH', address }] });
  expect(evidence).toEqual({
    version, checksum: digest(wire, 'sha1'), bytes: wire.length, sha256: digest(wire, 'sha256'), checkedAt: now.toISOString(),
  });
  expect(axios.get.mock.calls.map(([target]) => target)).toEqual([latest, indexUrl, url]);
  expect(axios.get.mock.calls.every(([, options]) => options.maxRedirects === 0 && options.timeout === 180000)).toBe(true);
});

test.each([
  ['bad SHA1', { file: { checksum: 'a'.repeat(40) } }],
  ['truncated file', { delivered: wire.subarray(0, wire.length - 1) }],
  ['larger than declared', { file: { size: wire.length - 1 } }],
  ['HTTP 206', { status: 206 }],
  ['unexpected file redirect', { status: 307 }],
  ['invalid JSON line with matching digest', { body: Buffer.concat([wire, Buffer.from('{invalid}\n')]) }],
  ['invalid UTF-8', { body: Buffer.concat([wire, Buffer.from([0xff])]) }],
  ['wrong entity count', { meta: { entity_count: 3 } }],
  ['missing entity', { body: Buffer.concat([wire, Buffer.from('{}\n')]), meta: { entity_count: 3 } }],
])('rejects %s without trying CSV', async (_, options) => {
  serve(options);
  await expect(strict()).rejects.toThrow();
  expect(axios.get.mock.calls.map(([target]) => target)).toEqual([latest, indexUrl, url]);
});

test.each([
  ['unexpected host', { redirect: indexUrl.replace('opensanctions.org', 'example.com') }, 1],
  ['unexpected path', { redirect: indexUrl + '?unexpected=1' }, 1],
  ['non-OFAC file', { file: { url: url.replace('us_ofac_sdn', 'default') } }, 2],
  ['different version', { file: { url: url.replace('jsy', 'xyz') } }, 2],
  ['incorrect dataset', { meta: { name: 'default' } }, 2],
  ['failed upstream export', { meta: { result: 'failed' } }, 2],
  ['malformed checksum', { file: { checksum: 'invalid' } }, 2],
  ['oversize resource', { file: { size: 100 * 1024 * 1024 + 1 } }, 2],
  ['missing file', { meta: { resources: [] } }, 2],
  ['old metadata', { meta: { updated_at: '2026-12-10T04:11:43' } }, 2],
  ['incorrect export timestamp', { meta: { last_export: '2026-12-16T04:13:43' } }, 2],
])('rejects %s before downloading FTM', async (_, options, requests) => {
  serve(options);
  await expect(strict()).rejects.toThrow();
  expect(axios.get).toHaveBeenCalledTimes(requests);
});

test.each(['2026-12-17T04:11:44Z', '2026-12-16T03:00:00Z'])('refuses expired or future index at %s', async time => {
  Date.now.mockReturnValue(Date.parse(time));
  serve();
  await expect(strict()).rejects.toThrow(/date/);
  expect(axios.get).toHaveBeenCalledTimes(2);
});

test('refuses malformed index JSON without requesting any files', async () => {
  axios.get.mockResolvedValue({ status: 200, data: '{' });
  await expect(strict()).rejects.toThrow();
  expect(axios.get).toHaveBeenCalledTimes(1);
});
