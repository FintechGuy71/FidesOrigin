'use strict';

// Integration check for disposable databases only. Never run a service or load a wallet.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { createPrismaClient } = require('../src/utils/prismaClient');

async function main() {
  const url = process.env.DATABASE_URL || '';
  if (!url.startsWith('file:')) {
    const db = new URL(url);
    assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(db.hostname));
    assert.equal(db.pathname, '/sync_test');
  } else {
    assert.ok(url.endsWith('/integration-local.db'));
  }
  const client = createPrismaClient();
  const key = 'ci-' + randomUUID();
  const stamp = new Date('2026-01-02T03:04:05.123Z');
  const rollback = new Error('intentional rollback');
  try {
    await assert.rejects(client.$transaction(async tx => {
      await tx.systemConfig.create({ data: { key, value: 'probe', updatedAt: stamp } });
      const row = await tx.systemConfig.findUniqueOrThrow({ where: { key } });
      assert.equal(row.value, 'probe');
      assert.equal(row.updatedAt.getTime(), stamp.getTime());
      await tx.syncFailure.count();
      await tx.riskAddress.count();
      throw rollback;
    }), error => error === rollback);
    assert.equal(await client.systemConfig.findUnique({ where: { key } }), null);
    console.log('OK: model reads, timestamp round trip and rollback');
  } finally {
    await client.$disconnect();
  }
}

main().catch(error => { console.error(error.name, error.code || '', error.message); process.exitCode = 1; });
