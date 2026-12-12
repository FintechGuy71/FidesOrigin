'use strict';

/**
 * Audit 2026-12-07 · data-sync 工具层 —— 日志脱敏规则
 *   P1：旧的「精确密钥模式」把 Merkle Root / requestId / git SHA-1 全部脱敏，
 *       制裁系统的审计链不再记录「哪个地址 / 哪个根」。
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { redactObject } = require('../src/utils/logger');

const ADDRESS = '0x' + 'a'.repeat(40);
const MERKLE_ROOT = '0x' + 'b'.repeat(64);
const REQUEST_ID = '0x' + 'c'.repeat(64);
const GIT_SHA = 'd'.repeat(40);
const AWS_SECRET = 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY';
const PRIVATE_KEY = '0x' + 'e'.repeat(64);

test('P1：以太坊地址不会被脱敏', () => {
  const out = redactObject({ address: ADDRESS });
  assert.equal(out.address, ADDRESS);
  assert.ok(!JSON.stringify(out).includes('REDACTED'));
});

test('P1：Merkle Root 与 Chainlink requestId 不会被当成 ETH 私钥脱敏', () => {
  const out = redactObject({ root: MERKLE_ROOT, requestId: REQUEST_ID, txHash: REQUEST_ID });
  assert.equal(out.root, MERKLE_ROOT);
  assert.equal(out.requestId, REQUEST_ID);
  assert.equal(out.txHash, REQUEST_ID);
  assert.ok(!JSON.stringify(out).includes('REDACTED'));
});

test('P1：日志消息中的地址 / Merkle Root / requestId 完整保留', () => {
  const out = redactObject({
    message: 'root=' + MERKLE_ROOT + ' requestId=' + REQUEST_ID + ' address=' + ADDRESS,
  });
  assert.ok(out.message.includes(MERKLE_ROOT));
  assert.ok(out.message.includes(REQUEST_ID));
  assert.ok(out.message.includes(ADDRESS));
  assert.ok(!out.message.includes('REDACTED'));
});

test('P1：git commit SHA-1 不再被当成 AWS Secret 脱敏', () => {
  const out = redactObject({ commit: GIT_SHA });
  assert.equal(out.commit, GIT_SHA);
  assert.ok(!JSON.stringify(out).includes('REDACTED'));
});

test('P1：真实密钥仍然被脱敏', () => {
  assert.equal(redactObject({ v: AWS_SECRET }).v, '[AWS_SECRET_REDACTED]');

  const inText = redactObject({ m: 'aws_secret_access_key=' + AWS_SECRET });
  assert.ok(inText.m.includes('[SECRET_VALUE_REDACTED]'));
  assert.ok(!inText.m.includes(AWS_SECRET));

  assert.equal(redactObject({ v: 'AKIAIOSFODNN7EXAMPLE' }).v, '[AWS_ACCESS_KEY_REDACTED]');
  assert.equal(redactObject({ privateKey: PRIVATE_KEY }).privateKey, '[REDACTED]');

  const pk = redactObject({ m: 'private key ' + PRIVATE_KEY });
  assert.ok(!pk.m.includes('e'.repeat(64)));
});
