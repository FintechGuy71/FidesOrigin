'use strict';
/**
 * Regression tests - unit 08 (data-publisher collectors), P1 findings:
 *   - P1-1: stringToBytes32 must truncate instead of throwing
 *   - P1-2: FATF entity tags (entity:<name>) must fit into bytes32
 *
 * [Audit 2026-12-08] Both findings share one root cause: the 31-byte bytes32
 * budget was applied to the wrong string (the full tag instead of the entity
 * name) and to characters instead of UTF-8 bytes.
 */
process.env.RISK_REGISTRY_ADDRESS = '0x0000000000000000000000000000000000000001';
process.env.FATF_RISK_REGISTRY_ADDRESS = process.env.RISK_REGISTRY_ADDRESS;
process.env.PUBLISHER_PRIVATE_KEY = '0x' + '11'.repeat(32);

const { ethers } = require('ethers');
const { stringToBytes32, truncateUtf8, BYTES32_MAX_BYTES } = require('../dist/src/address-utils');
const { FATFPublisher } = require('../dist/src/fatf-publisher');

const MAX_BYTES = 31;

describe('audit2026 P1-1: stringToBytes32 must truncate, not throw', () => {
  it('encodes an over-long ASCII string by truncating it', () => {
    const encoded = stringToBytes32('A'.repeat(64));
    expect(encoded).toMatch(/^0x[0-9a-f]{64}$/);
    expect(ethers.decodeBytes32String(encoded)).toBe('A'.repeat(MAX_BYTES));
  });

  it('never splits a multi-byte UTF-8 character', () => {
    const decoded = ethers.decodeBytes32String(stringToBytes32('中'.repeat(20)));
    expect(Buffer.byteLength(decoded, 'utf8')).toBeLessThanOrEqual(MAX_BYTES);
    expect(decoded.indexOf(String.fromCharCode(0xfffd))).toBe(-1);
  });

  it('truncateUtf8 respects the byte budget and the character boundary', () => {
    expect(truncateUtf8('abcdef', 3)).toBe('abc');
    expect(truncateUtf8('中文中文', 5)).toBe('中');
    expect(Buffer.byteLength(truncateUtf8('中文中文', 5), 'utf8')).toBeLessThanOrEqual(5);
    expect(truncateUtf8('abc', 10)).toBe('abc');
  });

  it('exposes the bytes32 budget as a single source of truth', () => {
    expect(BYTES32_MAX_BYTES).toBe(MAX_BYTES);
  });
});

describe('audit2026 P1-2: FATF entity tags must fit into bytes32', () => {
  // buildTags is TS-private, but it stays a plain prototype method after
  // compilation and it does not read any instance state, so it can be
  // called on the prototype - no KMS credentials needed.
  const buildTags = FATFPublisher.prototype.buildTags;

  it('keeps an entity name of 25+ characters inside the bytes32 budget', () => {
    const jurisdiction = {
      address: '0x1111111111111111111111111111111111111111',
      source: 'OpenSanctions-OFAC-SDN',
      iso2: 'US',
      fatfLevel: 'blacklist',
      entityName: 'Government Of The Islamic Republic Of Iran',
    };
    const tags = buildTags.call({}, jurisdiction);
    const entityTag = tags.filter((t) => t.indexOf('entity:') === 0)[0];

    expect(entityTag).toBeDefined();
    expect(Buffer.byteLength(entityTag, 'utf8')).toBeLessThanOrEqual(MAX_BYTES);
    // The old implementation produced a 38 byte tag here and threw:
    // ethers.encodeBytes32String accepts at most 31 bytes.
    expect(() => ethers.encodeBytes32String(entityTag)).not.toThrow();
    expect(entityTag.indexOf('entity:')).toBe(0);
  });

  it('does not drop the entity name when the jurisdiction has one', () => {
    const jurisdiction = {
      address: '0x2222222222222222222222222222222222222222',
      source: 'OpenSanctions-OFAC-SDN',
      iso2: 'IR',
      fatfLevel: 'blacklist',
      entityName: 'Some Very Long Entity Name',
    };
    const tags = buildTags.call({}, jurisdiction);
    const entityTag = tags.filter((t) => t.indexOf('entity:') === 0)[0];
    expect(entityTag.length).toBeGreaterThan('entity:'.length);
  });
});
