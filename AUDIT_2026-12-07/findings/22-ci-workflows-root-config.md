# 审查单元 22：CI 工作流与仓库根构建配置

## Files read

**Workflows (all 14, in full):** `.github/workflows/ci.yml`, `backend-test.yml`, `contracts-test.yml`, `data-publisher-test.yml`, `deploy-contracts.yml`, `deploy-subgraph.yml`, `daily-sanctions-sync.yml`, `performance.yml`, `production-ui-verification.yml`, `publish-onchain-sdk.yml`, `publish-sdk.yml`, `secret-scan.yml`, `security-scan.yml`, `visual-regression.yml`. **Other `.github/` files:** none — the directory contains *only* these 14 workflows (no `dependabot.yml`, no `CODEOWNERS`, no ruleset file).

**Root build/deploy config (in full):** `package.json`, `pnpm-workspace.yaml`, `turbo.json`, `tsconfig.json`, `vitest.config.mts`, `.npmrc`, `.eslintrc.json`, `.eslintignore`, `.prettierrc`, `.prettierignore`, `.gitignore`, `.dockerignore`, `.vercelignore`, `Dockerfile`, `docker-compose.yml`, `vercel-install.sh`, `_headers`, `patches/jayson@4.2.0.patch`, `.husky/pre-commit`, `scripts/pre-commit`, `.env.example`, `.env.db.example`, `.env.local.example`, `scripts/turbo-run.cjs`, `scripts/turbo-run.test.cjs`.

**Supporting reads (only where a workflow's correctness depends on them):** `pnpm-lock.yaml` (head/overrides/importer slices), `apps/web/package.json`, `apps/web/tsconfig.json`, `apps/web/playwright.config.ts`, `apps/web/vercel.json`, `apps/contracts/package.json`, `apps/contracts/scripts/slither_gate.py`, `apps/subgraph/package.json`, `packages/sdk/package.json`, `packages/sdk/tsconfig.json`, `packages/sdk/tsconfig.examples.json`, `packages/sdk/tsup.config.ts`, `packages/on-chain-sdk/package.json`, `packages/config/package.json`, `packages/config/eslint.config.js`, `packages/shared/package.json`, `apps/api/package.json`, `data-publisher/package.json` + `package-lock.json`, `data-sync/package-lock.json`, `data-publisher/eslint.config.mjs`, `FULL_CODE_AUDIT_2026-12-06.md`, `LOOP_AUDIT_REPORT_2026-12-06.md`.

## Findings

### [P1] The CI lint gate lints exactly one package; the root ESLint config and `.eslintignore` are inert under ESLint 9
- Location: `.github/workflows/ci.yml:33-34`; `.eslintrc.json:1-4`, `.eslintrc.json:110`; `.eslintignore:8-12`; `packages/config/package.json` (no `lint` script)
- Code:
```yaml
      # [CI-FIX] 只有 web 和 config 有 eslint 配置，其他包 lint 会失败
      - run: pnpm turbo run lint --filter=@fidesorigin/web --filter=@fidesorigin/config
```
```json
{
  "root": true,
  "extends": [
```
- Root cause: the root devDependency is `eslint: ^9.0.0` (`package.json:17`) and the repo migrated every package to flat config (`apps/web/eslint.config.mjs`, `apps/api/`, `apps/subgraph/`, `apps/guard-sdk/`, `apps/mempool-watcher/`, `data-publisher/`, `packages/config/eslint.config.js`), so ESLint 9 never loads the root `.eslintrc.json` or `.eslintignore`. `@fidesorigin/config` also defines no `lint` script (`packages/config/package.json` → `scripts: { clean }`), so the second `--filter` matches zero tasks.
- Impact: the only lint that ever runs in CI is `apps/web`'s. `apps/api`, `apps/subgraph`, `apps/contracts` (solhint), `apps/guard-sdk`, `apps/mempool-watcher`, `packages/sdk`, `packages/on-chain-sdk`, `packages/shared` and `data-publisher` are never linted by any workflow — far weaker than the "8 个 lint 任务…通过" gate described in `FULL_CODE_AUDIT_2026-12-06.md:124`.
- Fix: delete the inert root `.eslintrc.json`/`.eslintignore` (or convert them to a root `eslint.config.js` with `ignores`), add `lint` scripts to the remaining packages, and change `ci.yml:37` to `- run: pnpm turbo run lint` (no filter).
- Confidence: confirmed

### [P1] Neither publisher workflow has a lint or typecheck step, and the SDK's own source is never typechecked
- Location: `.github/workflows/publish-sdk.yml:61-65`; `.github/workflows/publish-onchain-sdk.yml:56-60`; `packages/sdk/package.json:38`; `packages/sdk/tsconfig.examples.json:9-12`
- Code:
```yaml
      - name: Test SDK
        run: pnpm --filter @fintechguy71/fidesorigin-sdk run test

      - name: Build SDK (tsup, self-contained)
        run: pnpm --filter @fintechguy71/fidesorigin-sdk run build
```
```json
  "include": ["examples/website-react.tsx"],
```
- Root cause: the LOOP claim "独立 publisher workflow 已加入 lint 步骤" (`LOOP_AUDIT_REPORT_2026-12-06.md:138`) is **not present** in the current tree — neither publisher has a lint step, and neither `packages/sdk` nor `packages/on-chain-sdk` has a `lint` script or an `eslint.config.*`. Worse, `packages/sdk`'s only `typecheck` is `tsc --noEmit -p tsconfig.examples.json`, whose `include` is a single example file — the shipped `src/**` is never typechecked (`packages/sdk/tsconfig.json` additionally sets `"strict": false`).
- Impact: type errors and unused-import lint errors in the code that is actually published to GitHub Packages do not block a release; the "typecheck" gate that exists is a no-op for the SDK source.
- Fix: in both publishers add before publish —
  ```yaml
        - name: Typecheck
          run: pnpm --filter @fintechguy71/fidesorigin-sdk exec tsc --noEmit -p tsconfig.json
        - name: Lint
          run: pnpm --filter @fintechguy71/fidesorigin-sdk run lint
  ```
  change `packages/sdk`'s `"typecheck"` to `tsc --noEmit -p tsconfig.json`, add `"lint": "eslint ."` + `eslint.config.js` to both publisher packages, and set `"strict": true` in `packages/sdk/tsconfig.json`.
- Confidence: confirmed

### [P1] The web unit-test suite is never executed by any CI job
- Location: `.github/workflows/ci.yml:51-52`; `package.json:11`; `vitest.config.mts:14,19,34`
- Code:
```yaml
      - run: pnpm turbo run build --filter=@fidesorigin/shared --filter=@fidesorigin/config
      - run: pnpm test
```
```json
    include: ['**/*.{test,spec}.{ts,tsx}'],
```
- Root cause: `pnpm test` → `package.json:11` → `node scripts/turbo-run.cjs test` → `turbo run test`, which only invokes a `test` script in packages that define one. `apps/web/package.json` has **no `test` script** (only `test:visual: playwright test`), and `apps/web/playwright.config.ts` sets `testDir: "./test/visual"`, so Playwright does not pick the vitest-style files either. The root `vitest.config.mts` (80% coverage thresholds at line 19) is therefore never used by any job.
- Impact: the 25 unit-test files under `apps/web` (`lib/risk-presentation.test.ts`, `lib/authed-fetch.test.ts`, `test/live-metrics.test.ts`, …) are outside every CI gate — web logic regressions cannot break a build, and the 80% coverage thresholds are decorative.
- Fix: add `"test": "vitest run"` to `apps/web/package.json` (plus `apps/web/vitest.config.ts`, or point it at the root config), or add a CI step `- run: pnpm vitest run --config vitest.config.mts`.
- Confidence: confirmed

### [P1] `visual-regression` pushes to an attacker-nameable branch in the base repository with `contents: write`
- Location: `.github/workflows/visual-regression.yml:22-24, 72-94`
- Code:
```yaml
        env:
          HEAD_REF: ${{ github.head_ref }}
        run: |
          ...
            BRANCH="$HEAD_REF"
            git fetch origin "$BRANCH"
          ...
            git rebase "origin/$BRANCH"
            git push origin "HEAD:$BRANCH"
```
- Root cause: H-10's fix moved the branch name into an env var (shell injection is closed — that part of the claim holds), but the same value is still the **destination refspec of a push to the base repo**, in the one job holding `contents: write` (line 23) plus `pull-requests: write`.
- Impact: for a PR whose source branch is named `main` (the default in most forks), the job fetches `origin/main`, rebases the PR content onto it, then runs `git push origin HEAD:main` with the bot token — a write to the upstream default branch, blocked today only by branch protection (the workflow's own comment at line 24 notes GH013). Any other branch name becomes an upstream branch; names starting with `-` are handed to git as options.
- Fix: push to the fork, never to the base repo, and refuse protected names:
  ```yaml
            case "$BRANCH" in main|master|develop) echo "refusing protected ref"; exit 1;; esac
            git push "https://x-access-token:${GITHUB_TOKEN}@github.com/${{ github.event.pull_request.head.repo.full_name }}.git" "HEAD:$BRANCH"
  ```
  (or drop the push entirely and upload baselines as an artifact for a human to commit).
- Confidence: suspicious (branch-protection/ruleset state is not verifiable from this checkout)

### [P2] A full duplicate repository snapshot sits at the repo root, excluded by no ignore file
- Location: `tsconfig.json:35-50`; `.gitignore` (no `.audit-backup*` rule); `.dockerignore:1-40`; `.vercelignore:1-22`
- Code:
```json
  "include": [
    "**/*.ts",
    "**/*.tsx",
    ".next/types/**/*.ts",
    "next-env.d.ts",
    "dist/types/**/*.ts"
  ],
```
- Root cause: `.audit-backup-20261207/` contains a copy of the whole tree (`packages/ui/src/**`, `apps/contracts/deployments/r3-upgrade-proposals.json`, `pnpm-lock.yaml`, `apps/web/vercel.json`, `apps/api/`…). No ignore file (git, Docker, Vercel) excludes it, and the root `tsconfig`/`vitest`/`eslint` globs match it.
- Impact: (a) committing it re-publishes deployment artifacts that `.gitignore` deliberately excludes (`apps/contracts/deployments/*`) and duplicates the entire source tree; (b) root-level `tsc`/`vitest`/`eslint` sweeps it, producing duplicate type roots and duplicated test files (`vitest.config.mts:34` would pick up the backup's `*.test.ts`); (c) it is shipped in the Docker build context and the Vercel upload.
- Fix: delete `.audit-backup-20261207/`, or add `/.audit-backup-*/` to `.gitignore`, `**/.audit-backup-*/` to `.dockerignore` and `/.audit-backup-*/` to `.vercelignore`.
- Confidence: confirmed (no real credentials found inside it — grep for `0x[0-9a-f]{64}` and `private_key|mnemonic|secret_key` returned only test fixtures and CI placeholders)

### [P2] `.dockerignore` excludes only root-level `.env` files and root `node_modules`
- Location: `.dockerignore:1-7`; `docker-compose.yml:18-19`
- Code:
```
node_modules
...
.env
.env.local
.env.*.local
```
- Root cause: Docker matches `.dockerignore` patterns against paths **relative to the context root** (not gitignore-style "any depth"), so `.env` matches only `./.env` and `node_modules` only `./node_modules`.
- Impact: `data-publisher/.env` — the file `docker-compose.yml:19` loads and which holds the publisher's real KMS/RPC credentials — plus every workspace's `node_modules` (`packages/*/node_modules`, `apps/subgraph/node_modules`, `data-sync/node_modules`, all listed in `.gitignore`) are transmitted to the Docker daemon and stored in the build cache. The root `Dockerfile` currently copies only `data-publisher/{package*.json,tsconfig.json,src,scripts}` so the env file does not reach the final image today, but it is in the context and any future `COPY . .` bakes it in.
- Fix: use `**/.env`, `**/.env.*`, `**/node_modules`, `**/.pnpm-store` in `.dockerignore`.
- Confidence: confirmed

### [P2] No dependency review, and the npm-installed packages escape both the security overrides and `pnpm audit`
- Location: `.github/` (no `dependabot.yml`, no `dependency-review` action); `.github/workflows/ci.yml:70-72`; `pnpm-workspace.yaml:1-3`; `data-sync/package-lock.json:263-265`
- Code:
```yaml
      - name: Audit production dependencies
        run: pnpm audit --prod --audit-level high
```
```yaml
packages:
  - 'apps/*'
  - 'packages/*'
```
```json
    "node_modules/axios": {
      "version": "1.20.0",
```
- Root cause: `pnpm audit` only sees the pnpm workspace. `data-publisher` and `data-sync` are explicitly outside it (`data-publisher-test.yml` header) and install via `npm ci` with their own lockfiles, so they receive neither the root overrides nor any audit. There is also no Dependabot config and no `dependency-review` action.
- Impact: the dependency tree of the package baked into the production image (`data-publisher`) and of the on-chain sync package (`data-sync`) is outside every dependency gate; `data-sync` pins **axios 1.20.0** while the repo's own security policy pins `axios: '1.21.1'` (`pnpm-workspace.yaml`) — one version behind the fix applied everywhere else. (`data-publisher`'s lock does carry axios 1.21.1 ✓.)
- Fix: add `.github/dependabot.yml` with `package-ecosystem: npm` entries for `data-publisher/` and `data-sync/` alongside the pnpm one; add `npm audit --audit-level high` steps for those two packages; bump `data-sync`'s axios pin to 1.21.1.
- Confidence: confirmed

### [P2] Neither production deploy workflow declares a concurrency group
- Location: `.github/workflows/deploy-contracts.yml:1-24`; `.github/workflows/deploy-subgraph.yml:1-13`
- Code:
```yaml
name: Deploy Contracts

on:
  workflow_dispatch:
    inputs:
      network:
        description: 'Target network'
        required: true
        type: choice
        options:
          - sepolia
      confirm:
        description: 'Type DEPLOY to confirm'
        required: true

permissions:
  contents: read
```
- Root cause: neither deploy workflow defines `concurrency:` (contrast `performance.yml:14-16` and `production-ui-verification.yml:23-25`, which do).
- Impact: two dispatches of Deploy Contracts — or two pushes to `main` for the subgraph — run concurrently against the same network with the same signer / same Graph Studio deploy key: duplicate contract deployments, colliding subgraph version labels, and conflicting Studio state.
- Fix: add to both —
  ```yaml
  concurrency:
    group: deploy-contracts-${{ github.event.inputs.network || github.ref }}
    cancel-in-progress: false
  ```
- Confidence: confirmed

### [P2] `deploy-subgraph` publishes to production on every push to `main` with a long-lived deploy key and no environment gate
- Location: `.github/workflows/deploy-subgraph.yml:3-9, 50-63`
- Code:
```yaml
on:
  push:
    branches: [main]
    paths:
      - 'apps/subgraph/**'
```
```yaml
        env:
          SUBGRAPH_ACCESS_TOKEN: ${{ secrets.SUBGRAPH_ACCESS_TOKEN }}
```
- Root cause: production publication is bound to "a commit landed on main" and the long-lived Graph Studio credential is handed to that job; unlike `deploy-contracts.yml:28` there is no `environment:` (no required reviewers, no wait timer, no environment-scoped secret).
- Impact: any merge to `main` immediately publishes to production with a credential that cannot be scoped per environment or gated by a human. Note that `data-publisher-test.yml`'s own header states it is deliberately *not* part of the `main-ci-gate` ruleset, so "merged" is not the same as "passed every required check".
- Fix: add `environment: subgraph-studio` to the job, require reviewers on that environment, and move `SUBGRAPH_ACCESS_TOKEN` into the environment's secrets; add the missing `--config.block-exotic-subdeps=false` that every other workflow passes (line 34).
- Confidence: confirmed

### [P2] CSP allows `'unsafe-inline'` in `script-src`, so it no longer blocks inline-script XSS
- Location: `_headers:2`
- Code:
```
  Content-Security-Policy: default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self' https://api.studio.thegraph.com ...
```
- Root cause: `'unsafe-inline'` in `script-src` permits any inline `<script>` and inline event handler.
- Impact: CSP provides no protection against injected inline script on the site; the effective Vercel header (`apps/web/vercel.json`) has the same weakness, so this is not a stale-file artifact.
- Fix: drop `'unsafe-inline'` from `script-src` and use per-request nonces (`script-src 'self' 'nonce-…'`, injected by Next.js middleware); keep `'unsafe-inline'` only in `style-src`.
- Confidence: confirmed

### [P2] The root `_headers` is a second, divergent (and currently dead) security-header source of truth
- Location: `_headers:1-8`; `apps/web/vercel.json:21-36`
- Code:
```
/*
  Content-Security-Policy: default-src 'self'; script-src 'self' 'unsafe-inline'; ...
  X-Frame-Options: DENY
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
  Strict-Transport-Security: max-age=63072000; includeSubDomains; preload
```
- Root cause: the site deploys to Vercel with `apps/web/vercel.json`, whose `headers` block is the effective policy; there is no `apps/web/public/_headers` (verified absent), so the root file reaches no deployment. The two differ: the effective one adds `https://fidesorigin-api.vercel.app` and `https://plausible.io` to `connect-src`, allows `static.cloudflareinsights.com`, and adds `Permissions-Policy` — which the root file lacks.
- Impact: two conflicting "security posture" documents; the root file is the one the audit docs cite as live. If it were ever applied (a Cloudflare Pages/Netlify front, or a re-copy into `apps/web/public/`), the app's API calls and analytics would be blocked by CSP while the file still reads as the current policy.
- Fix: delete the root `_headers` and keep one source of truth (either `apps/web/vercel.json` or a generated `apps/web/public/_headers`), then verify the deployed response headers.
- Confidence: confirmed

### [P2] The husky pre-commit hook disables itself, can execute registry-fetched code, and never runs the repo's secret guard
- Location: `.husky/pre-commit:3-11`; `scripts/pre-commit:1-3`
- Code:
```sh
if [ ! -d "node_modules/chalk" ] || [ ! -d "node_modules/lint-staged" ]; then
  echo "⚠️  Warning: lint-staged dependencies missing (node_modules incomplete)."
  ...
  exit 0
fi

npx lint-staged
```
```sh
# Install: cp scripts/pre-commit .git/hooks/pre-commit && chmod +x scripts/pre-commit
```
- Root cause: (a) the hook exits 0 — i.e. **fails open** — whenever the install is incomplete; (b) `npx lint-staged` falls back to downloading `lint-staged` from the npm registry when it is not installed locally; (c) the actual secret-blocking hook (`scripts/pre-commit`) is a manual copy-to-`.git/hooks` script that husky never invokes.
- Impact: every pre-commit check is silently skipped in a partially installed checkout; a commit hook may execute code fetched from the registry; and the `.env`/secret-leak protection that this repo documents exists only as an opt-in manual step, so it is effectively absent for all developers.
- Fix: fail closed and call the repo's own guard —
  ```sh
  set -e
  sh scripts/pre-commit
  [ -x node_modules/.bin/lint-staged ] || { echo "run pnpm install first"; exit 1; }
  node_modules/.bin/lint-staged
  ```
- Confidence: confirmed

### [P2] The Slither security gate cannot distinguish "scan produced nothing" from "scan clean"
- Location: `.github/workflows/security-scan.yml:56-65`; `apps/contracts/scripts/slither_gate.py:45-48, 62-65`
- Code:
```yaml
        run: |
          slither . --compile-force-framework hardhat \
            --filter-paths "node_modules|test|examples|mocks|deprecated" \
            --json slither-report.json || true
      - name: Slither gate (block on High/Critical)
        working-directory: apps/contracts
        run: python scripts/slither_gate.py slither-report.json --max-high 0 --max-critical 0
```
- Root cause: the scanner's exit status is discarded (`|| true`), and the gate fails only when High/Critical counts exceed the threshold; a report whose `results.detectors` array is empty is reported as `GATE PASS: Critical=0 High=0`.
- Impact: if Slither fails to compile the contracts or crashes after writing partial-but-valid JSON, the security gate turns green with zero findings — a silent pass of the gate that is supposed to block High/Critical. (A *missing* report file is handled correctly: the gate exits 2, so the job fails.)
- Fix: keep the scanner's status and require a non-empty detector set —
  ```yaml
          slither . --compile-force-framework hardhat --json slither-report.json --fail-on none
          python scripts/slither_gate.py slither-report.json --max-high 0 --max-critical 0 --min-detectors 1
  ```
  and in `slither_gate.py`: `if not detectors: print("GATE ERROR: no detectors in report"); return 2`.
- Confidence: confirmed

### [P3] The secret-scan `.env` guard misses every `.env.<suffix>` file
- Location: `.github/workflows/secret-scan.yml:56-63`
- Code:
```yaml
      - name: Check for .env files
        run: |
          if git ls-files | grep -E '^\.env$|^.*\.env$'; then
            echo "ERROR: .env files found in git tracking!"
            exit 1
          fi
```
- Root cause: `^.*\.env$` only matches paths ending in exactly `.env`.
- Impact: `.env.local`, `.env.production`, `.env.db`, `apps/web/.env.local` can be tracked without tripping this guard; and because TruffleHog only scans the `base..head` diff with `--only-verified` (lines 49-54), previously committed files are never re-flagged.
- Fix: `if git ls-files | grep -qE '(^|/)\.env($|\.)'; then`.
- Confidence: confirmed

### [P3] The repo's secret hook exempts all JSON and Markdown files from scanning
- Location: `scripts/pre-commit:33-41, 52-60`
- Code:
```sh
    case "$file" in
        *.example|*.template|*.md|*.lock|*.json)
            continue
            ;;
    esac
```
- Root cause: the skip list removes `*.json`, `*.md` and `*.lock` from both the secret-pattern scan and the 64-hex private-key scan.
- Impact: credentials committed inside `package.json`, `tsconfig.json`, any Markdown file, or a lockfile pass the guard — the lockfile exemption in particular removes the most common place a resolved token appears.
- Fix: keep only `*.example|*.template` in the skip list.
- Confidence: confirmed

### [P3] `.env.db.example` publishes real shared passwords instead of placeholders
- Location: `.env.db.example:11, 18, 25, 37, 45`
- Code:
```
POSTGRES_PASSWORD=fidesorigin_secret_2026
REDIS_PASSWORD=redis_secret_2026
PGADMIN_PASSWORD=admin_secret_2026
REDIS_COMMANDER_PASSWORD=admin_secret_2026
GRAFANA_PASSWORD=admin_secret_2026
```
- Root cause: unlike `.env.example` (which uses `your_...` placeholders throughout, e.g. `ETHERSCAN_API_KEY=your_etherscan_api_key`), this template carries literal, complete credentials.
- Impact: a known credential set for postgres/redis/pgAdmin/Redis Commander/Grafana is published in the repo and propagates to anything that copies the file. (`docker-compose.yml:107` binds Grafana to `127.0.0.1:3000:3000`, so it is not exposed by default — but the secret itself is public.)
- Fix: replace with placeholders (`POSTGRES_PASSWORD=change_me_postgres_password`) and add a note that they must be rotated before any non-local use.
- Confidence: confirmed

### [P3] `turbo.json` puts a secret in `globalEnv` and `.env` files in `globalDependencies`
- Location: `turbo.json:3-9`
- Code:
```json
  "globalDependencies": [".env", ".env.local"],
  "globalEnv": [
    "NODE_ENV",
    "NEXT_PUBLIC_APP_VERSION",
    "NEXT_PUBLIC_BUILD_TIME",
    "PRIVATE_KEY",
```
- Root cause: `PRIVATE_KEY` is declared in `globalEnv`, so its value becomes part of every task's cache key; `.env`/`.env.local` are declared as `globalDependencies`, which Turbo documents as unsuitable for `.env` files.
- Impact: rotating the deployment key invalidates every Turbo cache entry, and cache keys are derived from a secret value; in CI the declared `.env` files do not exist, making the hash depend on absent files.
- Fix: remove `PRIVATE_KEY` from `globalEnv` (declare it in the consuming task's `env`/`passThroughEnv`) and drop `.env`/`.env.local` from `globalDependencies`.
- Confidence: suspicious (Turbo's documented guidance is from memory; the mechanical facts above are confirmed)

### [P3] `.gitignore`'s `*.env.*` rule also matches the `.env*.example` templates
- Location: `.gitignore:113-114`
- Code:
```
*.env.*
.env
```
- Root cause: gitignore's `*` matches a leading dot, so `*.env.*` matches `.env.example`, `.env.db.example` and `.env.local.example` — they cannot be added without `git add -f`.
- Impact: if those templates are not already tracked, a fresh clone contains no env template at all and setup falls back to guesswork; the same rule also silently ignores a developer's local `.env.production`.
- Fix: after the rule add `!.env.example` and `!.env.*.example`.
- Confidence: suspicious (the pattern semantics are confirmed; whether the three templates are currently tracked cannot be checked without git)

### [P3] Publishing is not bound to an environment, and the on-chain publisher has no post-publish verification
- Location: `.github/workflows/publish-onchain-sdk.yml:62-67`; `.github/workflows/publish-sdk.yml:10-13, 80-88`
- Code:
```yaml
      - name: Publish to GitHub Packages
        working-directory: packages/on-chain-sdk
        run: npm publish --access restricted
        env:
          NODE_AUTH_TOKEN: ${{ secrets.GITHUB_TOKEN }}
```
- Root cause: publication is triggered by any tag matching `onchain-v*` / `v*` with no `environment:` (no approval, no wait timer); `publish-sdk.yml` verifies the published version afterwards (lines 80-88) but `publish-onchain-sdk.yml` does not.
- Impact: a package version is a one-shot, non-overwritable artifact published with no human gate; the on-chain SDK can be published in a broken state without detection.
- Fix: add `environment: npm-publish` (with required reviewers) to both jobs and copy the version-verification step into `publish-onchain-sdk.yml`.
- Confidence: confirmed

## Cross-module notes

- **Claims re-checked (prior reports vs current files):** the publish workflows *do* perform a real cryptographic tag check (`git verify-tag` against a GPG key imported from `RELEASE_GPG_PUBLIC_KEY`, `publish-sdk.yml:35-44`, `publish-onchain-sdk.yml:32-41`) and *do* install with `--frozen-lockfile` — those two claims hold. The "publisher workflow gained a lint step" claim (`LOOP_AUDIT_REPORT_2026-12-06.md:138`) is **absent**. The "CI runs typecheck across all workspaces" claim is only partly true: `pnpm turbo run typecheck` (`ci.yml:36`) reaches the 6 packages that define a `typecheck` script (`apps/web`, `apps/api`, `apps/contracts`, `apps/mempool-watcher`, `apps/subgraph`, `packages/sdk`) — `packages/shared`, `packages/config`, `packages/on-chain-sdk`, `packages/sdk/on-chain`, `apps/guard-sdk` have none, and `packages/sdk`'s typecheck does not cover its own source.
- **Visual-regression claim:** the shell-injection vector is genuinely closed (branch name now passed via `env:` and shell-quoted), but the write-privilege residue in Finding 4 remains.
- `pnpm-workspace.yaml` `overrides` and the lockfile `overrides` block are **exactly in sync** (62/62 keys, zero value differences) — no `ERR_PNPM_LOCKFILE_CONFIG_MISMATCH` risk; the `jayson@4.2.0` patch is consistent (jayson 4.2.0 is required by `@graphprotocol/graph-cli@0.98.1` and paired with `stream-json@3.9.0`, both overridden), and the patch fixes the stream-json v3 require-path/ESM-default incompatibility.
- `deploy-subgraph.yml`'s `npx graph deploy` resolves the locally installed `@graphprotocol/graph-cli` (`apps/subgraph/package.json` devDependency `^0.98.1`, lockfile 0.98.1) — no registry fetch; the workflow comment at line 43 still refers to "graph-cli 0.88".
- **For the contracts module:** `apps/contracts/package.json` `"lint": "solhint --disc \"contracts/**/*.sol\""` uses the `--disc` flag that was removed from solhint in v3.4+, while the package pins `solhint: ^5.0.0` — this script will likely fail when invoked. It is never invoked today because `ci.yml:34` filters to web/config only, so Solidity linting is entirely absent from CI.
- `packages/config/eslint.config.js` is the shared flat config; its `ignores` block omits `scripts/`, `data-sync/`, `docs/`, `forta-agents/`, `packages/sdk/` — directories that `.eslintignore` used to exclude. If repo-wide lint is enabled (Finding 1), those directories must be added to the flat config's `ignores` first.
- `upload-artifact` is pinned to two different SHAs across workflows (`ea165f8d…` in 12 workflows, `b7c566a7…` in `security-scan.yml:69`), both labelled "v4" — consider unifying.
- `package.json:52-56` runs `cd apps/web && eslint --fix` while lint-staged passes repo-root-relative file paths; worth confirming locally that ESLint receives resolvable paths (not verified here).
- The root `tsconfig.json:42-50` excludes `"sdk"`, `"subgraph"`, `"contracts"` — root-relative names that match nothing (the real paths are `packages/sdk`, `apps/subgraph`, `apps/contracts`). Harmless today because `apps/web/tsconfig.json` overrides `include`/`exclude`, but the root config is misleading.

## Not covered

- **No git repository in this environment** — I could not verify what is actually tracked, which files the ignore rules suppress in the real repo, branch-protection/ruleset state, required status checks, environment protection rules, or whether any workflow has ever executed. Every "tracked/ignored" statement is derived from `.gitignore` semantics (notably: ripgrep itself skipped `.env.example`/`.env.db.example`/`.env.local.example` because they match `*.env.*`).
- Did **not** run installs, builds, test suites, Docker, or Vercel builds (read-only constraint), so all workflow behaviour is derived statically.
- Could not verify the GPG key behind `RELEASE_GPG_PUBLIC_KEY` (secret unavailable) — only that `git verify-tag` runs against an imported key **before** build/test/publish in both publishers.
- Could not verify that the pinned versions actually exist in the registries (`axios 1.21.1`, `lodash 4.18.1`, `glob 14.0.6`, `vitest 4.1.12`, `pnpm 11.6.0`); the lockfile records them with integrity hashes, so they resolved when it was generated.
- Could not verify Turborepo's treatment of the root package inside `turbo run` (i.e. whether the root's own `test`/`build` scripts recurse); `scripts/turbo-run.cjs` spawns `turbo run <task>` directly.
- `apps/web` and `packages/ui` contents were **not** audited (out of scope); they were read only where a workflow's correctness depended on them (`apps/web/package.json`, `tsconfig.json`, `playwright.config.ts`, `vercel.json`).
- `apps/contracts`, `apps/api`, `apps/subgraph`, `apps/guard-sdk`, `apps/mempool-watcher`, `backend`, `data-publisher`, `data-sync`, `packages/sdk`, `packages/shared`, `packages/config`, `packages/on-chain-sdk` were read only for the specific facts cited above (scripts, lint configs, lockfile pins, the Slither gate) — their internals are other modules' scope.

**VERDICT: FAIL** — two of the four claimed CI fixes are absent or incomplete in the current tree (publisher lint step missing; typecheck coverage far narrower than claimed), and four P1 defects remain (single-package lint gate, untyped/unlinted published SDK, web unit tests outside every gate, attacker-nameable upstream branch push). The GPG tag verification and frozen-lockfile claims were confirmed accurate.