// Each database test runs inside its own PostgreSQL schema, so the suite can run
// against a shared development database without touching existing data.

import crypto from 'node:crypto';
import pg from 'pg';
import { createPool, migrate } from '../../lib/db.mjs';
import { seedDefaultChart } from '../../lib/accounts.mjs';

export const hasDatabase = Boolean(process.env.DATABASE_URL);

export async function createTestDatabase() {
  if (!hasDatabase) return null;
  const schema = `t_${crypto.randomBytes(6).toString('hex')}`;
  const admin = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await admin.connect();
  await admin.query(`CREATE SCHEMA "${schema}"`);
  const pool = createPool({ connectionString: process.env.DATABASE_URL, searchPath: schema, max: 4 });
  await migrate(pool, { log: () => {} });
  return {
    pool,
    schema,
    async close() {
      await pool.end().catch(() => {});
      await admin.query(`DROP SCHEMA "${schema}" CASCADE`).catch(() => {});
      await admin.end().catch(() => {});
    },
  };
}

export async function createOrg(pool, { name = 'Test Co', currency = 'HKD', email = null } = {}) {
  const mail = email || `owner-${crypto.randomBytes(4).toString('hex')}@example.com`;
  const user = (await pool.query(
    'INSERT INTO users (email, pass_hash) VALUES ($1, $2) RETURNING id',
    [mail, 'scrypt$test$test'],
  )).rows[0];
  const org = (await pool.query(
    'INSERT INTO orgs (name, base_currency) VALUES ($1, $2) RETURNING id, name, base_currency',
    [name, currency],
  )).rows[0];
  await pool.query('INSERT INTO memberships (org_id, user_id, role) VALUES ($1, $2, $3)', [org.id, user.id, 'owner']);
  const client = await pool.connect();
  try {
    await seedDefaultChart(client, org.id);
  } finally {
    client.release();
  }
  const accounts = (await pool.query('SELECT id, code, name, type FROM accounts WHERE org_id = $1 ORDER BY code', [org.id])).rows;
  const byCode = new Map(accounts.map((account) => [account.code, account]));
  return { orgId: org.id, org, userId: user.id, accounts, byCode };
}
