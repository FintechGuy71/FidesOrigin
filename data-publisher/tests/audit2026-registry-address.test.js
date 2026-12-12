/**
 * Audit 2026-12-10 - built-in contract address fallbacks vs the address registry.
 *
 * packages/config/deployments.json declares itself the only source of contract addresses and
 * marks networks.<network>.deprecated as historical addresses kept for provenance only, which
 * new code must not reference. The container image cannot read the registry at runtime, so
 * data-publisher keeps a built-in fallback. These tests pin it to the registry so that a
 * redeployment or a registry update cannot silently leave the fallback pointing at a dead
 * contract.
 */
const fs = require('fs');
const path = require('path');

const REGISTRY_PATH = path.resolve(__dirname, '..', '..', 'packages', 'config', 'deployments.json');
const SRC_DIR = path.resolve(__dirname, '..', 'src');
const ADDRESS_RE = /0x[0-9a-fA-F]{40}/g;

function listSourceFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listSourceFiles(full));
    else if (entry.isFile() && full.endsWith('.ts')) out.push(full);
  }
  return out;
}

describe('built-in address fallbacks stay in sync with packages/config/deployments.json', () => {
  const registry = JSON.parse(fs.readFileSync(REGISTRY_PATH, 'utf8'));
  const sepolia = registry.networks.sepolia;
  const deprecatedByAddress = new Map(
    Object.entries(sepolia.deprecated)
      .filter(([, value]) => typeof value === 'string')
      .map(([key, value]) => [value.toLowerCase(), key])
  );

  test('the FATF RiskRegistry fallback is the current address', () => {
    const source = fs.readFileSync(path.join(SRC_DIR, 'fatf-publisher.ts'), 'utf8');
    const match = source.match(/FALLBACK_RISK_REGISTRY_ADDRESS\s*=\s*'(0x[0-9a-fA-F]{40})'/);
    expect(match).not.toBeNull();
    expect(match[1]).toBe(sepolia.current.RiskRegistry);
  });

  test('no source file references a deprecated address', () => {
    const offenders = [];
    for (const file of listSourceFiles(SRC_DIR)) {
      const lines = fs.readFileSync(file, 'utf8').split('\n');
      for (let i = 0; i < lines.length; i++) {
        const hits = lines[i].match(ADDRESS_RE) || [];
        for (const hit of hits) {
          const key = deprecatedByAddress.get(hit.toLowerCase());
          if (key) {
            offenders.push(path.relative(SRC_DIR, file) + ':' + (i + 1) + ' ' + hit + ' [' + key + ']');
          }
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});
