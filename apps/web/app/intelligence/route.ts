import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// Emit one self-contained out/intelligence document. No React shell, telemetry
// or snapshot data is shipped on the site's other routes.
export const dynamic = 'force-static';

export function GET() {
  const template = readFileSync(resolve('../../ops/intelligence/viewer.html'), 'utf8');
  const loader = readFileSync(resolve('app/intelligence/load.js'), 'utf8');
  const proofs = readFileSync(resolve('lib/issuer-proofs.mjs'), 'utf8').replace(/^export /gm, '');
  if (template.split('/*__WEB__*/').length !== 2 || !template.includes("default-src 'none';")) {
    throw new Error('Missing intelligence viewer hooks');
  }
  const html = template
    .replace("default-src 'none';", "default-src 'none'; connect-src 'self';")
    .replace('/*__WEB__*/', () => `(() => {\n${proofs}\n${loader}\n})();`);
  return new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
}
