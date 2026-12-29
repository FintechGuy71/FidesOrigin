// Compile consumer examples against both built package exports, outside workspace aliases.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const read = path => readFileSync(resolve(root, path), 'utf8').replaceAll('\r\n', '\n');
const dir = mkdtempSync(join(tmpdir(), 'fidesorigin-sdk-docs-'));
const sources = [];
const fences = text => [...text.matchAll(/^```(typescript|ts|tsx)\n([\s\S]*?)^```[ \t]*$/gm)];
function link(name, target) {
  const location = join(dir, 'node_modules', name);
  mkdirSync(dirname(location), { recursive: true });
  symlinkSync(resolve(root, target), location, 'junction');
}
function add(name, contents) {
  sources.push(name);
  writeFileSync(join(dir, name), contents);
}

try {
  const packages = ['sdk', 'on-chain-sdk'].map(name => {
    const pkg = JSON.parse(read(`packages/${name}/package.json`));
    link(pkg.name, `packages/${name}`);
    return pkg;
  });
  link('ethers', 'packages/on-chain-sdk/node_modules/ethers');
  link('react', 'packages/sdk/node_modules/react');
  link('@types', 'apps/web/node_modules/@types');

  const guides = [
    'packages/sdk/README.md', 'packages/sdk/API.md', 'packages/on-chain-sdk/README.md',
    'apps/web/docs/API_REFERENCE.md', 'apps/web/docs/INTEGRATION_GUIDE.md',
  ];
  const examples = ['node.js', 'react.tsx', 'browser.ts', 'website-react.tsx'];
  for (const file of [...guides, 'README-PROTOCOL.md', 'packages/sdk/INSTALL.md',
    ...[...examples, 'browser.html'].map(file => 'packages/sdk/examples/' + file)]) {
    const text = read(file);
    for (const line of text.split('\n').filter(line => /\b(npm install|pnpm add)\b/.test(line))) {
      for (const pkg of packages) {
        if (!line.includes(pkg.name)) continue;
        assert(line.split(/\s+/).includes(pkg.name + '@' + pkg.version) && line.includes('--save-exact'),
          `${file}: expected exact installation of ${pkg.name}@${pkg.version}`);
      }
    }
    if (guides.includes(file)) {
      const blocks = fences(text);
      assert(blocks.length > 0, file + ': missing TypeScript examples');
      add(file.replaceAll('/', '-') + '.mts', blocks.map(match => match[2]).join('\n'));
    }
  }
  for (const name of examples) {
    copyFileSync(resolve(root, 'packages/sdk/examples', name), join(dir, name));
    sources.push(name);
  }

  // The declaration files are also used by editor hovers and completion examples.
  let count = 0;
  const dist = resolve(root, 'packages/sdk/dist');
  for (const file of readdirSync(dist, { recursive: true })) {
    if (!file.endsWith('.d.mts')) continue;
    const declarations = read(join(dist, file)).replace(/^\s*\* ?/gm, '');
    for (const [, language, source] of fences(declarations)) {
      add('package-example-' + ++count + (language === 'tsx' ? '.tsx' : '.mts'), source);
    }
  }
  assert(count > 0, 'No published declaration examples found');
  execFileSync(process.execPath, [
    resolve(root, 'packages/sdk/node_modules/typescript/bin/tsc'), '--strict', '--noEmit',
    '--module', 'NodeNext', '--target', 'ES2022', '--jsx', 'react-jsx', '--allowJs',
    '--checkJs', '--skipLibCheck', ...sources,
  ], { cwd: dir, stdio: 'inherit' });
  console.log(`Verified ${guides.length} guides, ${examples.length} examples and ${count} type declaration examples.`);
} finally {
  rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
}
