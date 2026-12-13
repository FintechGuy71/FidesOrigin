'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { databaseURL } = require('../src/utils/databaseURL');

test('SQLite relative DBs keep the pre-upgrade path regardless of process cwd', () => {
  const file = path.resolve(__dirname, '../prisma/data/check.db').replace(/\\/g, '/');
  assert.equal(databaseURL('file:./data/check.db'), 'file:' + file);
  assert.equal(databaseURL('file:./data/check.db?mode=rw'), 'file:' + file + '?mode=rw');
  assert.equal(databaseURL('file:/app/data/check.db'), 'file:/app/data/check.db');
});

test('PostgreSQL connection options are preserved and missing providers fail closed', () => {
  for (const protocol of ['postgres', 'postgresql']) {
    const url = protocol + '://127.0.0.1:5432/sync_test?schema=sync_data';
    assert.equal(databaseURL(url), url);
  }
  for (const invalid of ['', undefined, 'file:', 'mysql://localhost/invalid']) {
    assert.throws(() => databaseURL(invalid));
  }
});
