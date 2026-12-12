# FidesOrigin data-publisher - Kubernetes manifests

## Apply

```
# 1. create the Secrets (see below) - the pods stay Pending without them
# 2. pin the image digest (fails closed while the placeholder is present)
node k8s/resolve-image-digest.mjs --resolve --registry <registry> --repo <org>/data-publisher --tag <tag>
node k8s/resolve-image-digest.mjs --check
# 3. apply
kubectl apply -k k8s/
```

> Use `kubectl apply -k k8s/`, **not** `kubectl apply -f k8s/`. This directory
> contains a `kustomization.yaml`, and kubectl cannot apply a kustomization
> as a cluster object (`no matches for kind "Kustomization"`).
>
> `node k8s/resolve-image-digest.mjs --apply` does the check and the apply
> in one step.

## What the operator must supply

### 1. Secrets

The Deployment and the CronJob reference these with **non-optional**
`secretKeyRef`, so a missing Secret or a missing key keeps the pod in
`CreateContainerConfigError` instead of starting with an empty value.

| Secret | Key | Required | Meaning |
| --- | --- | --- | --- |
| `fidesorigin-publisher-config` | `risk-registry-address` | yes | deployed RiskRegistry proxy address (`RISK_REGISTRY_ADDRESS`) |
| `fidesorigin-publisher-config` | `fatf-risk-registry-address` | yes | RiskRegistry used by the FATF oracle (`FATF_RISK_REGISTRY_ADDRESS`) |
| `fidesorigin-publisher-config` | `kms-key-id` | yes | real AWS KMS key id or ARN (`KMS_KEY_ID`) |
| `fidesorigin-redis` | `redis-password` | yes | password of the Redis StatefulSet in `k8s/redis.yaml` |
| `fidesorigin-redis` | `redis-url` | yes | `redis://:<password>@redis.fidesorigin.svc.cluster.local:6379` (`REDIS_URL`) |
| `fidesorigin-cloud-keys` | `aws-access-key-id` | yes (AWS KMS) | `AWS_ACCESS_KEY_ID` |
| `fidesorigin-cloud-keys` | `aws-secret-access-key` | yes (AWS KMS) | `AWS_SECRET_ACCESS_KEY` |
| `fidesorigin-vault-keys` | `vault-token` | only for Vault mode | `VAULT_TOKEN` |
| `fidesorigin-publisher-config` | `alert-webhook-url` | optional | in-process alert webhook (`ALERT_WEBHOOK_URL`) |
| `fidesorigin-publisher-config` | `rpc-url` | optional | overrides the default public RPC endpoint (`RPC_URL`) |

```bash
# publisher configuration
kubectl -n fidesorigin create secret generic fidesorigin-publisher-config \
  --from-literal=risk-registry-address=0x... \
  --from-literal=fatf-risk-registry-address=0x... \
  --from-literal=kms-key-id=arn:aws:kms:us-east-1:123456789012:key/...

# redis (the password appears in both keys - keep them in sync)
REDIS_PASSWORD="$(openssl rand -hex 24)"
kubectl -n fidesorigin create secret generic fidesorigin-redis \
  --from-literal=redis-password="$REDIS_PASSWORD" \
  --from-literal=redis-url="redis://:${REDIS_PASSWORD}@redis.fidesorigin.svc.cluster.local:6379"

# AWS KMS credentials (skip when using IRSA, see below)
kubectl -n fidesorigin create secret generic fidesorigin-cloud-keys \
  --from-literal=aws-access-key-id=AKIA... \
  --from-literal=aws-secret-access-key=...
```

For Sealed Secrets instead of plain Secrets, encrypt the raw manifests with
`kubeseal` and start from `k8s/sealed-secret-template.yaml.template` (it is
a template: the `.yaml.template` suffix keeps kubectl from applying it).
External Secrets is supported as well - see `k8s/external-secrets.yaml`.

**IRSA / pod identity:** if the cluster authenticates to AWS with IRSA, the
publisher does not need static AWS keys. Remove the `AWS_ACCESS_KEY_ID` and
`AWS_SECRET_ACCESS_KEY` entries from `k8s/deployment.yaml` and
`k8s/cronjob.yaml` (or patch them away in an overlay) and annotate the
`fidesorigin-publisher` ServiceAccount with the IAM role.

**Vault mode:** set `KMS_PROVIDER: "vault"` in `k8s/configmap.yaml`, provide
`VAULT_ADDR` (in the Secret) and create `fidesorigin-vault-keys` with a
`vault-token`. `VAULT_TOKEN` is currently `optional: true` because the
shipped default is AWS KMS; make it non-optional when you switch modes.

**RPC endpoint:** `data-publisher/src/config.ts` defaults `RPC_URL` to the
public Sepolia node `https://ethereum-sepolia-rpc.publicnode.com`. Put a
provider URL (it usually carries an API key, so it belongs in the Secret)
into the `rpc-url` key and add it to the Deployment/CronJob env block if the
public node is not acceptable.

### 2. Image digest

`k8s/deployment.yaml`, `k8s/cronjob.yaml` and `k8s/kustomization.yaml` ship
the placeholder `sha256:REPLACE_WITH_REAL_IMAGE_DIGEST`. The API server
rejects that value, so an unresolved manifest fails closed instead of pulling
an unpinned image. `node k8s/resolve-image-digest.mjs --resolve ...` pins a
real digest; `--check` verifies that no placeholder is left.

### 3. DRY_RUN

The base ConfigMap ships `DRY_RUN: "true"` and `FATF_DRY_RUN: "true"`, so a
fresh apply never writes to a live chain. **A production deployment must
explicitly patch both to `"false"`** - apply `k8s/overlays/production` (snippet also in `k8s/configmap.yaml` header)
for the overlay snippet. There is no CI pipeline and no admission controller
in this repository that does it for you.

### 4. NetworkPolicy

`k8s/networkpolicy.yaml` allows the API server through the CIDR
`10.96.0.0/12` (the kubeadm default service CIDR). Change it if your cluster
uses a different service CIDR, otherwise the RBAC in `k8s/role.yaml` is
unusable. `k8s/networkpolicy-cilium.yaml` is the recommended production
variant (FQDN-based egress); apply one of the two, not both.

The `monitoring` namespace must carry the label `name=monitoring` for the
ingress rule that allows Prometheus to scrape `/metrics`.

### 5. Redis

`k8s/redis.yaml` ships a single-replica Redis StatefulSet with AOF
persistence, a password from the `fidesorigin-redis` Secret and resource
limits. This keeps the manifests self-contained; the publisher cannot run
without Redis (the stream subscriber and the `chain:write` lock both use it).

To use a managed Redis instead, delete `redis.yaml` from the
`resources:` list of `k8s/kustomization.yaml` and point `redis-url` in the
Secret at the managed instance.

`k8s/redis-networkpolicy.yaml` restricts the Redis StatefulSet's ingress to
the two consumers that hold `REDIS_URL` in this repository — the Deployment
pods (`app=fidesorigin-data-publisher`) and the batch CronJob pods
(`app=fidesorigin-batch-sync`). Before this policy no NetworkPolicy selected
`app=redis`, so port 6379 was reachable from any pod in the namespace. The
policy selects only `app=redis`, so it is inert when you switch to a managed
Redis. Add a `from` entry if a third consumer (for example a Redis exporter)
needs access.

## Verifying a deployment

```bash
kubectl -n fidesorigin get pods
kubectl -n fidesorigin describe pod -l app=fidesorigin-data-publisher | tail -30
kubectl -n fidesorigin logs -l app=fidesorigin-data-publisher | head -40
```

The publisher logs its configuration problems in one block at startup
(`data-publisher/src/config.ts` preflight) instead of failing on the first
missing variable, so a broken setup is visible in the first log lines.
