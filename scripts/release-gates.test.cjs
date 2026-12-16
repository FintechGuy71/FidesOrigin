'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const workflow = name => readFileSync(join(__dirname, '..', '.github', 'workflows', name + '.yml'), 'utf8');

for (const [name, pkg, prefix] of [
  ['publish-sdk', 'sdk', 'v'],
  ['publish-onchain-sdk', 'on-chain-sdk', 'onchain-v'],
]) {
  test(name + ' verifies the exact version and Git commit inside the GPG step', () => {
    const content = workflow(name);
    const verify = content.split('- name: Verify cryptographic tag signature')[1].split('- name:')[0];
    assert.ok(verify.includes('TAG_NAME="${GITHUB_REF#refs/tags/}"'));
    assert.ok(verify.includes('packages/' + pkg + '/package.json'));
    assert.ok(verify.includes('"' + prefix + '${VERSION}"'));
    assert.match(verify, /git rev-parse .*\^\{commit\}.*GITHUB_SHA/);
    assert.match(verify, /git verify-tag "refs\/tags\/\$TAG_NAME"/);
    assert.ok(content.indexOf('git verify-tag') < content.indexOf('npm publish --access restricted'));
    assert.doesNotMatch(verify, /continue-on-error|\|\| true/);
  });
}

test('joint CI rehearses a local transaction and independently verifies its evidence', () => {
  const ci = workflow('ci');
  assert.match(ci, /node scripts\/rehearse-pilot\.js/);
  assert.match(ci, /node packages\/on-chain-sdk\/scripts\/verify-pilot\.mjs/);
  assert.doesNotMatch(ci, /FIDES_PILOT_VECTOR.*secrets\./);
});
