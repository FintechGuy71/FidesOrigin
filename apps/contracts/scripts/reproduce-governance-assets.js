'use strict';

// Optional local replay. CI never needs a historical checkout, a compiler download or an RPC.
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { ethers } = require('ethers');
const { LEGACY_REVISION, LEGACY, artifact } = require('./lib/governance-dependencies.cjs');

const COMPILER_SHA = 'db85e5396f523cc1a53c4c4d742e204f6dcba1a05842623d73be946809e11cd6';

function loadCompiler(filename) {
  const binary = fs.realpathSync(filename);
  if (
    path.basename(binary) !== 'soljson-v0.8.26+commit.8a97fa7a.js' ||
    createHash('sha256').update(fs.readFileSync(binary)).digest('hex') !== COMPILER_SHA
  )
    throw new Error('Wrong compiler');
  const soljson = require(binary);
  return soljson.cwrap('solidity_compile', 'string', ['string', 'number', 'number']);
}

function historicalSource(source) {
  return execFileSync(
    'git',
    [
      '--no-lazy-fetch',
      '--no-replace-objects',
      '-c',
      'protocol.allow=never',
      'cat-file',
      'blob',
      LEGACY_REVISION + ':apps/contracts/' + source,
    ],
    {
      cwd: __dirname,
      encoding: 'utf8',
      windowsHide: true,
      timeout: 10000,
      stdio: ['ignore', 'pipe', 'ignore'],
    }
  );
}

function reproduce(filename) {
  const compile = loadCompiler(filename);
  const contracts = Object.keys(LEGACY).map(artifact);
  const id = contracts[0].buildInfoId;
  if (!/^solc-0_8_26-[0-9a-f]+$/.test(id) || contracts.some((c) => c.buildInfoId !== id))
    throw new Error('Incompatible artifacts');
  const { input } = JSON.parse(
    fs.readFileSync(path.join(__dirname, '../artifacts/build-info', id + '.json'), 'utf8')
  );
  const imports = new Set(contracts.flatMap((contract) => Object.keys(contract.metadata.sources)));
  input.sources = Object.fromEntries(
    [...imports].sort().map((name) => [name, { content: input.sources[name].content }])
  );
  input.settings.outputSelection = {
    '*': {
      '*': [
        'evm.deployedBytecode.object',
        'evm.deployedBytecode.immutableReferences',
        'evm.deployedBytecode.linkReferences',
      ],
    },
  };

  function build(historical) {
    if (historical) {
      for (const contract of contracts)
        input.sources[contract.inputSourceName].content = historicalSource(contract.sourceName);
    }
    const result = JSON.parse(compile(JSON.stringify(input), 0, 0));
    if (result.errors?.some((e) => e.severity === 'error')) throw new Error('Build failed');
    const fingerprints = {};
    for (const contract of contracts) {
      const name = contract.contractName;
      const runtime = result.contracts[contract.inputSourceName][name].evm.deployedBytecode;
      const code = '0x' + runtime.object;
      const hash = ethers.keccak256(code);
      const bytes = ethers.dataLength(code);
      const expected = LEGACY[name];
      if (
        Object.keys(runtime.immutableReferences).length ||
        Object.keys(runtime.linkReferences).length ||
        (historical
          ? bytes !== expected.bytes || hash !== '0x' + expected.hash
          : code !== contract.deployedBytecode)
      )
        throw new Error('Unconfirmed runtime');
      fingerprints[name] = { bytes, hash };
    }
    return fingerprints;
  }
  const currentBuild = build(false);
  return {
    historicalRevision: LEGACY_REVISION,
    compilerSha256: COMPILER_SHA,
    currentBuild,
    historicalBuild: build(true),
    transactionSubmitted: false,
    writeAuthorized: false,
  };
}

try {
  console.log(JSON.stringify(reproduce(process.argv[2]), null, 2));
} catch {
  console.error(
    'Local asset reproduction failed. Check the pinned compiler, build inputs and Git history. No authorization.'
  );
  process.exitCode = 1;
}
