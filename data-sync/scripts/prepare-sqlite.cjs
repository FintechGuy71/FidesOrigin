'use strict';

// Create only a missing SQLite file before an explicit local migration.
// Prisma validate/generate must remain side-effect free for database files.
const fs = require('node:fs');
const path = require('node:path');
const { databaseURL } = require('../src/utils/databaseURL');
require('dotenv').config({ quiet: true });
const url = databaseURL(process.env.DATABASE_URL);
if (!url.startsWith('file:')) throw new Error('Use db:migrate:prod:pg for PostgreSQL');
const file = url.slice(5).split('?')[0];
if (!path.isAbsolute(file)) throw new Error('A persistent SQLite file is required');
fs.mkdirSync(path.dirname(file), { recursive: true });
try {
  fs.closeSync(fs.openSync(file, 'wx', 0o600));
} catch (error) {
  if (error.code !== 'EEXIST' || !fs.statSync(file).isFile()) throw error;
}
