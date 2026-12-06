require('./hardhat-v3.cjs');
const { expect } = require('chai');
const { ethers } = require('hardhat');

describe('Hardhat 3 compatibility smoke test', function () {
  it('creates the connected ethers object before fixtures', async function () {
    const signers = await ethers.getSigners();
    expect(signers.length).to.be.greaterThan(0);
    expect(ethers.Wallet.createRandom().address).to.match(/^0x[0-9a-fA-F]{40}$/);
    expect(await ethers.provider.getBlockNumber()).to.be.a('number');
  });
});
