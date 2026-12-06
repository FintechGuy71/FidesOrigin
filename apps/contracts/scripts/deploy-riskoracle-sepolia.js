#!/usr/bin/env node
/**
 * RiskOracle — Sepolia deployment with explicit Chainlink configuration.
 *
 * Required environment:
 *   SEPOLIA_RPC, ADMIN_PRIVATE_KEY, CHAINLINK_SUBSCRIPTION_ID
 * The subscription must exist, be funded, and authorize the deployed contract
 * as a consumer. This script never substitutes a placeholder subscription.
 */

const { ethers } = require('./lib/hardhat-runtime.cjs');
const fs = require('fs');
const path = require('path');

const CHAINLINK_CONFIG = {
  router: '0xb83E47C2bC239B3bf370bc41e1459A34b41238D0',
  donId: '0x66756e2d657468657265756d2d7365706f6c69612d3100000000000000000000',
};
const SEPOLIA_CHAIN_ID = 11155111n;

async function main() {
  await require('./lib/hardhat-runtime.cjs').initializeHardhat();
  const network = await ethers.provider.getNetwork();
  if (network.chainId !== SEPOLIA_CHAIN_ID) {
    throw new Error(`Refusing RiskOracle deployment on chain ${network.chainId}; Sepolia is required`);
  }

  const { parseSubscriptionId } = require('./lib/chainlink-config.cjs');
  const subscriptionId = parseSubscriptionId(process.env.CHAINLINK_SUBSCRIPTION_ID);

  const [deployer] = await ethers.getSigners();
  if (!deployer) throw new Error('A configured Sepolia deployment signer is required');
  const balance = await ethers.provider.getBalance(deployer.address);
  if (balance === 0n) throw new Error('The deployment signer has no Sepolia ETH');
  console.log(`Network: Sepolia (chainId=${network.chainId})`);
  console.log(`Deployer: ${deployer.address}`);
  console.log(`Balance: ${ethers.formatEther(balance)} ETH`);

  const deploymentsPath = path.join(__dirname, '..', '..', '..', 'packages', 'config', 'deployments.json');
  const deployments = JSON.parse(fs.readFileSync(deploymentsPath, 'utf8'));
  const riskRegistryAddress = deployments.networks?.sepolia?.current?.RiskRegistry;
  if (!ethers.isAddress(riskRegistryAddress) || riskRegistryAddress === ethers.ZeroAddress) {
    throw new Error('A valid RiskRegistry address is required in deployments.json');
  }
  const { router, donId } = CHAINLINK_CONFIG;
  for (const [name, address] of [['RiskRegistry', riskRegistryAddress], ['Chainlink router', router]]) {
    if (await ethers.provider.getCode(address) === '0x') {
      throw new Error(`${name} has no deployed code on Sepolia: ${address}`);
    }
  }
  console.log(`RiskRegistry: ${riskRegistryAddress}`);
  console.log(`Chainlink Router: ${router}`);
  console.log(`DON ID: ${donId}`);
  console.log(`Subscription ID: ${subscriptionId}`);

  console.log('Deploying the stateless response library and explicitly linked RiskOracle');
  const RiskOracleResponse = await ethers.getContractFactory('RiskOracleResponse');
  const responseHandler = await RiskOracleResponse.deploy();
  await responseHandler.waitForDeployment();
  const responseHandlerAddress = await responseHandler.getAddress();
  console.log(`ResponseHandler: ${responseHandlerAddress}`);

  const RiskOracle = await ethers.getContractFactory('RiskOracle', {
    libraries: { RiskOracleResponse: responseHandlerAddress },
  });
  const riskOracle = await RiskOracle.deploy(router, donId, subscriptionId, riskRegistryAddress);
  await riskOracle.waitForDeployment();
  const riskOracleAddress = await riskOracle.getAddress();
  const deploymentTransaction = riskOracle.deploymentTransaction();
  if (!deploymentTransaction) throw new Error('Missing RiskOracle deployment transaction');
  const receipt = await deploymentTransaction.wait();
  if (receipt?.status !== 1) throw new Error(`RiskOracle deployment failed in ${deploymentTransaction.hash}`);

  const [owner, registry, subscription, requestCount] = await Promise.all([
    riskOracle.owner(),
    riskOracle.riskRegistry(),
    riskOracle.subscriptionId(),
    riskOracle.requestCount(),
  ]);
  if (owner !== deployer.address || registry.toLowerCase() !== riskRegistryAddress.toLowerCase() ||
      subscription !== BigInt(subscriptionId) || requestCount !== 0n) {
    throw new Error('Post-deployment RiskOracle state does not match the requested configuration');
  }
  if (await ethers.provider.getCode(riskOracleAddress) === '0x' ||
      await ethers.provider.getCode(responseHandlerAddress) === '0x') {
    throw new Error('A deployed RiskOracle component has no code');
  }
  console.log(`RiskOracle deployed: ${riskOracleAddress}`);
  console.log(`Transaction: ${deploymentTransaction.hash}`);

  const deploymentRecord = {
    network: 'sepolia',
    chainId: Number(SEPOLIA_CHAIN_ID),
    deployer: deployer.address,
    timestamp: new Date().toISOString(),
    contracts: {
      RiskOracleResponse: {
        address: responseHandlerAddress,
        txHash: responseHandler.deploymentTransaction()?.hash,
      },
      RiskOracle: {
        address: riskOracleAddress,
        txHash: deploymentTransaction.hash,
        constructorArgs: { router, donId, subscriptionId, riskRegistry: riskRegistryAddress },
        linkedLibraries: { RiskOracleResponse: responseHandlerAddress },
      },
    },
    verification: { owner, riskRegistry: registry, subscriptionId, requestCount: '0' },
  };

  const deploymentsDirectory = path.join(__dirname, '..', 'deployments');
  fs.mkdirSync(deploymentsDirectory, { recursive: true });
  const recordPath = path.join(deploymentsDirectory, `riskoracle-sepolia-${Date.now()}.json`);
  fs.writeFileSync(recordPath, `${JSON.stringify(deploymentRecord, null, 2)}\n`, { mode: 0o600 });
  console.log(`Deployment record saved: ${recordPath}`);
  console.log('Remaining activation steps: authorize this contract as a Functions consumer,');
  console.log('grant the reviewed RiskRegistry roles, then update the application deployment configuration.');
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error('RiskOracle deployment failed:', error);
    process.exitCode = 1;
  });
