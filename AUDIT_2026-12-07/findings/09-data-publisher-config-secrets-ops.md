# 审查单元 09：data-publisher 配置、密钥与运维

Audit complete. Here are my findings.

## Files read

**In scope (read in full, line by line)**
| Path | Lines |
|---|---|
| `data-publisher/src/config.ts` | 261 (full) |
| `data-publisher/src/kms-key-manager.ts` | 469 (full) |
| `data-publisher/src/key-manager.ts` | 60 (full) |
| `data-publisher/src/logger.ts` | 107 (full) |
| `data-publisher/src/index.ts` | 128 (full) |
| `data-publisher/scripts/batch-sync.ts` | 69 (full) |
| `data-publisher/scripts/benchmark.ts` | 499+ (full) |
| `data-publisher/tests/kms-key-manager.test.js` | 134 (full) |
| `data-publisher/tests/message-queue-contract.test.js` | 182 (full) |
| `data-publisher/tests/monitor-loop-contract.test.js` | 36 (full) |
| `data-publisher/tests/pagination-loop-contract.test.js` | 30 (full) |
| `data-publisher/tests/publisher-loop-contract.test.js` | 111 (full) |
| `data-publisher/tests/risk-tier.test.js` | 182 (full) |
| `data-publisher/tests/scheduler-loop-contract.test.js` | 133 (full) |
| `data-publisher/start.sh` | 357 (full) |
| `data-publisher/deploy.sh` | 292 (full) |
| `data-publisher/docker-compose.yml` | 86 (full) |
| `data-publisher/Dockerfile` | 48 (full) |
| `data-publisher/package.json` | 79 (full) |
| `data-publisher/package-lock.json` | root entry, dependency/version sections, override resolution |
| `data-publisher/tsconfig.json` | 22 (full) |
| `data-publisher/eslint.config.mjs` | 29 (full) |
| `data-publisher/config/prometheus.yml` | 9 (full) |
| `data-publisher/config/prometheus-web-config.yml` | 11 (full) |
| `data-publisher/README.md` | full |
| `data-publisher/.env.example`, `data-publisher/.dockerignore` | supporting |

**Supporting reads (outside scope, for verification only):** `data-publisher/node_modules/ethers@6.17.0` → `lib.commonjs/crypto/signing-key.js`, `crypto/signature.js`, `transaction/transaction.js`, `providers/abstract-signer.js`; `pnpm-workspace.yaml`; `.github/workflows/data-publisher-test.yml`; targeted greps of `src/publisher.ts`, `src/monitor.ts`, `src/fatf-publisher.ts`, `src/types.ts`, `src/batch-collector.ts`.

---

## Findings

### [P0] `start.sh` announces "DRY RUN — no transactions will be sent on-chain" but never exports `DRY_RUN`; the service publishes live
- Location: `data-publisher/start.sh:326-338`
- Code:
```bash
    # 设置默认 DRY_RUN
    local dry_run="${DRY_RUN:-true}"
    
    if [ "$dry_run" = "true" ]; then
        echo "⚠️  DRY RUN 模式 — 不会发送交易到链上"
        echo "  确认正常后运行: DRY_RUN=false ./start.sh"
    fi
    ...
    exec node dist/index.js
```
- Root cause: `dry_run` is a shell-local variable and is never exported. The Node process reads `DRY_RUN` from the environment, and `data-publisher/src/config.ts:181` is `dryRun: getEnvBool('DRY_RUN', false)` → the effective value is **false** (live publishing).
- Impact: an operator running the documented entrypoint `./start.sh` sees a safety banner, believes writes are disabled, and the publisher actually signs and broadcasts transactions to the configured chain (gas spend + irreversible on-chain compliance writes). The one control meant to make first-run safe is inert.
- Fix: `export DRY_RUN="${DRY_RUN:-true}"` before `exec`, and refuse to start with `DRY_RUN=false` unless `--live` is passed explicitly.
- Confidence: confirmed

### [P1] The "no plaintext key in production" guarantee depends on `NODE_ENV === 'production'`, which neither the image nor compose sets
- Location: `data-publisher/src/config.ts:68` and `:269-278`; `data-publisher/src/kms-key-manager.ts:531-540`; `data-publisher/Dockerfile` (no `ENV NODE_ENV`)
- Code:
```ts
  env: (process.env.NODE_ENV as any) || 'development',
```
```ts
if (config.env === 'production') {
  const hasPlainKeyAnywhere =
    config.publisher.privateKey || config.fatf.oraclePrivateKey || process.env.ORACLE_PRIVATE_KEY;
  if (hasPlainKeyAnywhere) {
    throw new Error(
      'SECURITY VIOLATION: Plaintext private keys are forbidden in production, ...'
```
- Root cause: the guard is a string comparison against an env var that *defaults to `'development'`*. `data-publisher/Dockerfile` never sets `NODE_ENV`, and `docker-compose.yml:18-20` only injects `env_file: .env`. `NODE_ENV=prod`, `staging`, `Production` or unset all bypass the guard entirely; in those states `createKeyManager` reaches priority 4 and returns `LocalKeyManager` (plaintext key held in process memory) after only a `logger.warn('[DEV ONLY] Using plaintext private key')`.
- Impact: with `.env.example`'s "Option A" plaintext key and no `NODE_ENV=production` in the container, the publisher signs real transactions with an unencrypted on-disk key while reporting itself as a dev environment (dev log format, no file transports, `FATF_DRY_RUN` defaulting to false).
- Fix: invert the default — treat everything except an explicit `development`/`test`/`local` as production — and add `ENV NODE_ENV=production` to the production stage of the Dockerfile.
- Confidence: confirmed

### [P1] Misconfigured KMS silently downgrades to the plaintext key instead of failing closed
- Location: `data-publisher/src/kms-key-manager.ts:512-541`
- Code:
```ts
  if (publisher.kmsProvider === 'aws' && publisher.kmsKeyId) {
    return new AWSKMSKeyManager(...);
  }
  ...
  // Priority 4: Local plaintext (dev only) — REJECT in production
  if (publisher.privateKey) {
    if (config.env === 'production') {
      throw new Error('SECURITY VIOLATION: Plaintext private keys are NOT allowed in production. ...');
    }
    logger.warn('[DEV ONLY] Using plaintext private key');
    return new LocalKeyManager(publisher.privateKey, provider);
  }
```
- Root cause: each KMS branch requires *both* `kmsProvider` and `kmsKeyId` to match. `KMS_PROVIDER=aws` with a missing/renamed `KMS_KEY_ID` (`AWS_KMS_KEY_ID` not set), or a typo'd `KMS_PROVIDER`, falls through to priority 4. `data-publisher/src/config.ts:256` (`hasKMS = kmsProvider && kmsKeyId`) lets the same mistake pass startup validation.
- Impact: an operator who *intends* KMS but mis-spells one variable ends up signing with a plaintext key (or, with no plaintext key, crashes at startup with a misleading "No key manager configured" message). The only signal is a WARN line that is easy to miss in JSON logs.
- Fix: validate `kmsProvider` against `['aws','vault','azure']` and require the matching credential set at config load; if a KMS provider is named but its key id/region/addr is missing, throw at startup instead of falling through to plaintext.
- Confidence: confirmed

### [P1] The Docker-secrets wiring is decorative — no code reads `*_PRIVATE_KEY_FILE`
- Location: `data-publisher/docker-compose.yml:5-27`; `data-publisher/src/config.ts:166-167` and `:247`
- Code:
```yaml
secrets:
  publisher_private_key:
    external: true
...
    environment:
      - PUBLISHER_PRIVATE_KEY_FILE=/run/secrets/publisher_private_key
      - ORACLE_PRIVATE_KEY_FILE=/run/secrets/oracle_private_key
      - FATF_ORACLE_PRIVATE_KEY_FILE=/run/secrets/fatf_oracle_private_key
```
```ts
    privateKey:
      process.env.PUBLISHER_PRIVATE_KEY || process.env.PRIVATE_KEY || process.env.SYNC_PRIVATE_KEY,
```
- Root cause: a grep for `_FILE` across `data-publisher/src` and `data-publisher/scripts` returns **no implementation**; `config.ts` only reads the plain env names. The mounted secret files are never opened.
- Impact: the comment `[Audit Fix #11] Inject sensitive keys via Docker secrets at runtime` gives a false impression that the key is out of the environment; in reality the key must still live in `.env` (injected via `env_file`) as plaintext. In addition, all three secrets are `external: true`, so `docker compose up -d` (the README's documented command) fails outright unless the operator hand-creates three Docker secrets — a step documented nowhere.
- Fix: implement `*_FILE` support in `config.ts` (prefer the file path over the inline value) or delete the secret wiring and the misleading comments.
- Confidence: confirmed

### [P1] Three deployment paths exec a non-existent entrypoint (`dist/index.js` vs the real `dist/src/index.js`)
- Location: `data-publisher/start.sh:338`; `data-publisher/deploy.sh:143`; `data-publisher/deploy.sh:200`; contrast `data-publisher/package.json:5,13` and `data-publisher/Dockerfile:47`
- Code:
```bash
    exec node dist/index.js
```
```ini
ExecStart=/usr/bin/node ${SCRIPT_DIR}/dist/index.js
```
```json
  "main": "dist/src/index.js",
    "start": "node dist/src/index.js",
```
- Root cause: `tsconfig.json` sets `"rootDir": "."` with `include: ["src/**/*","scripts/**/*"]`, so `tsc` emits `dist/src/index.js`. Only the Dockerfile and `package.json` use the correct path.
- Impact: `./start.sh`, the generated systemd unit and the generated PM2 ecosystem file all point at a file that does not exist → the service cannot be started by either script ("Cannot find module"), and the systemd unit crash-loops on every boot. `deploy.sh` reports "Deployment Complete" only after the health check, so the failure surfaces late and opaquely.
- Fix: change all three references to `dist/src/index.js` (or set `"rootDir": "src"` and update the Dockerfile `CMD` to match).
- Confidence: confirmed

### [P1] `start.sh` writes the private key into a `node -e` program string → key visible in the process table and parsed as JavaScript
- Location: `data-publisher/start.sh:64-80`
- Code:
```bash
    address=$(cd "$SCRIPT_DIR" && node -e "
        const { Wallet } = require('ethers');
        try {
            const w = new Wallet('$key');
            console.log(w.address);
```
- Root cause: the secret is interpolated into the inline JavaScript source, so it appears verbatim in `argv` (readable by any local user/process via `ps` / `/proc/<pid>/cmdline`, and captured by CI/process supervisors) and is parsed as code — a value containing `'` or `\` breaks out of the string literal.
- Impact: plaintext private-key disclosure to every other principal on the host, and execution of unvalidated secret content as JavaScript.
- Fix: pass the key through stdin (`printf '%s' "$key" | node -e "…read fd 0…"`) and validate it against `^0x[0-9a-fA-F]{64}$` before use.
- Confidence: confirmed

### [P1] `start.sh --file` shreds the key file before the key is validated and before the service starts
- Location: `data-publisher/start.sh:250-266`
- Code:
```bash
    echo "从文件读取私钥 (文件会被删除)..."
    local key
    key=$(cat "$filepath")
    
    # 删除文件（安全考虑）
    shred -u "$filepath" 2>/dev/null || rm "$filepath"
    
    verify_key "$key" "文件"
```
- Root cause: the file is destroyed immediately after being read, before `verify_key` (which validates the key and compares it to `EXPECTED_ADDRESS`) and before `node dist/index.js` has started successfully.
- Impact: a mistyped or wrong-chain key file is irreversibly destroyed and the operator loses their only copy of the key; the service then never starts. A deploy script silently deleting user data before validating it.
- Fix: copy to a `0600` temp file, validate, start the service, and only shred the original after a successful start — or don't delete it at all.
- Confidence: confirmed

### [P1] `scripts/benchmark.ts` defaults to **live** writes of randomized risk data (including random `isSanctioned=true`) against a hard-coded contract address
- Location: `data-publisher/scripts/benchmark.ts:33-41` and `:157-190`
- Code:
```ts
const DEFAULT_CONFIG: BenchmarkConfig = {
  rpcUrl: process.env.RPC_URL || 'https://ethereum-sepolia-rpc.publicnode.com',
  chainId: parseInt(process.env.CHAIN_ID || '11155111'),
  riskRegistryAddress: process.env.RISK_REGISTRY_ADDRESS || '0x7ead67622f6A47318a55502634A429eF9dC5cebc',
  ...
  dryRun: false,
};
```
```ts
            const riskScores = batchAddrs.map(() => Math.floor(Math.random() * 100));
            const tiers = batchAddrs.map(() => Math.floor(Math.random() * 5));
            const sanctioned = batchAddrs.map(() => Math.random() > 0.8);
```
- Root cause: the default `dryRun` is `false` and the target contract address is hard-coded, so an unset `RISK_REGISTRY_ADDRESS` silently targets that address on the default RPC. The signer is the real publisher key (with ORACLE_ROLE), and the data written is random.
- Impact: running the benchmark pollutes the live RiskRegistry with 100 random risk profiles (~20% of them flagged `isSanctioned=true` and ~20% landing in tier HIGH, which `PolicyEngine` consumes for address blocking) and burns the publisher's gas. `tests/risk-tier.test.js:7-20` documents that tier HIGH → blocked, so the noise is not inert.
- Fix: default `dryRun: true`, drop the hard-coded contract default (require `--contract`), and refuse to run against a non-test chain without an explicit `--live --ack` flag.
- Confidence: confirmed

### [P2] Empty-string env vars silently disable sanctions ingestion, monitoring, FATF and the scheduler; an empty `RISK_REGISTRY_ADDRESS` passes the "required" check
- Location: `data-publisher/src/config.ts:41-53`, `:75`, `:100`, `:162`
- Code:
```ts
function getEnv(key: string, defaultValue?: string): string {
  const value = process.env[key];
  if (value === undefined && defaultValue === undefined) {
    throw new Error(`Missing required environment variable: ${key}`);
  }
  return value ?? defaultValue!;
}

function getEnvBool(key: string, defaultValue: boolean = false): boolean {
  const value = process.env[key];
  if (value === undefined) return defaultValue;
  return value.toLowerCase() === 'true' || value === '1';
}
```
- Root cause: only `undefined` falls back to the default. `OFAC_ENABLED=` (empty) parses as **false**, and `RISK_REGISTRY_ADDRESS=` (empty) satisfies the "required" check and yields `riskRegistryAddress: ''`.
- Impact: a blank line in a copied `.env` template silently turns off OFAC/OpenSanctions ingestion and the monitor while the service keeps reporting healthy — the compliance pipeline ingests nothing and nobody is told. An empty registry address passes startup and fails later at the contract call.
- Fix: treat empty/whitespace as "unset" (use the default, or throw for required vars) and validate `riskRegistryAddress` with `ethers.isAddress` before accepting it.
- Confidence: confirmed

### [P2] Prometheus basic auth is enabled for the whole server but the scrape job sends no credentials → every scrape returns 401
- Location: `data-publisher/config/prometheus-web-config.yml:10-11`; `data-publisher/config/prometheus.yml:5-10`; `data-publisher/docker-compose.yml:56-59`
- Code:
```yaml
basic_auth_users:
  prometheus: $2a$12$xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx  # REPLACE with bcrypt hash
```
```yaml
scrape_configs:
  - job_name: 'fidesorigin-publisher'
    static_configs:
      - targets: ['data-publisher:9090']
    metrics_path: '/metrics'
```
- Root cause: the compose service starts Prometheus with `--web.config.file=/etc/prometheus/web-config.yml`, which makes basic auth mandatory on *every* endpoint including the scrape endpoint. The scrape job has no `basic_auth`/`authorization` block, and the bcrypt hash in the file is still the placeholder.
- Impact: the `fidesorigin-publisher` target goes down with 401 and Prometheus collects nothing. The publisher's `/metrics` is healthy the whole time, so the failure is invisible from the publisher side — alerting built on these metrics silently stops working.
- Fix: add `basic_auth: { username: prometheus, password_file: /run/secrets/prometheus_password }` to the scrape job and mount the password secret, or drop `basic_auth_users` and rely on the internal network.
- Confidence: confirmed

### [P2] `/metrics` and `/health` are served unauthenticated on all host interfaces
- Location: `data-publisher/src/monitor.ts:141` and `:464`; `data-publisher/docker-compose.yml:30`
- Code:
```ts
    this.app.listen(config.monitor.port, () => {
```
```yaml
    ports:
      - "9090:9090"
```
- Root cause: `app.listen(port)` without a host binds `0.0.0.0`, and the compose mapping publishes it on every host interface. The metrics route has no auth middleware.
- Impact: anyone who can reach the host reads publisher internals (queue depth, publish latency, failure counters, and any on-chain addresses used as metric labels). The compose file deliberately keeps Prometheus and Grafana off the host ports ("exposed ONLY internally"), but the publisher's own port is public.
- Fix: bind `app.listen(port, '127.0.0.1')` and publish `-p 127.0.0.1:9090:9090`, or put the metrics path behind an auth middleware.
- Confidence: confirmed

### [P2] Azure Key Vault is documented as a supported key manager but throws at startup
- Location: `data-publisher/src/key-manager.ts:60-63`; `data-publisher/src/kms-key-manager.ts:524-529`; `data-publisher/.env.example:27-31`; `data-publisher/README.md` ("支持明文私钥、AWS KMS、Azure Key Vault")
- Code:
```ts
  if (publisher.kmsProvider === 'azure' && publisher.kmsKeyId) {
    throw new Error('Azure KMS not yet implemented');
  }
```
- Root cause: `data-publisher/src/config.ts:278-281` infers `kmsProvider='azure'` from `AZURE_KEY_VAULT_NAME`, and the factory delegates azure to `key-manager.ts`, which throws unconditionally.
- Impact: an operator following the documented "Option D" gets a hard crash at startup with no fallback, while the README advertises the capability. `@azure/keyvault-keys` is already a dependency, so the gap is purely implementation.
- Fix: implement the Azure `AbstractSigner` (sign-digest over `@azure/keyvault-keys`), or remove azure from the documented options and reject it at config validation with an explicit message.
- Confidence: confirmed

### [P2] The KMS EIP-155 recovery branch is provably unreachable; chain binding comes incidentally from ethers, and the composed signing path has no test
- Location: `data-publisher/src/kms-key-manager.ts:336-370`; `data-publisher/src/kms-key-manager.ts:44-53`; `data-publisher/tests/kms-key-manager.test.js:104-112`
- Code:
```ts
    for (let v = 27; v <= 28; v++) {
      try {
        const pubKey = ethers.SigningKey.recoverPublicKey(msgHash, { r: rHex, s: sNormalized, v });
        const recoveredAddr = '0x' + ethers.keccak256('0x' + pubKey.slice(4)).slice(26);
        if (recoveredAddr.toLowerCase() === address.toLowerCase()) {
          return rHex + sNormalized.slice(2) + v.toString(16).padStart(2, '0');
```
```ts
    const flatSig = await this.signFn(unsignedHash);
    const sig = ethers.Signature.from(flatSig);
    txObj.signature = sig;
    return txObj.serialized;
```
- Root cause: exactly one of the two parities (27/28) recovers the signer for a given digest, so the loop always returns before the `chainId * 2 + 35 + recId` branch at line 353 can ever be reached — and for the EIP-155 v, ethers' `Signature.from` normalizes to the same parity, so the two branches are equivalent by construction. The real chain binding is done by ethers: `AbstractSigner.populateTransaction` sets `pop.chainId = network.chainId` (ethers `providers/abstract-signer.js:74-82`), `Transaction.unsignedHash = keccak256(unsignedSerialized)` includes the chain id (`transaction/transaction.js:238-246, 946-948`), and `_serializeLegacy` recomputes `v = Signature.getChainIdV(chainId, sig.v)` (`transaction/transaction.js:251-255`). The unit test asserts `ethers.recoverAddress(MSG_HASH, flat)` on a chain-less digest, so it cannot detect an EIP-155 defect, and `KMSAbstractSigner.signTransaction` is never exercised.
- Impact: the audit claim "EIP-155 chain-id signing added to the KMS key manager" is not backed by the code it names — the repo's EIP-155 code is dead and untested, and chain binding happens by accident of ethers internals. If the dead branch were ever reached (post-refactor), it would use `this.chainId` (the `CHAIN_ID` env value) while the signed digest's chain id comes from the *provider's* network; nothing enforces that those agree.
- Fix: delete the unreachable branch, assert `txObj.from === expectedAddress` after signing (ethers computes `from = recoverAddress(unsignedHash, sig.getCanonical())`), and add a test that drives `KMSAbstractSigner.signTransaction` over a populated type-2 tx and checks the recovered address and chain-bound digest.
- Confidence: confirmed (dead code + untested path). Note for the record: the KMS signer *does* currently produce a valid, chain-bound signature, and the recovered address **is** verified inside `derToRSV` (mismatch → throw) — the gap is verification, not a live exploit.

### [P2] No range validation on numeric config: `CHAIN_ID=0`, `GAS_LIMIT=0`, `MAX_FEE_PER_GAS=0` and absurd batch sizes are accepted
- Location: `data-publisher/src/config.ts:56-62`, `:161`, `:179-183`; `data-publisher/src/publisher.ts:736-737`
- Code:
```ts
function getEnvInt(key: string, defaultValue: number): number {
  const value = process.env[key];
  if (value === undefined) return defaultValue;
  const parsed = parseInt(value, 10);
  if (isNaN(parsed)) throw new Error(`Invalid integer for ${key}: ${value}`);
  return parsed;
}
```
```ts
    chainId: getEnvInt('CHAIN_ID', 11155111),
    ...
    gasLimit: getEnvInt('GAS_LIMIT', 300000),
    ...
    batchSize: getEnvInt('BATCH_SIZE', 50),
```
- Root cause: only non-numeric strings are rejected. Zero and negative values pass. `CHAIN_ID=0` additionally disables the EIP-155 fallback in `derToRSV` (`if (chainId > 0)`, `kms-key-manager.ts:351`) and makes ethers' `populateTransaction` assert-fail against the provider's chain id. `maxFeePerGas` is kept as a **string**, so `MAX_FEE_PER_GAS=0` is truthy and becomes `parseUnits('0','gwei')` → `maxFeePerGas: 0`.
- Impact: a typo produces transactions that can never be mined (`gasLimit 0`, `maxFeePerGas 0`), out-of-gas batches, or a signer that cannot produce a valid signature — all surfacing deep in the publish path instead of at startup.
- Fix: validate ranges at config load (chainId > 0, gasLimit ≥ 21000, 0 < batchSize ≤ 1000, maxFeePerGas > 0) and fail fast with a clear message.
- Confidence: confirmed

### [P2] `deploy.sh` loads `.env` through `export $(… | xargs)`, mangling values — a corrupted `RPC_URL`/`VAULT_ADDR` silently targets the wrong network
- Location: `data-publisher/deploy.sh:88-90`
- Code:
```bash
    if [ -f "$SCRIPT_DIR/.env" ]; then
        export $(grep -v '^#' "$SCRIPT_DIR/.env" | xargs)
    fi
```
- Root cause: `xargs` re-splits on whitespace and re-interprets quotes and backslashes, so any value containing a space, a quote or an `=` is corrupted or dropped; the exit status of the substitution is unchecked under `set -euo pipefail`.
- Impact: the deployment can run with a silently wrong `RPC_URL` (wrong network) or a broken `VAULT_ADDR`/secret path, with no error — exactly the "run against the wrong network" failure mode.
- Fix: `set -a; . "$SCRIPT_DIR/.env"; set +a` (dotenv-style sourcing), or drop the export entirely — `docker run --env-file` already reads the file.
- Confidence: confirmed

### [P2] The base image is not digest-pinned although the comment claims the pin is in place
- Location: `data-publisher/Dockerfile:1-5`
- Code:
```dockerfile
# [HIGH Fix] Pin base image digest to prevent supply-chain attacks.
# In CI, override with: --build-arg BASE_IMAGE=node:22-alpine@sha256:...
ARG BASE_IMAGE=node:22-alpine
```
- Root cause: the default build arg is a floating tag. The digest only applies if a build passes `--build-arg`, and the data-publisher CI workflow (`.github/workflows/data-publisher-test.yml`) runs only typecheck/lint/test — it never builds the image, so nothing pins or verifies it.
- Impact: the shipped image can be rebuilt from a different base at any time (supply-chain risk), and the audit report's "[HIGH Fix]" is not actually implemented in the repository.
- Fix: set `ARG BASE_IMAGE=node:22-alpine@sha256:<real-digest>` (and add a CI image build that verifies the digest).
- Confidence: confirmed

### [P3] `LOG_INCLUDE_STACKS` is a documented override that does nothing; stacks are always redacted
- Location: `data-publisher/src/logger.ts:23-28` and `:39`
- Code:
```ts
// [Audit-Fix #24] Override: set LOG_INCLUDE_STACKS=true to include full stack traces in all environments
if (process.env.LOG_INCLUDE_STACKS === 'true') {
  // Monkey-patch deepRedact to preserve Error stacks
  // (applied via the redactFormat combinator below — stacks pass through when this flag is set)
}
```
```ts
  if (obj instanceof Error) return { message: obj.message, name: obj.name, stack: obj.stack ? '[STACK REDACTED]' : undefined };
```
- Root cause: the `if` body contains only comments, and `errors({ stack: true })` runs *after* `redactFormat`, so it never sees an `Error` object to unwrap.
- Impact: no stack traces in any environment — exactly the diagnostics needed for the KMS/Vault/signing failures above are unavailable, and an operator who sets the documented flag sees no change.
- Fix: implement the flag (skip stack redaction when `LOG_INCLUDE_STACKS=true`) and move `errors({ stack: true })` ahead of `redactFormat`.
- Confidence: confirmed

### [P3] The logger's redaction list misses the KMS key id and the Vault secret path
- Location: `data-publisher/src/logger.ts:21`; `data-publisher/src/kms-key-manager.ts:119` and `:432`
- Code:
```ts
const sensitiveKeys = ['privateKey', 'apiKey', 'secret', 'password', 'token', 'vaultToken', 'kmsKeyId', 'oraclePrivateKey'];
```
```ts
    logger.info('[AWSKMSKeyManager] Initialized', {
      keyId: keyId.substring(0, 20) + '...',
```
- Root cause: redaction matches on substrings of the *field name*; the field is named `keyId`, which contains none of the listed tokens (`kmsKeyId` does not match `keyId`). Same for the Vault path, logged under the field `path`.
- Impact: KMS key identifiers and Vault secret paths land in production log files. Not a secret on its own, but it is an unnecessary disclosure of key infrastructure and defeats the intent of the list.
- Fix: add `keyid` and `vaultpath` to `sensitiveKeys`, or rename the logged fields to `kmsKeyId` / `vaultSecretPath`.
- Confidence: confirmed

### [P3] `deploy.sh` still requires Node 18 while `engines` demands Node ≥ 20
- Location: `data-publisher/deploy.sh:38-44`; `data-publisher/package.json:74-76`
- Code:
```bash
    NODE_VERSION=$(node --version | cut -d'v' -f2 | cut -d'.' -f1)
    if [ "$NODE_VERSION" -lt 18 ]; then
        log_error "Node.js 18+ required, found $(node --version)"
```
```json
  "engines": {
    "node": ">=20.0.0"
  }
```
- Root cause: the pre-flight check was not updated when the engines floor was raised to 20.
- Impact: a deploy on Node 18 passes pre-flight and then fails later with an opaque runtime error. The "Node ≥ 20 engine alignment" claim is only partially implemented.
- Fix: change the comparison to `-lt 20`.
- Confidence: confirmed

### [P3] `npm run lint` (and the ESLint config block) covers only `src/`, not `scripts/`
- Location: `data-publisher/package.json:15`; `data-publisher/eslint.config.mjs:14-16`
- Code:
```json
    "lint": "eslint src/**/*.ts",
```
```js
  {
    files: ['src/**/*.ts'],
```
- Root cause: the custom rule block and the lint glob both exclude `scripts/`, which contains the two entrypoints that sign and broadcast transactions (`benchmark.ts`, `batch-sync.ts`).
- Impact: lint regressions in the scripts — including the benchmark issues above — are invisible, and the CI "Lint" step does not gate them.
- Fix: `eslint src/**/*.ts scripts/**/*.ts` and widen the config `files` to `['src/**/*.ts','scripts/**/*.ts']`.
- Confidence: confirmed

### [P3] `benchmark.ts` CLI arguments are parsed without validation; NaN batch sizes are recorded as successful runs
- Location: `data-publisher/scripts/benchmark.ts:538-560` and `:157-176`
- Code:
```ts
      case '--batch-sizes':
        config.batchSizes = args[i + 1].split(',').map(Number);
        break;
      case '--iterations':
        config.iterationsPerBatch = parseInt(args[i + 1]);
        break;
```
```ts
          const riskScores = batchAddrs.map(() => Math.floor(Math.random() * 100));
```
- Root cause: `Number('abc')` → NaN and `parseInt(undefined)` → NaN are accepted; a flag with no value yields `undefined` (e.g. `path.join(undefined, …)` throws). With `batchSize = NaN`, `addresses.slice(0, NaN)` is empty, `gasUsed` stays `BigInt(0)` and `status` stays `'success'`.
- Impact: the benchmark reports successful batches that measured nothing (0 gas, 0 latency), producing a plausible-looking but meaningless report; a missing `--output` value crashes the run. Also `outputPath: path.join(__dirname, 'benchmark-report.csv')` writes the CSV into `dist/scripts/` (the build output) rather than the working directory, so operators look in the wrong place.
- Fix: validate every parsed value (finite, positive integer), reject unknown flags and missing values, and default the output path to `process.cwd()`.
- Confidence: confirmed

### [P3] Config keys read by the code but documented nowhere — including the generic `PRIVATE_KEY` alias
- Location: `data-publisher/src/config.ts:165-167`; `data-publisher/.env.example` (Key Management block); `data-publisher/README.md`
- Code:
```ts
    // Support both data-publisher (PUBLISHER_PRIVATE_KEY) and data-sync (PRIVATE_KEY / SYNC_PRIVATE_KEY) naming
    privateKey:
      process.env.PUBLISHER_PRIVATE_KEY || process.env.PRIVATE_KEY || process.env.SYNC_PRIVATE_KEY,
```
- Root cause: `PRIVATE_KEY`, `SYNC_PRIVATE_KEY`, `AWS_KMS_KEY_ID`, `AWS_REGION`, `AZURE_KEY_VAULT_NAME`, `RPC_URLS`, `CLUSTER_*`, `BATCH_SYNC_*`, `DATA_DIR`, `RISK_ORACLE_ADDRESS`, `BENCHMARK_MNEMONIC`, `LOG_INCLUDE_STACKS`, `CSV_*`, `ELLIPTIC_*`, `TRM_LABS_*` are consumed by the code but appear in neither `.env.example` nor the README (which has no env-var reference section at all).
- Impact: `PRIVATE_KEY` is a generic name that any other tool in the same container/pod may set; if it is, the publisher silently adopts a foreign key as its signing key — and whether that is fatal depends on `NODE_ENV` (see the P1 above), so the same deployment behaves differently in two environments.
- Fix: drop the undocumented generic aliases (or gate them behind an explicit opt-in env var) and add an env-var reference table to `README.md`/`.env.example`.
- Confidence: confirmed

### [P3] Host bind-mount `./logs` is created root-owned, so the non-root publisher cannot write the production log transports
- Location: `data-publisher/docker-compose.yml:32`; `data-publisher/Dockerfile:37`
- Code:
```yaml
    volumes:
      - ./logs:/app/logs
```
```dockerfile
RUN mkdir -p /app/logs && chown -R publisher:publisher /app
```
- Root cause: the image carefully chowns `/app` to `publisher` (uid 1001), but the compose bind mount replaces `/app/logs` with a host directory that Docker creates as root, so the ownership set in the image is discarded.
- Impact: in production (`config.env === 'production'` adds `logs/error.log` and `logs/combined.log` file transports) the non-root process cannot create those files; winston logs an error instead (`exitOnError: false`) and all production logs are lost exactly when they are needed.
- Fix: create the host directory with matching ownership before starting (`mkdir -p logs && chown 1001:1001 logs`), or drop the file transports in containers in favour of stdout.
- Confidence: suspicious (depends on the host directory's existing ownership)

### [P3] `batch-sync.ts` decides success solely from `failedCount`, ignoring any other status
- Location: `data-publisher/scripts/batch-sync.ts:63-78`
- Code:
```ts
    const successCount = results.filter(r => r.status === 'success').length;
    const failedCount = results.filter(r => r.status === 'failed').length;
    ...
    if (failedCount > 0) {
      process.exit(1);
    }

    process.exit(0);
```
- Root cause: the exit code is derived only from `status === 'failed'`; any other status value is silently counted as neither success nor failure, and there is no assertion that `successCount + failedCount === results.length`.
- Impact: the K8s CronJob that consumes this script reports success to the scheduler even when nothing was published or every publish ended in a non-`success` state, so the nightly sync can stop happening without a visible failure.
- Fix: exit non-zero unless `successCount === results.length && results.length > 0`, and log a warning for any status other than `success`/`failed`.
- Confidence: suspicious

---

## Cross-module notes

**Status of the four claims in `FULL_CODE_AUDIT_2026-12-06.md` / `LOOP_AUDIT_REPORT_2026-12-06.md`** (checked against current files, not against the reports):

| Claim | Verdict | Evidence |
|---|---|---|
| EIP-155 chain-id signing added to the KMS key manager | **Partially confirmed — misleading** | The KMS signer does produce a chain-bound, verifiable signature, but the binding is provided by ethers (`populateTransaction` → `provider.getNetwork()` → `unsignedHash` includes the chain id; `_serializeLegacy` → `getChainIdV`), while the repo's own EIP-155 branch (`kms-key-manager.ts:353`) is unreachable dead code with no test. The recovered address *is* verified (mismatch → throw at `:370`). See the P2 finding above. |
| Node ≥ 20 engine alignment | **Partially confirmed** | `package.json` `engines.node >= 20` ✓, `Dockerfile` base `node:22-alpine` ✓, CI matrix `['20','22']` ✓ — but `data-publisher/deploy.sh:41` still rejects only < 18, and `data-publisher/deploy.sh:74` runs `npm ci --production=false` (deprecated npm 6 flag; npm ≥ 7 treats it as `--omit=dev` inverted incorrectly and warns). |
| `ws` override for GHSA-37g9-w4hg-h9qr | **Confirmed** | `package.json` `overrides: { ws: "8.23.0", glob: "14.0.6" }`; `package-lock.json` resolves `node_modules/ws` → `8.23.0` (ethers 6.17.0 declares `ws 8.21.0` → hoisted override applied) and `node_modules/glob` → `14.0.6`. The lockfile root entry does not persist an `overrides` key, but the resolved tree reflects it, so `npm ci` installs the patched versions. |
| Lint cleanup | **Partially confirmed** | `eslint.config.mjs` exists and CI runs `npm run lint` ✓, but the glob and the custom rule block cover `src/**` only — `scripts/` (both tx-signing entrypoints) is unlinted (P3 above). |

**Other cross-module observations**
- `data-publisher` is **not** a pnpm workspace member (`pnpm-workspace.yaml` lists only `apps/*` and `packages/*`), so it keeps its own npm lockfile and its own `overrides`; the repo-wide pnpm override set (which also pins `ws: 8.23.0`) does **not** apply to it. Its `package-lock.json` root entry matches `package.json` exactly, so the Dockerfile's `npm ci` is valid.
- The root `Dockerfile`/`docker-compose.yml` (out of scope) use a different base image than `data-publisher/Dockerfile` — the CI workflow itself notes "两个 Dockerfile 版本不一致".
- `src/publisher.ts` builds the provider as `new JsonRpcProvider(url, cfg.chainId)` (and a `FallbackProvider` with the same `chainId`), so the provider's network chain id currently coincides with `CHAIN_ID` — the KMS manager's unused `this.chainId` is therefore not a live mismatch today, but nothing enforces it.
- `src/monitor.ts` has no auth layer at all; the Prometheus/Grafana services are deliberately kept off host ports in compose, so the publisher's own 9090 is the only remaining unauthenticated surface.
- `PRIVATE_KEY`/`SYNC_PRIVATE_KEY`/`AWS_KMS_KEY_ID`/`AWS_REGION` aliases in `config.ts` exist for data-sync compatibility, but data-sync is a separate npm package with its own config — the aliases are undocumented and untested here.
- `data-publisher/.audit-backup-*` style snapshots: the repo root contains `.audit-backup-20261207/`, a full copy of the tree (including `data-publisher/.env.example` and the k8s secret *templates*). No real `.env`, `*.pem` or `*.key` with key material exists in the workspace (verified by an exhaustive scan excluding `node_modules`/`.venv`).

---

## Not covered

- **Not read in full (out of scope; grepped only for data-flow verification):** `src/publisher.ts`, `src/monitor.ts`, `src/collector.ts`, `src/processor.ts`, `src/scheduler.ts`, `src/message-queue.ts`, `src/cluster-coordinator.ts`, `src/fatf-scheduler.ts`, `src/fatf-publisher.ts`, `src/fatf-collector.ts`, `src/batch-collector.ts`, `src/batch-scheduler.ts`, `src/riskTier.ts`, `src/types.ts`, `src/address-enricher.ts`, `src/address-utils.ts`, `src/collectors-extended.ts`, `src/ofac-fetcher.ts`, `src/opensanctions-collector.ts`.
- **Not covered at all:** root `Dockerfile`, root `docker-compose.yml`, root `package.json`, `pnpm-lock.yaml`; `k8s/`, `monitoring/`, `deployment/`, `docs/`, `scripts/` (repo root); the `data-sync` module; `apps/**` and `packages/**` (incl. `apps/web` and `packages/ui`, explicitly out of scope); `.github/workflows/*` other than `data-publisher-test.yml`; the `.audit-backup-20261207/` snapshot contents.
- **Not executed:** I did not run `jest`, `tsc`, `npm ci`, `npm run lint`, or any Docker build (the parent session owns those). Every behavioural claim above is derived from source plus the *installed* `ethers@6.17.0` implementation under `data-publisher/node_modules/ethers/lib.commonjs/` (verified: `crypto/signing-key.js:144-151`, `crypto/signature.js:272-340`, `transaction/transaction.js:214-263, 946-948, 1206-1246`, `providers/abstract-signer.js:65-82`). The `ethers.recoverAddress(MSG_HASH, flat)` assertion in `tests/kms-key-manager.test.js` was reasoned through against that source, not executed.
- **Unverified (environment boundary):** whether the existing Jest suite currently passes (particularly `tests/kms-key-manager.test.js`, whose assertions depend on the exact `ethers` version installed at test time); whether the `data-publisher` Docker image builds and whether `npm ci --omit=dev` succeeds against `package-lock.json` on a clean machine; whether the host's `./logs` directory is root-owned in a real deployment (P3 finding above is marked *suspicious* for that reason).

**VERDICT: FAIL** — two P0/P1 launch blockers are confirmed (a dry-run banner that publishes live; a production plaintext-key guard that is inert unless `NODE_ENV` is set exactly), plus a security control that is documented but not implemented (Docker secrets never read) and deployment paths that cannot start the service at all.
