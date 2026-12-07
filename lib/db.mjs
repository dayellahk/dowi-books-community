// PostgreSQL access: one pool, a small migration runner, and a transaction helper.
// `pg` is the only runtime dependency of this project.

import pg from 'pg';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(new URL('../package.json', import.meta.url)));
export const MIGRATIONS_DIR = path.join(ROOT, 'db', 'migrations');

// Amounts are bigint in PostgreSQL. Keep them as JS numbers, and leave the raw
// string in place if a value would lose precision.
// Keep DATE as the plain text PostgreSQL sends, so a date never shifts by a day
// because of the server time zone.
pg.types.setTypeParser(1082, (value) => value);

pg.types.setTypeParser(20, (value) => {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : value;
});

export function databaseURL(env = process.env) {
  const url = env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set');
  return url;
}

export function createPool(options = {}) {
  const env = options.env || process.env;
  const pool = new pg.Pool({
    connectionString: options.connectionString || databaseURL(env),
    max: Number(options.max || env.PG_POOL_MAX || 10),
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    application_name: 'dowi-books',
    ...(options.searchPath ? { options: `-c search_path=${options.searchPath}` } : {}),
  });
  pool.on('error', (error) => {
    console.error('[db] idle client error:', error.message);
  });
  return pool;
}

export async function withTransaction(pool, work) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // connection already broken; the original error is the useful one
    }
    throw error;
  } finally {
    client.release();
  }
}

export async function migrate(pool, { dir = MIGRATIONS_DIR, log = console.log } = {}) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      name       text PRIMARY KEY,
      applied_at timestamptz NOT NULL DEFAULT now()
    )`);
  const files = (await fs.readdir(dir)).filter((name) => name.endsWith('.sql')).sort();
  const applied = new Set((await pool.query('SELECT name FROM schema_migrations')).rows.map((row) => row.name));
  const ran = [];
  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = await fs.readFile(path.join(dir, file), 'utf8');
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(sql);
      await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [file]);
      await client.query('COMMIT');
      ran.push(file);
      log(`[db] applied ${file}`);
    } catch (error) {
      await client.query('ROLLBACK');
      error.message = `${file}: ${error.message}`;
      throw error;
    } finally {
      client.release();
    }
  }
  if (!ran.length) log('[db] schema up to date');
  return ran;
}

export async function closePool(pool) {
  await pool.end();
}
