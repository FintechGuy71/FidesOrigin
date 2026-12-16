'use strict';

const { checkPublic } = require('./verify-daily-runtime');
const { requireBackend } = require('./push-to-backend-db');

async function preflight(publicCheck = checkPublic, backend = requireBackend) {
  const { previous, prepared } = await backend();
  const snapshot = previous && {
    block_number: Number(previous.block_number), block_hash: previous.block_hash,
  };
  const check = await publicCheck({
    preflight: true, release: previous, snapshot, pending: Boolean(prepared?.length),
  });
  if (check.pass !== true) throw Error('Unexpected public screening evidence');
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
