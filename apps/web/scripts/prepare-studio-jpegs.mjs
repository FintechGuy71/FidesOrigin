// Offline encoding only. Public JPEGs are checked in so deploys need no image service.
// Run from apps/web after changing a studio render. The brand directory is never read.
import {createRequire} from 'node:module';
import {readdir, writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';

const require = createRequire(import.meta.url);
const sharp = createRequire(require.resolve('next/package.json'))('sharp');
const studio = fileURLToPath(new URL('../public/studio/', import.meta.url));
const names = (await readdir(studio)).filter(name => /^[a-z0-9-]+\.avif$/.test(name) && name !== 'engine.avif');
if (!names.includes('engine-840.avif')) throw new Error('Missing responsive poster');
sharp.concurrency(2);
let bytes = 0;
for (const name of names) {
  const image = sharp(join(studio, name));
  const {width, height, hasAlpha} = await image.metadata();
  const poster = name === 'engine-840.avif';
  if (hasAlpha || (poster ? width !== 840 || height !== 660 : width * 3 !== height * 4)) {
    throw new Error('Check dimensions and transparency before encoding ' + name);
  }
  const jpeg = await image.jpeg({quality: poster ? 72 : 82, mozjpeg: true}).toBuffer();
  await writeFile(join(studio, name.replace(/\.avif$/, '.jpg')), jpeg);
  bytes += jpeg.length;
}
console.log('Studio JPEGs:', names.length, 'bytes:', bytes);
