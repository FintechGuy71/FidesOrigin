'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { AuditLogger } = require('../src/index');

test('audit flush writes a failed database batch once without requeue duplication', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fides-audit-'));
  const database = {
    auditLog: { createMany: async () => { throw new Error('database offline'); } },
  };
  const logger = new AuditLogger(database);
  logger.fallbackLogPath = path.join(dir, 'audit.log');
  try {
    logger.log('TEST_EVENT', { value: 1 });
    await logger.flush();
    assert.equal(logger.logs.length, 0);
    assert.equal(fs.readFileSync(logger.fallbackLogPath, 'utf8').trim().split('\n').length, 1);
  } finally {
    logger.destroy();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('audit buffer stays bounded and flush waits for the active batch', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fides-audit-'));
  let finish;
  const database = {
    auditLog: { createMany: () => new Promise(resolve => { finish = resolve; }) },
  };
  const logger = new AuditLogger(database);
  logger.maxBufferSize = 5;
  logger.fallbackLogPath = path.join(dir, 'audit.log');
  try {
    for (let i = 0; i < 18; i++) logger.log('TEST_EVENT', { i });
    assert.ok(logger.logs.length <= logger.maxBufferSize * 2);
    assert.ok(fs.readFileSync(logger.fallbackLogPath, 'utf8').length > 0);
    const waiting = logger.flush();
    assert.equal(logger._activeFlush !== null, true);
    finish();
    await waiting;
    assert.equal(logger._activeFlush, null);
  } finally {
    logger.destroy();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
