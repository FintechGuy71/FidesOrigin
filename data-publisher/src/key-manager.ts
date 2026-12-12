// DEPRECATED: Use kms-key-manager.ts for all production key management
// This file is kept only for backward compatibility with PlainKeyManager (dev/test).
// [Audit Fix #1] Removed AWSKMSKeyManager and AzureKeyVaultManager dummy wallet implementations.
// All production KMS signing must go through kms-key-manager.ts which provides proper
// AbstractSigner implementations without loading dummy private keys into memory.
import { Signer, Wallet, JsonRpcProvider } from 'ethers';
import { config } from './config';
import logger from './logger';
import { assertPlaintextSignerAllowed } from './plaintext-signer-guard';

/**
 * Key Manager Interface
 */
export interface KeyManager {
  getSigner(): Promise<Signer>;
  getAddress(): Promise<string>;
}

/**
 * Plain private key manager (development / testing only)
 * [Audit Fix #1] This is the ONLY key manager remaining in this file.
 * Production environments must use kms-key-manager.ts (AWS KMS, Vault Transit, etc.).
 */
class PlainKeyManager implements KeyManager {
  private wallet: Wallet;

  constructor(privateKey: string, provider: JsonRpcProvider) {
    if (!privateKey.match(/^0x[0-9a-fA-F]{64}$/)) {
      throw new Error('Invalid private key format');
    }
    this.wallet = new Wallet(privateKey, provider);
    logger.info('Initialized plain key manager', { address: this.wallet.address });
  }

  async getSigner(): Promise<Signer> {
    return this.wallet;
  }

  async getAddress(): Promise<string> {
    return this.wallet.address;
  }
}

/**
 * [Audit Fix #1] AWS KMS and Azure Key Vault dummy wallet implementations have been removed.
 * Production key management must use kms-key-manager.ts which provides proper
 * AbstractSigner implementations that route all signing through KMS without
 * ever loading a dummy private key into memory.
 *
 * Factory function to create the appropriate key manager
 */
export async function createKeyManager(provider: JsonRpcProvider): Promise<KeyManager> {
  const { publisher } = config;

  // [Audit 2026-12-08 P1] Fail closed: a configured KMS provider must never
  // degrade to a plaintext private key (see kms-key-manager.ts).
  const kmsProvider = publisher.kmsProvider as string | undefined;
  if (kmsProvider) {
    if (kmsProvider === 'aws') {
      if (!publisher.kmsKeyId) {
        throw new Error(
          'KMS_PROVIDER=aws requires KMS_KEY_ID. Refusing to fall back to a plaintext private key.'
        );
      }
      const { createKeyManager: kmsCreate } = await import('./kms-key-manager');
      return kmsCreate(provider) as Promise<KeyManager>;
    }
    if (kmsProvider === 'vault') {
      const { createKeyManager: kmsCreate } = await import('./kms-key-manager');
      return kmsCreate(provider) as Promise<KeyManager>;
    }
    if (kmsProvider === 'azure') {
      throw new Error(
        'KMS_PROVIDER=azure is not implemented in data-publisher. ' +
          'Use KMS_PROVIDER=aws or KMS_PROVIDER=vault.'
      );
    }
    throw new Error(
      `Unsupported KMS_PROVIDER "${kmsProvider}". Supported providers: aws, vault. ` +
        'Refusing to fall back to a plaintext private key.'
    );
  }

  if (publisher.privateKey) {
    // [FIX 2026-12-08] 与 packages/shared/src/kms/KmsSigner.ts 对齐：明文私钥需要
    // 双重显式 opt-in（NODE_ENV ∈ {development,test} 且 ALLOW_LOCAL_SIGNER=true）。
    // 守卫 fail-closed：不降级、不静默回退。
    assertPlaintextSignerAllowed('PUBLISHER_PRIVATE_KEY');
    logger.warn('[DEV ONLY] Using plaintext private key');
    return new PlainKeyManager(publisher.privateKey, provider);
  }

  throw new Error('No key manager configured. Set PUBLISHER_PRIVATE_KEY or KMS_PROVIDER + KMS_KEY_ID');
}
