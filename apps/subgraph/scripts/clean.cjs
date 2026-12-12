#!/usr/bin/env node
/**
 * [P3-3 FIX] 跨平台清理 build/ 与 generated/。
 *
 * 原 package.json 的 clean 脚本是 `rm -rf build generated` —— POSIX shell 命令，
 * npm 在 Windows 上默认用 cmd.exe 执行该脚本 → 直接报错（PowerShell 需
 * Remove-Item -Recurse -Force）。改为调用本脚本（纯 Node fs.rmSync），
 * 不引入 rimraf 等新依赖。
 */
'use strict';

const fs = require('fs');
const path = require('path');

const SUBGRAPH_DIR = path.join(__dirname, '..');
const TARGETS = ['build', 'generated'];

for (const name of TARGETS) {
  const target = path.join(SUBGRAPH_DIR, name);
  try {
    fs.rmSync(target, { recursive: true, force: true });
    console.log('removed ' + name);
  } catch (err) {
    console.error(
      'failed to remove ' + name + ': ' + (err && err.message ? err.message : String(err))
    );
    process.exitCode = 1;
  }
}
