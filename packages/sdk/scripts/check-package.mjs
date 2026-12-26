// Run from either package directory via pnpm run check:package.
// The consumer lives outside the monorepo so missing files or undeclared imports fail here.
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const { name, version } = JSON.parse(readFileSync('package.json', 'utf8'));
const chain = name === '@fintechguy71/on-chain-sdk';
assert(chain || name === '@fintechguy71/fidesorigin-sdk', 'Run from a FidesOrigin SDK directory');
const pnpm = process.env.npm_execpath;
assert(pnpm && /pnpm\.[cm]?js$/.test(pnpm), 'Run with pnpm');
const parent = realpathSync(tmpdir());
const cwd = mkdtempSync(join(parent, 'fidesorigin-consumer-'));
const archive = join(cwd, 'sdk.tgz');
const launch = (...args) => execFileSync(process.execPath, args, { cwd, stdio: 'inherit' });
const consumer = chain ? `
  import { FidesOriginSDK, PILOT_TRANSFER_SELECTOR, verifyMerkleMembership, checkPilotCall,
    buildPilotIntent, verifyPilotEvidence, assessTransferEffect } from '${name}';
  if (typeof FidesOriginSDK !== 'function' ||
      typeof FidesOriginSDK.prototype.getIssuerRestriction !== 'function' ||
      typeof FidesOriginSDK.prototype.precheckIssuerTransfer !== 'function' ||
      typeof buildPilotIntent !== 'function' ||
      PILOT_TRANSFER_SELECTOR !== '0x643cc0f7' || verifyPilotEvidence({}).consistent ||
      verifyMerkleMembership('0x01', '0x02', []) ||
      typeof assessTransferEffect !== 'function' || typeof checkPilotCall !== 'function')
    throw Error('Invalid chain exports');
` : `
  import { FidesOriginClient, fides, verifyScreeningDigest, type Screening } from '${name}';
  import { useRiskCheck, useBatchRiskCheck } from '${name}/react';
  const authorized: Screening['transaction_authorized'] = false;
  if (authorized || fides.version !== '${version}' || verifyScreeningDigest({}) ||
      typeof FidesOriginClient !== 'function' || typeof useRiskCheck !== 'function' ||
      typeof useBatchRiskCheck !== 'function') throw Error('Invalid HTTP or React exports');
`;
try {
  execFileSync(process.execPath, [pnpm, 'pack', '--out', archive], { stdio: 'inherit' });
  const dependencies = { [name]: 'file:./sdk.tgz' };
  if (!chain) dependencies.react = '^19.0.0';
  writeFileSync(join(cwd, 'package.json'), JSON.stringify({ private: true, dependencies }));
  launch(pnpm, 'install', '--ignore-scripts', '--lockfile=false', '--prefer-offline');
  const root = join(cwd, 'node_modules', name);
  const installed = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  assert.equal(installed.name, name);
  assert.equal(installed.version, version);
  for (const ext of ['cts', 'mts']) writeFileSync(join(cwd, 'consumer.' + ext), consumer);
  launch(resolve('node_modules/typescript/bin/tsc'), '--module', 'NodeNext', '--strict',
    '--target', 'ES2022', '--noEmitOnError', 'consumer.cts', 'consumer.mts');
  launch('consumer.cjs');
  launch('consumer.mjs');
  if (chain) {
    const issuer = installed.bin['fides-verify-issuer'];
    assert.equal(issuer.replace(/^\.\//, ''), 'scripts/verify-issuer.mjs');
    launch('--check', join(root, issuer));
    const bin = installed.bin['fides-verify-pilot'];
    assert.equal(bin.replace(/^\.\//, ''), 'scripts/verify-pilot.mjs');
    if (process.env.FIDES_PILOT_VECTOR) launch(join(root, bin), resolve(process.env.FIDES_PILOT_VECTOR));
  }
  const digest = createHash('sha256').update(readFileSync(archive)).digest('hex');
  console.log(`Verified ${name}@${version} ESM, CommonJS, TypeScript and exports. SHA-256 ${digest}`);
} finally {
  assert.equal(dirname(realpathSync(cwd)), parent);
  rmSync(cwd, { recursive: true, force: true, maxRetries: 3 });
}
