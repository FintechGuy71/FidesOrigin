#!/usr/bin/env bash
# Only the signed publisher calls this after npm view confirms the exact version.
set -euo pipefail
case "${1:-}" in
  sdk) package='@fintechguy71/fidesorigin-sdk' ;;
  on-chain-sdk) package='@fintechguy71/on-chain-sdk' ;;
  *) exit 2 ;;
esac
version="$(node -p "require('./packages/$1/package.json').version")"
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ && -n "${NODE_AUTH_TOKEN:-}" ]]
# The disposable runner removes its temp directory at job completion.
cd "$(mktemp -d "${RUNNER_TEMP:?}/sdk-consumer.XXXXXXXX")"
printf '%s\n' '{"private":true}' > package.json
printf '%s\n' '@fintechguy71:registry=https://npm.pkg.github.com' \
  '//npm.pkg.github.com/:_authToken=${NODE_AUTH_TOKEN}' > .npmrc
npm install --prefer-online --ignore-scripts --no-audit --no-fund --no-package-lock --no-save \
  "$package@$version" react@19
unset NODE_AUTH_TOKEN
node --input-type=module - "$package" "$version" <<'JS'
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
const require = createRequire(import.meta.url);
const [name, version] = process.argv.slice(2);
assert.equal(JSON.parse(readFileSync(`node_modules/${name}/package.json`, 'utf8')).version, version);
const onChain = name.endsWith('/on-chain-sdk');
const entry = onChain ? 'verifyPilotEvidence' : 'verifyScreeningDigest';
for (const sdk of [require(name), await import(name)]) assert.equal(typeof sdk[entry], 'function');
if (onChain) {
  for (const sdk of [require(name), await import(name)]) {
    assert.equal(typeof sdk.FidesOriginSDK.prototype.getIssuerRestriction, 'function');
    assert.equal(typeof sdk.FidesOriginSDK.prototype.precheckIssuerTransfer, 'function');
  }
  require.resolve('./node_modules/' + name + '/scripts/verify-issuer.mjs');
} else {
  assert.equal(require(name).fides.version, version);
  for (const m of [require(name + '/react'), await import(name + '/react')]) {
    assert.equal(typeof m.useRiskCheck, 'function');
    assert.equal(typeof m.useBatchRiskCheck, 'function');
  }
}
console.log('Verified package from the registry:', name, version);
JS
