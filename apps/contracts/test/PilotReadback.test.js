require('./hardhat-v3.cjs');
const assert = require('node:assert/strict');
const { ethers, upgrades, network } = require('hardhat');
const { deployPilot, rehearsePilot } = require('../scripts/lib/pilot.cjs');
const { readPilotSnapshot } = require('../scripts/lib/pilot-readback.cjs');

describe('Pilot evidence against the isolated node', function () {
  let pilot, wire;
  before(async function () {
    pilot = await deployPilot({ ethers, upgrades, network });
    const report = await rehearsePilot(pilot);
    wire = JSON.parse(JSON.stringify(report, (_, v) => (typeof v === 'bigint' ? String(v) : v)));
    // Historical authority must not silently move to current state.
    await (await pilot.asset.connect(pilot.governor).revokeIssuer()).wait();
  });

  it('reads historical issuer, quorum, eligibility and balances at the actual block', async function () {
    const checked = await readPilotSnapshot(pilot, wire);
    assert.equal(checked.issuer, pilot.issuer.address);
    assert.equal(checked.blockHash, wire.receipt.blockHash);
    assert.equal(checked.fromRevision, wire.fromRevision);
    assert.equal(checked.toRevision, wire.toRevision);
    assert.equal(checked.paused, false);
    assert.deepEqual(
      checked.witnesses,
      pilot.witnesses.map((w) => w.address)
    );
    assert.notEqual(await pilot.asset.issuer(), checked.issuer);
  });

  it('refuses readback when either pinned height changes before completion', async function () {
    const chain = pilot.governor.provider;
    for (const changeAt of [wire.receipt.blockNumber, wire.receipt.blockNumber - 1]) {
      let reads = 0;
      const reader = {
        getNetwork: () => chain.getNetwork(),
        getTransaction: (hash) => chain.getTransaction(hash),
        getTransactionReceipt: (hash) => chain.getTransactionReceipt(hash),
        async getBlock(number) {
          const block = await chain.getBlock(number);
          if (number === changeAt && ++reads > 1) return { hash: ethers.ZeroHash };
          return block;
        },
      };
      await assert.rejects(
        readPilotSnapshot({ ...pilot, governor: { provider: reader } }, wire),
        /Invalid local pilot evidence/
      );
      assert.equal(reads, 2);
    }
  });

  it('rejects substituted receipts, inputs and consistent but invented balances', async function () {
    for (const alter of [
      (v) => {
        v.chainId = 1;
      },
      (v) => {
        v.receipt.blockNumber++;
      },
      (v) => {
        v.receipt.logs[0].data = '0x';
      },
      (v) => {
        v.calldata += '00';
      },
      (v) => {
        v.before.payer = '2000';
        v.after.payer = '1900';
      },
      (v) => {
        v.intent.issuer = pilot.receiver.address;
      },
      (v) => {
        v.release.policyVersion = '3';
      },
      (v) => {
        v.witnesses[1] = pilot.receiver.address;
      },
      (v) => {
        v.toRevision = '99';
      },
    ]) {
      const copy = structuredClone(wire);
      alter(copy);
      await assert.rejects(readPilotSnapshot(pilot, copy), /Invalid local pilot evidence/);
    }
  });
});
