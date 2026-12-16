#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { verifyPilotEvidence } from '../dist/index.mjs';

const [evidenceFile, snapshotFile, ...extra] = process.argv.slice(2);
const load = path => JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
if (!evidenceFile || extra.length) {
  console.error('Usage: fides-verify-pilot <evidence.json> [independent-snapshot.json]');
  process.exitCode = 2;
} else {
  try {
    const snapshot = snapshotFile ? load(snapshotFile) : undefined;
    const report = verifyPilotEvidence(load(evidenceFile), { snapshot });
    console.log(JSON.stringify(report, null, 2));
    if (!report.consistent) process.exitCode = 1;
  } catch {
    console.error('Cannot read the local evidence or snapshot as UTF-8 JSON.');
    process.exitCode = 2;
  }
}
