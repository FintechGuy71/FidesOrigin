import { defineConfig } from 'vitest/config';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';

/**
 * React must be a SINGLE instance during the test run.
 *
 * The SDK sources import 'react', which resolves to the package-local peer
 * copy, while react-dom resolves its own copy — two instances mean the hook
 * dispatcher is null and every hook call throws "Cannot read properties of
 * null (reading 'useState')". Align both on the copy react-dom itself uses.
 *
 * react-dom is only used by the test suite (it is not a runtime dependency of
 * the published package), so the alias is resolved defensively.
 */
const require = createRequire(import.meta.url);

let reactEntry: string | undefined;
try {
  const reactDomEntry = require.resolve('react-dom/client');
  reactEntry = require.resolve('react', { paths: [dirname(reactDomEntry)] });
} catch {
  reactEntry = undefined;
}

export default defineConfig({
  resolve: {
    alias: reactEntry ? [{ find: /^react$/, replacement: reactEntry }] : [],
  },
});
