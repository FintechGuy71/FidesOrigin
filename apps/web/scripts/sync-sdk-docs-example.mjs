import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const webRoot = fileURLToPath(new URL('../', import.meta.url));
const repoRoot = path.resolve(webRoot, '../..');
const sourcePath = path.join(repoRoot, 'packages/sdk/examples/website-react.tsx');
const targetPath = path.join(webRoot, 'components/legacy/pages/docs-sdk-react-example.ts');
const source = fs.readFileSync(sourcePath, 'utf8').replace(/\r\n/g, '\n').trim()
  .replace("../src/react/index", "@fintechguy71/fidesorigin-sdk/react");
const generated = `/* Generated from packages/sdk/examples/website-react.tsx. Run scripts/sync-sdk-docs-example.mjs after editing the source. */\nexport const WEBSITE_REACT_EXAMPLE = ${JSON.stringify(source)};\n`;

if (process.argv.includes('--check')) {
  const actual = (fs.existsSync(targetPath) ? fs.readFileSync(targetPath, 'utf8') : '').replace(/\r\n/g, '\n');
  if (actual !== generated) {
    console.error('SDK website example is stale. Run node scripts/sync-sdk-docs-example.mjs and commit the generated file.');
    process.exit(1);
  }
  console.log('SDK website example matches the compiled SDK source.');
} else {
  fs.writeFileSync(targetPath, generated, 'utf8');
  console.log(`Generated ${path.relative(webRoot, targetPath)} from the compiled SDK example.`);
}
