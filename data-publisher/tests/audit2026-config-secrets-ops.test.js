/**
 * Audit 2026-12-08 — data-publisher config / secrets / ops.
 *
 * The configuration layer is the last line of defence for the signing key,
 * so these tests pin the fail-closed behaviour:
 *   - a secret file reference is honoured and wins over the inline value
 *   - an unreadable secret file aborts the startup (no silent fallback)
 *   - an empty required value is "missing", not an empty string
 *   - a plaintext private key is refused outside development/test
 *   - a misconfigured KMS never degrades to a plaintext key
 *   - out-of-range numeric configuration is refused at startup
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const VALID_ADDRESS = '0x953f985f38f94d6159c0600d1f15D543895cE896';
const VALID_KEY = '0x' + '11'.repeat(32);
const FILE_KEY = '0x' + '22'.repeat(32);

/**
 * Load src/config.ts with a controlled environment.
 * The module validates and throws at import time, so it is re-imported for
 * every case (jest.resetModules() gives a fresh module registry).
 */
function loadConfig(overrides = {}) {
  const saved = { ...process.env };
  const applied = {
    NODE_ENV: 'test',
    RISK_REGISTRY_ADDRESS: VALID_ADDRESS,
    FATF_RISK_REGISTRY_ADDRESS: VALID_ADDRESS,
    PUBLISHER_PRIVATE_KEY: undefined,
    KMS_PROVIDER: undefined,
    KMS_KEY_ID: undefined,
    CHAIN_ID: '11155111',
    GAS_LIMIT: '300000',
    BATCH_SIZE: '50',
    FATF_GAS_LIMIT: '300000',
    ...overrides,
  };

  for (const [key, value] of Object.entries(applied)) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = String(value);
    }
  }

  jest.resetModules();
  let config = null;
  let error = null;
  try {
    config = require('../dist/src/config').config;
  } catch (e) {
    error = e;
  }

  for (const key of Object.keys(process.env)) {
    if (!(key in saved)) delete process.env[key];
  }
  Object.assign(process.env, saved);
  return { config, error };
}

describe('audit2026: data-publisher config, secrets and ops', () => {
  const preview = {
    NODE_ENV: 'production', PUBLISHER_FATF_ONLY: 'true', FATF_ENABLED: 'true',
    DRY_RUN: 'true', FATF_DRY_RUN: 'true', FATF_READ_ONLY: 'true',
  };

  it('keeps preview gas and fee limits isolated from the writer and requires online verification', () => {
    const compose = name => fs.readFileSync(path.join(__dirname, '..', 'docker-compose.' + name + '.yml'), 'utf8');
    const writer = compose('verified');
    expect(writer).toContain('FATF_GAS_LIMIT: "${FIDES_FATF_GAS_LIMIT:-300000}"');
    expect(writer).toContain('MAX_FEE_PER_GAS: "1"');
    expect(writer).toContain('MAX_PRIORITY_FEE_PER_GAS: "0.01"');
    expect(writer).not.toContain('FIDES_PREVIEW_');
    const simulation = compose('preview');
    for (const flag of ['PUBLISHER_FATF_ONLY', 'FATF_READ_ONLY', 'DRY_RUN', 'FATF_DRY_RUN']) {
      expect(simulation).toContain('      ' + flag + ': "true"');
    }
    expect(simulation).toContain('FATF_USE_FALLBACK: "false"');
    expect(simulation).toContain('FATF_GAS_LIMIT: "${FIDES_PREVIEW_GAS_LIMIT:-1000000}"');
    expect(simulation).toContain('MAX_FEE_PER_GAS: "0.1"');
    expect(simulation).toContain('MAX_PRIORITY_FEE_PER_GAS: "0.01"');
    expect(simulation).not.toMatch(/PRIVATE_KEY|KMS_PROVIDER|VAULT_TOKEN|CHAIN_WRITE_REDIS_URL/);
  });

  it('allows keyless startup only for an isolated dual dry run', () => {
    for (const mode of ['false', 'true']) {
      const { config, error } = loadConfig({ ...preview, FATF_READ_ONLY: mode });
      expect(error).toBeNull();
      expect(config.fatf.readOnly).toBe(mode === 'true');
      expect(config.publisher.kmsProvider).toBeUndefined();
      expect(config.publisher.privateKey).toBeUndefined();
    }
    for (const flag of ['PUBLISHER_FATF_ONLY', 'DRY_RUN', 'FATF_DRY_RUN']) {
      const { error } = loadConfig({ ...preview, [flag]: 'false', FATF_READ_ONLY: 'false' });
      expect(error?.message).toContain('no key manager configured');
    }
  });

  it('refuses read-only preview outside dual dry run or when a signer is configured', () => {
    for (const settings of [
      { FATF_DRY_RUN: 'false' }, { DRY_RUN: 'false' }, { PUBLISHER_FATF_ONLY: 'false' },
      { KMS_PROVIDER: 'aws', KMS_KEY_ID: 'unusable' }, { PUBLISHER_PRIVATE_KEY_FILE: 'must-not-open' },
      { FATF_READ_ONLY: 'typo' },
    ]) {
      expect(loadConfig({ ...preview, ...settings }).error?.message).toContain('FATF_READ_ONLY');
    }
  });

  it('isolates the weekly writer even when every other scheduler is requested', () => {
    const { config } = loadConfig({
      PUBLISHER_PRIVATE_KEY: VALID_KEY, PUBLISHER_FATF_ONLY: 'true', FATF_ENABLED: 'true',
      PUBLISHER_SCHEDULER_ENABLED: 'true', BATCH_SYNC_ENABLED: 'true', CLUSTER_ENABLED: 'true',
      DRY_RUN: undefined, FATF_DRY_RUN: undefined,
    });
    expect(config.fatf.only).toBe(true);
    expect(config.scheduler.enabled).toBe(false);
    expect(config.batchSync.enabled).toBe(false);
    expect(config.cluster.enabled).toBe(false);
    expect(config.fatf.gasLimit).toBe(300000);
    expect(config.fatf.dryRun).toBe(true);
    expect(config.publisher.dryRun).toBe(true);
  });

  it('requires explicit dry-run flags and valid limits in isolated mode', () => {
    for (const [name, value] of [['DRY_RUN', 'flase'], ['FATF_DRY_RUN', 'off'], ['FATF_GAS_LIMIT', '500000xyz']]) {
      const { error } = loadConfig({
        PUBLISHER_PRIVATE_KEY: VALID_KEY, PUBLISHER_FATF_ONLY: 'true', FATF_ENABLED: 'true', [name]: value,
      });
      expect(error?.message).toContain(name);
    }
  });

  it('requires a dedicated Redis endpoint only for a live weekly-only writer', () => {
    const weekly = {
      PUBLISHER_PRIVATE_KEY: VALID_KEY, PUBLISHER_FATF_ONLY: 'true', FATF_ENABLED: 'true',
      DRY_RUN: 'false', FATF_DRY_RUN: 'false', REDIS_URL: 'redis://cluster.invalid',
    };
    for (const endpoint of [undefined, '  ', 'redis:///0', 'https://private.invalid', 'invalid']) {
      const { error } = loadConfig({ ...weekly, CHAIN_WRITE_REDIS_URL: endpoint });
      expect(error?.message).toContain('CHAIN_WRITE_REDIS_URL');
      expect(error.message).not.toContain('private.invalid');
    }
    const endpoint = 'rediss://shared.invalid:6379/1';
    expect(loadConfig({ ...weekly, CHAIN_WRITE_REDIS_URL: endpoint }).config.fatf.chainWriteRedisUrl)
      .toBe(endpoint);
    for (const mode of [{ PUBLISHER_FATF_ONLY: 'false' }, { DRY_RUN: 'true' }, { FATF_DRY_RUN: 'true' }]) {
      const { config, error } = loadConfig({ ...weekly, ...mode, CHAIN_WRITE_REDIS_URL: 'ignored' });
      expect(error).toBeNull();
      expect(config.fatf.chainWriteRedisUrl).toBeUndefined();
    }
  });

  it('rejects an invalid weekly-only flag and a disabled weekly-only scheduler', () => {
    for (const only of ['typo', 'true']) {
      const { error } = loadConfig({
        PUBLISHER_PRIVATE_KEY: VALID_KEY, PUBLISHER_FATF_ONLY: only, FATF_ENABLED: 'false',
      });
      expect(error?.message).toContain('PUBLISHER_FATF_ONLY');
    }
  });
  describe('secret files (Docker/K8s secrets)', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fides-publisher-secret-'));
    const keyFile = path.join(tmpDir, 'publisher_private_key');
    const oracleFile = path.join(tmpDir, 'oracle_private_key');

    beforeAll(() => {
      fs.writeFileSync(keyFile, FILE_KEY + '\n', 'utf-8');
      fs.writeFileSync(oracleFile, FILE_KEY + '\n', 'utf-8');
    });

    afterAll(() => {
      try {
        fs.unlinkSync(keyFile);
        fs.unlinkSync(oracleFile);
        fs.rmdirSync(tmpDir);
      } catch {
        /* best effort cleanup */
      }
    });

    it('reads the publisher key from PUBLISHER_PRIVATE_KEY_FILE', () => {
      const { config, error } = loadConfig({
        PUBLISHER_PRIVATE_KEY_FILE: keyFile,
        PUBLISHER_PRIVATE_KEY: VALID_KEY,
      });
      expect(error).toBeNull();
      // The file reference wins over the inline value.
      expect(config.publisher.privateKey).toBe(FILE_KEY);
    });

    it('reads the FATF oracle key from FATF_ORACLE_PRIVATE_KEY_FILE', () => {
      const { config, error } = loadConfig({
        FATF_ORACLE_PRIVATE_KEY_FILE: oracleFile,
        PUBLISHER_PRIVATE_KEY: VALID_KEY,
      });
      expect(error).toBeNull();
      expect(config.fatf.oraclePrivateKey).toBe(FILE_KEY);
    });

    it('refuses to start when the secret file cannot be read (no fallback)', () => {
      const { config, error } = loadConfig({
        PUBLISHER_PRIVATE_KEY_FILE: path.join(tmpDir, 'does-not-exist'),
        PUBLISHER_PRIVATE_KEY: VALID_KEY,
      });
      expect(config).toBeNull();
      expect(error).toBeInstanceOf(Error);
      expect(error.message).toMatch(/Failed to read secret file/i);
    });

    it('refuses to start when the secret file is empty (no fallback)', () => {
      const emptyFile = path.join(tmpDir, 'empty_secret');
      fs.writeFileSync(emptyFile, '\n', 'utf-8');
      const { config, error } = loadConfig({
        PUBLISHER_PRIVATE_KEY_FILE: emptyFile,
        PUBLISHER_PRIVATE_KEY: VALID_KEY,
      });
      expect(config).toBeNull();
      expect(error).toBeInstanceOf(Error);
      expect(error.message).toMatch(/empty/i);
    });
  });

  describe('empty / invalid configuration values', () => {
    it('treats an empty RISK_REGISTRY_ADDRESS as missing, not as an empty string', () => {
      const { config, error } = loadConfig({ RISK_REGISTRY_ADDRESS: '' });
      expect(config).toBeNull();
      expect(error).toBeInstanceOf(Error);
      expect(error.message).toMatch(/RISK_REGISTRY_ADDRESS/);
    });

    it('rejects a RISK_REGISTRY_ADDRESS that is not an address', () => {
      const { config, error } = loadConfig({
        RISK_REGISTRY_ADDRESS: '0xPLACEHOLDER_REPLACE_WITH_YOUR_RISK_REGISTRY_ADDRESS',
      });
      expect(config).toBeNull();
      expect(error).toBeInstanceOf(Error);
      expect(error.message).toMatch(/not a valid EVM address/i);
    });

    it('rejects an out-of-range CHAIN_ID', () => {
      const { config, error } = loadConfig({ CHAIN_ID: '0' });
      expect(config).toBeNull();
      expect(error).toBeInstanceOf(Error);
      expect(error.message).toMatch(/CHAIN_ID/);
    });

    it('rejects a GAS_LIMIT below the transaction minimum', () => {
      const { config, error } = loadConfig({ GAS_LIMIT: '0' });
      expect(config).toBeNull();
      expect(error).toBeInstanceOf(Error);
      expect(error.message).toMatch(/GAS_LIMIT/);
    });
  });

  describe('plaintext private keys are fail-closed', () => {
    it('refuses a plaintext key when NODE_ENV=production', () => {
      const { config, error } = loadConfig({
        NODE_ENV: 'production',
        PUBLISHER_PRIVATE_KEY: VALID_KEY,
      });
      expect(config).toBeNull();
      expect(error).toBeInstanceOf(Error);
      expect(error.message).toMatch(/SECURITY VIOLATION/);
    });

    it('refuses a plaintext key when NODE_ENV is unset (unset == production)', () => {
      const { config, error } = loadConfig({
        NODE_ENV: undefined,
        PUBLISHER_PRIVATE_KEY: VALID_KEY,
      });
      expect(config).toBeNull();
      expect(error).toBeInstanceOf(Error);
      expect(error.message).toMatch(/SECURITY VIOLATION/);
    });

    it('allows a plaintext key in an explicit development environment', () => {
      const { config, error } = loadConfig({
        NODE_ENV: 'development',
        PUBLISHER_PRIVATE_KEY: VALID_KEY,
      });
      expect(error).toBeNull();
      expect(config.publisher.privateKey).toBe(VALID_KEY);
    });
  });

  describe('KMS misconfiguration never degrades to a plaintext key', () => {
    it('rejects KMS_PROVIDER=aws without KMS_KEY_ID', () => {
      const { config, error } = loadConfig({
        KMS_PROVIDER: 'aws',
        KMS_KEY_ID: undefined,
        PUBLISHER_PRIVATE_KEY: VALID_KEY,
      });
      expect(config).toBeNull();
      expect(error).toBeInstanceOf(Error);
      expect(error.message).toMatch(/KMS_KEY_ID/);
    });

    it('rejects an unknown KMS provider', () => {
      const { config, error } = loadConfig({
        KMS_PROVIDER: 'awss',
        KMS_KEY_ID: 'key-id',
      });
      expect(config).toBeNull();
      expect(error).toBeInstanceOf(Error);
      expect(error.message).toMatch(/unsupported provider/i);
    });

    it('rejects the unimplemented Azure provider with an explicit message', () => {
      const { config, error } = loadConfig({
        KMS_PROVIDER: 'azure',
        KMS_KEY_ID: 'https://vault.example.com/keys/k',
      });
      expect(config).toBeNull();
      expect(error).toBeInstanceOf(Error);
      expect(error.message).toMatch(/azure/i);
    });
  });

  describe('plaintext signer guard (double explicit opt-in)', () => {
    const {
      assertPlaintextSignerAllowed,
    } = require('../dist/src/plaintext-signer-guard');

    it('refuses in production', () => {
      const saved = process.env.NODE_ENV;
      process.env.NODE_ENV = 'production';
      try {
        expect(() => assertPlaintextSignerAllowed('TEST_KEY')).toThrow(/forbidden/i);
      } finally {
        process.env.NODE_ENV = saved;
      }
    });

    it('requires the explicit ALLOW_LOCAL_SIGNER opt-in in development', () => {
      const savedNodeEnv = process.env.NODE_ENV;
      const savedOptIn = process.env.ALLOW_LOCAL_SIGNER;
      process.env.NODE_ENV = 'development';
      delete process.env.ALLOW_LOCAL_SIGNER;
      try {
        expect(() => assertPlaintextSignerAllowed('TEST_KEY')).toThrow(/ALLOW_LOCAL_SIGNER/);
        process.env.ALLOW_LOCAL_SIGNER = 'true';
        expect(() => assertPlaintextSignerAllowed('TEST_KEY')).not.toThrow();
      } finally {
        if (savedNodeEnv === undefined) delete process.env.NODE_ENV;
        else process.env.NODE_ENV = savedNodeEnv;
        if (savedOptIn === undefined) delete process.env.ALLOW_LOCAL_SIGNER;
        else process.env.ALLOW_LOCAL_SIGNER = savedOptIn;
      }
    });
  });

  describe('dry run', () => {
    it('honours DRY_RUN=true', () => {
      const { config, error } = loadConfig({
        DRY_RUN: 'true',
        PUBLISHER_PRIVATE_KEY: VALID_KEY,
      });
      expect(error).toBeNull();
      expect(config.publisher.dryRun).toBe(true);
    });

    it('treats an empty DRY_RUN as unset (live, as documented)', () => {
      const { config, error } = loadConfig({
        DRY_RUN: '',
        PUBLISHER_PRIVATE_KEY: VALID_KEY,
      });
      expect(error).toBeNull();
      expect(config.publisher.dryRun).toBe(false);
    });
  });
});
