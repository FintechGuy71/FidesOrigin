// [AUDIT 2026-12-07] dist/esm 下的 .js 是 ESM 语法，但根 package.json 没有
// "type": "module"，Node 会按 CommonJS 解析它们 —— import 该路径直接 SyntaxError。
// 在 dist/esm 里补一份 {"type":"module"} 让 Node 正确识别。
const fs = require('fs');
const path = require('path');

const dir = path.join(__dirname, '..', 'dist', 'esm');
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(
  path.join(dir, 'package.json'),
  JSON.stringify({ type: 'module' }, null, 2) + '\n',
  'utf8'
);
console.log('wrote dist/esm/package.json');
