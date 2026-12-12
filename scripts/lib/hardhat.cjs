'use strict';

/**
 * scripts/lib/hardhat.cjs
 *
 * Boots the Hardhat runtime for the operational scripts in this directory.
 *
 * Hardhat 3 resolves its config by walking up from process.cwd() and the
 * `hardhat` package itself is only installed under apps/contracts. This
 * module therefore:
 *   - points HARDHAT_CONFIG at apps/contracts/hardhat.config.ts, so the
 *     scripts work from any working directory;
 *   - reuses the repository's own runtime facade
 *     (apps/contracts/scripts/lib/hardhat-runtime.cjs) instead of duplicating
 *     the connection/upgrades bootstrap;
 *   - accepts the documented "--network <name>" / "--network=<name>" form.
 */

const path = require('path');
const { REPO_ROOT } = require('./deps');
const { argValue } = require('./ops');

const CONTRACTS_DIR = path.join(REPO_ROOT, 'apps', 'contracts');

process.env.HARDHAT_CONFIG =
  process.env.HARDHAT_CONFIG || path.join(CONTRACTS_DIR, 'hardhat.config.ts');

const requestedNetwork = argValue('--network');
if (requestedNetwork) process.env.HARDHAT_NETWORK = requestedNetwork;

const runtime = require(path.join(CONTRACTS_DIR, 'scripts', 'lib', 'hardhat-runtime.cjs'));

/**
 * @returns {Promise<object>} the hardhat runtime facade (ethers / upgrades / network)
 */
async function getHre() {
  await runtime.initializeHardhat();
  return runtime;
}

module.exports = { getHre, runtime, CONTRACTS_DIR };
