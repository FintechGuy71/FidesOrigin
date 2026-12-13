'use strict';

require('dotenv').config({ quiet: true });
const { defineConfig } = require('prisma/config');
const { databaseURL } = require('./src/utils/databaseURL');

// Keep generation and schema validation offline. No fallback database for migrations.
const url = process.env.DATABASE_URL;
const shadow = process.env.MIGRATION_SHADOW_DATABASE_URL;
module.exports = defineConfig({
  schema: /^postgres(ql)?:\/\//.test(url || '') ? 'prisma/postgres/schema.prisma' : 'prisma/schema.prisma',
  ...(url ? {
    datasource: {
      url: databaseURL(url),
      ...(shadow ? { shadowDatabaseUrl: databaseURL(shadow) } : {}),
    },
  } : {}),
});
