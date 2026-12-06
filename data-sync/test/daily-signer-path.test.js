'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('daily sync resolves the built shared signer without contacting KMS', () => {
  const script = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'daily-sync.js'), 'utf8');
  assert.match(script, /require\('\.\.\/\.\.\/packages\/shared\/dist\/index\.js'\)/);
  const shared = require(path.join(__dirname, '..', '..', 'packages', 'shared', 'dist', 'index.js'));
  assert.equal(typeof shared.createSigner, 'function');
});
