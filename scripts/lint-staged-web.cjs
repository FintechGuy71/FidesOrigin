'use strict';

// lint-staged passes absolute filenames as separate arguments, without a shell.
// Keep the Web flat config's working directory and avoid Windows .cmd shims.
process.chdir(require('node:path').resolve(__dirname, '../apps/web'));
require('../apps/web/node_modules/eslint/bin/eslint.js');
