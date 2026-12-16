'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { turboArgs } = require('./turbo-run.cjs');
const { execFileSync } = require('node:child_process');
const path = require('node:path');

test('the production revision invalidates cached website HTML', () => {
  const root = path.resolve(__dirname, '..');
  const cli = path.join(root, 'node_modules', 'turbo', 'bin', 'turbo');
  function webHash(revision) {
    const raw = execFileSync(process.execPath, [cli, 'run', 'build', '--filter=@fidesorigin/web', '--dry=json'], {
      cwd: root,
      env: { ...process.env, VERCEL_GIT_COMMIT_SHA: revision, TURBO_TELEMETRY_DISABLED: '1' },
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
    });
    const task = JSON.parse(raw).tasks.find(t => t.taskId === '@fidesorigin/web#build');
    assert.ok(task?.hash);
    return task.hash;
  }
  assert.notEqual(webHash('1'.repeat(40)), webHash('2'.repeat(40)));
});

test('turbo launcher preserves strict mode on Linux CI', () => {
  assert.deepEqual(turboArgs('build', ['--filter=web'], 'linux', undefined), ['run', 'build', '--filter=web']);
});

test('turbo launcher enables compatibility only for the Electron Windows runtime', () => {
  assert.deepEqual(turboArgs('test', [], 'win32', '1'), ['run', 'test', '--env-mode=loose']);
  assert.deepEqual(turboArgs('test', [], 'win32', ''), ['run', 'test']);
});

test('turbo launcher rejects invalid or missing tasks', () => {
  assert.throws(() => turboArgs('', [], 'linux'), /Invalid Turbo task/);
  assert.throws(() => turboArgs('../bad', [], 'linux'), /Invalid Turbo task/);
});
