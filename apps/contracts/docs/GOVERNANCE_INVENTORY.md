# Read-only governance inventory

[存量 Diamond 及两份演示资产的中文验收说明与离线复验](GOVERNANCE_DEPENDENCIES.zh-CN.md)解释 `dependencyReview` 和两项独立的 `local-runtime` 检查。

From `apps/contracts`, run `pnpm exec hardhat build`, then run `pnpm exec hardhat test mocha test/GovernanceInventory.test.js --network hardhat` to verify this tool on isolated fixtures. For a separate authorized Sepolia read, use `node scripts/governance-preflight.js`. The CLI reads the versioned deployment registry and environment variables. It does not load a deployment account or a dotenv file. The normal data publication workflow is independent.

The report is stored in ignored `deployments/sepolia-governance-preflight-latest.json` or at `GOVERNANCE_REPORT`. Restrict access to that file because it associates public addresses with operational roles. The CLI prints counts and a block anchor only. An exit code of 0 means all specified readbacks matched. Code 2 means at least one check was blocked or unknown. Code 1 means there is no usable new report. Never reuse an older successful file following a failed command. Every outcome has `writeAuthorized=false`.

## Inputs

- `SEPOLIA_RPC` accepts an HTTPS endpoint supporting finalized headers, archive reads and paginated logs. The CLI fixes the chain to 11155111. Only the local harness accepts 31337.
- Set `GOVERNANCE_POLICY` to a private JSON file with schema `fidesorigin-governance-policy-v1` and numeric `chainId` 11155111. Fields `safe`, `owners`, `threshold`, `legacyAdmins` and `historyStartBlock` may be overridden with `GOVERNANCE_SAFE_ADDRESS`, `GOVERNANCE_SAFE_OWNERS`, `GOVERNANCE_SAFE_THRESHOLD`, `GOVERNANCE_LEGACY_ADMINS` and `GOVERNANCE_HISTORY_START_BLOCK`. Environment address lists are comma separated. JSON lists are arrays of distinct nonzero addresses. Set the start block no later than the earliest deployment.
- The policy's `roles` maps each current contract name to a map of role name to exact allowed members. Use `[]` for a deliberately empty role. Include `DEFAULT_ADMIN_ROLE` on every contract and `EMERGENCY_OPERATOR` on the Timelock. A missing list stays unknown. The verified Safe does not need every operational role.
- `codeHashes` maps current contract names, the three `<contract>.implementation` keys, six facet names and `Safe` to independently approved Keccak-256 runtime hashes. `routeDigest` hashes the ABI encoding of sorted `bytes4[]` selectors and their corresponding `address[]` destinations. Review the observed values against an approved build and release record before pinning them.

## Interpretation

Set `diamondOwnerPolicy` to `timelock-only` when the owner must be the registered Timelock. The default `safe-or-timelock` accepts direct Safe ownership only after checking the configured Safe identity, owners and threshold. Without an approved Safe, an unidentified direct owner stays unknown. The report records `diamond.ownerIsTimelock` separately from the Diamond cut delay.

The tool anchors current reads at one finalized block and rechecks its hash and chain. It replays standard and detailed grant and revoke events and emergency operator changes in 2,000-block pages. The first grant must coincide with code creation and include the initial default administrator. It compares candidates against current membership and records regular role administrators alongside direct grant helpers. A missing archive page, unrecognized role, missing build artifact or unmatched state prevents acceptance.

| Scope                                       | Checked authority or condition                                                                                                                                                                                                        |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| RiskRegistry, PolicyEngine, FidesCompliance | ERC-1967 implementation, UUPS UUID and upgrade delay of at least 48 hours. ADMIN manages upgrades. PolicyEngine and FidesCompliance also expose direct role helpers. FidesCompliance ADMIN manages itself.                            |
| Diamond                                     | Owner stored at the LibDiamond namespace plus two controls cuts and ETH withdrawals. ADMIN manages role grants and immediate configuration. Read back all facet routes, registry and policy targets, and application operator grants. |
| Guard and data                              | The active Guard, registry, block and warning thresholds are checked. Registry root and profile writers and the Guard cache writer are compared with upgrade authorities.                                                             |
| Vault                                       | Quarantine, release and emergency responsibilities are checked for overlap. Emergency authority also permits unpause, permanent freeze and delayed ETH withdrawal.                                                                    |
| Timelock and Safe                           | Check actual normal and emergency delays, proposer, executor, canceller, emergency operators and pending emergency changes. An open executor is blocked. Verify the expected Safe singleton, unique owners and threshold.             |
| Test assets                                 | Check delegated operator, mint, burn, compliance controls and the configured engine.                                                                                                                                                  |

Non-enumerable roles cannot rule out silent historical changes or an RPC omitting events. A verified Safe owner list cannot certify hardware ownership, organizational independence, recovery controls, enabled modules or third-party audit status. Independently inspect those before any authority change. The separate offline migration validator emits only `blocked` or `review-only`. Neither script executes a proposal or modifies chain state.
