'use strict';

function parseSubscriptionId(value) {
  const subscriptionId = typeof value === 'string' ? value.trim() : '';
  if (!/^[1-9][0-9]*$/.test(subscriptionId)) {
    throw new Error('CHAINLINK_SUBSCRIPTION_ID must be a real positive integer; zero and placeholders are forbidden');
  }
  if (BigInt(subscriptionId) > 2n ** 64n - 1n) {
    throw new Error('CHAINLINK_SUBSCRIPTION_ID exceeds uint64');
  }
  return subscriptionId;
}

module.exports = { parseSubscriptionId };
