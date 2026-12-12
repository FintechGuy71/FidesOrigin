'use strict';

/**
 * scripts/lib/deps.js
 *
 * Resolves the Node modules used by the operational scripts in this directory.
 *
 * Why this exists: the repository root has no node_modules for the chain
 * tooling. `ethers`, `dotenv` and `hardhat` are installed only under
 * `apps/contracts/node_modules`, so a plain `require('ethers')` from
 * `scripts/` fails with MODULE_NOT_FOUND and every script in this
 * directory is unrunnable from the repository root.
 *
 * Resolution order:
 *   1. normal Node resolution (works when a root/parent node_modules has it)
 *   2. <repo>/node_modules
 *   3. <repo>/apps/contracts/node_modules   <- where the chain tooling lives
 *   4. <repo>/data-sync/node_modules
 *   5. <repo>/data-publisher/node_modules
 */

const fs = require('fs');
const path = require('path');

const REPO_ROOT = path.resolve(__dirname, '..', '..');

const MODULE_ROOTS = [
  REPO_ROOT,
  path.join(REPO_ROOT, 'apps', 'contracts'),
  path.join(REPO_ROOT, 'data-sync'),
  path.join(REPO_ROOT, 'data-publisher'),
];

function isMissingModule(err, name) {
  return err && err.code === 'MODULE_NOT_FOUND' && String(err.message).includes("'" + name + "'");
}

/**
 * Require a module, falling back to the monorepo package that owns it.
 * @param {string} name module name, e.g. 'ethers'
 * @returns {*} the resolved module
 */
function requireDep(name) {
  try {
    return require(name);
  } catch (err) {
    if (!isMissingModule(err, name)) throw err;
  }

  for (const root of MODULE_ROOTS) {
    const candidate = path.join(root, 'node_modules', name);
    if (fs.existsSync(candidate)) return require(candidate);
  }

  throw new Error(
    "Cannot resolve module '" + name + "'. Looked in the default Node resolution path and in: " +
    MODULE_ROOTS.map((r) => path.join(r, 'node_modules')).join(', ')
  );
}

/**
 * Directory that owns a given module (used for hardhat project resolution).
 * @param {string} name module name
 * @returns {string|null}
 */
function moduleHome(name) {
  for (const root of MODULE_ROOTS) {
    const candidate = path.join(root, 'node_modules', name);
    if (fs.existsSync(candidate)) return root;
  }
  return null;
}

module.exports = { REPO_ROOT, MODULE_ROOTS, requireDep, moduleHome };
