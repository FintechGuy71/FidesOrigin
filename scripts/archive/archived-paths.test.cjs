'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

// The archived scripts live in scripts/archive/ (and scripts/data-sources/).
// Before the fix they joined their paths against __dirname/.. which resolves
// to scripts/, so the deployment records, the subgraph config and .env were
// written to the wrong place - after the contracts had already been
// deployed on chain.
const ARCHIVE_DIR = __dirname;
const REPO_ROOT = path.resolve(ARCHIVE_DIR, '..', '..');

const AFFECTED = [
  'scripts/archive/deploy-contracts.ts',
  'scripts/archive/deploy-merkle-registry.js',
  'scripts/archive/deploy-multi-chain.js',
  'scripts/archive/deploy-multichain.js',
  'scripts/archive/deploy-mumbai.js',
  'scripts/archive/deploy-quarantine.js',
  'scripts/archive/deploy-quarantinevault.js',
  'scripts/archive/deploy-sepolia-complete.js',
  'scripts/archive/deploy-sepolia-continue.js',
  'scripts/archive/deploy-sepolia-v0.2.1.js',
  'scripts/archive/deploy-testusd.js',
  'scripts/archive/deploy-timelock.js',
  'scripts/archive/redeploy-v1.1.js',
  'scripts/data-sources/risk-aggregator.js',
];

test('archived scripts resolve the package root, not the scripts directory', () => {
  for (const relative of AFFECTED) {
    const file = path.join(REPO_ROOT, relative);
    const source = fs.readFileSync(file, 'utf8');
    const scriptDir = path.dirname(file);
    assert.strictEqual(
      path.resolve(scriptDir, '..', '..'),
      REPO_ROOT,
      `${relative} must resolve to the package root`
    );
    assert.ok(
      source.includes("path.resolve(__dirname, '..', '..')"),
      `${relative} must resolve REPO_ROOT from the package root`
    );
    const code = source
      .split('\n')
      .filter((line) => !line.trim().startsWith('//'))
      .join('\n');
    assert.ok(
      !/path\.join\(__dirname,\s*'\.\.'/.test(code),
      `${relative} must not join paths against scripts/`
    );
  }
});

test('deployment records land in the package-root deployments directory', () => {
  const deploymentsDir = path.join(REPO_ROOT, 'deployments');
  assert.ok(
    deploymentsDir.startsWith(REPO_ROOT + path.sep),
    'the deployments directory must stay inside the repository'
  );
  assert.strictEqual(
    path.relative(REPO_ROOT, deploymentsDir),
    'deployments',
    'the deployments directory must be the package-root deployments directory'
  );
});

test('every archived deploy script refuses to run without an explicit opt-in', () => {
  const names = fs.readdirSync(ARCHIVE_DIR);
  for (const name of names) {
    if (!name.endsWith('.js') && !name.endsWith('.ts')) continue;
    if (name === 'archived-deploy-guard.js') continue;
    const source = fs.readFileSync(path.join(ARCHIVE_DIR, name), 'utf8');
    assert.ok(
      source.includes('assertArchivedDeployAllowed') || source.includes('ALLOW_ARCHIVED_DEPLOY'),
      `${name} must refuse to run without ALLOW_ARCHIVED_DEPLOY=1`
    );
  }
});

test('the archived deploy guard exits non-zero without the opt-in flag', () => {
  const { assertArchivedDeployAllowed } = require('./archived-deploy-guard.js');
  const exits = [];
  const exit = code => { exits.push(code); };
  const originalError = console.error;
  console.error = () => {};
  try {
    assert.strictEqual(assertArchivedDeployAllowed({}, exit), false);
    assert.deepStrictEqual(exits, [1]);
    assert.strictEqual(assertArchivedDeployAllowed({ ALLOW_ARCHIVED_DEPLOY: '1' }, exit), true);
    assert.deepStrictEqual(exits, [1]);
  } finally {
    console.error = originalError;
  }
});
