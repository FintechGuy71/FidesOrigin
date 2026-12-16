'use strict';

// This offline check can validate a document. It cannot attest ownership, an audit or live permissions.
const fs = require('node:fs');
const path = require('node:path');
const { address, addresses } = require('./lib/governance-state.cjs');

function validate(manifest) {
  const errors = [];
  if (manifest.schema !== 'fidesorigin-governance-migration-v1') errors.push('Unexpected schema');
  if (manifest.network !== 'sepolia' || manifest.chainId !== 11155111)
    errors.push('Only explicit Sepolia plans are accepted');
  if (manifest.confirmedByHardwareOwners !== true)
    errors.push('Hardware-owner verification is not recorded');
  const audit = manifest.externalAudit;
  if (
    typeof audit?.reportUrl !== 'string' ||
    !URL.canParse(audit.reportUrl) ||
    new URL(audit.reportUrl).protocol !== 'https:' ||
    audit.criticalOpen !== 0 ||
    audit.highOpen !== 0
  ) {
    errors.push('Independent audit reference and zero open critical/high findings are required');
  }
  try {
    const signers = addresses(manifest.owners);
    if (signers.length < 3 || signers.includes(address(manifest.safe))) throw new Error();
    if (
      !Number.isSafeInteger(manifest.threshold) ||
      manifest.threshold < 2 ||
      manifest.threshold > signers.length
    ) {
      errors.push('Invalid multisig threshold');
    }
  } catch {
    errors.push('Valid Safe and at least three unique nonzero owners required');
  }
  const stages = [
    'snapshot',
    'safe-ownership-readback',
    'grant-safe',
    'verify-safe',
    'revoke-legacy',
    'final-readback',
  ];
  if (
    !Array.isArray(manifest.steps) ||
    manifest.steps.length !== stages.length ||
    stages.some(
      (stage, i) =>
        manifest.steps[i]?.stage !== stage ||
        manifest.steps[i]?.execute !== false ||
        manifest.steps[i]?.type !== 'safe-multisig-proposal'
    )
  ) {
    errors.push('All six stages must be ordered, unique and unexecuted');
  }
  return errors;
}

let errors;
try {
  errors = validate(JSON.parse(fs.readFileSync(path.resolve(process.argv[2]), 'utf8')));
} catch {
  errors = ['Unreadable migration manifest'];
}
console.log(
  JSON.stringify(
    {
      schema: 'fidesorigin-governance-plan-validation-v2',
      generatedAt: new Date().toISOString(),
      status: errors.length ? 'blocked' : 'review-only',
      transactionSubmitted: false,
      writeAuthorized: false,
      errors,
    },
    null,
    2
  )
);
if (errors.length) process.exitCode = 1;
