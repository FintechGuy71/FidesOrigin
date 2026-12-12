# 审查单元 24：归档脚本、k8s、监控与 Windows 守护

I have complete evidence. Writing the audit report.

## Files read

**scripts/archive/** (read in full, line by line): `deploy-contracts.ts` (498 L), `deploy-merkle-registry.js` (60 L), `deploy-multi-chain.js` (454 L), `deploy-multichain.js` (149 L), `deploy-mumbai.js` (428 L), `deploy-quarantine.js` (105 L), `deploy-quarantinevault.js` (28 L), `deploy-sepolia-complete.js` (144 L), `deploy-sepolia-continue.js` (145 L), `deploy-sepolia-v0.2.1.js` (220 L), `deploy-testusd.js` (39 L), `deploy-timelock.js` (206 L), `redeploy-v1.1.js` (151 L)
**scripts/data-sources/**: `risk-aggregator.js` (302 L)
**k8s/**: `configmap.yaml` (90 L), `cronjob.yaml` (142 L), `deployment.yaml` (138 L), `external-secrets.yaml` (129 L), `namespace.yaml` (8 L), `networkpolicy.yaml` (88 L), `networkpolicy-cilium.yaml` (80 L), `pod-disruption-budget.yaml` (19 L), `role.yaml` (31 L), `rolebinding.yaml` (19 L), `sealed-secret-template.yaml` (142 L), `service.yaml` (25 L), `secret.yaml.template` (38 L), `kms-sealed-secret.yaml.template` (64 L)
**monitoring/**: `prometheus.yml` (51 L), `oracle-deferred-alerts.yml` (28 L)
**deployment/windows/**: `service-supervisor.cjs` (320 L), `service-supervisor.test.cjs` (85 L)

Cross-verification reads (read-only, evidence for in-scope findings): `data-publisher/src/{config.ts, monitor.ts, publisher.ts, scheduler.ts, index.ts, message-queue.ts}`, `data-publisher/{tsconfig.json, package.json, Dockerfile}`, `apps/contracts/hardhat.config.ts`, `apps/contracts/hardhat.config.legacy.cjs`, root `package.json`, `.github/workflows/*` (listing), plus repo-wide greps (hex keys, `IMAGE_DIGEST`, `kubectl apply`/`kustomize`/`envsubst`, `redis*.yaml`, `kustomization.yaml`).

## Findings

### [P0] The data-publisher container cannot start: required env vars are absent and no key manager can be constructed
- Location: `k8s/configmap.yaml:22`, `k8s/configmap.yaml:28` (also `k8s/configmap.yaml:88`)
- Code:
```yaml
  # [P1 Fix] Contract addresses moved to env vars or external config
  # RISK_REGISTRY_ADDRESS: "${RISK_REGISTRY_ADDRESS}"
  # CHAIN_ID: "${CHAIN_ID}"
  # FATF_RISK_REGISTRY_ADDRESS: "${FATF_RISK_REGISTRY_ADDRESS}"

  KMS_PROVIDER: "aws"
  KMS_KEY_ID: ""
```
- Root cause: `data-publisher/src/config.ts` resolves `riskRegistryAddress: getEnv('RISK_REGISTRY_ADDRESS')` and `fatf.riskRegistryAddress: getEnv('FATF_RISK_REGISTRY_ADDRESS')` with **no default** — `getEnv` throws `Missing required environment variable` at module load. Separately, `kmsKeyId = process.env.KMS_KEY_ID || ... || undefined` turns the empty `""` into `undefined`, so `hasKMS` is falsy, `hasPlainKey` is falsy (no plaintext key is injected — correctly), and config.ts throws `No key manager configured`. Grep over `k8s/` and `deployment/` confirms **nothing** supplies `RISK_REGISTRY_ADDRESS`, `FATF_RISK_REGISTRY_ADDRESS` or a non-empty `KMS_KEY_ID`; there is no `kustomization.yaml`, no overlay, and no CI workflow that references `k8s/`.
- Impact: both `k8s/deployment.yaml` and `k8s/cronjob.yaml` crash-loop with `CrashLoopBackOff` before the monitor server ever listens. The audit claim "the Kubernetes deployment no longer injects a plaintext signing private key" is **true**, but the KMS/Vault replacement wiring is **incomplete**, so the deployment is dead on arrival. This is exactly the "claimed-fixed but incomplete" case the brief asks for.
- Fix: supply the registry addresses from a `Secret` (e.g. `fidesorigin-publisher-keys`) instead of commenting them out; set a real `KMS_KEY_ID` (or `AWS_KMS_KEY_ID`) in the same Secret; and add a startup preflight that lists *all* missing variables in one error instead of throwing on the first one.
- Confidence: confirmed

### [P0] `${IMAGE_DIGEST}` is never substituted — the image reference is invalid and the workload never pulls
- Location: `k8s/deployment.yaml:45`, `k8s/cronjob.yaml:60`
- Code:
```yaml
          # [K3-Audit Fix] Digest-pinned image — ${IMAGE_DIGEST} is replaced
          # by CI/CD (see .github/workflows/deploy-k8s.yaml) before deployment.
          image: fidesorigin/data-publisher@sha256:${IMAGE_DIGEST}
```
- Root cause: `.github/workflows/deploy-k8s.yaml` — the file named in the comment — **does not exist** (workflow listing: visual-regression, security-scan, secret-scan, publish-sdk, publish-onchain-sdk, production-ui-verification, performance, deploy-subgraph, deploy-contracts, data-publisher-test, daily-sanctions-sync, contracts-test, ci, backend-test). A repo-wide grep for `IMAGE_DIGEST` matches only these two manifests. `kubectl apply` performs no `${...}` expansion, so the literal string reaches the kubelet.
- Impact: `ErrImagePull` / `InvalidImageName` → both the Deployment and the CronJob stay in `ImagePullBackOff`; nothing is deployed. The same defect was already reported in `docs/audit-history/INFRASTRUCTURE_AUDIT_REPORT_2026-07-27.md:271` and `docs/audit-history/audit-report.md:85` ("the job only pins the digest and prints it; it does NOT actually deploy to Kubernetes") and is still unfixed.
- Fix: add the missing deploy workflow that resolves the digest (`docker buildx imagetools inspect --format '{{.Manifest.Digest}}'`) and substitutes it into the manifests before `kubectl apply`, failing the job if `${IMAGE_DIGEST}` is still present after substitution; or move to kustomize with a pinned `images:` digest.
- Confidence: confirmed

### [P1] `sealed-secret-template.yaml` is a live `.yaml` that creates three empty Secrets
- Location: `k8s/sealed-secret-template.yaml:88`, `k8s/sealed-secret-template.yaml:110`, `k8s/sealed-secret-template.yaml:132`
- Code:
```yaml
spec:
  encryptedData:
    # Replace with actual kubeseal output:
    # publisher-private-key: AgByA...encrypted...==
    # fatf-oracle-private-key: AgByA...encrypted...==
  template:
    metadata:
      name: fidesorigin-publisher-keys
```
- Root cause: unlike the sibling `secret.yaml.template` / `kms-sealed-secret.yaml.template` (`.template` suffix, ignored by `kubectl apply -f k8s/`), this file ends in `.yaml` and therefore **is** picked up by `kubectl apply -f k8s/`. All three `SealedSecret` objects have an empty `encryptedData` map.
- Impact: the sealed-secrets controller materialises three Secrets with **zero keys**. `k8s/deployment.yaml:63-76` and `k8s/cronjob.yaml:85-119` reference those Secrets with `optional: true`, so the pods start with no AWS/Vault credentials and no error is raised — the secret wiring is silently dead, and operators get a healthy-looking pod that can never sign.
- Fix: rename to `k8s/sealed-secret-template.yaml.template` (or move it under `k8s/templates/`) so it is never applied; make `secretKeyRef` non-`optional` for credentials that are mandatory; add a CI check that rejects empty `encryptedData` in any applied manifest.
- Confidence: confirmed

### [P1] NetworkPolicy denies all external egress and the Kubernetes API server — the workload cannot function
- Location: `k8s/networkpolicy.yaml:63` (and `k8s/networkpolicy-cilium.yaml:48`)
- Code:
```yaml
  policyTypes:
    - Ingress
    - Egress
  ingress:
    - from:
        - namespaceSelector:
            matchLabels:
              name: monitoring
      ports:
        - protocol: TCP
          port: 9090
  egress:
```
- Root cause: the only egress rules are DNS/53 (`:66-72`) and Redis/6379 (`:82-87`). There is **no** egress rule for the API server (`kubernetes.default.svc`:443) and **no** 443 rule to the data sources, the RPC endpoint or the Vault/KMS endpoints. The Cilium variant (`:48-77`) has the same gap (FQDN 443 rules + DNS only, no `toEntities: kube-apiserver`).
- Impact: (a) the RBAC granted by `k8s/role.yaml` (`configmaps`/`secrets`/`pods` get) is unusable — the pod can never call the API server, which also breaks the `kubernetes` auth method proposed in `k8s/external-secrets.yaml:93-99`; (b) the publisher cannot reach `treasury.gov`, `api.opensanctions.org`, `api.chainalysis.com` or its RPC endpoint, so `publisher.healthCheck()` (`publisher.ts:890` `await this.provider.getBlockNumber()`) fails → `/health` returns 503 → the liveness probe in `k8s/deployment.yaml:85-92` restarts the pod in a loop.
- Fix: keep the default-deny posture but add the missing destinations — `kubernetes.default.svc:443` (or Cilium `toEntities: [kube-apiserver]`) plus the required 443 egress — and install the Cilium policy by default, or add explicit `ipBlock` CIDRs for each endpoint in the standard manifest.
- Confidence: confirmed

### [P1] `REDIS_URL` points at a Redis service that does not exist in the repo
- Location: `k8s/configmap.yaml:99`, `k8s/deployment.yaml:85`
- Code:
```yaml
  CLUSTER_ENABLED: "false"
  REDIS_URL: "redis://redis.fidesorigin.svc.cluster.local:6379"
  CLUSTER_LOCK_PREFIX: "fidesorigin:lock"
```
- Root cause: a repo-wide glob for `**/redis*.y*ml` returns nothing, and `k8s/` contains only the 14 files audited here — no Redis Deployment/StatefulSet/Service is defined. The publisher hard-depends on Redis: `publisher.initialize()` → `setupMessageQueueSubscriber()` → `messageQueue.startSubscriber()` → `ensureConsumerGroup()` (`message-queue.ts:250-280`) performs `xGroupCreate` and **rethrows** on failure, and `messageQueue.isHealthy()` (`message-queue.ts:78-85`) requires an open Redis connection.
- Impact: with the shipped manifests the publisher exits during initialisation (`index.ts` catch → `process.exit(1)`) or, if the subscriber starts, `/health` returns 503 and the liveness probe kills the pod every ~120 s. The chain-write lock (`publisher.ts:599` `lockManager.acquireLock('chain:write', …)`) also uses this Redis URL, so cross-replica write serialisation is unavailable too.
- Fix: deploy Redis (StatefulSet + `redis` Service) in the namespace, or point `REDIS_URL` at a managed instance and make the startup preflight fail fast with a clear "Redis unreachable" message.
- Confidence: confirmed

### [P2] CronJob pod labels collide with the Deployment's Service selector and the PDB selector
- Location: `k8s/cronjob.yaml:42`, `k8s/cronjob.yaml:10`, `k8s/service.yaml:15`, `k8s/pod-disruption-budget.yaml:14`
- Code:
```yaml
      template:
        metadata:
          labels:
            app: fidesorigin-data-publisher
            job-type: batch-sync
```
- Root cause: the batch-sync pod carries the same `app: fidesorigin-data-publisher` label as the Deployment pods, which is the selector used by `k8s/service.yaml` (`selector: app: fidesorigin-data-publisher`) and by `k8s/pod-disruption-budget.yaml` (`minAvailable: 2`, same selector).
- Impact: (a) the batch-sync pod is pulled into the Service's endpoint set even though its container exposes no `metrics` port, so traffic/Prometheus scrapes aimed at that endpoint fail; (b) the PDB's `currentHealthy` counts the batch-sync pod (it has no readiness probe, so it is Ready once running) → `disruptionsAllowed = currentHealthy(4) − desiredHealthy(2) = 2`, letting a node drain evict **two of the three** serving replicas at once — defeating the PDB's stated purpose.
- Fix: label CronJob pods `app: fidesorigin-batch-sync` (keep `job-type: batch-sync`), and/or tighten the PDB selector to `app: fidesorigin-data-publisher` + `tier: backend` (the Deployment's pod labels).
- Confidence: confirmed

### [P2] Base (production) ConfigMap ships `DRY_RUN: "false"`, contradicting its own documented safe default（2026-12-10 已闭环）
- Location: `k8s/configmap.yaml:2`, `k8s/configmap.yaml:45`
- Code:
```yaml
# DRY_RUN safety: In production clusters, DRY_RUN MUST be set to "false".
#   Option A — Kustomize overlay: overlay/production/configmap-patch.yaml
#     patchesStrategicMerge to set DRY_RUN: "false" in prod.
#   Option B — CI/CD injection: the deploy pipeline sets DRY_RUN via env var.
#   Option C — Admission Controller: reject ConfigMaps with DRY_RUN: "true"
#     in namespaces labelled env=production.
# The default "true" here prevents accidental writes in dev / local clusters.
```
- Root cause（**已闭环**）：基线的 `k8s/configmap.yaml:69` 现为 `DRY_RUN: "true"`、`k8s/configmap.yaml:113` 现为 `FATF_DRY_RUN: "true"`，两个开关已一致且都是安全默认。原缺失的生产 overlay 已补为 `k8s/overlays/production`，CI 断言已加入 `.github/workflows/k8s-manifest-check.yml`。
- 原报告的引用有误：那两个行号指的是 ConfigMap 自身的值，而不是 overlay 补丁文件 —— 后者这个路径在仓库里从未存在过。
- Impact: `kubectl apply -f k8s/` into any environment enables **live on-chain writes** immediately (`publisher.ts:701` only skips when `config.publisher.dryRun` is true) — the opposite of the documented intent, with no environment gate.
- Fix: set `DRY_RUN: "true"` in the base ConfigMap and flip it to `"false"` only in an explicit, committed production overlay; make `FATF_DRY_RUN` follow the same switch; add a CI assertion that production overlays set `DRY_RUN: "false"` explicitly.
- Confidence: confirmed

### [P2] Liveness probe points at the dependency-checking `/health` endpoint
- Location: `k8s/deployment.yaml:85`
- Code:
```yaml
          livenessProbe:
            httpGet:
              path: /health
              port: metrics
            initialDelaySeconds: 30
            periodSeconds: 30
            timeoutSeconds: 10
            failureThreshold: 3
```
- Root cause: `data-publisher/src/monitor.ts:145-160` maps `/health` to `publisher.healthCheck()`, and `publisher.ts:1243-1273` returns unhealthy for *dependency* conditions: `await this.provider.getBlockNumber()` (RPC), `hasRole(ORACLE_ROLE)` (on-chain role), the Redis lock manager, and `messageQueue.isHealthy()` (Redis subscriber).
- Impact: an RPC outage, a revoked role, or a Redis hiccup makes the liveness probe fail 3× → the kubelet restarts all three replicas, which cannot fix the dependency and turns a degraded dependency into a full outage (and a restart storm, since each restart re-registers the same failing checks).
- Fix: point `livenessProbe` at a dependency-free endpoint (the app already exposes `/status` at `monitor.ts:163`) and keep the dependency checks on `readinessProbe` (`/ready`) only.
- Confidence: confirmed

### [P2] Three replicas with `CLUSTER_ENABLED: "false"` — no leader election, no address partitioning
- Location: `k8s/deployment.yaml:11`, `k8s/configmap.yaml:98`
- Code:
```yaml
spec:
  # [HA-Fix] Scale to 3 replicas for high availability
  replicas: 3
```
- Root cause: `data-publisher/src/index.ts:28` creates the `ClusterCoordinator` only `if (config.cluster.enabled)`, so `scheduler.cluster` stays `undefined`; `scheduler.ts:150` (`if (this.cluster)`) then skips both the distributed `sync:<type>` lock and `getAddressPartition()`. `k8s/role.yaml:22-26` even grants `update`/`patch` on configmap `fidesorigin-publisher-leader` "for leader election / coordination", which no code uses.
- Impact: all three replicas run the full `0 2 * * *` / `0 */4 * * *` schedules independently → 3× OFAC/OpenSanctions fetches (external quota), 3× redundant publish attempts, and a window in which concurrent replicas read pre-mine on-chain state (`publisher.ts:709-714` idempotency check) and each submit a duplicate transaction. Combined with `DRY_RUN: "false"` this is a live-gas exposure. The `chain:write` Redis lock only serialises writes and only while Redis is reachable (see P1 above).
- Fix: set `CLUSTER_ENABLED: "true"` together with a reachable Redis (and `CLUSTER_LOCK_TTL` longer than the longest job), or scale the Deployment to 1 replica and let the Redis stream provide the work distribution.
- Confidence: confirmed

### [P2] CronJob `configMapKeyRef` keys do not exist in the ConfigMap (`optional: true` hides it)
- Location: `k8s/cronjob.yaml:72`, `k8s/cronjob.yaml:96`
- Code:
```yaml
                - name: KMS_PROVIDER
                  valueFrom:
                    configMapKeyRef:
                      name: fidesorigin-config
                      key: kms-provider
                      optional: true
                - name: KMS_KEY_ID
                  valueFrom:
                    configMapKeyRef:
                      name: fidesorigin-config
                      key: kms-key-id
                      optional: true
```
- Root cause: `k8s/configmap.yaml:27-33` defines the keys in SCREAMING_SNAKE (`KMS_PROVIDER`, `KMS_KEY_ID`, `VAULT_ADDR`, `VAULT_SECRET_PATH`, `VAULT_KEY_NAME`), while the CronJob references `kms-provider`, `kms-key-id`, `vault-addr`, `vault-secret-path`, `vault-key-name`. No such keys exist, and `optional: true` turns the miss into a silent no-op.
- Impact: the intended per-key override never happens. Concretely, `VAULT_ADDR` stays `""` (from the ConfigMap) → `config.ts` evaluates `process.env.VAULT_ADDR ? {...} : undefined` → Vault mode is unreachable in the CronJob, and KMS mode gets an empty `KMS_KEY_ID` — the exact configuration that produces `No key manager configured` at startup.
- Fix: use the exact ConfigMap key names (or delete the redundant `env:` block and rely on `envFrom`), and drop `optional: true` for values the workload cannot run without.
- Confidence: confirmed

### [P2] Prometheus has no Alertmanager target — the deferred-queue rules never notify anyone
- Location: `monitoring/prometheus.yml:14`
- Code:
```yaml
rule_files:
  - oracle-deferred-alerts.yml

scrape_configs:
  - job_name: 'fidesorigin-data-publisher'
```
- Root cause: the config contains only `global`, `rule_files` and `scrape_configs`; there is no `alerting:` section and no `alertmanagers` target. The file's own header (`:1-8`) only discusses scrape authentication.
- Impact: `OracleDeferredQueueBacklog` (`monitoring/oracle-deferred-alerts.yml:10`) and `OracleDeferredQueueCritical` (`:20`) evaluate correctly and appear in the Prometheus UI, but no notification is ever dispatched — unlike the application's own webhook alerting (`monitor.ts` `dispatchWebhookWithRetry` / `ALERT_WEBHOOK_URL`). A critical RiskOracle backlog would be invisible to on-call.
- Fix: add an `alerting:` block with `alertmanagers` targets (or document the external Alertmanager that owns routing and add a test that fires the rule end-to-end).
- Confidence: confirmed

### [P2] Archived deploy scripts remain executable against a live network with no chain guard or dry-run
- Location: `scripts/archive/deploy-multi-chain.js:32`, `scripts/archive/deploy-multi-chain.js:447`, `scripts/archive/deploy-timelock.js:76`
- Code:
```js
const NETWORK_CONFIG = {
  // Ethereum
  mainnet: {
    name: 'Ethereum Mainnet',
    chainId: 1,
    explorer: 'https://etherscan.io',
```
```js
main()
```
- Root cause: the "archive" is a directory move only — the scripts are not disabled, not guarded, and several execute `main()` at import time. `deploy-multi-chain.js` carries live-network configurations (mainnet/137/42161/10/8453/56) and, unlike `deploy-contracts.ts` (which has a `--dry-run` flag at `:118`), has **no** dry-run or chain-confirmation gate. `deploy-timelock.js:76` assigns the deployer as admin, `:82-86` defaults every proposer/executor to the deployer, `:90` adds the deployer as emergency operator, and `:132-138` leaves the `renounceRole` block commented out ("Deployer still has admin rights", `:193`).
- Impact: `npx hardhat run scripts/archive/deploy-multi-chain.js --network <net>` sends transactions from any funded key. Today `apps/contracts/hardhat.config.ts` defines only `hardhat` and `sepolia` (public testnet) and `deploymentAccount()` blocks the well-known Hardhat keys, so the reachable target is Sepolia and the *live* mainnet path is not yet enabled — but the guard that prevents it is the hardhat config, not the script. `deploy-timelock.js` would transfer `DEFAULT_ADMIN_ROLE` on RiskRegistry/PolicyEngine/ComplianceEngine to a timelock whose entire operator set is the deployer.
- Fix: make archived scripts inert — add `if (process.env.ALLOW_LIVE_DEPLOY !== '1') { console.error('archived script'); process.exit(1); }` at the top, add `--dry-run`/chain allow-list to `deploy-multi-chain.js`, and either delete the archived copies or move them out of the workspace entirely (they are also referenced by the message at `deploy-quarantine.js:87` "Restart keeper: scripts/start-keeper.sh restart").
- Confidence: confirmed (script facts); mainnet reachability today is blocked only by `apps/contracts/hardhat.config.ts` — noted as a latent risk, not a live exploit.

### [P2] Moving the scripts into `scripts/archive/` broke every relative path — artifacts land outside the repo and `deploy-contracts.ts` aborts *after* deploying on-chain
- Location: `scripts/archive/deploy-contracts.ts:369`, `scripts/archive/deploy-contracts.ts:399`, `scripts/archive/deploy-contracts.ts:227`
- Code:
```ts
async function updateSubgraphConfig(
  network: string,
  deployedContracts: Record<string, string>
): Promise<void> {
  const subgraphConfigPath = path.join(__dirname, '..', 'subgraph', 'networks.json');
```
```ts
  await updateSubgraphConfig(network, deployedContracts);

  // Update .env file
  await updateEnvFile(network, deployedContracts);
```
- Root cause: `__dirname` is now `scripts/archive`, so `path.join(__dirname, '..', …)` resolves to `scripts/…` instead of the repository root. Verified by glob: `scripts/deployments/**` and `scripts/subgraph/**` do not exist (nor does a root-level `deployments/` directory). Consequences: `deploymentsDir` (`:173`) becomes `scripts/deployments`; `subgraphConfigPath` (`:369`) becomes `scripts/subgraph/networks.json`, whose parent directory does not exist → `fs.writeFileSync` throws ENOENT; `envFile` (`:399`) becomes `scripts/.env`, which does not exist → the env update is silently skipped.
- Impact: `deploy-contracts.ts` throws *after* the contracts are deployed on-chain, so the operator sees "❌ Deployment failed" and the addresses are never written to `.env` or to the subgraph config — a false-negative deploy result. The same `__dirname/..` regression affects `deploy-multi-chain.js:320,404`, `deploy-multichain.js:114`, `deploy-sepolia-v0.2.1.js`, `redeploy-v1.1.js:6`, `deploy-sepolia-continue.js:8`, `deploy-quarantine.js:19`, `deploy-merkle-registry.js:55` and `scripts/data-sources/risk-aggregator.js:255` (whose `main()` therefore always exits 1 with "No deployment found… Run deploy-multichain.js first").
- Fix: resolve repo-root paths from the package root (e.g. `path.resolve(__dirname, '..', '..')`) or move the archived scripts into a directory whose relative depth matches their original location; add a unit test asserting the resolved paths.
- Confidence: confirmed

### [P3] Supervisor: no `unhandledRejection` handler — a discarded `alert()` promise can kill the supervisor
- Location: `deployment/windows/service-supervisor.cjs:205`
- Code:
```js
    restartCount += 1;
    if (restartCount % 5 === 0) void alert(`${service} has restarted ${restartCount} times without a stable recovery`);
    setTimeout(startService, delay);
```
- Root cause: `alert()` is `async` and its internal `fetch` is wrapped in try/catch, but the promise is explicitly discarded with `void`. The module registers `process.on('uncaughtException', …)` at `:307` and **no** `unhandledRejection` handler. Under Node ≥15 (the repo requires Node ≥22) an unhandled rejection terminates the process by default.
- Impact: any rejection escaping `alert()` — `fetch` being undefined, a `log()` call throwing inside `alert()` (disk full), or a JSON serialisation failure — terminates the supervisor, taking the supervised service down with it, instead of degrading to a log line.
- Fix: `void alert(...).catch(err => log(`alert failed: ${err.message}`));` and add `process.on('unhandledRejection', reason => { log(...); void alert(...).finally(() => process.exit(1)); });`.
- Confidence: confirmed

### [P3] Supervisor: `log()`/`writeState()` throw on a full disk inside the child's `exit` handler
- Location: `deployment/windows/service-supervisor.cjs:116`, `deployment/windows/service-supervisor.cjs:161`, `deployment/windows/service-supervisor.cjs:182`
- Code:
```js
  function log(message) {
    fs.appendFileSync(logFile, `${new Date().toISOString()} ${redactText(message)}\n`);
  }
```
```js
    const stopAndRestart = () => {
      if (terminal) return;
      terminal = true;
      writeState('stopped');
      scheduleRestart();
    };
```
- Root cause: `fs.appendFileSync` / `fs.writeFileSync` are unguarded. `stopAndRestart` runs inside the child's `exit` callback, so an ENOSPC exception is thrown asynchronously → `uncaughtException` → `process.exit(1)`.
- Impact: a disk-full event (the classic failure mode for a log-writing supervisor) kills the supervisor instead of restarting the child; `scheduleRestart()` is never reached, so the service stays down. The state file also becomes stale, since it is written atomically via `temp` + `rename` (`:160-162`).
- Fix: wrap `log()` and `writeState()` in try/catch, degrade to stderr on failure, and keep the restart path independent of logging success.
- Confidence: confirmed

### [P3] Supervisor: the health PID-match guard is off by default and no Windows service definition exists in the repo
- Location: `deployment/windows/service-supervisor.cjs:284`
- Code:
```js
          if (!healthPidMatches(body, process.env.SERVICE_HEALTH_PID_FIELD || '', child?.pid)) {
            fail('Health endpoint PID does not match the supervised child');
            return;
          }
```
- Root cause: `healthPidMatches` returns `true` whenever the field name is empty (`:33 if (!field) return true;`), so the check is opt-in. `deployment/windows/` contains only `service-supervisor.cjs` and its test — no service install/configuration artifact sets `SERVICE_HEALTH_PID_FIELD` (or any `SERVICE_*` variable) anywhere in the repository.
- Impact: after a restart the supervisor can be satisfied by a stale process that still holds the health port, masking a dead child; and running the supervisor without the environment variables fails immediately with `Missing SERVICE_NAME` — there is no in-repo way to install it as a Windows service.
- Fix: default `SERVICE_HEALTH_PID_FIELD` to `'pid'` (the app already returns `pid` in `/health`, `monitor.ts:157`), and commit the service definition (nssm/Scheduled-Task) with the variables set.
- Confidence: confirmed

### [P3] Supervisor: `redactText` only masks `0x`+64-hex, so child secrets reach the output log in clear text
- Location: `deployment/windows/service-supervisor.cjs:12`, `deployment/windows/service-supervisor.cjs:176`
- Code:
```js
function redactText(value, maxLength = 1000) {
  return String(value)
    .replace(/https?:\/\/[^\s"']+/gi, '[redacted-url]')
    .replace(/0x[a-fA-F0-9]{64}/g, '[redacted-hex]')
```
- Root cause: the child process's stdout/stderr are appended to `SERVICE_OUTPUT_LOG` after `redactText(data.toString(), 100000)`. The hex rule requires the `0x` prefix and exactly 64 hex characters, so a 32-byte key without the prefix, an AWS secret access key (40 base64 chars), a KMS key ARN/id, a `Bearer` token or a `PRIVATE_KEY=…` line are written verbatim. The accompanying test (`service-supervisor.test.cjs:29-35`) only asserts the `0x`+64-hex case.
- Impact: a child that prints a credential once writes it permanently into the output log file, which is typically world-readable to the local ops group and may be shipped to a log aggregator.
- Fix: extend the redaction to bare 64-hex, `0x`+128-hex, `AKIA[0-9A-Z]{16}`, 40-char base64ish secrets and `Authorization:`/`apiKey=`/`PRIVATE_KEY=` assignments, and add cases to the test.
- Confidence: confirmed

### [P3] The four claimed supervisor fixes have no test coverage — `main()` is not exported
- Location: `deployment/windows/service-supervisor.test.cjs:6`, `deployment/windows/service-supervisor.cjs:319`
- Code:
```js
const {
  nextBackoff,
  redactText,
  acquireSingletonLock,
  healthPidMatches,
} = require('./service-supervisor.cjs');
```
```js
module.exports = { nextBackoff, redactText, acquireSingletonLock, healthPidMatches, isProcessAlive };
```
- Root cause: the test file covers only pure helpers. The behaviours the audit report claims as fixed — restart on spawn error, single-flight health checks, the 64 KiB body cap and the 15 s total timeout — live entirely inside `main()`, which is neither exported nor exercised.
- Impact: a regression in any of the four claimed fixes (e.g. removing the `healthInFlight` guard at `:239` or the `65536` check at `:272`) would not be caught by CI, so "fixed" status is unverified by test.
- Fix: export a testable `createSupervisor({ spawn, now, httpGet, fs })` with injected dependencies, and add tests for: spawn `error` → restart scheduled; concurrent `checkHealth()` → only one request in flight; body > 64 KiB → unhealthy; total time > 15 s → unhealthy.
- Confidence: confirmed

### [P3] Archived scripts contain latent defects: `hre` undefined, zero-address Chainlink router, and exit code 0 on failure
- Location: `scripts/archive/deploy-timelock.js:24`, `scripts/archive/deploy-multichain.js:32`, `scripts/archive/deploy-merkle-registry.js:59`
- Code:
```js
const { ethers } = require("hardhat");
…
    const network = hre.network.name;
```
```js
  let routerAddress = ethers.ZeroAddress;
  // Deploy mock router for local/testing networks (no real Chainlink)
  if (network.name === 'hardhat' || network.name === 'localhost') {
```
```js
deployMerkleRiskRegistry().catch(console.error);
```
- Root cause: (a) `deploy-timelock.js` imports only `ethers`, but `hre` is referenced at `:24` → `ReferenceError: hre is not defined` on any run, so the script is dead code; (b) `deploy-multichain.js` deploys `RiskOracle` with `routerAddress = ZeroAddress` on every non-local network (`:46`) — a permanently unusable oracle — and it uses `require.main === module` (`:139`), so it *is* directly runnable; (c) `deploy-merkle-registry.js` swallows all errors with `.catch(console.error)`, so a failed deployment exits **0** and would be reported as success by CI; likewise `deploy-testusd.js:39` and `scripts/data-sources/risk-aggregator.js:292`.
- Impact: these scripts cannot be trusted as "archived and inert". (b) and (c) are the dangerous shapes: one can silently deploy a broken oracle or report a failed deployment as a success; (a) merely hides the fact that the timelock path is untested.
- Fix: delete the archived scripts (their content is superseded by `apps/contracts/` tooling and `scripts/deploy-full.js`), or move them outside the workspace; if retained, make every failure path `process.exit(1)` and add an explicit network allow-list.
- Confidence: confirmed

## Cross-module notes

- **Claim check — "K8s deployment no longer injects a plaintext signing private key": TRUE but incomplete.** No `PUBLISHER_PRIVATE_KEY` / `PRIVATE_KEY` appears anywhere in `k8s/` (grep-verified); `k8s/cronjob.yaml:76-78` documents the removal, and `data-publisher/src/config.ts` rejects any plaintext key when `NODE_ENV=production` (which the ConfigMap sets) — good defence in depth. However, the KMS/Vault replacement is not wired up (see P0-1): the deployment is now *unable to sign at all*.
- **Claim check — "supervisor restarts on spawn error with single-flight health checks": TRUE.** `child.on('error', …)` → `stopAndRestart()` → `scheduleRestart()` (`service-supervisor.cjs:180-205`); the single-flight guard is `healthInFlight` (`:114`, `:238-245`), cleared in `finish()`.
- **Claim check — "64 KiB body cap and 15 s total timeout": TRUE for the HTTP path.** `Buffer.byteLength(body) > 65536` (`:272`) and `setTimeout(… 'Health check total timeout'), 15000)` (`:291`); the Redis fallback path is bounded by `execFile(..., { timeout: 8000 })` (`:299`). Residual issues: the 15 s timer is assigned *after* `transport.get()` (`:262`/`:291`) so it cannot cover a synchronous throw from `http.get` (e.g. an out-of-range port in `SERVICE_HEALTH_URL`), and there is no `unhandledRejection` handler (P3-14).
- **Claim check — "the keeper cron cannot spin forever": the in-scope K8s CronJob satisfies this.** `k8s/cronjob.yaml:31` `concurrencyPolicy: Forbid`, `:37` `activeDeadlineSeconds: 7200`, `:38` `backoffLimit: 2`, `:36` `ttlSecondsAfterFinished: 86400` bound the job to ≤3 attempts / ≤6 h. The actual keeper (`scripts/quarantine-keeper.js`, `scripts/crontab.example`, `scripts/start-keeper.sh`) is outside the scope I was given and was not audited — see "Not covered".
- **Monitoring metric name verified correct.** `monitoring/oracle-deferred-alerts.yml:10,20` use `fidesorigin_oracle_deferred_count`, which exactly matches the gauge registered at `data-publisher/src/monitor.ts:129` and fed from `publisher.ts:1314` (`monitor.setOracleDeferredCount(countNum)`). The rules *can* fire — the defect is the missing Alertmanager (P2-11), not the metric.
- **Probe targets verified correct.** `/health` (`monitor.ts:145`, path from `MONITOR_HEALTH_PATH`) and `/ready` (`monitor.ts:187`) both exist on the monitor server bound to `MONITOR_PORT=9090`, matching `containerPort: 9090` / `port: metrics`. The defect is which endpoint is used for liveness (P2-8), not the path.
- **Crypto risk in the archive scripts: none found.** Repo-wide searches for `0x[0-9a-fA-F]{64}` under `scripts/` return only the placeholder comparison in `deploy-contracts.ts:144` and the secp256k1 curve constant in `quarantine-keeper.js:376`; no private key, mnemonic or AWS key is hardcoded in any in-scope script. `apps/contracts/hardhat.config.ts:13-35` additionally blocks the well-known Hardhat/Anvil keys and the all-zero key.
- **Container hardening in the manifests is sound.** `runAsNonRoot`, `runAsUser: 1001`, `seccompProfile: RuntimeDefault`, `allowPrivilegeEscalation: false`, `readOnlyRootFilesystem: true`, `capabilities.drop: [ALL]`, no `hostPath`, no privileged container, and resource requests/limits are set on both the Deployment and the CronJob. RBAC is a namespaced `Role` with `resourceNames` on secrets — appropriately scoped (the problem is the network policy, not the RBAC).
- **Labels collide across modules.** `app: fidesorigin-data-publisher` is used by the Deployment, the CronJob, the Service, the PDB and both NetworkPolicies — the CronJob should not share the Service/PDB selector (see P2-6).

## Not covered

- `apps/web/**` and `packages/ui/**` — excluded by instruction.
- `scripts/quarantine-keeper.js`, `scripts/crontab.example`, `scripts/start-keeper.sh`, and the non-archived `scripts/deploy*.js`, `scripts/cleanup-quarantine.js`, `scripts/fix-*.js` — outside the assigned scope, so the "keeper cron cannot spin forever" claim was only assessed against the in-scope K8s CronJob. The keeper's own loop bounds, cron overlap and live-network behaviour remain unverified.
- `data-publisher/src/**`, `data-sync/**`, `backend/**`, `apps/contracts/**` were read only where needed to prove an in-scope finding (config validation, probe semantics, metric wiring, Redis dependency, hardhat network list); they were not audited line by line.
- `.audit-backup-20261207/**` — a snapshot copy; excluded from all conclusions.
- **No execution was performed**: no `kubectl apply`/`kubectl apply --dry-run`, no `helm template`, no container start, no `node --test deployment/windows/service-supervisor.test.cjs`, no builds or installs (per the read-only constraint). Consequently the *runtime* behaviour of the manifests (probe transitions, endpoint resolution, DNS/egress enforcement) is inferred from manifest semantics plus the application source, not observed in a live cluster. No cluster, kubectl, container runtime or network access was available in this environment, so claims that depend on them are marked `confirmed` only where the manifest/API semantics are unambiguous, and `suspicious` otherwise.
- Prometheus/Alertmanager were not run; the alerting gap (P2-11) is derived from the absence of an `alerting:` block in `monitoring/prometheus.yml` and cannot rule out an externally-managed Alertmanager.

**VERDICT: FAIL** — the K8s deployment and CronJob are non-functional as committed (2 P0: invalid image digest placeholder, and a container that cannot start due to absent required env vars / empty KMS key id), plus 3 P1 defects (empty sealed secrets, egress policy that blocks all external traffic and the API server, and a Redis dependency that is never provisioned). The plaintext-key removal and the four supervisor behaviours claimed as fixed are genuinely present in the code, but the supervisor carries an untested `unhandledRejection` path and the archived deploy scripts remain executable with live-network configurations and no chain guard.