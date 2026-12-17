# Local fact mirror

Run `pnpm exec hardhat test mocha test/PilotFactMirror.test.js --network hardhat` from `apps/contracts`. The contract accepts deployments only on chain ID 31337. The fixture requires unforked EDR. It creates a synthetic source checkpoint locally, with an independent test account signing each required responsibility. No remote network or asset contract is used.

## Channel contract

The channel key is `keccak256(abi.encode(sourceChain, targetChain, sourceSender, targetRegistry, dataDomain))`. Both chain IDs are uint256, both addresses are address values and the data domain is bytes32. The destination must equal this chain and this mirror. Each channel has a separate policy digest, configured keys, epoch, contiguous nonce, monotonically increasing data version and source block.

A relay may submit an envelope from any account. The EIP-712 domain binds the destination chain, the deployed mirror, name `FidesOrigin Fact Mirror` and version `1`. Two distinct approved witnesses out of three sign the same Fact digest. A separate finality attester signs that digest and the finalization time. A separate local reviewer signs the digest and pinned local policy. The contract uses ECDSA recovery and makes no callbacks to other contracts. All authorities are distinct addresses.

- `submit` accepts an unexpired fact with at most 26 hours of lifetime. An exact replay within its window returns false without another event. A different digest at an accepted nonce fails. A jump returns the missing nonce. Restore the missing envelopes before resubmitting the later one.
- `recoverExpired` records authenticated, expired history solely to fill a gap. Its checkpoint must have been attested before expiry. The channel stays unavailable to readers until a new active fact is accepted.
- `current` and `verify` fail when a channel is paused, empty, stale or in a replacement epoch. A false proof result establishes only that membership was not proven. The accepted digest and last nonce remain available for reconciliation.
- The guardian or governor can pause just one channel. Only the governor can replace its authorities and policy while paused. The replacement requires a fresh epoch and preserves the last nonce. A reorganization or unavailable source requires an external signal and immediate channel pause. There is no automatic reorganization detector.

This pilot trusts the configured checkpoint attester and local reviewer. It does not implement a consensus light client, transaction inclusion proof, source data audit or live cross-chain transport. The only mutable data belongs to the local mirror. No registry role, minting, release, arbitrary call or token spending path is exposed.
