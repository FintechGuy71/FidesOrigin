# 审查单元 12：data-publisher 核心链路

I have completed the read-through and cross-verification. Here is my audit.

## Files read

**In scope — read completely, line by line:**
| File | Lines read |
|---|---|
| `data-publisher/src/publisher.ts` | 1008 / 1008 |
| `data-publisher/src/message-queue.ts` | 514 / 514 |
| `data-publisher/src/monitor.ts` | 543 / 543 |
| `data-publisher/src/cluster-coordinator.ts` | 261 / 261 |
| `data-publisher/src/scheduler.ts` | 332 / 332 |
| `data-publisher/src/batch-scheduler.ts` | 66 / 66 |
| `data-publisher/src/types.ts` | 119 / 119 |
| `data-publisher/src/riskTier.ts` | 68 / 68 |

**Supporting reads (for data-flow / ABI verification, not full audits):** `data-publisher/src/config.ts`, `src/index.ts`, `src/logger.ts`, `src/processor.ts` (targeted), `backend/app/core/message_queue.py`, `backend/app/services/risk_sync_service.py`, `backend/app/models.py` (enum), `apps/contracts/contracts/RiskRegistry.sol`, `apps/contracts/contracts/interfaces/IAssetCompliance.sol`, `data-publisher/tests/{publisher,scheduler}-loop-contract.test.js`, `data-publisher/.env.example`, `node_modules/ethers/lib.commonjs/contract/contract.js`, `.../providers/abstract-signer.js`, `.../providers/abstract-provider.js`, `.../providers/provider-jsonrpc.js`.

## Findings

### [P1] Queue-driven writes silently clear the on-chain sanctions flag and erase on-chain tags
- Location: `data-publisher/src/publisher.ts:425-433` (profile rebuilt without flags), write at `data-publisher/src/publisher.ts:754-761`
- Code:
```ts
        const profile: RiskProfile = {
          address,
          riskScore: Math.round(score),
          tier: this.tierStringToNumber(tier),
          tags: [],
          isSanctioned: false,
          source: envelope.source || 'backend',
```
```ts
    const tx: TransactionResponse = await this.contract.updateRiskProfile(
      profile.address,
      profile.riskScore,
      profile.tier,
      tagsBytes32,          // [] for every queue-sourced write
      profile.isSanctioned, // false for every queue-sourced write
      gasParams
    );
```
- Root cause: `RiskUpdatePayload` (`message-queue.ts:6-11`) carries only `{address, score, tier, chain}`. The subscriber rebuilds a `RiskProfile` with `isSanctioned: false` and `tags: []`, and `RiskRegistry._updateRiskProfileInternal` (`apps/contracts/contracts/RiskRegistry.sol:334-366`) does `profile.sanctioned = sanctioned;` and `delete profile.tags;` — so the write is destructive, not additive. The publisher's own deferral path (`publisher.ts:573-580`, source `publisher-retry`) drops the real flag: `processor.ts:105/161` produces `isSanctioned: true` for OFAC-sourced data (`collector.ts:189,294`), but that value never survives the queue.
- Impact: any address written through the queue path (backend-queued update, or the publisher's `publisher-retry` deferral) loses its sanctions flag and its tags on-chain. `WalletComplianceFacet._checkRisk` blocks on `sanctioned` — clearing it unblocks an address whose score is below 80. OFAC-SDN addresses can therefore be de-sanctioned without any error being raised.
- Fix: extend the payload with `isSanctioned` and `tags` (`message-queue.ts:6-11`, `publisher.ts:425-433`) **and** make the write patch-semantics: read the existing on-chain profile and preserve `sanctioned`/`tags` unless the message explicitly carries a value. Also extend the idempotency check (`publisher.ts:869-878`) to compare tags, otherwise a tag-only correction is skipped as "up to date".
- Confidence: confirmed (payload shape, subscriber reconstruction, contract write semantics and the `publisher-retry` producer path all traced end to end)

### [P1] The chain gate rejects every queued write when `CHAIN_ID` is not in a hardcoded 9-entry map
- Location: `data-publisher/src/publisher.ts:404-422`
- Code:
```ts
        const chainNames: Record<number, string> = {
          1: 'ethereum', 11155111: 'sepolia', 10: 'optimism', 56: 'bsc',
          137: 'polygon', 42161: 'arbitrum', 8453: 'base', 324: 'zksync', 59144: 'linea',
        };
        const configuredChain = chainNames[config.publisher.chainId];
        if (
          chain !== undefined &&
          (typeof chain !== 'string' || !configuredChain || chain.toLowerCase() !== configuredChain)
        ) {
          throw new Error(
            `Message chain ${chain} does not match configured chain ${configuredChain || config.publisher.chainId}`
          );
        }
```
- Root cause: `!configuredChain` makes an *unknown configured chain* a hard reject. The map omits 84532 (base-sepolia), 421614 (arb-sepolia), 11155420 (op-sepolia), 43114 (avalanche), 250, 25, 534352, 314, 1101 and every other chain id.
- Impact: on any such deployment the entire queue→chain path is dead. Every message throws, is never ACKed, is retried 3 times and lands in the DLQ, with the misleading error `does not match configured chain undefined`. No risk update is ever written from the queue.
- Fix: resolve the expected chain from the live provider (`await this.provider.getNetwork()` → chainId → canonical name) and only reject when the configured chain *is* known and differs; treat an unknown configured chain as "accept any" (log a warning).
- Confidence: confirmed

### [P1] Deferred writes are stamped `chain="sepolia"` regardless of the configured chain
- Location: `data-publisher/src/message-queue.ts:112-121` (default), `data-publisher/src/publisher.ts:573-580` (producer)
- Code:
```ts
  async publishRiskUpdate(
    address: string,
    score: number,
    tier: string,
    source: string = 'publisher',
    chain: string = 'sepolia',
  ): Promise<string> {
```
```ts
            await this.messageQueue.publishRiskUpdate(
              profile.address,
              profile.riskScore,
              this.tierNumberToString(profile.tier),
              'publisher-retry'
            );
```
- Root cause: the chain is a hardcoded literal default and neither caller passes it. The same defect exists cross-module: `backend/app/core/message_queue.py:151-155` (`chain: str = "sepolia"`) and `backend/app/services/risk_sync_service.py` (`chain: str = "sepolia"`), so the backend also stamps `sepolia` unless every call site overrides it.
- Impact: with `CHAIN_ID=1` (the documented mainnet target — `ENVIRONMENT.md:252`) the publisher's own deferred writes carry `chain="sepolia"` and are rejected by the gate above, so the "backend is writing → queue for later" path never executes; every deferred profile is lost after 3 attempts. The publisher's completion notifications (`source='publisher'`) carry the same wrong value to the backend.
- Fix: derive the chain from `config.publisher.chainId` through one shared name map (single source of truth shared with the subscriber gate) and make it a required argument of `publishRiskUpdate`; mirror the same default in the backend.
- Confidence: confirmed

### [P1] The local sync mutex is released twice on the short-circuit paths, breaking mutual exclusion
- Location: `data-publisher/src/scheduler.ts:183-191` and `:221-229`, interacting with `:11-33` and the `finally` at `:267-273`
- Code:
```ts
      if (rawData.length === 0) {
        logger.warn('No data collected from any source');
        job.status = 'completed';
        job.completedAt = new Date();
        await this.releaseLock(type);
        release();        // release #1
        return job;       // -> finally runs release() again
      }
```
```ts
  private _release(): void {
    const next = this._waiters.shift();
    if (next) {
      next(() => this._release());   // hands the lock to the waiter; _locked stays true
    } else {
      this._locked = false;          // 2nd release with no waiter -> lock dropped
    }
  }
```
- Root cause: `return job` inside the `try` still runs the `finally`, which calls `release()` again. The second `_release()` finds an empty waiter list and sets `_locked = false` **while the job handed the lock in release #1 is still running**. The mutex then admits a third job concurrently.
- Impact: `full` and `incremental` jobs (different cluster lock names `sync:full` / `sync:incremental`, so the distributed lock does not serialise them) can run at the same time in one instance → two concurrent `publisher.publish()` calls → concurrent on-chain writes for the same addresses and signer nonce contention. This is an incomplete version of the claimed fix R1-13 ("异常转失败任务并释放；正常路径先集群后本地"); the accompanying test (`tests/scheduler-loop-contract.test.js:36-45`) only asserts `cluster.releaseLock` was called and never exercises a queued waiter, so it cannot detect this.
- Fix: delete the two `release()` calls inside the `try` (the `finally` already releases exactly once) or make the release closure idempotent (`let released = false; return () => { if (released) return; released = true; this._release(); }`).
- Confidence: confirmed (full path traced: acquire → early return → finally → second `_release()` → `_locked=false` with a live waiter)

### [P1] The contract's 1-hour rate limit is not respected by the retry loop — queued updates are dropped to the DLQ
- Location: `data-publisher/src/message-queue.ts:303-310, 370-397` (retry cadence), `data-publisher/src/publisher.ts:772-786` (120 s confirmation timeout); contract: `apps/contracts/contracts/RiskRegistry.sol:73, 345-347`
- Code:
```ts
      const claimed = await redis.xAutoClaim(
        STREAM_KEY, CONSUMER_GROUP, CONSUMER_NAME,
        RECLAIM_IDLE_MS,        // 60_000
        '0-0', { COUNT: 10 },
      );
```
```solidity
    uint256 public constant MIN_UPDATE_INTERVAL = 1 hours;
    ...
        if (profile.exists && block.timestamp - profile.lastUpdated < MIN_UPDATE_INTERVAL) {
            revert UpdateTooFrequent(addr);
        }
```
- Root cause: a failed or timed-out write is retried after 60 s, but the registry rejects any second update for the same address within 3600 s. The publisher has no notion of `MIN_UPDATE_INTERVAL` and no backoff aligned to it.
- Impact: (a) if the first write actually landed but the message was not ACKed (e.g. the 120 s timeout at `publisher.ts:775-782`, or an error thrown after the write), the retry reverts `UpdateTooFrequent` three times and the message goes to the DLQ; (b) any legitimate backend-queued update for an address written within the last hour reverts the same way and is lost. Gas is burned on each reverted attempt and the failure surfaces only as a generic revert string in the DLQ.
- Fix: treat `UpdateTooFrequent` as a *deferred* condition, not a failure — detect the revert reason and re-queue after `MIN_UPDATE_INTERVAL + margin` instead of burning the 3-attempt budget; alternatively make the retry backoff exceed the on-chain interval and extend `MAX_RETRY_COUNT` for that case.
- Confidence: confirmed (contract constant and revert traced; retry cadence and DLQ threshold traced)

### [P2] The `chain:write` lock is held for the whole batch, so queued updates fail and reach the DLQ during every batch
- Location: `data-publisher/src/publisher.ts:598-676` (batch holds the lock), `:820-841` (queue path, same lock, 30 s blocking timeout)
- Code:
```ts
      lockToken = await this.lockManager.acquireLock('chain:write', 60, true, 30);
      ...
      } finally {
        if (lockToken) {
          const released = await this.lockManager.releaseLock('chain:write', lockToken);
```
```ts
    const lockToken = await this.lockManager.acquireLock('chain:write', 60, true, 30);
    if (!lockToken) {
      logger.warning('Failed to acquire lock for single publish', { address: profile.address });
      return { hash: 'skipped-lock-failed', status: 'skipped', error: 'Failed to acquire chain write lock' };
    }
```
- Root cause: both paths contend for the single lock resource `chain:write`. The batch path holds it for the whole publish (default `BATCH_SIZE=50`, `TX_INTERVAL_MS=2000` → minutes), while the queue path gives up after 30 s and the subscriber converts that into a thrown error (`publisher.ts:441-445`).
- Impact: every queued update that arrives during a scheduled batch burns one DLQ attempt; with three attempts spaced ~60 s apart and a batch that typically runs longer, updates are pushed to the DLQ instead of being written.
- Fix: use distinct lock resources (`chain:write:batch` vs `chain:write:single`), or let the single-message path wait for the lock with a backoff that outlives the DLQ threshold.
- Confidence: confirmed

### [P2] The cluster sync lock is advisory and unfenced — a stale-heartbeat recovery lets a second instance run the same job concurrently
- Location: `data-publisher/src/cluster-coordinator.ts:105-137` (force-delete recovery), `:139-150` (release), `data-publisher/src/scheduler.ts:155-175` + `:236-276` (critical section)
- Code:
```ts
        const removed = await this.client.eval(
          `local current = redis.call("get", KEYS[1])
           if current ~= ARGV[1] then return 0 end
           local heartbeat = redis.call("get", KEYS[2])
           if heartbeat and tonumber(heartbeat) and tonumber(ARGV[2]) - tonumber(heartbeat) <= tonumber(ARGV[3]) then
             return 0
           end
           return redis.call("del", KEYS[1])`,
```
- Root cause: recovery deletes the lock as soon as the owner's heartbeat is older than `lockTtl * 2` (default 60 s → 120 s). The original owner never re-validates its token inside the critical section — `acquireLock` is called once at job start and `releaseLock` merely checks the token when releasing.
- Impact: if the owner's Redis connectivity fails for >120 s while it is still collecting or publishing, a second instance deletes the lock, acquires it and runs the same `sync:full` job, while the first instance keeps publishing to the chain. Two writers → duplicate on-chain writes for the same addresses (and concurrent use of the same ORACLE signer).
- Fix: add a fencing token (monotonic counter stored in Redis) and re-verify it before every publish step, aborting the job when ownership is lost; at minimum re-check `isLockOwner(token)` before `publisher.publish()`.
- Confidence: confirmed (recovery window and the absence of any ownership re-check in `runSyncJob` traced)

### [P2] All monitoring counters and two of three alert rules are dead code
- Location: `data-publisher/src/monitor.ts:500-535` (hooks with no call sites), `:261-275` (rules reading them)
- Code:
```ts
      {
        name: 'consecutive-sync-failures',
        severity: 'critical',
        condition: () => this.consecutiveSyncFailures >= 3,
        message: `Consecutive sync failures: ${this.consecutiveSyncFailures}. Check RPC connection and ORACLE_ROLE.`,
      },
      {
        name: 'data-source-unreachable',
        severity: 'warning',
        condition: async () => {
          for (const ds of config.dataSources) {
            if (!ds.enabled) continue;
            const value = await this.getMetricValue('fides_data_source_down', { source: ds.id });
```
- Root cause: `recordSync`, `recordPublish`, `recordFailure`, `recordGas`, `setPendingUpdates`, `setAddressesTotal` and `setDataSourceDown` are defined in `monitor.ts` but have **zero call sites anywhere in `data-publisher/src`** (verified by grep across the module). `JobScheduler` does not even hold a `MonitorServer` reference, so `consecutiveSyncFailures` is never incremented and `fides_data_source_down` is never set.
- Impact: the "critical" consecutive-sync-failure alert and the data-source-unreachable alert can never fire; `fides_sync_total`, `fides_sync_success/failed`, `fides_profiles_published_total`, `fides_publish_failures_total` and `fides_gas_used` stay at zero, so Prometheus dashboards report a healthy publisher that has published nothing. A publisher that is failing every sync produces no alert.
- Fix: inject `MonitorServer` into `JobScheduler` and call `recordSync`/`recordPublish`/`recordFailure`/`recordGas` from `runSyncJob`, and call `setDataSourceDown` from the collector; or delete the dead rules so the alerting surface reflects reality.
- Confidence: confirmed (grep over the whole `src` tree returns only the definitions)

### [P2] No timeout on any RPC read — a hung RPC stalls the pipeline while holding the write lock
- Location: `data-publisher/src/publisher.ts:700-712` (on-chain read in `publishSingle`), `:735-746` (`getFeeData`), `:325-340` (`getBlockNumber` in `healthCheck`)
- Code:
```ts
    const onChain = await this.contract.riskProfiles(profile.address);
    const onChainScore = Number(onChain[0]);
    const onChainTier = Number(onChain[3]);
    const onChainSanctioned = onChain[5];
```
```ts
      // Check RPC connection
      await this.provider.getBlockNumber();
```
- Root cause: ethers v6 applies no per-request timeout — `AbstractProvider` exposes only `cacheTimeout`, and `waitForTransaction`'s `timeout` argument is opt-in and unused here (verified in `node_modules/ethers/lib.commonjs/providers/abstract-provider.js`). The publisher's 120 s guard covers only `tx.wait(1)`, not the reads.
- Impact: a black-holed or slow RPC endpoint hangs `publish()` indefinitely while the lock watchdog keeps renewing `chain:write`, locking out every other writer; `/health` hangs, so the K8s readiness probe fails and the pod is restarted. Nothing in the code distinguishes "slow chain" from "hung chain".
- Fix: wrap every RPC call in a bounded helper (`Promise.race` with an `AbortController`/timer) and abort the batch on timeout; pass the timeout to `tx.wait`/`waitForTransaction` instead of racing an uncancellable promise.
- Confidence: confirmed

### [P2] The 120 s confirmation timeout leaves the ethers poller running (the race loser is never cancelled)
- Location: `data-publisher/src/publisher.ts:772-790`
- Code:
```ts
    let confirmationTimer: NodeJS.Timeout | undefined;
    let receipt;
    try {
      receipt = await Promise.race([
        tx.wait(1),
        new Promise<never>((_, reject) => {
          confirmationTimer = setTimeout(
            () => reject(new Error('Transaction confirmation timeout after 120s')), 120_000
          );
        }),
      ]);
    } finally {
      if (confirmationTimer) clearTimeout(confirmationTimer);
    }
```
- Root cause: `Promise.race` does not cancel the losing promise. `tx.wait(1)` continues polling every `pollingInterval` (4 s default) until the transaction is mined, and ethers' polling timers are not `unref()`-ed. `close()` never cancels them.
- Impact: each timed-out publish leaves an immortal background poller and an open timer handle; these keep the Node event loop alive after `publisher.close()` and accumulate across retries (the message is retried ~60 s later, creating another poller). On a chain where the transaction is dropped, the poller never exits.
- Fix: use `this.provider.waitForTransaction(tx.hash, 1, 120_000)` (ethers accepts a timeout) or keep the `TransactionResponse` handle and cancel the waiter in `close()`.
- Confidence: confirmed

### [P3] `getJob(job.id)` can never resolve and the job-history bound is dead code
- Location: `data-publisher/src/scheduler.ts:124-152`, `:296-306`
- Code:
```ts
    const uniqueJobId = `${type}-${Date.now()}`;
    ...
    this.jobs.set(jobId, job);          // jobId is 'full' | 'incremental'
    // [Fix] Prevent unbounded memory growth: keep only last 100 jobs
    const jobKeys = Array.from(this.jobs.keys());
    if (jobKeys.length > 100) { ... }
```
- Root cause: the map is keyed by the *type*, while `SyncJob.id` holds the unique id. The map therefore holds at most two entries, the "keep last 100" trimming never triggers, and `getJob(uniqueJobId)` always returns `undefined`.
- Impact: callers using the id they were given (`job.id`) get no job; the retention bound is dead code. Low blast radius today because no in-scope caller uses `getJob`.
- Fix: `this.jobs.set(uniqueJobId, job)` and prune by insertion order.
- Confidence: confirmed

### [P3] Publisher-side stream writes are not length-capped while backend writes are
- Location: `data-publisher/src/message-queue.ts:126`, `:152`
- Code:
```ts
    const id = await redis.xAdd(STREAM_KEY, '*', { data: JSON.stringify(message) });
```
- Root cause: the backend caps the shared stream (`xadd(..., maxlen=10000, approximate=True)` in `backend/app/core/message_queue.py:170-175`), the publisher does not. The publisher emits one completion notification per published profile.
- Impact: if the backend is idle or down, the shared stream `fides:stream:risk_updates` grows without bound in Redis.
- Fix: pass `{ TRIM: { strategy: 'MAXLEN', strategyModifier: '~', threshold: 10000 } }` to `xAdd` in both publisher methods.
- Confidence: confirmed

### [P3] The DLQ branch after a handler failure is unreachable
- Location: `data-publisher/src/message-queue.ts:391-394` vs `:429-434`
- Code:
```ts
    if (envelope.retry_count! >= MAX_RETRY_COUNT) {
      await this.sendToDLQ(envelope, 'Max processing attempts exceeded');
      await this.acknowledgeMessage(streamId);
      return;
    }
```
```ts
    if (allSucceeded) {
      await this.acknowledgeMessage(streamId);
    } else if (envelope.retry_count! >= MAX_RETRY_COUNT) {
      await this.sendToDLQ(envelope, lastError);
      await this.acknowledgeMessage(streamId);
    }
```
- Root cause: the early return at line 391 makes the `else if` at 432 permanently false, so the "DLQ after the last failed attempt" path never runs; exhaustion is only detected on the reclaim path.
- Impact: no behavioural defect today (the reclaim path still DLQs), but the intent is expressed in two places and only one is live — removing the early check would silently disable DLQ-on-exhaustion.
- Fix: keep a single DLQ decision point (delete the dead branch, or move the threshold check to one place).
- Confidence: confirmed

### [P3] Monitor HTTP endpoints are unauthenticated
- Location: `data-publisher/src/monitor.ts:139-196`
- Code:
```ts
    this.app.get('/status', async (_req, res) => {
      res.json({
        service: 'fidesorigin-data-publisher',
        version: process.env.npm_package_version || '1.0.0',
        env: config.env,
        timestamp: new Date().toISOString(),
        uptime: process.uptime(),
      });
    });
```
- Root cause: `/metrics`, `/health`, `/status` and `/ready` have no authentication and `app.listen(config.monitor.port)` binds to all interfaces.
- Impact: anyone who can reach port 9090 learns the deployment env, pid, uptime and the oracle's ETH balance (via the `fides_oracle_balance` gauge) and can probe internals. No write capability is exposed, and the addresses themselves are public on-chain, so the practical impact is reconnaissance rather than compromise.
- Fix: bind to `127.0.0.1` by default or require a bearer token / restrict at the ingress/network-policy level.
- Confidence: confirmed

## Cross-module notes

**Verification of the eight claims in `FULL_CODE_AUDIT_2026-12-06.md` / `LOOP_AUDIT_REPORT_2026-12-06.md` (checked against the current code, not the reports):**

| Claim | Status | Evidence |
|---|---|---|
| Single-flight publisher init | **verified** | `publisher.ts:326-368` — `initializationPromise` + `isReady` guard; concurrent callers await the same promise, and a failure resets it for retry |
| ACK only after all handlers | **verified** | `message-queue.ts:413-431` — one `acknowledgeMessage` after the handler loop, only when `allSucceeded` |
| Publisher self-notification loop | **verified (but leaky)** | `publisher.ts:431-436` ignores `source === 'publisher'`; **however** `source='publisher-retry'` (`publisher.ts:431`) is *not* filtered, and the backend's own filter is unknown to this module — see F1/F3 |
| Redis-persisted retry counters | **verified** | `message-queue.ts:359-368` — `INCR` + 24 h TTL key `fides:mq:delivery:<group>:<streamId>`, deleted on ACK (`message-queue.ts:172-186`) |
| Cluster lock token ownership | **verified, but unfenced** | `cluster-coordinator.ts:90-150` — random token + atomic Lua compare; no fencing inside the critical section → F7 |
| Scheduler mutex release | **incomplete** | Cluster-lock failure path releases correctly (`scheduler.ts:155-174`), but the two early-return paths double-release → F4. The regression test does not cover a queued waiter |
| Fail-closed partition membership | **verified** | `cluster-coordinator.ts:222-235` — instance absent from the active list ⇒ empty partition, no writes |
| Health budget for long on-chain confirmation | **verified** | `message-queue.ts:79-88` — 180 s stall budget while polling, 10 s when idle |

**Other cross-module facts confirmed while tracing the findings:**
- The `riskProfiles` ABI in `publisher.ts:22` matches the deployed struct order in `RiskRegistry.sol:37-54` (`riskScore, addr, lastUpdated, riskTier, sourceConfidence, sanctioned, exists`); indices `[0] score, [2] lastUpdated, [3] tier, [5] sanctioned` are correct, and `updateRiskProfile`'s `uint8 tier` is ABI-compatible with the `RiskTier` enum (the P0-3 selector fix holds).
- `contract.connect(nonceManager)` does **not** break view calls: `AbstractSigner.call()` exists (`node_modules/ethers/lib.commonjs/providers/abstract-signer.js:190`) and delegates to the provider, so `riskProfiles`/`ORACLE_ROLE`/`hasRole` reads work through the NonceManager.
- `batch-collector.ts` uses a **local PID lock file** (`batch-collector.ts:154,196`), not the Redis `chain:write` lock — so the batch sync path (`batchUpdateRiskProfiles`) is not mutually exclusive with the publisher's queue-driven writes or with the backend's direct writes. It is outside my read scope; flagged because it shares the lock namespace my files define.
- `message-queue.ts` and `backend/app/core/message_queue.py` use the same stream `fides:stream:risk_updates` but different consumer groups (`fides:cg:publisher` vs `fides:cg:backend`), and share the DLQ list key `fides:mq:dlq` — the publisher's `sendToDLQ` (`message-queue.ts:189-205`) and the backend's write to the same list, so a DLQ entry can be produced by either side and replayed by either side (`retryDLQMessage`).
- The line counts quoted in the task brief (publisher.ts 883, message-queue.ts 475, …) are stale: the files are now 1008/514/543/261/332/66/119/68 lines. The claims listed above were re-verified against the current text.

## Not covered

- **Not executed:** no build, test suite, `tsc`, lint, or container run — the parent session owns those. All conclusions are from static reading plus targeted greps and `node_modules` source inspection.
- **No live Redis/RPC/on-chain verification:** the retry, DLQ, lock and rate-limit behaviours are derived from code paths and contract source, not from observed runs. `MIN_UPDATE_INTERVAL` was read from `apps/contracts/contracts/RiskRegistry.sol`; the *deployed* proxy implementation was not checked against that source.
- **Out of my scope but touched by findings:** `batch-collector.ts`, `fatf-publisher.ts`, `fatf-scheduler.ts`, `collector.ts`, `processor.ts`, `kms-key-manager.ts`, `address-enricher.ts` (read only via targeted grep), and `backend/app/**` beyond `message_queue.py` / `risk_sync_service.py` / `models.py`.
- **Excluded by instruction:** `apps/web` and `packages/ui` were not read at all.
- **Not assessed:** the SDK/WebSocket/Chainlink/keeper modules covered by the prior loop report, and the `data-sync` shared-chain-write lock.
- **Unresolved:** whether the backend's own subscriber filters `source='publisher-retry'` before acting on it — that filter lives in backend code I did not audit, so F1/F3 impact on the backend side is stated as unverified.

VERDICT: **FAIL** — 5 P1 and 6 P2 defects confirmed in the scoped files, including an incomplete fix for a claim the prior reports list as verified (scheduler mutex release) and a sanctions-data-destructive write path that the prior reports do not cover.