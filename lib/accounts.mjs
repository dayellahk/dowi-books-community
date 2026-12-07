// Chart of accounts per organisation. Codes are unique inside an org and account
// types follow the five double-entry classes.

import { validateAccount, LedgerError } from './ledger.mjs';
import { DEFAULT_CHART } from './chart.mjs';

const COLUMNS = 'id, code, name, type, is_active, created_at';

export function mapAccount(row) {
  return { id: row.id, code: row.code, name: row.name, type: row.type, isActive: row.is_active, createdAt: row.created_at };
}

export async function seedDefaultChart(client, orgId) {
  const inserted = [];
  for (const account of DEFAULT_CHART) {
    const { rows } = await client.query(
      `INSERT INTO accounts (org_id, code, name, type) VALUES ($1, $2, $3, $4)
       ON CONFLICT (org_id, code) DO NOTHING
       RETURNING ${COLUMNS}`,
      [orgId, account.code, account.name, account.type],
    );
    if (rows[0]) inserted.push(mapAccount(rows[0]));
  }
  return inserted;
}

export async function listAccounts(db, orgId, { includeInactive = false } = {}) {
  const { rows } = await db.query(
    `SELECT ${COLUMNS} FROM accounts WHERE org_id = $1 ${includeInactive ? '' : 'AND is_active'} ORDER BY code`,
    [orgId],
  );
  return rows.map(mapAccount);
}

export async function accountsById(db, orgId) {
  const map = new Map();
  for (const account of await listAccounts(db, orgId, { includeInactive: true })) map.set(account.id, account);
  return map;
}

export async function createAccount(db, orgId, input = {}) {
  const account = validateAccount(input);
  try {
    const { rows } = await db.query(
      `INSERT INTO accounts (org_id, code, name, type) VALUES ($1, $2, $3, $4) RETURNING ${COLUMNS}`,
      [orgId, account.code, account.name, account.type],
    );
    return mapAccount(rows[0]);
  } catch (error) {
    if (error.code === '23505') throw new LedgerError('DUPLICATE_ACCOUNT_CODE', `Account code ${account.code} already exists`, { code: account.code });
    throw error;
  }
}

export async function updateAccount(db, orgId, accountId, patch = {}) {
  const sets = [];
  const values = [];
  if (patch.name !== undefined) {
    const name = String(patch.name).trim();
    if (!name || name.length > 120) throw new LedgerError('INVALID_ACCOUNT_NAME', 'Account name is required and at most 120 characters');
    values.push(name);
    sets.push(`name = $${values.length}`);
  }
  if (patch.isActive !== undefined) {
    values.push(Boolean(patch.isActive));
    sets.push(`is_active = $${values.length}`);
  }
  if (!sets.length) throw new LedgerError('NOTHING_TO_UPDATE', 'No supported fields were supplied');
  values.push(accountId, orgId);
  const { rows } = await db.query(
    `UPDATE accounts SET ${sets.join(', ')} WHERE id = $${values.length - 1} AND org_id = $${values.length} RETURNING ${COLUMNS}`,
    values,
  );
  if (!rows[0]) throw new LedgerError('ACCOUNT_NOT_FOUND', 'Account not found', { accountId });
  return mapAccount(rows[0]);
}
