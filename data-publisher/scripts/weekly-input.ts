/** Prepare a transient, keyless handoff for the Sepolia weekly preview. */
import { writeFileSync } from 'node:fs';
import { getAddress, ZeroAddress } from 'ethers';
import { AddressEnricher } from '../src/address-enricher';
import { FATFCollector } from '../src/fatf-collector';
import { VALID_UNTIL } from '../src/fatf-lists';
import { collectWeeklyIssue } from '../src/weekly-issue';
import { OpenSanctionsCollector } from '../src/opensanctions-collector';

async function main(): Promise<void> {
  if (process.env.FATF_READ_ONLY !== 'true') throw new Error('Expected read-only collection');
  const [lists, { entries, evidence }] = await Promise.all([
    Date.now() < Date.parse(VALID_UNTIL)
      ? new FATFCollector({ useFallback: false }).collectOnline()
      : collectWeeklyIssue(),
    new OpenSanctionsCollector({ timeout: 180_000 }).collectVerifiedFTM(),
  ]);
  const verification = lists[0]?.verification;
  if (!verification || !lists.every(row => row.onlineVerified)) throw new Error('Unverified FATF data');
  const rows = [...new AddressEnricher().enrich(entries, lists).values()]
    .filter(row => /^0x[0-9a-f]{40}$/.test(row.address))
    .sort((a, b) => a.address < b.address ? -1 : a.address > b.address ? 1 : 0)
    .map(row => {
      const address = getAddress(row.address);
      if (address === ZeroAddress || row.source !== 'OpenSanctions-OFAC-SDN' || !row.onlineVerified ||
          !row.fatfLevel) throw new Error('Invalid OFAC jurisdiction');
      // Exclude names and other identifying metadata from both calldata and audit artifacts.
      // Preserve ambiguous risk signals locally. A null country is never actionable.
      return { address, iso2: row.iso2 ?? null, level: row.iso2 ? row.fatfLevel : 'none' };
    });
  if (!rows.some(row => row.iso2) || rows.length !== new Set(rows.map(row => row.address)).size) {
    throw new Error('Empty, unresolved or duplicate OFAC input');
  }
  writeFileSync(process.argv[2], JSON.stringify({ onlineVerified: true, verification, ofac: evidence, rows }),
    { flag: 'wx', mode: 0o600 });
  console.log('Verified FATF input', verification.source, verification.asOf, rows.length);
}

main().catch(() => {
  console.error('Cannot prepare verified FATF jurisdictions');
  process.exitCode = 1;
});
