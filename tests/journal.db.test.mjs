// PostgreSQL integration tests. Skipped (not failed) when DATABASE_URL is unset,
// so `npm test` still works on a laptop without a database. CI always sets it.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { hasDatabase, createTestDatabase, createOrg } from './helpers/db.mjs';
import { postJournalEntry, getJournalEntry, listJournalEntries, trialBalanceReport, deleteJournalEntry } from '../lib/journal.mjs';
import { listAccounts, updateAccount } from '../lib/accounts.mjs';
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

test('deactivating an account refuses new postings but keeps its history', { skip }, async () => {
  const rent = org.byCode.get('6100');
  const before = await trialBalanceReport(db.pool, org.orgId);
  const beforeDebit = before.rows.find((row) => row.code === '6100')?.debitMinor ?? 0;

  const posted = await postJournalEntry(db.pool, {
    orgId: org.orgId,
    entry: {
      date: '2026-04-01',
      memo: 'Extra rent before closing the account',
      lines: [
        { accountId: rent.id, side: 'debit', amount: '25.00' },
        { accountId: org.byCode.get('1010').id, side: 'credit', amount: '25.00' },
      ],
    },
  });

  const deactivated = await updateAccount(db.pool, org.orgId, rent.id, { isActive: false });
  assert.equal(deactivated.isActive, false);

  // New postings are refused...
  await assert.rejects(
    postJournalEntry(db.pool, {
      orgId: org.orgId,
      entry: {
        date: '2026-04-02',
        memo: 'Must not land on a closed account',
        lines: [
          { accountId: rent.id, side: 'debit', amount: '10.00' },
          { accountId: org.byCode.get('1010').id, side: 'credit', amount: '10.00' },
        ],
      },
    }),
    (error) => error.code === 'INACTIVE_ACCOUNT',
  );

  // ...while the history is untouched and still reported.
  const stillThere = await getJournalEntry(db.pool, org.orgId, posted.entry.id);
  assert.equal(stillThere.lines[0].amountMinor, 2500);
  const after = await trialBalanceReport(db.pool, org.orgId);
  const row = after.rows.find((candidate) => candidate.code === '6100');
  assert.ok(row, 'an inactive account still appears in the trial balance');
  assert.equal(row.debitMinor, beforeDebit + 2500);
  const active = await listAccounts(db.pool, org.orgId);
  assert.equal(active.some((account) => account.code === '6100'), false, 'the picker hides closed accounts');
  const all = await listAccounts(db.pool, org.orgId, { includeInactive: true });
  assert.equal(all.some((account) => account.code === '6100'), true);

  await updateAccount(db.pool, org.orgId, rent.id, { isActive: true });
});

test('deleting an entry removes it and leaves an audit row with the removed totals', { skip }, async () => {
  const posted = await postJournalEntry(db.pool, {
    orgId: org.orgId,
    userId: org.userId,
    entry: {
      date: '2026-04-03',
      memo: 'Posted by mistake',
      reference: 'MISTAKE-1',
      lines: [
        { accountId: org.byCode.get('1010').id, side: 'debit', amount: '10.00' },
        { accountId: org.byCode.get('4100').id, side: 'credit', amount: '10.00' },
      ],
    },
  });

  const result = await deleteJournalEntry(db.pool, { orgId: org.orgId, entryId: posted.entry.id, actorId: org.userId });
  assert.equal(result.entryNo, posted.entry.entryNo);
  assert.ok(result.auditId);

  await assert.rejects(
    getJournalEntry(db.pool, org.orgId, posted.entry.id),
    (error) => error.code === 'ENTRY_NOT_FOUND',
  );
  const { rows: lines } = await db.pool.query('SELECT 1 FROM journal_lines WHERE entry_id = $1', [posted.entry.id]);
  assert.equal(lines.length, 0, 'child lines are removed with the entry');

  const { rows: audits } = await db.pool.query(
    `SELECT actor_id, entity, entity_id, detail
       FROM audit_log
      WHERE org_id = $1 AND action = 'journal_entry.deleted' AND entity_id = $2`,
    [org.orgId, posted.entry.id],
  );
  assert.equal(audits.length, 1);
  assert.equal(audits[0].actor_id, org.userId);
  assert.equal(audits[0].entity, 'journal_entry');
  assert.equal(audits[0].detail.entryNo, posted.entry.entryNo);
  assert.equal(audits[0].detail.memo, 'Posted by mistake');
  assert.equal(audits[0].detail.debitMinor, 1000);
  assert.equal(audits[0].detail.creditMinor, 1000);
});

test('deleting another organisation\'s entry is refused and leaves it intact', { skip }, async () => {
  const posted = await postJournalEntry(db.pool, {
    orgId: otherOrg.orgId,
    entry: {
      date: '2026-04-04',
      memo: 'Other tenant books',
      lines: [
        { accountId: otherOrg.byCode.get('1010').id, side: 'debit', amount: '5.00' },
        { accountId: otherOrg.byCode.get('4000').id, side: 'credit', amount: '5.00' },
      ],
    },
  });
  await assert.rejects(
    deleteJournalEntry(db.pool, { orgId: org.orgId, entryId: posted.entry.id, actorId: org.userId }),
    (error) => error.code === 'ENTRY_NOT_FOUND',
  );
  const still = await getJournalEntry(db.pool, otherOrg.orgId, posted.entry.id);
  assert.equal(still.id, posted.entry.id);
  const { rows } = await db.pool.query(
    "SELECT count(*)::int AS n FROM audit_log WHERE org_id = $1 AND entity_id = $2 AND action = 'journal_entry.deleted'",
    [org.orgId, posted.entry.id],
  );
  assert.equal(rows[0].n, 0, 'a refused delete writes no audit row');
});

test('the database still refuses to leave a live entry unbalanced', { skip }, async () => {
  const posted = await postJournalEntry(db.pool, {
    orgId: org.orgId,
    entry: {
      date: '2026-04-05',
      memo: 'Trigger still guards line edits',
      lines: [
        { accountId: org.byCode.get('1010').id, side: 'debit', amount: '7.00' },
        { accountId: org.byCode.get('4100').id, side: 'credit', amount: '7.00' },
      ],
    },
  });
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      "DELETE FROM journal_lines WHERE entry_id = $1 AND side = 'credit'",
      [posted.entry.id],
    );
    await client.query('COMMIT');
    assert.fail('removing one side of a live entry must be rejected at COMMIT');
  } catch (error) {
    assert.match(String(error.message), /unbalanced|no postings/);
    await client.query('ROLLBACK').catch(() => {});
  } finally {
    client.release();
  }
});

test('the report rejects an impossible as-of date and reports its currency', { skip }, async () => {
  await assert.rejects(
    trialBalanceReport(db.pool, org.orgId, { asOf: '2026-02-30' }),
    (error) => error.code === 'INVALID_DATE',
  );
  const report = await trialBalanceReport(db.pool, org.orgId, { asOf: '2026-04-30' });
  assert.equal(report.asOf, '2026-04-30');
  assert.equal(report.currency, 'HKD');
});
