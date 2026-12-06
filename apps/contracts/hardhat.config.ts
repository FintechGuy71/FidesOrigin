import { defineConfig } from 'hardhat/config';
import hardhatMocha from '@nomicfoundation/hardhat-mocha';
import hardhatEthers from '@nomicfoundation/hardhat-ethers';
import hardhatChaiMatchers from '@nomicfoundation/hardhat-ethers-chai-matchers';
import networkHelpers from '@nomicfoundation/hardhat-network-helpers';
import openzeppelinUpgrades from '@openzeppelin/hardhat-upgrades';
import dotenv from 'dotenv';

dotenv.config({ quiet: true });

function deploymentAccount(): string[] {
  const key = process.env.ADMIN_PRIVATE_KEY;
  if (!key) return [];
  if (!/^0x[a-fA-F0-9]{64}$/.test(key)) {
    throw new Error('ADMIN_PRIVATE_KEY must be 0x followed by exactly 64 hexadecimal characters');
  }
  const publiclyKnownKeys = new Set([
    '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80',
    '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d',
    '0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a',
    '0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6',
    '0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a',
    `0x${'0'.repeat(64)}`,
  ]);
  if (publiclyKnownKeys.has(key.toLowerCase())) {
    throw new Error('A publicly known test key cannot be used for deployment');
  }
  return [key];
}

export default defineConfig({
  plugins: [hardhatMocha, hardhatEthers, hardhatChaiMatchers, networkHelpers, openzeppelinUpgrades],
  solidity: {
    version: '0.8.26',
    settings: {
      viaIR: true,
      evmVersion: 'cancun',
      optimizer: {
        enabled: true,
        runs: 1,
        details: {
          constantOptimizer: true,
          orderLiterals: true,
          yul: true,
          yulDetails: {
            stackAllocation: true,
            optimizerSteps: 'dhfoDgvulfnTUtnIf',
          },
        },
      },
      metadata: { bytecodeHash: 'none' },
    },
  },
  networks: {
    hardhat: { type: 'edr-simulated', chainId: 31337, allowUnlimitedContractSize: true },
    sepolia: {
      type: 'http',
      chainId: 11155111,
      url: process.env.SEPOLIA_RPC ?? 'https://ethereum-sepolia-rpc.publicnode.com',
      accounts: deploymentAccount(),
    },
  },
  test: { mocha: { timeout: 60000 } },
});
