import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(
  new URL('../packages/on-chain-sdk/scripts/verify-pilot.mjs', import.meta.url)
);
const vector = process.env.FIDES_PILOT_VECTOR;
const snapshot = process.env.FIDES_PILOT_SNAPSHOT;

function verify(authority, exitCode) {
  const run = spawnSync(process.execPath, [cli, vector, authority], {
    env: process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {},
    encoding: 'utf8',
    timeout: 15_000,
  });
  assert.equal(run.status, exitCode);
  const report = JSON.parse(run.stdout);
  assert.equal(report.transactionAuthorized, false);
  assert.equal(report.finality, 'unverified');
  assert.ok(report.unverified.includes('receipt_inclusion'));
  assert.ok(report.unverified.includes('state_inclusion'));
  return report;
}

test('the built CLI consumes the EDR authority snapshot and refuses a different issuer epoch', (t) => {
  assert.ok(vector && snapshot, 'Both EDR evidence paths are required');
  const original = verify(snapshot, 0);
  assert.equal(original.consistent, true);
  assert.equal(original.reasonCode, 'evidence_consistent');
  assert.equal(original.execution, 'transferred');
  assert.ok(original.unverified.includes('snapshot_authenticity'));

  const authority = JSON.parse(readFileSync(snapshot, 'utf8'));
  const directory = mkdtempSync(join(tmpdir(), 'fo-pilot-snapshot-'));
  const changed = join(directory, 'conflict.json');
  t.after(() => {
    rmSync(changed, { force: true });
    rmdirSync(directory);
  });
  authority.issuerEpoch = String(BigInt(authority.issuerEpoch) + 1n);
  writeFileSync(changed, JSON.stringify(authority), { flag: 'wx', mode: 0o600 });
  const conflict = verify(changed, 1);
  assert.equal(conflict.consistent, false);
  assert.equal(conflict.reasonCode, 'snapshot_conflict');
  assert.equal(conflict.execution, 'unverified');
});
