'use strict';

const { PrismaClient } = require('@prisma/client');
const { databaseURL } = require('./databaseURL');

function createPrismaClient(options = {}) {
  const url = databaseURL(process.env.DATABASE_URL);
  let adapter;
  if (url.startsWith('file:')) {
    const { PrismaLibSql } = require('@prisma/adapter-libsql');
    // Match the existing SQLite DateTime storage used by Prisma 5.
    adapter = new PrismaLibSql({ url }, { timestampFormat: 'unixepoch-ms' });
  } else {
    const { PrismaPg } = require('@prisma/adapter-pg');
    const schema = new URL(url).searchParams.get('schema');
    if (schema && !/^[a-zA-Z_][a-zA-Z_0-9]*$/.test(schema)) throw new Error('Invalid PostgreSQL schema name');
    adapter = new PrismaPg({ connectionString: url }, schema ? { schema } : undefined);
  }
  return new PrismaClient({ ...options, adapter });
}

module.exports = { createPrismaClient };
