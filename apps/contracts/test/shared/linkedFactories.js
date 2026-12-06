require('../hardhat-v3.cjs');
'use strict';

const { ethers, artifacts } = require('hardhat');

/** Deploy the stateless library explicitly: Hardhat never silently links an address. */
async function getComplianceEngineFactory() {
  const Library = await ethers.getContractFactory('ComplianceViews');
  const library = await Library.deploy();
  await library.waitForDeployment();
  return ethers.getContractFactory('ComplianceEngine', {
    libraries: { ComplianceViews: await library.getAddress() },
  });
}

async function getRiskOracleFactory() {
  const Library = await ethers.getContractFactory('RiskOracleResponse');
  const library = await Library.deploy();
  await library.waitForDeployment();
  return ethers.getContractFactory('RiskOracle', {
    libraries: { RiskOracleResponse: await library.getAddress() },
  });
}

async function getComplianceEngineAt(address, signer) {
  if (!signer) throw new TypeError('A transaction-capable signer is required');
  // Attaching to deployed bytecode requires no linking. This also works on Hardhat 3,
  // where getContractAt accepts a signer rather than Hardhat 2's options object.
  const { abi } = await artifacts.readArtifact('ComplianceEngine');
  return new ethers.Contract(address, abi, signer);
}

module.exports = {
  getComplianceEngineFactory,
  getRiskOracleFactory,
  getComplianceEngineAt,
};
