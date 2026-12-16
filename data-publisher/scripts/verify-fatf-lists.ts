// Standalone verification. The public list reader imports no publisher
// configuration, credentials, RPC, storage or transaction code.
import { fatfSnapshot, verifyFATFLists } from '../src/fatf-lists';

async function main(): Promise<void> {
  const verification = await verifyFATFLists();
  const rows = fatfSnapshot();
  console.log(JSON.stringify({
    onlineVerified: true,
    verification,
    blacklist: rows.filter(row => row.listType === 'blacklist').map(row => row.iso2),
    greylist: rows.filter(row => row.listType === 'greylist').map(row => row.iso2),
  }, null, 2));
}

main().catch((err: Error) => {
  console.error(JSON.stringify({ onlineVerified: false, error: err.message }));
  process.exitCode = 1;
});
