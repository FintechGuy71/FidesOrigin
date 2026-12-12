'use strict';

/**
 * Validate ADMIN_PRIVATE_KEY before it is turned into a signer.
 *
 * [AUDIT FIX 2026-12-07] hardhat.config.ts rejects publicly known test keys in
 * deploymentAccount(), but standalone node scripts build
 * `new ethers.Wallet(process.env.ADMIN_PRIVATE_KEY, provider)` directly and therefore
 * bypass that guard entirely — they would happily sign with the well-known Hardhat
 * account #0 key. Those scripts must call assertDeployerKey() first.
 *
 * The rejected set is kept byte-identical to hardhat.config.ts on purpose; if one side
 * changes, the other must change with it.
 */

const PUBLICLY_KNOWN_KEYS = new Set([
  '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80',
  '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d',
  '0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a',
  '0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6',
  '0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a',
  `0x${'0'.repeat(64)}`,
]);

function assertDeployerKey(rawKey) {
  const key = rawKey === undefined || rawKey === null ? '' : String(rawKey).trim();
  if (!key) {
    throw new Error('ADMIN_PRIVATE_KEY is required');
  }
  if (!/^0x[a-fA-F0-9]{64}$/.test(key)) {
    throw new Error('ADMIN_PRIVATE_KEY must be 0x followed by exactly 64 hexadecimal characters');
  }
  if (PUBLICLY_KNOWN_KEYS.has(key.toLowerCase())) {
    throw new Error('A publicly known test key cannot be used for deployment');
  }
  return key;
}

module.exports = { assertDeployerKey, PUBLICLY_KNOWN_KEYS };