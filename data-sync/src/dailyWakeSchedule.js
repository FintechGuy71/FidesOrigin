'use strict';

// The publication target stays fixed at 07:17 UTC. Additional wakes only
// improve the chance of observing a delayed GitHub schedule event. The
// database claim remains the single authority for one live run per UTC day.
const targetMinute = 7 * 60 + 17;
const wakes = Array.from({ length: 8 }, (_, index) => {
  const hour = 7 + index;
  return { cron: `17 ${hour} * * *`, minute: hour * 60 + 17 };
});
const approved = new Set(wakes.map(wake => wake.cron));
const wakeMinutes = new Map(wakes.map(wake => [wake.cron, wake.minute]));

module.exports = { targetMinute, wakes, approved, wakeMinutes };
