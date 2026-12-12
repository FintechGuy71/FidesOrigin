'use strict';
// [AUDIT FIX 2026-12-09] Drift gate for the supervisor environment contract.
//
// findings/24 P3-16 flagged that deployment/windows/ contains no artifact that
// sets SERVICE_*, so running the supervisor fails with "Missing SERVICE_NAME"
// and there is no in-repo way to install it. This test keeps SERVICE_ENV.md in
// sync with the variables the code actually reads.
const fs = require('fs');
const path = require('path');
const assert = require('node:assert');
const { test } = require('node:test');

const DIR = __dirname;
const SRC = fs.readFileSync(path.join(DIR, 'service-supervisor.cjs'), 'utf8');
const DOC = fs.readFileSync(path.join(DIR, 'SERVICE_ENV.md'), 'utf8');

function codeVariables() {
  const found = new Set();
  let m;
  const required = /required\('([A-Z][A-Z0-9_]*)'/g;
  while ((m = required.exec(SRC)) !== null) found.add(m[1]);
  const envDot = /env\.([A-Z][A-Z0-9_]*)/g;
  while ((m = envDot.exec(SRC)) !== null) found.add(m[1]);
  const processEnv = /process\.env\.([A-Z][A-Z0-9_]*)/g;
  while ((m = processEnv.exec(SRC)) !== null) found.add(m[1]);
  return [...found].sort();
}

function docVariables() {
  const found = new Set();
  let m;
  const re = /`([A-Z][A-Z0-9_]{3,})`/g;
  while ((m = re.exec(DOC)) !== null) found.add(m[1]);
  return [...found].sort();
}

test('every environment variable the supervisor reads is documented', () => {
  const doc = new Set(docVariables());
  const missing = codeVariables().filter((v) => !doc.has(v));
  assert.deepStrictEqual(missing, [], 'undocumented variables: ' + missing.join(', '));
});

test('the contract documents no variable the supervisor does not read', () => {
  const code = new Set(codeVariables());
  const extra = docVariables().filter((v) => !code.has(v));
  assert.deepStrictEqual(extra, [], 'documented but unread: ' + extra.join(', '));
});

test('the required variables are listed under Required, not Optional', () => {
  const required = [...SRC.matchAll(/required\('([A-Z][A-Z0-9_]*)'/g)].map((m) => m[1]);
  assert.strictEqual(required.length, 6, 'expected exactly six required variables');
  const requiredSection = DOC.split('## Optional')[0];
  for (const name of required) {
    assert.ok(requiredSection.includes('`' + name + '`'), name + ' must be listed under Required');
  }
});
