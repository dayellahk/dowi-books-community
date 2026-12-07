#!/usr/bin/env node
// Applies db/migrations/*.sql in order. Safe to run repeatedly.
import { createPool, migrate, closePool } from '../lib/db.mjs';

const pool = createPool();
try {
  const ran = await migrate(pool);
  console.log(`[migrate] ${ran.length ? `applied ${ran.join(', ')}` : 'nothing to do'}`);
} catch (error) {
  console.error('[migrate] failed:', error.message);
  process.exitCode = 1;
} finally {
  await closePool(pool);
}
