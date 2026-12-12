'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('daily sync skips the on-chain runtime verification in --dry-run', () => {
  const script = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'daily-sync.js'), 'utf8');

  // [AUDIT FIX 2026-12-08 P1] dry-run 时链上什么都没推，verifyDailyRuntime 会拿未推送的
  // root 去和链上比对，必然失败并让 main() 以 exit 1 结束 —— --dry-run 永远不可能成功。
  assert.match(script, /if \(dryRun\) \{[\s\S]{0,400}?\} else \{[\s\S]{0,200}?verifyDailyRuntime/);
  assert.match(script, /skipped: true/);
  assert.match(script, /reason: 'dry-run: nothing was pushed on-chain/);
});
