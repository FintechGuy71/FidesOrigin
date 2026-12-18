'use strict';

const fs = require('node:fs');
const { readPilotSnapshot } = require('./lib/pilot-readback.cjs');
const { deployPilot, rehearsePilot } = require('./lib/pilot.cjs');

async function main() {
  const [flag, snapshotFile, ...extra] = process.argv.slice(2);
  if (flag !== undefined && (flag !== '--snapshot' || !snapshotFile || extra.length)) {
    throw new Error('Use --snapshot NEW_FILE for isolated node readback');
  }
  if (process.env.HARDHAT_NETWORK && process.env.HARDHAT_NETWORK !== 'hardhat') {
    throw new Error('EDR required');
  }
  const hre = (await import('hardhat')).default;
  const local = hre.config.networks.hardhat;
  if (
    (hre.globalOptions.network && hre.globalOptions.network !== 'hardhat') ||
    local?.type !== 'edr-simulated' ||
    local.chainId !== 31337 ||
    local.forking?.enabled
  ) {
    throw new Error('EDR required');
  }
  const connection = await hre.network.create('hardhat');
  try {
    const { upgrades } = await import('@openzeppelin/hardhat-upgrades');
    const pilot = await deployPilot({
      ethers: connection.ethers,
      upgrades: await upgrades(hre, connection),
      network: { ...connection.networkConfig, name: connection.networkName },
    });
    const report = await rehearsePilot(pilot);
    const vector = JSON.stringify(
      report,
      (_, value) => (typeof value === 'bigint' ? String(value) : value),
      2
    );
    if (snapshotFile) {
      const authority = await readPilotSnapshot(pilot, JSON.parse(vector));
      fs.writeFileSync(snapshotFile, JSON.stringify(authority, null, 2) + '\n', {
        flag: 'wx',
        mode: 0o600,
      });
    }
    console.log(vector);
  } finally {
    await connection.close();
  }
}

main().catch(() => {
  console.error(
    'Pilot rehearsal failed. Requires compiled contracts and an unforked Hardhat EDR chain (31337).'
  );
  process.exitCode = 1;
});
