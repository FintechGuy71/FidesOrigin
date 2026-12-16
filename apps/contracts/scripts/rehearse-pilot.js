'use strict';

const { deployPilot, rehearsePilot } = require('./lib/pilot.cjs');

async function main() {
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
    console.log(
      JSON.stringify(report, (_, value) => (typeof value === 'bigint' ? String(value) : value), 2)
    );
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
