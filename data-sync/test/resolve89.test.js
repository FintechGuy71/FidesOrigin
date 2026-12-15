'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { context, sequence } = require('../scripts/resolve-cut-89');
test('only one attempt on the pinned base, repository, actor, main and time window', (t) => {
  const repo = 'FintechGuy71/FidesOrigin';
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-15T17:00:00Z') });
  const e = {
    GITHUB_REPOSITORY: repo,
    GITHUB_EVENT_NAME: 'push',
    GITHUB_REF: 'refs/heads/main',
    GITHUB_WORKFLOW_REF: repo + '/.github/workflows/sepolia-89.yml@refs/heads/main',
    GITHUB_RUN_ATTEMPT: '1',
    GITHUB_ACTOR: 'FintechGuy71',
    PRIOR_MAIN: 'de0f647460f35461ed6af34c5d052d875132c769',
  };
  context(e);
  for (const k of Object.keys(e)) assert.throws(() => context({ ...e, [k]: 'unexpected' }));
  t.mock.timers.setTime(Date.parse('2026-12-15T22:00:00Z'));
  assert.throws(() => context(e));
});
test('any uncertain result or divergent snapshot stops before the second send', async () => {
  for (const fail of ['prepare', 'send', 'confirm', 'verify', 'disagree', 'none']) {
    const events = [];
    const step = (label, result) => {
      events.push(label);
      if (label === fail) throw Error('stop');
      return result;
    };
    const execution = sequence(
      (i) => step('prepare', { tx: i, snapshot: [1] }),
      (i) => step('send', i),
      () => step('confirm', { block: 9 }),
      () => step('verify', { snapshot: [fail === 'disagree' ? 2 : 1] })
    );
    if (fail === 'none') {
      await execution;
      assert.deepEqual(events, [
        'prepare',
        'send',
        'confirm',
        'verify',
        'prepare',
        'send',
        'confirm',
        'verify',
      ]);
    } else {
      await assert.rejects(execution);
      assert.ok(events.filter((e) => e === 'send').length <= 1);
    }
  }
});
