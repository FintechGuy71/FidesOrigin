# Synthetic single-transfer rehearsal

Run from `apps/contracts` after installing the frozen workspace dependencies.

```sh
pnpm exec hardhat build
pnpm exec hardhat test mocha test/PilotAsset.test.js --network hardhat
node scripts/rehearse-pilot.js
```

The CLI accepts only an unforked Hardhat EDR network with chain ID 31337. It deploys new local contracts and uses disposable EDR accounts. The JSON contains synthetic signatures and receipt data for offline verification. Redirect it to local ignored storage only. No production address, RPC endpoint or operator key is needed.

## Scope and assumptions

- The asset starts frozen with 1,000 integer units assigned once at construction. Its only movement function is `executeTransfer` (selector `0x643cc0f7`). There is no ERC-20 transfer, allowance, batch, mint, burn, recovery, forced transfer or custody path. The per-payer daily limit is 120 units on a UTC day, and cooldown is 60 seconds.
- `PilotEligibility` records only a product address, wallet, expiry and local revision. The trusted verifier must establish wallet control and eligibility off chain. Revocation, expiry (maximum one day), verifier rotation and renewal invalidate old permissions. Each deployment has its own state. Identity verification, key recovery, cross-chain revocation and ongoing case management are outside this local rehearsal.
- Both the EIP-712 payer intent and the independent permit use domain name `FidesOrigin Pilot`, version `1`, chain ID and the asset address. The permit signs the complete intent digest and both current qualification revisions. The payer names one executor for one exact action, amount, recipient and nonce for at most five minutes. ERC-1271 signatures are evaluated at execution. An address can have an independent controller in reality only if operational controls establish that fact.
- Governance can activate a release after two distinct witnesses out of three sign the same EIP-712 release. The emergency account can freeze or revoke the issuer. Only governance can appoint a replacement or reopen. A freeze invalidates pending release signatures. Reopening advances at least one version and the same data version cannot be reused for changed data. Activation and transfer compare the live registry, update time, profile count, root and root history index. Release validity is capped at 26 hours. The witnesses remain responsible for source freshness, inclusion, finality and reconciliation. Counters cannot establish a complete profile digest or prevent all same-block changes.
- Before each synthetic data write the rehearsal checks that the asset is frozen. The script validates both synthetic membership proofs and the profiles. It cannot freeze other writers or legacy consumers. All local witnesses share one simulator. Two independent organizations, independent nodes and operational recovery have not been verified.
- The transfer calls the unchanged Diamond `preTransferHook` and requires known profiles. The asset maintains the sole transfer quota. No `FidesCompliance` call is part of settlement. Its Guard cache and HOLD record are separately exercised in the comparison test. A successful comparison receipt can carry `false`, and a HOLD alone sends nothing to the Vault. A reverted transfer has no durable on-chain rejection log.
- The verifier checks the actual caller, receipt status, ordered asset logs, balances, unused-to-used nonce, exact quota and unchanged Diamond spending. Parent and receipt-block reads are valid for this one-transaction-per-block simulator. For shared blocks, reconstruct preceding transactions and verify independent finality before reporting external settlement.

The contracts reject chains other than 31337 and Sepolia 11155111. The rehearsal has no remote deployment path. The separate [frozen Sepolia experiment](PILOT_SEPOLIA.md) permits only the two constructor transactions. Activating any future asset would require independently approved synthetic wallets, addresses, source and policy manifests, role separation, confirmed hook ownership and release witnesses.

## Scenario 17 — legacy whitelist and pilot hard denials

The local EDR test uses the real `FidesCompliance` proposal, 48-hour delay and execution to whitelist the receiver. It tightens the local quarantine threshold to 15 while leaving Guard and Diamond checks intact. At the same score of 15, `previewTransaction` changes from denied to allowed only after the whitelist update executes.

The legacy whitelist can exempt either party from score thresholds and skip the downstream engine decision. Guard blocks and explicit sanctions still apply. The legacy preview stays positive during a Diamond pause and for a 121-unit request. `PilotAsset.executeTransfer` consults no legacy whitelist. It rejects both cases, a pilot freeze, a new sanction against the same low-score receiver, an unauthorized executor, a missing payer signature and a missing issuer permit.

After each rejection the test checks payer and receiver balances of 1,000 and 0, all 120 units of quota remaining, an unused nonce, unchanged cooldown and zero Diamond spending. No transfer or intent-consumption log survives. These checks cover the isolated pilot only. The legacy exemptions remain in place and the test makes no changes to deployed contracts.
