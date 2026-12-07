#!/usr/bin/env node
// Container/VM entry point: apply migrations, then start the HTTP server.
process.env.MIGRATE_ON_START ??= 'true';
if (process.env.MIGRATE_ON_START === 'true') {
  const { createPool, migrate, closePool } = await import('../lib/db.mjs');
  const pool = createPool();
  try {
    await migrate(pool);
  } finally {
    await closePool(pool);
  }
}
await import('../server.mjs');
