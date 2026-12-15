'use strict';

const { checkPublic } = require('./verify-daily-runtime');
const { requireBackend } = require('./push-to-backend-db');

async function preflight(publicCheck = checkPublic, backend = requireBackend) {
  if ((await publicCheck()).pass !== true) throw Error('Unexpected public risk samples');
  await backend();
}

if (require.main === module) {
  preflight()
    .then(() => console.log('Public samples and database role verified.'))
    .catch(() => {
      console.error('Live dependencies unavailable. No transaction requested.');
      process.exitCode = 1;
    });
}
module.exports = { preflight };
