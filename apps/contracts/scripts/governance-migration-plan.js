// Validate an off-chain migration manifest; never loads keys or sends a transaction.
const fs = require('fs');
const path = require('path');
const { ethers } = require('ethers');

const manifestPath = process.argv[2];
if (!manifestPath) throw new Error('Usage: node governance-migration-plan.js <manifest.json>');
const manifest = JSON.parse(fs.readFileSync(path.resolve(manifestPath), 'utf8'));
const errors = [];
if (manifest.schema !== 'fidesorigin-governance-migration-v1') errors.push('Unexpected schema');
if (manifest.network !== 'sepolia' || manifest.chainId !== 11155111) errors.push('Only explicit Sepolia plans are accepted');
if (manifest.confirmedByHardwareOwners !== true) errors.push('Hardware-owner verification is not recorded');
if (!manifest.externalAudit || !manifest.externalAudit.reportUrl || manifest.externalAudit.criticalOpen !== 0 || manifest.externalAudit.highOpen !== 0) errors.push('Independent audit and zero open critical/high findings are required');
if (!Array.isArray(manifest.owners) || manifest.owners.length < 3 || manifest.owners.some(value => !ethers.isAddress(value))) errors.push('At least three valid owner addresses are required');
if (!ethers.isAddress(manifest.safe)) errors.push('Valid Safe address required');
if (!Number.isInteger(manifest.threshold) || manifest.threshold < 2 || manifest.threshold > (manifest.owners || []).length) errors.push('Invalid multisig threshold');
if (!Array.isArray(manifest.steps) || !manifest.steps.length) errors.push('Migration steps are required');
const requiredStages = ['snapshot', 'safe-ownership-readback', 'grant-safe', 'verify-safe', 'revoke-legacy', 'final-readback'];
for (const stage of requiredStages) if (!manifest.steps?.some(step => step.stage === stage)) errors.push(`Missing stage: ${stage}`);
if (manifest.steps?.some(step => step.execute !== false || step.type !== 'safe-multisig-proposal')) errors.push('Every write must remain an unexecuted Safe proposal');
const report = { schema: 'fidesorigin-governance-plan-validation-v1', generatedAt: new Date().toISOString(), status: errors.length ? 'blocked' : 'ready-for-human-signing', transactionSubmitted: false, errors };
console.log(JSON.stringify(report, null, 2));
if (errors.length) process.exit(1);
