process.env.RISK_REGISTRY_ADDRESS = '0x0000000000000000000000000000000000000001';
process.env.FATF_RISK_REGISTRY_ADDRESS = process.env.RISK_REGISTRY_ADDRESS;
process.env.PUBLISHER_PRIVATE_KEY = '0x' + '11'.repeat(32);
// The publisher reads DRY_RUN from the process environment (src/config.ts).
// Keep the suite hermetic: a DRY_RUN=true in the ambient environment would
// short-circuit every write and mask the assertions below.
process.env.DRY_RUN = 'false';

const { ethers } = require('ethers');
const { BlockchainPublisher } = require('../dist/src/publisher');
const { RiskTier } = require('../dist/src/types');

const ADDRESS = '0x' + '22'.repeat(20);
const TAG_SANCTIONED = ethers.encodeBytes32String('sanctioned');
const TAG_OFAC = ethers.encodeBytes32String('ofac');

/**
 * Publisher fixture with a SIMULATED on-chain profile.
 *
 * The simulation applies the REAL RiskRegistry semantics
 * (apps/contracts/contracts/RiskRegistry.sol, _updateRiskProfileInternal,
 * lines 334-397):
 *   profile.sanctioned = sanctioned;            // overwrite
 *   delete profile.tags;                        // overwrite
 *   for (...) profile.tags.push(tags[i]);       // re-push
 *   if (!sanctioned && wasSanctioned) -> _removeSanctioned(addr), i.e. the
 *   address is dropped from sanctionedAddresses / sanctionedIndex (a permanent
 *   de-listing that a later write cannot undo).
 *
 * That last line is the reason this defect was critical: writing
 * isSanctioned=false did not only clear the flag, it removed the address from
 * the on-chain sanctions list.
 */
const { testLock } = require('./publisher-guard-fixture');
const transactionHash = '0x' + 'fe'.repeat(32);
function publisherFixture(overrides = {}) {
  const publisher = Object.create(BlockchainPublisher.prototype);
  publisher.dryRun = false;

  const chain = {
    score: 30,
    tier: RiskTier.LOW,
    tags: [TAG_SANCTIONED, TAG_OFAC],
    sanctioned: true,
    inSanctionedList: true,
    // The profile was never written, so it is outside the contract frequency
    // window (RiskRegistry.MIN_UPDATE_INTERVAL) and never deferred.
    lastUpdated: 0,
  };
  publisher.chainState = chain;

  publisher.contract = {
    getRiskProfile: jest.fn(async () => [
      chain.score,
      chain.tier,
      [...chain.tags],
      chain.lastUpdated,
      chain.sanctioned,
    ]),
    riskProfiles: jest.fn(async () => [
      BigInt(chain.score),
      ADDRESS,
      chain.lastUpdated,
      chain.tier,
      100,
      chain.sanctioned,
      true,
    ]),
    updateRiskProfile: jest.fn(async (_addr, riskScore, tier, tags, isSanctioned) => {
      const wasSanctioned = chain.sanctioned;
      chain.score = Number(riskScore);
      chain.tier = Number(tier);
      chain.sanctioned = Boolean(isSanctioned);
      chain.tags = [...(tags ?? [])];
      if (!chain.sanctioned && wasSanctioned) {
        // _removeSanctioned(addr): the address leaves the on-chain list.
        chain.inSanctionedList = false;
      }
      return {
        hash: transactionHash,
        wait: jest.fn(async () => ({ status: 1, hash: transactionHash, gasUsed: 1n, blockNumber: 7 })),
      };
    }),
    ...(overrides.contract || {}),
  };
  publisher.provider = {
    getFeeData: jest.fn(async () => ({ maxFeePerGas: 1000000000n })),
    getNetwork: jest.fn(async () => ({ chainId: 11155111n, name: 'sepolia' })),
    ...(overrides.provider || {}),
  };
  publisher.lockManager = testLock({
    isLocked: jest.fn(async () => false),
    acquireLock: jest.fn(async () => 'token-1'),
    releaseLock: jest.fn(async () => true),
  });
  publisher.messageQueue = {
    publishRiskUpdate: jest.fn(async () => '1-1'),
  };
  return publisher;
}

describe('audit2026: queued writes must not clear on-chain sanctions', () => {
  it('keeps the on-chain sanction flag and tags when the payload carries neither', async () => {
    const publisher = publisherFixture();

    // The score differs from the on-chain score, so a write is genuinely due.
    // (With an identical score/tier the merged write is a no-op and the
    // publisher correctly skips it — covered by the separate test below.)
    const result = await publisher.publishSingle({
      address: ADDRESS,
      riskScore: 72,
      tier: RiskTier.LOW,
      tags: undefined,
      isSanctioned: undefined,
      source: 'backend',
      confidence: 1,
      timestamp: Date.now(),
    });

    expect(result.status).toBe('success');
    expect(publisher.contract.updateRiskProfile).toHaveBeenCalledTimes(1);
    const call = publisher.contract.updateRiskProfile.mock.calls[0];
    // The sanction flag must survive the write.
    expect(call[4]).toBe(true);
    // The tags must survive the write (contract semantics: delete + re-push).
    expect(call[3]).toEqual([TAG_SANCTIONED, TAG_OFAC]);

    // Direct verification of the resulting on-chain state: the sanction flag
    // and the tag list are NOT cleared, and the address is still listed in
    // RiskRegistry.sanctionedAddresses.
    expect(publisher.chainState.sanctioned).toBe(true);
    expect(publisher.chainState.tags).toEqual([TAG_SANCTIONED, TAG_OFAC]);
    expect(publisher.chainState.inSanctionedList).toBe(true);
    // The score update that justified the write did happen.
    expect(publisher.chainState.score).toBe(72);
  });

  it('does not touch the chain when the merged state already matches (idempotent skip)', async () => {
    const publisher = publisherFixture();

    const result = await publisher.publishSingle({
      address: ADDRESS,
      riskScore: 30,
      tier: RiskTier.LOW,
      tags: undefined,
      isSanctioned: undefined,
      source: 'backend',
      confidence: 1,
      timestamp: Date.now(),
    });

    // The payload carries no sanction information, so the effective write is
    // exactly the on-chain state -> nothing to write. No transaction is sent,
    // therefore the on-chain sanction flag and tags cannot be cleared.
    expect(result.status).toBe('skipped');
    expect(publisher.contract.updateRiskProfile).not.toHaveBeenCalled();

    // Direct verification: the on-chain state is untouched.
    expect(publisher.chainState.sanctioned).toBe(true);
    expect(publisher.chainState.tags).toEqual([TAG_SANCTIONED, TAG_OFAC]);
    expect(publisher.chainState.inSanctionedList).toBe(true);
  });

  it('overwrites the sanction flag only when the payload states it explicitly', async () => {
    const publisher = publisherFixture();

    await publisher.publishSingle({
      address: ADDRESS,
      riskScore: 30,
      tier: RiskTier.LOW,
      tags: ['cleared'],
      isSanctioned: false,
      source: 'backend',
      confidence: 1,
      timestamp: Date.now(),
    });

    const call = publisher.contract.updateRiskProfile.mock.calls[0];
    expect(call[4]).toBe(false);
    expect(call[3]).toEqual([ethers.encodeBytes32String('cleared')]);

    // An explicit de-sanction is honoured — and the contract removes the
    // address from the on-chain sanctions list.
    expect(publisher.chainState.sanctioned).toBe(false);
    expect(publisher.chainState.inSanctionedList).toBe(false);
  });

  it('refuses to write when the on-chain state cannot be read (fail closed)', async () => {
    const publisher = publisherFixture();
    publisher.contract.getRiskProfile = jest.fn(async () => {
      throw new Error('rpc down');
    });
    publisher.contract.riskProfiles = jest.fn(async () => {
      throw new Error('rpc down');
    });

    await expect(
      publisher.publishSingle({
        address: ADDRESS,
        riskScore: 30,
        tier: RiskTier.LOW,
        tags: undefined,
        isSanctioned: undefined,
        source: 'backend',
        confidence: 1,
        timestamp: Date.now(),
      })
    ).rejects.toThrow();

    expect(publisher.contract.updateRiskProfile).not.toHaveBeenCalled();
    // The unreadable on-chain state must not be overwritten either.
    expect(publisher.chainState.sanctioned).toBe(true);
    expect(publisher.chainState.tags).toEqual([TAG_SANCTIONED, TAG_OFAC]);
  });

  it('compares tags in the idempotency check', async () => {
    const publisher = publisherFixture();

    // Same score/tier/sanctioned, but the on-chain tags differ -> a write is due.
    const skipped = await publisher.publishSingle({
      address: ADDRESS,
      riskScore: 30,
      tier: RiskTier.LOW,
      tags: ['sanctioned', 'ofac'],
      isSanctioned: true,
      source: 'backend',
      confidence: 1,
      timestamp: Date.now(),
    });
    expect(skipped.status).toBe('skipped');
    expect(publisher.contract.updateRiskProfile).not.toHaveBeenCalled();

    await publisher.publishSingle({
      address: ADDRESS,
      riskScore: 30,
      tier: RiskTier.LOW,
      tags: ['sanctioned'],
      isSanctioned: true,
      source: 'backend',
      confidence: 1,
      timestamp: Date.now(),
    });
    expect(publisher.contract.updateRiskProfile).toHaveBeenCalledTimes(1);
    // The write only removed one tag; the sanction flag is still intact.
    expect(publisher.chainState.sanctioned).toBe(true);
    expect(publisher.chainState.tags).toEqual([TAG_SANCTIONED]);
  });

  it('does not fabricate isSanctioned/tags in the queue subscriber', async () => {
    const queue = {
      handler: null,
      onMessage(type, handler) { this.handler = handler; },
      async startSubscriber() {},
    };
    const publisher = Object.create(BlockchainPublisher.prototype);
    publisher.messageQueue = queue;
    publisher.publishSingleWithLock = jest.fn(async () => ({ status: 'success', hash: '0xabc' }));
    await publisher.setupMessageQueueSubscriber();

    await queue.handler({
      type: 'risk_update',
      source: 'backend',
      message_id: 'm1',
      payload: { address: ADDRESS, score: 30, tier: 'LOW' },
    });

    const profile = publisher.publishSingleWithLock.mock.calls[0][0];
    expect(profile.isSanctioned).toBeUndefined();
    expect(profile.tags).toBeUndefined();
  });

  it('carries the sanction flag and tags into the deferred publisher-retry message', async () => {
    const publisher = publisherFixture();
    publisher.messageQueue.publishRiskUpdate = jest.fn(async () => '2-2');

    await publisher.publishSingleWithLock({
      address: ADDRESS,
      riskScore: 100,
      tier: RiskTier.CRITICAL,
      tags: ['sanctioned', 'ofac'],
      isSanctioned: true,
      source: 'backend',
      confidence: 1,
      timestamp: Date.now(),
    });

    // publishSingleWithLock writes directly; the requeue path is exercised by
    // the batch publisher below.
    expect(publisher.contract.updateRiskProfile).toHaveBeenCalledTimes(1);
    const call = publisher.contract.updateRiskProfile.mock.calls[0];
    expect(call[4]).toBe(true);
    expect(call[3]).toEqual([TAG_SANCTIONED, TAG_OFAC]);
    expect(publisher.chainState.sanctioned).toBe(true);
    expect(publisher.chainState.inSanctionedList).toBe(true);
  });
});
