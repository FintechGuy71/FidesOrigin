import { configDefaults, defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: [resolve(__dirname, './apps/web/test/setupTests.ts')],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'html', 'lcov'],
      reportsDirectory: './coverage',
      thresholds: {
        lines: 80,
        functions: 80,
        branches: 80,
        statements: 80,
      },
      exclude: [
        'node_modules/',
        'test/',
        '**/*.d.ts',
        '**/*.config.*',
        '**/dist/**',
        '**/.next/**',
      ],
    },
    include: ['**/*.{test,spec}.{ts,tsx}'],
    // Browser specs run under Playwright with the exported site and its static server.
    exclude: [...configDefaults.exclude, '**/.next/**', 'apps/web/test/visual/**'],
    mockReset: true,
    restoreMocks: true,
    clearMocks: true,
  },
  resolve: {
    alias: {
      '@': resolve(__dirname, './apps/web'),
      '@fintechguy71/fidesorigin-sdk/react': resolve(__dirname, './packages/sdk/src/react/index.ts'),
      '@fintechguy71/fidesorigin-sdk': resolve(__dirname, './packages/sdk/src/index.ts'),
      react: resolve(__dirname, './node_modules/.pnpm/react@19.2.3/node_modules/react'),
      'react-dom': resolve(__dirname, './node_modules/.pnpm/react-dom@19.2.3_react@19.2.3/node_modules/react-dom'),
    },
  },
});
