#!/usr/bin/env node
// Creates a demo organisation with a chart of accounts and a few journal entries.
// Safe to run more than once: it exits early when the demo user already exists.

import { createPool, withTransaction, closePool } from '../lib/db.mjs';
import { hashPassword } from '../lib/auth.mjs';
import { seedDefaultChart } from '../lib/accounts.mjs';
import { postJournalEntry } from '../lib/journal.mjs';

const DEMO_EMAIL = process.env.SEED_EMAIL || 'demo@example.com';
const DEMO_PASS = process.env.SEED_PASSWORD || 'demo-pass-1234';

const pool = createPool();
try {
  const existing = await pool.query('SELECT id FROM users WHERE lower(email) = $1', [DEMO_EMAIL]);
  if (existing.rowCount) {
    console.log(`[seed] ${DEMO_EMAIL} already exists; nothing to do`);
    process.exit(0);
  }

  const passHash = await hashPassword(DEMO_PASS);
  const { orgId, userId } = await withTransaction(pool, async (client) => {
    const user = (await client.query(
      'INSERT INTO users (email, pass_hash, display_name) VALUES ($1, $2, $3) RETURNING id',
      [DEMO_EMAIL, passHash, 'Demo Owner'],
    )).rows[0];
    const org = (await client.query(
      "INSERT INTO orgs (name, base_currency) VALUES ('Demo Trading Co', 'HKD') RETURNING id",
    )).rows[0];
    await client.query('INSERT INTO memberships (org_id, user_id, role) VALUES ($1, $2, $3)', [org.id, user.id, 'owner']);
    await seedDefaultChart(client, org.id);
    return { orgId: org.id, userId: user.id };
  });

  const accounts = (await pool.query('SELECT id, code FROM accounts WHERE org_id = $1', [orgId])).rows;
  const byCode = new Map(accounts.map((row) => [row.code, row.id]));
  const line = (code, side, amount) => ({ accountId: byCode.get(code), side, amount });

  const entries = [
    { date: '2026-01-02', memo: 'Owner capital', lines: [line('1010', 'debit', '50000.00'), line('3000', 'credit', '50000.00')] },
    { date: '2026-01-10', memo: 'Consulting invoice 001', reference: 'INV-001', lines: [line('1100', 'debit', '12000.00'), line('4100', 'credit', '12000.00')] },
    { date: '2026-01-15', memo: 'January rent', lines: [line('6100', 'debit', '9000.00'), line('1010', 'credit', '9000.00')] },
    { date: '2026-01-20', memo: 'Software subscriptions', lines: [line('6300', 'debit', '480.00'), line('1010', 'credit', '480.00')] },
    { date: '2026-01-28', memo: 'Customer payment INV-001', reference: 'INV-001', lines: [line('1010', 'debit', '12000.00'), line('1100', 'credit', '12000.00')] },
  ];
  for (const entry of entries) await postJournalEntry(pool, { orgId, userId, entry });

  console.log(`[seed] created demo user ${DEMO_EMAIL} with ${entries.length} journal entries`);
  console.log('[seed] password is the documented demo default; set SEED_PASSWORD before running to choose your own');
} catch (error) {
  console.error('[seed] failed:', error.message);
  process.exitCode = 1;
} finally {
  await closePool(pool);
}
