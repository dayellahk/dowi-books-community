// Journal entry persistence. Validation is shared with lib/ledger.mjs; the database
// repeats the balance check at COMMIT, so a bug here cannot corrupt the books.

import { validateEntry, validateDate, LedgerError } from './ledger.mjs';

// Deleting a posted entry destroys history, so only an owner may do it. The API
// enforces the same list; keeping it here makes the rule testable and reusable.
export const ENTRY_DELETE_ROLES = Object.freeze(['owner']);

function mapLine(row) {
  return { lineNo: row.line_no, accountId: row.account_id, side: row.side, amountMinor: row.amount_minor, description: row.description };
}

export function mapEntry(row, lines = []) {
  return {
    id: row.id,
    entryNo: row.entry_no,
    date: typeof row.entry_date === 'string' ? row.entry_date : row.entry_date.toISOString().slice(0, 10),
    memo: row.memo,
    currency: String(row.currency).trim(),
    reference: row.reference,
    clientRef: row.client_ref,
    source: row.source,
    createdAt: row.created_at,
    lines: lines.map(mapLine),
  };
}

export async function postJournalEntry(pool, { orgId, userId = null, entry = {}, source = 'manual', clientRef = null }) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // Serialise entry numbering per organisation for the duration of the insert.
    const { rows: orgRows } = await client.query('SELECT id, base_currency FROM orgs WHERE id = $1 FOR UPDATE', [orgId]);
    const org = orgRows[0];
    if (!org) throw new LedgerError('ORG_NOT_FOUND', 'Organisation not found', { orgId });

    const currency = String(entry.currency || org.base_currency).trim().toUpperCase();
    if (currency !== String(org.base_currency).trim()) {
      throw new LedgerError('UNSUPPORTED_CURRENCY', `Entries must use the organisation base currency (${String(org.base_currency).trim()})`, { currency });
    }

    if (clientRef) {
      const { rows: existing } = await client.query(
        'SELECT id FROM journal_entries WHERE org_id = $1 AND client_ref = $2',
        [orgId, clientRef],
      );
      if (existing[0]) {
        const entryRow = await loadEntry(client, orgId, existing[0].id);
        await client.query('COMMIT');
        return { entry: entryRow, created: false };
      }
    }

    const { rows: accountRows } = await client.query(
      'SELECT id, code, name, type, is_active FROM accounts WHERE org_id = $1',
      [orgId],
    );
    const accounts = accountRows.map((row) => ({ id: row.id, code: row.code, name: row.name, type: row.type, isActive: row.is_active }));
    const normalized = validateEntry({ ...entry, currency }, { accounts });

    const { rows: numberRows } = await client.query(
      'SELECT COALESCE(MAX(entry_no), 0) + 1 AS next FROM journal_entries WHERE org_id = $1',
      [orgId],
    );
    const entryNo = numberRows[0].next;

    const { rows: inserted } = await client.query(
      `INSERT INTO journal_entries (org_id, entry_no, entry_date, memo, currency, reference, client_ref, source, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *`,
      [orgId, entryNo, normalized.date, normalized.memo, normalized.currency, normalized.reference, clientRef, source, userId],
    );
    const record = inserted[0];

    for (const line of normalized.lines) {
      await client.query(
        `INSERT INTO journal_lines (entry_id, org_id, line_no, account_id, side, amount_minor, description)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [record.id, orgId, line.lineNo, line.accountId, line.side, line.amountMinor, line.description],
      );
    }

    await client.query(
      `INSERT INTO audit_log (org_id, actor_id, action, entity, entity_id, detail)
       VALUES ($1, $2, 'journal_entry.posted', 'journal_entry', $3, $4)`,
      [orgId, userId, record.id, JSON.stringify({ entryNo, date: normalized.date, currency: normalized.currency })],
    );

    await client.query('COMMIT');
    return {
      entry: {
        id: record.id,
        entryNo: record.entry_no,
        date: normalized.date,
        memo: normalized.memo,
        currency: normalized.currency,
        reference: normalized.reference,
        clientRef,
        source: record.source,
        createdAt: record.created_at,
        lines: normalized.lines,
      },
      created: true,
    };
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // keep the original error
    }
    if (error.code === '23505' && String(error.constraint || '').includes('client_ref')) {
      throw new LedgerError('DUPLICATE_CLIENT_REF', 'An entry with this clientRef already exists', { clientRef });
    }
    if (error.code === '23514' && /unbalanced|no postings/.test(error.message)) {
      throw new LedgerError('UNBALANCED_ENTRY', 'The database rejected an unbalanced entry');
    }
    throw error;
  } finally {
    client.release();
  }
}

async function loadEntry(db, orgId, entryId) {
  const { rows } = await db.query('SELECT * FROM journal_entries WHERE id = $1 AND org_id = $2', [entryId, orgId]);
  if (!rows[0]) throw new LedgerError('ENTRY_NOT_FOUND', 'Journal entry not found', { entryId });
  const { rows: lines } = await db.query('SELECT * FROM journal_lines WHERE entry_id = $1 ORDER BY line_no', [entryId]);
  return mapEntry(rows[0], lines);
}

export async function getJournalEntry(db, orgId, entryId) {
  return loadEntry(db, orgId, entryId);
}

export async function listJournalEntries(db, orgId, { limit = 50, offset = 0, from = null, to = null } = {}) {
  const capped = Math.min(Math.max(Number(limit) || 50, 1), 200);
  const skip = Math.max(Number(offset) || 0, 0);
  const { rows } = await db.query(
    `SELECT * FROM journal_entries
      WHERE org_id = $1
        AND ($2::date IS NULL OR entry_date >= $2::date)
        AND ($3::date IS NULL OR entry_date <= $3::date)
      ORDER BY entry_date DESC, entry_no DESC
      LIMIT $4 OFFSET $5`,
    [orgId, from, to, capped, skip],
  );
  if (!rows.length) return [];
  const ids = rows.map((row) => row.id);
  const { rows: lines } = await db.query('SELECT * FROM journal_lines WHERE entry_id = ANY($1::uuid[]) ORDER BY line_no', [ids]);
  const grouped = new Map();
  for (const line of lines) {
    if (!grouped.has(line.entry_id)) grouped.set(line.entry_id, []);
    grouped.get(line.entry_id).push(line);
  }
  return rows.map((row) => mapEntry(row, grouped.get(row.id) || []));
}

// Deletes an entry and its lines in one transaction, after writing the audit row.
// The audit row is the only surviving record of what was removed, so it carries a
// snapshot of the header and the totals.
export async function deleteJournalEntry(pool, { orgId, entryId, actorId = null }) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      'SELECT * FROM journal_entries WHERE id = $1 AND org_id = $2 FOR UPDATE',
      [entryId, orgId],
    );
    const entry = rows[0];
    if (!entry) throw new LedgerError('ENTRY_NOT_FOUND', 'Journal entry not found', { entryId });

    const { rows: lines } = await client.query(
      'SELECT side, amount_minor FROM journal_lines WHERE entry_id = $1 AND org_id = $2',
      [entryId, orgId],
    );
    let debitMinor = 0;
    let creditMinor = 0;
    for (const line of lines) {
      if (line.side === 'debit') debitMinor += Number(line.amount_minor);
      else creditMinor += Number(line.amount_minor);
    }

    const detail = {
      entryNo: entry.entry_no,
      date: typeof entry.entry_date === 'string' ? entry.entry_date : entry.entry_date.toISOString().slice(0, 10),
      memo: entry.memo,
      currency: String(entry.currency).trim(),
      reference: entry.reference,
      clientRef: entry.client_ref,
      source: entry.source,
      lineCount: lines.length,
      debitMinor,
      creditMinor,
    };

    const { rows: audit } = await client.query(
      `INSERT INTO audit_log (org_id, actor_id, action, entity, entity_id, detail)
       VALUES ($1, $2, 'journal_entry.deleted', 'journal_entry', $3, $4)
       RETURNING id`,
      [orgId, actorId, entryId, JSON.stringify(detail)],
    );
    await client.query('DELETE FROM journal_entries WHERE id = $1 AND org_id = $2', [entryId, orgId]);
    await client.query('COMMIT');
    return { id: entryId, entryNo: entry.entry_no, auditId: audit[0].id, detail };
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // the original error is the useful one
    }
    throw error;
  } finally {
    client.release();
  }
}

// Trial balance as of a date, in the organisation base currency.
export async function trialBalanceReport(db, orgId, { asOf = null } = {}) {
  const asOfDate = asOf === null || asOf === undefined || asOf === '' ? null : validateDate(asOf);
  const { rows: orgRows } = await db.query('SELECT base_currency FROM orgs WHERE id = $1', [orgId]);
  const currency = String(orgRows[0]?.base_currency || 'HKD').trim();
  const { rows } = await db.query(
    `SELECT a.id, a.code, a.name, a.type,
            COALESCE(SUM(l.amount_minor) FILTER (WHERE l.side = 'debit'), 0)::bigint AS debit_minor,
            COALESCE(SUM(l.amount_minor) FILTER (WHERE l.side = 'credit'), 0)::bigint AS credit_minor
       FROM accounts a
       LEFT JOIN (
            SELECT l.account_id, l.side, l.amount_minor
              FROM journal_lines l
              JOIN journal_entries e ON e.id = l.entry_id
             WHERE l.org_id = $1 AND ($2::date IS NULL OR e.entry_date <= $2::date)
       ) l ON l.account_id = a.id
      WHERE a.org_id = $1
      GROUP BY a.id, a.code, a.name, a.type
      ORDER BY a.code`,
    [orgId, asOfDate],
  );
  const accounts = rows.map((row) => ({
    accountId: row.id,
    code: row.code,
    name: row.name,
    type: row.type,
    debitMinor: Number(row.debit_minor),
    creditMinor: Number(row.credit_minor),
    balanceMinor: Number(row.debit_minor) - Number(row.credit_minor),
  }));
  const debitTotal = accounts.reduce((sum, row) => sum + row.debitMinor, 0);
  const creditTotal = accounts.reduce((sum, row) => sum + row.creditMinor, 0);
  return { asOf: asOfDate, currency, rows: accounts, debitTotal, creditTotal, balanced: debitTotal === creditTotal, difference: debitTotal - creditTotal };
}
