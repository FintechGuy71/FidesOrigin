'use strict';

const fs = require('fs');
const path = require('path');

const LIMIT = 24_576;
const sources = path.join(__dirname, '..', 'artifacts', 'contracts');
const oversized = [];
let checked = 0;

function inspect(directory) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const location = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      inspect(location);
      continue;
    }
    if (!entry.name.endsWith('.json') || entry.name.endsWith('.dbg.json')) continue;
    if (location.includes(`${path.sep}test${path.sep}`)) continue;
    const artifact = JSON.parse(fs.readFileSync(location, 'utf8'));
    const bytecode = artifact.deployedBytecode;
    if (typeof bytecode !== 'string' || bytecode === '0x') continue;
    const bytes = (bytecode.length - 2) / 2;
    checked += 1;
    if (bytes > LIMIT) {
      oversized.push({ contract: artifact.contractName, bytes, over: bytes - LIMIT });
    }
  }
}

inspect(sources);
for (const item of oversized) {
  console.error(`${item.contract}: ${item.bytes} bytes (${item.over} over EIP-170)`);
}
if (oversized.length > 0) {
  console.error('Refusing deployment of bytecode that exceeds the EIP-170 limit.');
  process.exitCode = 1;
} else {
  console.log(`Verified ${checked} deployable artifacts: all within ${LIMIT} bytes.`);
}
