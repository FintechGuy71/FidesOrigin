'use strict';

/**
 * scripts/lib/ops.js
 *
 * Safety helpers shared by the operational scripts:
 *   - EVM address validation (the SQL/data files must reject malformed addresses)
 *   - dry-run / explicit-execution gating for scripts that broadcast transactions
 *   - atomic JSON writes
 *   - deployment-record loading (the shapes differ between deploy scripts)
 */

const fs = require('fs');
const path = require('path');
const { REPO_ROOT, requireDep } = require('./deps');

const EVM_ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';

function isEvmAddress(value) {
  return typeof value === 'string' && EVM_ADDRESS_RE.test(value.trim());
}

function isZeroAddress(value) {
  return typeof value === 'string' && value.trim().toLowerCase() === ZERO_ADDRESS;
}

/**
 * @param {*} value
 * @param {string} label used in the error message
 * @returns {string} the trimmed address
 */
function assertEvmAddress(value, label = 'address') {
  if (!isEvmAddress(value)) {
    throw new Error(
      'Invalid EVM address for ' + label + ': ' + JSON.stringify(value) +
      ' (expected /^0x[0-9a-fA-F]{40}$/)'
    );
  }
  const trimmed = value.trim();
  if (isZeroAddress(trimmed)) {
    throw new Error('Refusing to use the zero address as ' + label);
  }
  return trimmed;
}

/**
 * Parse "--flag value" / "--flag=value" out of an argv array.
 * @param {string} name
 * @param {string[]} argv
 * @returns {string|undefined}
 */
function argValue(name, argv = process.argv.slice(2)) {
  const eq = argv.find((a) => a.startsWith(name + '='));
  if (eq) return eq.slice(name.length + 1);
  const idx = argv.indexOf(name);
  if (idx >= 0 && argv[idx + 1] !== undefined && !String(argv[idx + 1]).startsWith('--')) {
    return String(argv[idx + 1]);
  }
  return undefined;
}

function hasFlag(name, argv = process.argv.slice(2)) {
  return argv.includes(name);
}

/**
 * Gate for scripts that broadcast transactions or move funds.
 * Default is read-only; the caller must opt in explicitly.
 * @param {object} options
 * @param {string} options.flag        CLI flag that enables execution
 * @param {string} options.env         environment variable that enables execution
 * @param {string} options.description  what the script will do when enabled
 * @param {string[]} [options.argv]
 * @returns {boolean} true when execution is allowed
 */
function executionAllowed(options) {
  const argv = options.argv || process.argv.slice(2);
  const flag = options.flag || '--execute';
  const env = options.env || 'ALLOW_LIVE_EXECUTION';
  if (hasFlag(flag, argv) || process.env[env] === '1') return true;

  console.error(
    '[dry-run] REFUSING TO EXECUTE: ' + (options.description || 'this script performs live actions') + '.',
    '[dry-run] Re-run with ' + flag + ' (or set ' + env + '=1) to execute deliberately.',
    '[dry-run] No transaction was broadcast.'
  );
  return false;
}

/**
 * Atomic JSON write (temp file + rename) so a crash cannot truncate an artifact.
 * @param {string} filePath
 * @param {*} data
 */
function writeJsonAtomic(filePath, data) {
  const tmpPath = filePath + '.tmp';
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmpPath, filePath);
}

/**
 * Candidate deployment records, most specific first.
 * The authoritative records are produced by apps/contracts/scripts/deploy-full.js
 * (<network>-latest.json under apps/contracts/deployments); the older root
 * scripts wrote deployments/<network>.json.
 */
function deploymentCandidates(network) {
  const roots = [
    path.join(REPO_ROOT, 'apps', 'contracts', 'deployments'),
    path.join(REPO_ROOT, 'deployments'),
  ];
  const names = [];
  if (network) {
    names.push(network + '-latest.json', network + '.json');
  }
  names.push('latest.json', 'hardhat-latest.json');
  const out = [];
  for (const root of roots) {
    for (const name of names) out.push(path.join(root, name));
  }
  return out;
}

/**
 * Load a deployment record from disk.
 * @param {object} [options]
 * @param {string} [options.network] network name, e.g. 'sepolia'
 * @param {string} [options.file]   explicit path (wins over everything)
 * @returns {{file: string, record: object}}
 */
function loadDeploymentRecord(options = {}) {
  const explicit = options.file || process.env.DEPLOYMENT_FILE;
  const candidates = explicit ? [explicit] : deploymentCandidates(options.network);

  for (const candidate of candidates) {
    if (!fs.existsSync(candidate)) continue;
    const record = JSON.parse(fs.readFileSync(candidate, 'utf8'));
    if (!record || typeof record !== 'object' || !record.contracts) {
      throw new Error('Deployment record ' + candidate + ' has no "contracts" section');
    }
    return { file: candidate, record };
  }

  throw new Error(
    'No deployment record found. Looked for:\n  ' + candidates.join('\n  ') +
    '\nSet DEPLOYMENT_FILE=<path> to point at a record explicitly.'
  );
}

/**
 * Normalise the two address shapes found in the deployment records:
 *   "RiskRegistry": "0x..."            (root deploy-sepolia.js / deploy-full.js)
 *   "RiskRegistry": { "address": "0x..." }  (apps/contracts deploy-full.js)
 * @param {object} contracts
 * @param {string} name
 * @returns {string|undefined}
 */
function contractAddress(contracts, name) {
  const entry = contracts && contracts[name];
  if (!entry) return undefined;
  if (typeof entry === 'string') return entry;
  if (typeof entry.address === 'string') return entry.address;
  return undefined;
}

/**
 * Default chain the operational scripts are expected to act on.
 * Sepolia (11155111) matches the default RPC_URL used by the scripts in this directory.
 * Override with EXPECTED_CHAIN_ID (or options.expected) to act on another chain deliberately.
 */
const DEFAULT_EXPECTED_CHAIN_ID = 11155111n;

/**
 * Refuse to act on an unexpected chain.
 *
 * [P2 Fix] These scripts used to *log* the connected chain id and then broadcast anyway,
 * so a misconfigured RPC_URL turned a testnet operation into a mainnet one. Every
 * state-changing script must now assert the chain before it touches a contract.
 *
 * @param {object} provider anything with getNetwork() (ethers v6 provider / hardhat provider)
 * @param {object} [options]
 * @param {bigint|number|string} [options.expected] explicit expected chain id (wins over env)
 * @param {string} [options.env] environment variable name (default EXPECTED_CHAIN_ID)
 * @param {bigint|number|string} [options.default] fallback when nothing is configured
 * @returns {Promise<{chainId: bigint, expected: bigint, source: string}>}
 */
async function assertExpectedChain(provider, options = {}) {
  const envName = options.env || 'EXPECTED_CHAIN_ID';
  let expected;
  let source;
  if (options.expected !== undefined && options.expected !== null && String(options.expected).trim() !== '') {
    expected = options.expected;
    source = 'options';
  } else {
    const raw = process.env[envName];
    if (raw !== undefined && String(raw).trim() !== '') {
      expected = raw;
      source = 'env:' + envName;
    } else {
      expected = options.default !== undefined ? options.default : DEFAULT_EXPECTED_CHAIN_ID;
      source = 'default';
    }
  }

  let expectedBig;
  try {
    expectedBig = BigInt(String(expected).trim());
  } catch (e) {
    throw new Error(
      'Invalid expected chain id (' + source + '): ' + JSON.stringify(expected) +
      ' - expected a decimal integer, e.g. 11155111 for Sepolia.'
    );
  }
  if (expectedBig <= 0n) {
    throw new Error('Refusing to use a non-positive expected chain id: ' + expectedBig.toString());
  }

  const network = await provider.getNetwork();
  const actual = BigInt(network.chainId);
  if (actual !== expectedBig) {
    throw new Error(
      'Refusing to run: connected chainId ' + actual.toString() +
      ' does not match the expected chainId ' + expectedBig.toString() + ' (' + source + '). ' +
      'Set ' + envName + '=<chainId> to act on this chain deliberately.'
    );
  }
  return { chainId: actual, expected: expectedBig, source };
}

/**
 * Refuse to interact with an address that has no contract code.
 *
 * [P2 Fix] These scripts acted on hardcoded / env-provided addresses without checking that a
 * contract is actually deployed there. On the wrong chain or with a stale address the call
 * either reverts opaquely or, for a plain value transfer, sends funds into the void.
 *
 * @param {object} provider anything with getCode(address)
 * @param {string} address
 * @param {string} [label] used in the error message
 * @returns {Promise<string>} the bytecode
 */
async function assertContractCode(provider, address, label = 'contract') {
  const code = await provider.getCode(address);
  if (typeof code !== 'string' || code === '0x' || code.length <= 2) {
    throw new Error(
      'Refusing to continue: no contract code at ' + label + ' ' + address +
      '. The address is wrong for this chain, or the contract is not deployed.'
    );
  }
  return code;
}

/**
 * Path of the single authoritative address registry.
 * packages/config/deployments.json declares itself the only source of contract addresses:
 * every frontend / backend / subgraph / script must read from it, hardcoding is forbidden.
 */
const ADDRESS_REGISTRY_PATH = path.join(REPO_ROOT, 'packages', 'config', 'deployments.json');

/**
 * Load the address registry.
 * @param {object} [options]
 * @param {string} [options.file] explicit path (wins over ADDRESS_REGISTRY_FILE)
 * @returns {{file: string, registry: object}}
 */
function loadAddressRegistry(options = {}) {
  const file = options.file || process.env.ADDRESS_REGISTRY_FILE || ADDRESS_REGISTRY_PATH;
  if (!fs.existsSync(file)) {
    throw new Error('Address registry not found at ' + file);
  }
  const registry = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!registry || typeof registry !== 'object' || !registry.networks) {
    throw new Error('Address registry ' + file + ' has no "networks" section');
  }
  return { file, registry };
}

/**
 * Resolve a contract address from the authoritative registry.
 *
 * [P1 Fix] The operational scripts used to hardcode addresses that the registry lists under
 * networks.<network>.deprecated, whose own comment marks them as historical addresses kept for
 * provenance only. Reading the registry instead removes the hardcoding and makes the
 * deprecated section a hard error rather than a silent footgun.
 *
 * @param {string} name contract key, e.g. 'QuarantineVault'
 * @param {object} [options]
 * @param {string} [options.network] registry network key (default 'sepolia')
 * @param {string} [options.env] environment variable that overrides the registry value
 * @param {string} [options.file] explicit registry path
 * @returns {{address: string, source: string, deprecatedKey: string|null}}
 */
function resolveRegistryAddress(name, options = {}) {
  const network = options.network || 'sepolia';
  const envName = options.env;
  const { file, registry } = loadAddressRegistry(options);
  const net = registry.networks[network];
  if (!net || typeof net !== 'object') {
    throw new Error('Address registry ' + file + ' has no network "' + network + '"');
  }
  const current = net.current || {};
  const deprecated = net.deprecated || {};
  const notDeployed = net.notDeployed || {};

  let raw;
  let source;
  if (envName && process.env[envName] !== undefined && String(process.env[envName]).trim() !== '') {
    raw = process.env[envName];
    source = 'env:' + envName;
  } else if (options.required && envName) {
    throw new Error(
      'Refusing to continue: ' + envName + ' must be set explicitly for ' + name +
      '. This caller moves funds, so it does not fall back to the registry default.'
    );
  } else {
    source = 'registry:networks.' + network + '.current.' + name;
    raw = current[name];
    if (raw === undefined || raw === null) {
      if (Object.prototype.hasOwnProperty.call(notDeployed, name)) {
        throw new Error(
          name + ' is listed under networks.' + network + '.notDeployed in ' + file +
          ' - deploy it before referencing it.'
        );
      }
      throw new Error(
        'Address registry ' + file + ' has no networks.' + network + '.current.' + name + ' entry.'
      );
    }
  }

  const address = assertEvmAddress(raw, name);
  const lower = address.toLowerCase();
  let deprecatedKey = null;
  for (const key of Object.keys(deprecated)) {
    const value = deprecated[key];
    if (typeof value === 'string' && value.trim().toLowerCase() === lower) {
      deprecatedKey = key;
      break;
    }
  }
  if (deprecatedKey && process.env.ALLOW_DEPRECATED_ADDRESS !== '1') {
    throw new Error(
      'Refusing to use ' + name + ' ' + address + ' (' + source + '): it is listed as networks.' +
      network + '.deprecated.' + deprecatedKey + ' in ' + file +
      ', a section documented as historical addresses kept for provenance only. ' +
      'Use networks.' + network + '.current.' + name + ' (' + (current[name] || 'unset') +
      ') instead, or set ALLOW_DEPRECATED_ADDRESS=1 to target the historical contract deliberately.'
    );
  }
  return { address, source, deprecatedKey };
}

/**
 * 4-byte selector of a human-readable signature, e.g. 'getRecordCount()'.
 * ethers is resolved lazily so that requiring this module stays dependency-free.
 * @param {string} signature
 * @returns {string}
 */
function functionSelector(signature) {
  const ethers = requireDep('ethers');
  return ethers.id(signature).slice(0, 10);
}

/**
 * Refuse to interact with a contract that does not implement the functions the caller needs.
 *
 * [P1 Fix] A contract from an older generation can sit at a plausible-looking address and still
 * answer getCode() with real bytecode while lacking the functions the caller is about to call.
 * The call then reverts with empty data and no explanation. This check turns that into a
 * fail-loud message naming the missing functions.
 *
 * Only valid for directly deployed contracts: a proxy's bytecode carries the proxy's own
 * dispatch table, not the implementation's selectors.
 *
 * @param {object} provider anything with getCode(address)
 * @param {string} address
 * @param {Array<string|{signature: string, selector: string}>} requirements signatures or
 *   pre-computed {signature, selector} pairs (the latter keeps callers ethers-free)
 * @param {string} [label] used in the error message
 * @returns {Promise<string>} the bytecode
 */
async function assertContractSelectors(provider, address, requirements, label = 'contract') {
  const code = await assertContractCode(provider, address, label);
  const low = code.toLowerCase();
  const missing = [];
  for (const requirement of requirements) {
    const entry = typeof requirement === 'string'
      ? { signature: requirement, selector: functionSelector(requirement) }
      : requirement;
    const selector = String(entry.selector || '').toLowerCase();
    if (!/^0x[0-9a-f]{8}$/.test(selector)) {
      throw new Error(
        'Invalid selector for ' + JSON.stringify(entry.signature) + ': ' + JSON.stringify(entry.selector)
      );
    }
    if (low.indexOf(selector.slice(2)) === -1) {
      missing.push(entry.signature + ' (' + selector + ')');
    }
  }
  if (missing.length > 0) {
    throw new Error(
      'Refusing to continue: ' + label + ' ' + address + ' does not implement ' + missing.length +
      ' required function(s): ' + missing.join(', ') +
      '. The address points at a different contract generation than this script expects.'
    );
  }
  return code;
}

module.exports = {
  EVM_ADDRESS_RE,
  ZERO_ADDRESS,
  isEvmAddress,
  isZeroAddress,
  assertEvmAddress,
  argValue,
  hasFlag,
  executionAllowed,
  writeJsonAtomic,
  deploymentCandidates,
  loadDeploymentRecord,
  contractAddress,
  DEFAULT_EXPECTED_CHAIN_ID,
  assertExpectedChain,
  assertContractCode,
  ADDRESS_REGISTRY_PATH,
  loadAddressRegistry,
  resolveRegistryAddress,
  functionSelector,
  assertContractSelectors,
};
