'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(__dirname, '..');

// These commits, stashes and worktrees must stay in a disposable, unrelated repo.
function run(cwd, command, args, { fails = false, minimalPath = false } = {}) {
  const env = { ...process.env };
  for (const name of Object.keys(env)) {
    if (/^(GIT_|HUSKY$)/i.test(name)) delete env[name];
    if (minimalPath && /^path$/i.test(name)) delete env[name];
  }
  // User startup files may disable hooks or add Node back to a GUI's PATH.
  env.XDG_CONFIG_HOME = path.join(cwd, '.test-config');
  env.GIT_CONFIG_GLOBAL = path.join(env.XDG_CONFIG_HOME, 'gitconfig');
  if (minimalPath) env.PATH = path.join(process.env.SystemRoot, 'System32');
  const result = spawnSync(command, args, { cwd, env, encoding: 'utf8', timeout: 60000 });
  if (result.error) throw result.error;
  const output = result.stdout + result.stderr;
  assert.equal(result.status, fails ? 1 : 0, output);
  return output;
}

function install(cwd) {
  for (const dir of ['node_modules', 'apps/web/node_modules']) {
    fs.symlinkSync(path.join(root, dir), path.join(cwd, dir), 'junction');
  }
  run(cwd, process.execPath, ['node_modules/husky/bin.js']);
  assert.equal(run(cwd, 'git', ['config', '--get', 'core.hooksPath']).trim(), '.husky/_');
  assert.ok(fs.existsSync(path.join(cwd, '.husky/_/pre-commit')));
}

test('real Husky commits format staged paths in a Windows-compatible worktree', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fo hooks '));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const repo = path.join(tmp, 'primary');
  const linked = path.join(tmp, '第二 工作树');
  fs.mkdirSync(repo);
  const git = (...args) => run(repo, 'git', args);
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Hook Test');
  git('config', 'user.email', 'hooks@example.invalid');
  git('config', 'commit.gpgSign', 'false');
  git('config', 'core.autocrlf', 'false');
  // POSIX symlinks don't match directory-only ignore patterns.
  fs.writeFileSync(path.join(repo, '.gitignore'), 'node_modules\n');
  for (const file of [
    '.gitattributes',
    '.husky/pre-commit',
    'scripts/pre-commit',
    'scripts/lint-staged-web.cjs',
    'package.json',
    '.prettierrc',
    '.prettierignore',
    'apps/web/eslint.config.mjs',
  ]) {
    fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    fs.copyFileSync(path.join(root, file), path.join(repo, file));
  }
  install(repo);
  git('add', '.');
  assert.equal(git('ls-files', '--', 'node_modules', 'apps/web/node_modules'), '');
  assert.match(git('commit', '-m', 'initial configuration'), /Pre-commit security checks passed/);

  git('config', 'core.autocrlf', 'true');
  git('worktree', 'add', '-q', '--detach', linked, 'HEAD');
  install(linked);
  const local = (...args) => run(linked, 'git', args);
  function stage(file, contents) {
    const filename = path.join(linked, file);
    fs.mkdirSync(path.dirname(filename), { recursive: true });
    fs.writeFileSync(filename, contents);
    local('add', '--', file);
  }

  await t.test('linked checkout with autocrlf, subdirectory invocation and Unicode paths', () => {
    for (const file of ['.husky/pre-commit', 'scripts/pre-commit']) {
      assert.doesNotMatch(fs.readFileSync(path.join(linked, file), 'utf8'), /\r/);
    }
    const file = '路径 with spaces & more.json';
    stage(file, '{"ok":true}');
    const output = run(path.join(linked, 'apps/web'), 'git', ['commit', '-m', 'format json']);
    assert.match(output, /Pre-commit security checks passed/);
    assert.equal(local('show', 'HEAD:' + file), '{ "ok": true }\n');
  });

  await t.test('Web ESLint applies fixes before Prettier', () => {
    const web = 'apps/web/脚本 & fix.ts';
    stage(web, 'var answer:number=42;\nexport {answer};\n');
    local('commit', '-m', 'apply web lint and format');
    assert.equal(local('show', 'HEAD:' + web), 'const answer: number = 42;\nexport { answer };\n');
  });

  if (process.platform === 'win32') {
    await t.test('Windows Git without Node in PATH uses only the local fallback', () => {
      const gitExe = run(linked, 'where.exe', ['git.exe']).split(/\r?\n/)[0];
      stage('gui.json', '{"gui":true}');
      const args = ['commit', '-m', 'GUI client'];
      const error = run(linked, gitExe, args, { minimalPath: true, fails: true });
      assert.match(error, /Node.js unavailable/);
      local('config', '--local', 'fidesorigin.nodeDir', path.dirname(process.execPath));
      run(linked, gitExe, args, { minimalPath: true });
      assert.equal(local('show', 'HEAD:gui.json'), '{ "gui": true }\n');
    });
  }

  await t.test('Solidity parser is available for staged contracts', () => {
    const contract = 'apps/contracts/Sample contract.sol';
    stage(contract, 'contract Sample{uint256 public n;}');
    local('commit', '-m', 'format solidity');
    assert.equal(
      local('show', 'HEAD:' + contract),
      'contract Sample {\n    uint256 public n;\n}\n'
    );
  });

  await t.test('partial staging keeps the local edit out of the commit', () => {
    const file = 'partial.md';
    const staged = '#   Title\n\nA\n\nB\n\nC\n\nD\n';
    stage(file, staged);
    fs.appendFileSync(path.join(linked, file), '\nLocal note\n');
    stage('配置 文件/.env.example', 'EXAMPLE=placeholder\n');
    stage('config.yml', 'sample:    true\n');
    local('commit', '-m', 'format just the index');
    assert.equal(local('show', 'HEAD:' + file), staged.replace('#   ', '# '));
    assert.equal(local('show', 'HEAD:config.yml'), 'sample: true\n');
    assert.match(local('diff', '--', file), /\+Local note/);
    assert.equal(local('stash', 'list'), '');
  });

  function reject(file, contents, message) {
    stage(file, contents);
    fs.appendFileSync(path.join(linked, '.gitignore'), '# Unstaged edit\n');
    const head = local('rev-parse', 'HEAD');
    const index = local('write-tree');
    const output = run(linked, 'git', ['commit', '-m', 'must fail'], { fails: true });
    assert.match(output, message);
    assert.equal(local('rev-parse', 'HEAD'), head);
    assert.equal(local('write-tree'), index);
    assert.match(local('diff', '--', '.gitignore'), /\+# Unstaged edit/);
    assert.equal(local('stash', 'list'), '');
    local('restore', '--staged', '--', file);
    local('restore', '--worktree', '--', '.gitignore');
  }

  await t.test('guard rejects Unicode .env paths and staged secret patterns', () => {
    reject(
      '配置 文件/.env.local',
      'EXAMPLE=placeholder\n',
      /SECURITY ERROR: Attempting to commit \.env/
    );
    reject('test key.txt', 'password=' + 'X'.repeat(24), /Potential secret detected/);
    reject('测试 data.json', JSON.stringify({ value: '0x' + '0'.repeat(64) }), /Potential EVM/);
  });

  await t.test('ESLint and Prettier errors block commits without losing edits', () => {
    reject('apps/web/invalid file.ts', 'export const broken = ;\n', /Parsing error/);
    reject('invalid.json', '{"broken":', /SyntaxError/);
  });

  await t.test('unreadable staged blobs block the hook', () => {
    const file = 'unreadable.txt';
    const missing = '1'.repeat(local('rev-parse', 'HEAD').trim().length);
    local('update-index', '--add', '--cacheinfo', '100644', missing, file);
    try {
      const output = run(linked, 'git', ['hook', 'run', 'pre-commit'], { fails: true });
      assert.match(output, /Cannot scan staged file/);
    } finally {
      local('restore', '--staged', '--', file);
    }
  });

  await t.test('missing dependencies or guard fail closed', () => {
    fs.unlinkSync(path.join(linked, 'node_modules'));
    reject('test.json', '{}', /lint-staged.*pnpm install/);
    fs.unlinkSync(path.join(linked, 'scripts/pre-commit'));
    reject('test.json', '{}', /scripts\/pre-commit/);
  });
});
