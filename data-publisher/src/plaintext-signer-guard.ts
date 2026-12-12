/**
 * Plaintext private key policy — fail-closed, double explicit opt-in.
 *
 * [Audit 2026-12-08] Aligned with packages/shared/src/kms/KmsSigner.ts:
 * a plaintext private key may only be used when BOTH conditions hold:
 *   1) NODE_ENV is "development" or "test". An unset NODE_ENV counts as
 *      production (fail-closed), as do "prod"/"staging"/anything else.
 *   2) explicit opt-in: ALLOW_LOCAL_SIGNER=true (or allowLocalSigner: true).
 *
 * The guard never degrades: it throws instead of falling back to another
 * signer, and the thrown message states WHICH requirement was violated so an
 * operator is not told "invalid private key format" when the real problem is
 * the policy guard.
 */

/** Explicit opt-in environment variable for plaintext signing. */
export const ALLOW_LOCAL_SIGNER_ENV = 'ALLOW_LOCAL_SIGNER';

/** Normalised NODE_ENV (trimmed + lower-cased). */
export function normalizeNodeEnv(): string {
  return (process.env.NODE_ENV ?? '').trim().toLowerCase();
}

/**
 * True for every environment that must not use a plaintext private key.
 * Only development/test are considered non-production.
 */
export function isProductionLikeEnv(): boolean {
  const env = normalizeNodeEnv();
  return env !== 'development' && env !== 'test';
}

/**
 * Throw unless a plaintext private key may be used.
 *
 * @param context  Human readable name of the configuration source.
 * @param optIn   Explicit opt-in by the caller (allowLocalSigner: true).
 */
export function assertPlaintextSignerAllowed(context: string, optIn = false): void {
  if (isProductionLikeEnv()) {
    throw new Error(
      `${context} is forbidden in production (or any non-development environment): ` +
        `plaintext private keys require NODE_ENV="development" or "test" ` +
        `(current NODE_ENV="${process.env.NODE_ENV ?? ''}"). ` +
        `Use KMS_PROVIDER=aws with KMS_KEY_ID instead.`
    );
  }
  if (!optIn && process.env[ALLOW_LOCAL_SIGNER_ENV] !== 'true') {
    throw new Error(
      `${context} requires explicit opt-in: set ${ALLOW_LOCAL_SIGNER_ENV}=true ` +
        `(or pass allowLocalSigner: true) to sign with a plaintext private key. ` +
        `This guard is intentionally fail-closed and does not fall back to another signer.`
    );
  }
}
