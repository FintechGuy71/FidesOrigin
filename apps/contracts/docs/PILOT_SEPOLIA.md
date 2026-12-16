# Frozen Sepolia experiment

The approved scope consists of two zero-value contract creations on chain 11155111. The order is `PilotEligibility` followed by `PilotAsset`. No transaction can target an existing address. The tool has no entry point for enrollment, role changes, funding, activation, upgrades or asset transfers. Existing addresses come from `packages/config/deployments.json`. The deployment account must match the public `OWNER` in `data-sync/src/sepoliaPermissions.js`. A pinned digest covers that account, the Diamond, RiskRegistry and MerkleRiskRegistry together.

One operator generates seven disposable, unfunded test accounts in memory for each run. Only their public addresses enter the constructors. The script retains no credentials for the payer, verifier, issuer, pauser or three witnesses. The deployer is governor of both new contracts. This setup cannot prove independent approval and leaves the asset frozen. The discarded witness keys cannot approve a later release. Use the [local rehearsal](PILOT_ASSET.md) to test actual movement.

## Verification before dispatch

Run PLAN on the reviewed main revision and starting nonce first. The workflow requires both PublicNode and Tenderly to simulate both constructors and separately checks the nonce on dRPC. Submission requires a successful immediately preceding first-attempt PLAN for the same revision and nonce. The contract addresses are fixed by those nonces. Test identities are ephemeral. Reads may retry limited HTTP transport failures. Each submission is sent at most once. PublicNode and Tenderly then verify the original creation evidence at finalized anchors.

Run in `apps/contracts` with frozen dependencies and the approved build. The local tests use synthetic RPC responses and an unforked EDR instance for read-only constructor simulations.

```sh
pnpm exec hardhat build
pnpm exec hardhat test mocha test/PilotSepolia.test.js --network hardhat
node scripts/deploy-pilot-sepolia.js --plan
```

The default mode is `--plan`. Supply the HTTPS endpoint `SEPOLIA_RPC`, public `PILOT_DEPLOYER` and the reviewed decimal `PILOT_START_NONCE`. The plan checks the network, pinned creation bytecode, target code, registry binding, both predicted addresses, sponsor balance, block gas limit and the latest and pending nonces. The two CREATE addresses depend only on the deployer and the reviewed nonce pair, so the preview is reproducible even though the ephemeral roles change.

State creation pricing can differ from the local simulator under [EIP-8037](https://eips.ethereum.org/EIPS/eip-8037). The preview estimates the first deployment, checks its simulated runtime and supplies that code, packed verifier slot and nonce as temporary RPC state overrides to estimate the second deployment. If an RPC rejects the override parameter, `deferred` lists `PilotAsset`. Use an override-capable endpoint for both estimates. Each actual submission requires a fresh estimate against current state without overrides.

## Authorized submission

Only the first manual dispatch of `deploy-pilot-sepolia.yml` on the repository's main branch can use `--submit`. Use the protected Sepolia environment, the daily sanctions concurrency group and the existing Redis chain write lock. Install the risk-sync package dependencies for the lock. Use the same `REDIS_URL`, `CHAIN_WRITE_REDIS_REQUIRED` and `CHAIN_WRITE_REDIS_URL` policy as the other writers. The protected step supplies `ADMIN_PRIVATE_KEY`, `CONFIRM_DEPLOY=11155111` and `PILOT_CONFIRM=CREATE_FROZEN_PILOT`. Keep credentials out of previews, command lines and artifacts.

The two gas ceilings of 5,000,000 and 30,000,000 at a maximum 0.25 gwei per gas cap the entire experiment at 0.00875 Sepolia ETH, below the authorized ceiling of 0.01. Both use EIP-1559 with a priority fee cap of 0.002 gwei. There are no other transaction allowances. Before each signature, the tool verifies the shared write lock, expected nonce and chain. It compares the serialized transaction with the original request, saves and flushes its hash, then submits once. The second signature requires two confirmations and successful verification of the first deployment.

Use one reviewed starting nonce for this experiment. Preserve the original journal on every exit. A fresh runner cannot see an earlier local journal, so the workflow must guard against another manual dispatch after any attempted submission. If an RPC drops a response or only one contract is confirmed, stop submission and recover the original evidence. Never raise the nonce, replace a transaction or start another deployment to work around an uncertain result.

## Read-only reconciliation

Provide `SEPOLIA_RPC` and the original journal in `PILOT_JOURNAL_DIR` (default `apps/contracts/cache/pilot-sepolia`). The folder contains `plan.json`, one `tx-0.json` or `tx-1.json` per reserved hash, and `verified.json` after a successful submit. It contains no raw signed transactions or role keys. Recovery needs the checked-in verifier, ethers and the deployment registry. It does not require compiler artifacts, a signer, Redis, the sponsor nonce or Actions access.

```sh
node scripts/deploy-pilot-sepolia.js --recover
```

Set `PILOT_REQUIRE_FINALIZED=true` to verify against a single finalized anchor. Each invocation reads once and never falls back to latest. Exit 2 means `incomplete`, `unconfirmed` or `awaiting-finality`. Only additional read-only checks are appropriate while a recorded transaction is awaiting confirmation. Exit 1 stops on a mismatch or RPC error. A complete verification returns `verified-frozen` and exit 0. Without that flag, verified receipts have at least two confirmations.

The verifier reconstructs each signed EIP-1559 transaction from the public RPC fields, recovers its sender, and checks its hash against the journal. It compares the canonical receipt block, exact creation input, immutable slots, runtime code, payment ceiling and pinned state. Both expired and unsigned synthetic transfer calls must revert with `Inactive`. They exercise the initial freeze guard. Neither proves the later expiry or signature checks ran. The observations include 1,000 synthetic units, 120 remaining, no qualification and no settled transfer.

For independent reconciliation, use different RPC providers and compare the complete `contracts` arrays, total `paidWei`, balances, freeze and denial results. Each entry includes the original transaction block and hash, nonce, input and code digests, gas used, effective gas price, payment in wei and a signature verification flag. Gas amounts and prices are decimal strings. Top-level `block` and `blockHash` identify the provider's verification anchor. Independent finalized anchors can advance between reads.
