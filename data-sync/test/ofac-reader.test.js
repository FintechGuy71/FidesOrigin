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
