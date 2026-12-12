import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as sdk from './index';

const pkg = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf-8')
) as { version: string };

describe('package entry exports', () => {
  // [P1-1] risk.ts and rules.ts were never re-exported from the package entry,
  // so every documented helper resolved to undefined for consumers.
  it('exports the documented risk helpers', () => {
    expect(typeof sdk.isRisky).toBe('function');
    expect(typeof sdk.isSafe).toBe('function');
    expect(typeof sdk.checkAddress).toBe('function');
    expect(typeof sdk.checkBatchAddresses).toBe('function');
    expect(typeof sdk.getRiskColor).toBe('function');
    expect(typeof sdk.getRiskLabel).toBe('function');
    expect(typeof sdk.filterByRiskLevel).toBe('function');
    expect(typeof sdk.sortByRiskScore).toBe('function');
    expect(typeof sdk.getRiskStatistics).toBe('function');
    expect(typeof sdk.RiskAssessor).toBe('function');
  });

  it('exports the documented rule helpers', () => {
    expect(typeof sdk.RulesManager).toBe('function');
    expect(typeof sdk.RuleBuilder).toBe('function');
    expect(typeof sdk.createRuleBuilder).toBe('function');
    expect(typeof sdk.RuleTemplates).toBe('object');
  });

  it('exports the core client surface', () => {
    expect(typeof sdk.FidesOriginClient).toBe('function');
    expect(typeof sdk.FidesOriginWebSocket).toBe('function');
    expect(typeof sdk.FidesOriginError).toBe('function');
  });

  // [P0-1] The published "./react" entry must be BUILT from src/react/index.ts —
  // the module that implements the documented useRiskCheck(address, options).
  // Pointing tsup back at src/react.ts is exactly the defect that shipped
  // before: the documented hook lived in a file that was never published.
  it('publishes the React entry that implements the documented hook', () => {
    const tsupConfig = readFileSync(new URL('../tsup.config.ts', import.meta.url), 'utf-8');
    expect(tsupConfig).toMatch(/'react\/index':\s*'src\/react\/index\.ts'/);

    const manifest = JSON.parse(
      readFileSync(new URL('../package.json', import.meta.url), 'utf-8')
    ) as {
      exports: {
        './react': { import: { default: string }; require: { default: string } };
      };
    };
    expect(manifest.exports['./react'].import.default).toBe('./dist/react/index.mjs');
    expect(manifest.exports['./react'].require.default).toBe('./dist/react/index.js');

    const reactEntrySource = readFileSync(new URL('./react/index.ts', import.meta.url), 'utf-8');
    expect(reactEntrySource).toMatch(
      /export\s*\{[^}]*\buseRiskCheck\b[^}]*\}\s*from\s*'\.\/useRiskCheck'/
    );
  });

  // [P3-1] The version literal used to drift from package.json (0.2.1 vs 0.3.5).
  it('reports the packaged version', () => {
    expect(sdk.fides.version).toBe(pkg.version);
  });
});
