// PostgreSQL integration tests. Skipped (not failed) when DATABASE_URL is unset,
// so `npm test` still works on a laptop without a database. CI always sets it.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { hasDatabase, createTestDatabase, createOrg } from './helpers/db.mjs';
import { postJournalEntry, listJournalEntries, trialBalanceReport } from '../lib/journal.mjs';
import { LedgerError, trialBalance } from '../lib/ledger.mjs';

const skip = hasDatabase ? false : 'DATABASE_URL is not set';
let db;
let org;
let otherOrg;

before(async () => {
  if (!hasDatabase) return;
  db = await createTestDatabase();
  org = await createOrg(db.pool, { name: 'Ledger Co' });
  otherOrg = await createOrg(db.pool, { name: 'Other Co' });
});

after(async () => {
  if (db) await db.close();
});

test('posts a balanced entry and reads it back', { skip }, async () => {
  const result = await postJournalEntry(db.pool, {
    orgId: org.orgId,
    userId: org.userId,
    entry: {
      date: '2026-01-15',
      memo: 'Invoice 001',
      reference: 'INV-001',
      lines: [
        { accountId: org.byCode.get('1100').id, side: 'debit', amount: '1250.00' },
        { accountId: org.byCode.get('4000').id, side: 'credit', amount: '1250.00' },
      ],
    },
  });
  assert.equal(result.created, true);
  assert.equal(result.entry.entryNo, 1);
  assert.equal(result.entry.date, '2026-01-15');
  assert.equal(result.entry.lines.length, 2);
  assert.equal(result.entry.lines[0].amountMinor, 125000);

  const entries = await listJournalEntries(db.pool, org.orgId);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].memo, 'Invoice 001');
});

test('rejects an unbalanced entry and stores nothing', { skip }, async () => {
  await assert.rejects(
    postJournalEntry(db.pool, {
      orgId: org.orgId,
      entry: {
        date: '2026-01-16',
        memo: 'Broken',
        lines: [
          { accountId: org.byCode.get('1100').id, side: 'debit', amount: '100.00' },
          { accountId: org.byCode.get('4000').id, side: 'credit', amount: '99.00' },
        ],
      },
    }),
    (error) => error instanceof LedgerError && error.code === 'UNBALANCED_ENTRY',
  );
  const { rows } = await db.pool.query('SELECT count(*)::int AS n FROM journal_entries WHERE org_id = $1', [org.orgId]);
  assert.equal(rows[0].n, 1, 'the rejected entry must not be stored');
});

test('the database itself refuses an unbalanced entry written around the repository', { skip }, async () => {
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    const entry = (await client.query(
      `INSERT INTO journal_entries (org_id, entry_no, entry_date, memo, currency)
       VALUES ($1, 99, '2026-02-01', 'Direct insert', 'HKD') RETURNING id`,
      [org.orgId],
    )).rows[0];
    await client.query(
      `INSERT INTO journal_lines (entry_id, org_id, line_no, account_id, side, amount_minor)
       VALUES ($1, $2, 1, $3, 'debit', 500), ($1, $2, 2, $4, 'credit', 400)`,
      [entry.id, org.orgId, org.byCode.get('1100').id, org.byCode.get('4000').id],
    );
    await client.query('COMMIT');
    assert.fail('the deferred balance trigger should have rejected this commit');
  } catch (error) {
    assert.match(String(error.message), /unbalanced|no postings/);
    await client.query('ROLLBACK').catch(() => {});
  } finally {
    client.release();
  }
});

test('trial balance from the database matches the pure calculation', { skip }, async () => {
  await postJournalEntry(db.pool, {
    orgId: org.orgId,
    entry: {
      date: '2026-01-31',
      memo: 'Rent',
      lines: [
        { accountId: org.byCode.get('6100').id, side: 'debit', amount: '400.00' },
        { accountId: org.byCode.get('1010').id, side: 'credit', amount: '400.00' },
      ],
    },
  });
  const report = await trialBalanceReport(db.pool, org.orgId);
  assert.equal(report.balanced, true);
  assert.equal(report.difference, 0);
  const rent = report.rows.find((row) => row.code === '6100');
  assert.equal(rent.debitMinor, 40000);

  const entries = await listJournalEntries(db.pool, org.orgId);
  const pure = trialBalance(org.accounts, entries.map((entry) => ({ lines: entry.lines })));
  assert.deepEqual(pure.rows.map((row) => [row.code, row.balanceMinor]), report.rows.map((row) => [row.code, row.balanceMinor]));
});

test('clientRef makes posting idempotent', { skip }, async () => {
  const payload = {
    orgId: org.orgId,
    clientRef: 'import-row-7',
    entry: {
      date: '2026-03-01',
      memo: 'Imported twice',
      lines: [
        { accountId: org.byCode.get('1010').id, side: 'debit', amount: '10.00' },
        { accountId: org.byCode.get('4100').id, side: 'credit', amount: '10.00' },
      ],
    },
  };
  const first = await postJournalEntry(db.pool, payload);
  const second = await postJournalEntry(db.pool, payload);
  assert.equal(first.created, true);
  assert.equal(second.created, false);
  assert.equal(first.entry.id, second.entry.id);
  const { rows } = await db.pool.query('SELECT count(*)::int AS n FROM journal_entries WHERE org_id = $1 AND client_ref = $2', [org.orgId, 'import-row-7']);
  assert.equal(rows[0].n, 1);
});

test('entries are isolated per organisation', { skip }, async () => {
  const report = await trialBalanceReport(db.pool, otherOrg.orgId);
  assert.equal(report.debitTotal, 0);
  assert.equal(report.creditTotal, 0);
  assert.equal((await listJournalEntries(db.pool, otherOrg.orgId)).length, 0);
});

test('rejects an unknown account id', { skip }, async () => {
  await assert.rejects(
    postJournalEntry(db.pool, {
      orgId: org.orgId,
      entry: {
        date: '2026-03-02',
        lines: [
          { accountId: '00000000-0000-0000-0000-000000000000', side: 'debit', amount: '1.00' },
          { accountId: org.byCode.get('4000').id, side: 'credit', amount: '1.00' },
        ],
      },
    }),
    (error) => error.code === 'UNKNOWN_ACCOUNT',
  );
});

test('rejects a currency other than the organisation base currency', { skip }, async () => {
  await assert.rejects(
    postJournalEntry(db.pool, {
      orgId: org.orgId,
      entry: {
        date: '2026-03-03',
        currency: 'USD',
        lines: [
          { accountId: org.byCode.get('1010').id, side: 'debit', amount: '1.00' },
          { accountId: org.byCode.get('4000').id, side: 'credit', amount: '1.00' },
        ],
      },
    }),
    (error) => error.code === 'UNSUPPORTED_CURRENCY',
  );
});
