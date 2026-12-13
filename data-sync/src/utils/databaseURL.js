'use strict';

const path = require('node:path');

function databaseURL(value) {
  if (typeof value !== 'string' || !value) throw new Error('DATABASE_URL is required');
  if (/^postgres(ql)?:\/\//.test(value)) return value;
  if (!value.startsWith('file:')) throw new Error('Expected a SQLite file or PostgreSQL URL');
  const [filename, ...query] = value.slice(5).split('?');
  if (!filename) throw new Error('Missing SQLite file path');
  // Prisma 5 resolved relative paths from prisma/schema.prisma, not process.cwd().
  if (filename === ':memory:' || path.isAbsolute(filename)) return value;
  const absolute = path.resolve(__dirname, '../../prisma', filename).replace(/\\/g, '/');
  return 'file:' + [absolute, ...query].join('?');
}

module.exports = { databaseURL };
