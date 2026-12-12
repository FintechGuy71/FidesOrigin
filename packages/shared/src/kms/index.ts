/**
 * KMS Signer Index — Factory exports for FidesOrigin
 *
 * Usage:
 *   import { createSigner, KmsSigner } from '@fidesorigin/shared/kms';
 *
 *   // AWS KMS (production) — 默认模式
 *   // 必须提供 providerInstance（或 config.rpcUrl）：signTransaction 需要它来
 *   // populateTransaction 并解析 chain id。
 *   const signer = await createSigner({
 *     provider: 'aws',
 *     awsKeyId: 'arn:aws:kms:us-east-1:123456789:key/abc123',
 *     awsRegion: 'us-east-1',
 *     providerInstance: ethersProvider,   // 或 rpcUrl: 'https://...'
 *   });
 *
 *   // Local fallback (development only)
 *   // 需要【双重显式 opt-in】：ALLOW_LOCAL_SIGNER=true（或 allowLocalSigner: true）
 *   // 且 NODE_ENV ∈ {development, test}；否则 createSigner 直接抛错。
 *   const signer = await createSigner({
 *     provider: 'local',
 *     localPrivateKey: '0x...',
 *     providerInstance: ethersProvider,
 *     allowLocalSigner: true,
 *   });
 *
 *   // Or via environment variables:
 *   // KMS_PROVIDER=aws AWS_KMS_KEY_ID=... AWS_REGION=...
 *   // const signer = await createSigner();
 */

export { KmsSigner, LocalSigner, createSigner, createLocalSigner } from './KmsSigner';
export type { KmsSignerConfig, KmsProvider } from './KmsSigner';
