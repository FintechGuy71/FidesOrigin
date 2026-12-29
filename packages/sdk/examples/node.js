/**
 * Node.js 22, CommonJS. Configure GitHub Packages as described in ../README.md.
 * npm install @fintechguy71/fidesorigin-sdk@0.6.1 react@19 --save-exact
 * Set FIDESORIGIN_API_URL and FIDESORIGIN_API_KEY on the server.
 * Run node examples/node.js from the SDK directory after building it, or
 * copy this file into a consumer project and run node node.js.
 */
const {
  FidesOriginClient, FidesOriginError, RuleTemplates, fides, isSafe,
} = require('@fintechguy71/fidesorigin-sdk');

const addresses = [
  '0x1111111111111111111111111111111111111111',
  '0x2222222222222222222222222222222222222222',
];

/** @param {import('@fintechguy71/fidesorigin-sdk').AddressRisk} row */
function report(row) {
  // A block can survive an evidence error. Never treat a placeholder zero as a score.
  const unavailable = row.errorCode || row.evaluationStatus === 'invalid'
    || row.evaluationStatus === 'unavailable' || row.risk.level === 'unknown';
  console.log({
    index: row.index,
    address: row.address,
    recordScope: row.recordScope,
    evaluationStatus: row.evaluationStatus,
    errorCode: row.errorCode,
    action: row.screening?.action ?? 'review',
    issuerStatus: row.issuerScreening?.status,
    score: unavailable ? null : row.risk.score,
    confidence: row.risk.confidence,
    flags: row.flags,
    lowRiskScreen: isSafe(row), // A screening result never authorizes a transaction.
  });
}

async function main() {
  const baseUrl = process.env.FIDESORIGIN_API_URL;
  const apiKey = process.env.FIDESORIGIN_API_KEY;
  const hmacSecret = process.env.FIDESORIGIN_HMAC_SECRET;
  if (!baseUrl || !apiKey) {
    console.error('Set FIDESORIGIN_API_URL and FIDESORIGIN_API_KEY before running this example.');
    process.exitCode = 1;
    return;
  }

  const client = new FidesOriginClient({ baseUrl, apiKey, hmacSecret });
  console.log('FidesOrigin SDK', fides.version);
  // Ethereum without a specific asset requests issuer checks for both USDC and USDT.
  report(await fides.checkAddress(addresses[0], apiKey, { baseUrl, chain: 'ethereum', operation: 'screen' }));
  report(await client.checkAddress(addresses[1], { chain: 'sepolia', operation: 'screen' }));

  if (hmacSecret) {
    const batch = await client.checkBatchAddresses({ addresses, chain: 'sepolia', operation: 'screen' });
    batch.results.forEach(report);
    console.log('Batch totals', batch.summary, 'Failed inputs', batch.failed?.length ?? 0);
  } else {
    console.log('Set FIDESORIGIN_HMAC_SECRET to run the signed batch check.');
  }

  // Administrative endpoints require a separate, authorized session.
  const token = process.env.FIDESORIGIN_ADMIN_TOKEN;
  if (token) {
    const admin = new FidesOriginClient({ baseUrl, headers: { Authorization: `Bearer ${token}` } });
    const { total, rules } = await admin.listRules({ page: 1, pageSize: 5 });
    console.log('Active rules', total, rules.map(rule => rule.name));
  }
  console.log('Available rule templates', Object.keys(RuleTemplates));

  const stream = client.createWebSocket({ addresses, subscriptions: ['risk_alert', 'compliance_alert'] });
  stream.on('connect', () => console.log('Monitor connected'));
  stream.on('risk_alert', event => console.log('Risk alert', event.type));
  stream.on('compliance_alert', event => console.log('Compliance alert', event.type));
  stream.on('error', error => console.error('Monitor error', error.code));
  // To start monitoring, await stream.connect() and call stream.disconnect() when finished.
}

main().catch(error => {
  console.error('Request failed', error instanceof FidesOriginError ? error.code : 'Unexpected error');
  process.exitCode = 1;
});
