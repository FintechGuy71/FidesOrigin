'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const { createHash } = require('node:crypto');
const { readOfacAddresses } = require('../src/services/ofacReader');

const good = '0x' + 'Ab'.repeat(20);
const other = '0x' + '34'.repeat(20);
const doc = '<root><FeatureType ID="345">Digital Currency Address - ETH</FeatureType>' +
  '<FeatureType ID="20">Other</FeatureType>';
const feature = text => '<Feature FeatureTypeID="345"><Detail>' + text + '</Detail></Feature>';
const chunks = s => Readable.from([...Buffer.from(s)].map(b => Buffer.from([b])));

test('streamed XML keeps address boundaries across byte splits and ignores unrelated text', async () => {
  const body = doc + feature('汉字' + good + good + ' ' + other + 'abc') +
    '<Feature FeatureTypeID="20">' + other + '</Feature>' + other + '</root>';
  const hash = createHash('sha256').update(body).digest('hex');
  assert.deepEqual(await readOfacAddresses(chunks(body), hash), [good.toLowerCase()]);
  await assert.rejects(readOfacAddresses(chunks(body), '0'.repeat(64)), /digest/i);
});

test('an unfinished or oversized currency feature cannot produce partial listings', async () => {
  await assert.rejects(readOfacAddresses(chunks(doc + feature(good))), /unclosed|unexpected end/i);
  const large = doc + feature('a'.repeat(200000) + good) + '</root>';
  await assert.rejects(readOfacAddresses(Readable.from([Buffer.from(large)])), /limit/i);
});

test('feed values outside features never extend the final currency entry', async () => {
  assert.deepEqual(await readOfacAddresses(chunks(doc + feature(good) + other + '</root>')),
    [good.toLowerCase()]);
});

test('late, missing and duplicate feature types cannot certify a partial currency list', async () => {
  const late = '<Feature FeatureTypeID="887">' + other + '</Feature>';
  const definition = '<FeatureType ID="887">Digital Currency Address - USDC</FeatureType>';
  for (const section of [late + definition, late, definition + definition, '<Feature/>']) {
    await assert.rejects(readOfacAddresses(chunks(doc + feature(good) + section + '</root>')), /feature type/i);
  }
});

test('malformed trailing XML is fatal even when the last address was complete', async () => {
  for (const suffix of ['<', '<!--broken', '<?xml', '<another/>']) {
    await assert.rejects(readOfacAddresses(chunks(doc + feature(good) + '</root>' + suffix)));
  }
});

test('official OFAC requires one complete Gregorian issue date in the verified XML', async t => {
  const { readOfacEvidence } = require('../src/services/ofacReader');
  t.mock.method(Date, 'now', () => Date.parse('2026-12-17T13:48:40Z'));
  const issue = '<DateOfIssue CalendarTypeID="1"><Year>2026</Year><Month>12</Month><Day>16</Day></DateOfIssue>';
  const read = date => {
    const body = doc.replace('<root>', '<Sanctions>' + date) + feature(good) + '</Sanctions>';
    return readOfacEvidence(chunks(body), createHash('sha256').update(body).digest('hex'), { requirePublication: true });
  };
  assert.equal((await read(issue)).issuedOn, '2026-12-16');
  for (const bad of ['', issue + issue, issue.replace('16', '19'), issue.replace('12', '13'),
    issue.replace('16', '01</Day><Day>16'), issue.replace('ID="1"', 'ID="2"')]) {
    await assert.rejects(read(bad), /publication/);
  }
});

test('a validated document preserves distinct OFAC records and currency links without original text', async () => {
  const { readOfacEvidence } = require('../src/services/ofacReader');
  const body = doc + '<DistinctParty FixedRef="123"><Profile ID="42">' +
    '<Feature ID="456" FeatureTypeID="345"><Detail>Private name ' + good + '</Detail></Feature>' +
    '<Feature ID="457" FeatureTypeID="345"><Detail>' + good + '</Detail></Feature>' +
    '</Profile></DistinctParty></root>';
  const hash = createHash('sha256').update(body).digest('hex');
  const result = await readOfacEvidence(chunks(body), hash);
  assert.deepEqual(result.addresses, [good.toLowerCase()]);
  assert.equal(result.sha256, hash);
  const links = result.facts[good.toLowerCase()];
  assert.deepEqual(links.map(link => link.feature_id), ['456', '457']);
  assert.equal(links[0].record_id, '123');
  assert.equal(links[0].asset, 'ETH');
  assert.equal(links[0].effective_at, null);
  assert.ok(!JSON.stringify(result.facts).includes('Private name'));
  await assert.rejects(readOfacEvidence(chunks(body), '0'.repeat(64)), /digest/);
});
