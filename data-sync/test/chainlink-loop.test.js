'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { ChainlinkFunctionsAutomation } = require('../chainlink-automation');

test('chainlink cron deduplicates starts and skips overlapping ticks', async () => {
  const automation = Object.create(ChainlinkFunctionsAutomation.prototype);
  let calls = 0;
  let finishSlow;
  automation.requestSanctionsUpdate = async () => {
    calls++;
    if (calls === 2) await new Promise(resolve => { finishSlow = resolve; });
  };
  const timer = await automation.startCron(20);
  assert.equal(await automation.startCron(20), timer);
  await new Promise(resolve => setTimeout(resolve, 65));
  assert.equal(calls, 2);
  automation.stopCron();
  finishSlow();
  await new Promise(resolve => setImmediate(resolve));
});

test('fulfillment polling validates bounds and returns immediately when fulfilled', async () => {
  const automation = Object.create(ChainlinkFunctionsAutomation.prototype);
  automation.isRequestFulfilled = async () => true;
  assert.equal(await automation.waitForFulfillment('0x' + '11'.repeat(32), 100, 10), true);
  await assert.rejects(() => automation.waitForFulfillment('id', -1, 10), /timeoutMs/);
  await assert.rejects(() => automation.waitForFulfillment('id', 10, 0), /pollIntervalMs/);
});
