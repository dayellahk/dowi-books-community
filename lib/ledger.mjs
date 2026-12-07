// Double-entry ledger core. Pure functions only: no database, no HTTP, no clock.
// Every write path runs an entry through validateEntry() before storage, and the
// database repeats the balance check with a deferred constraint trigger.

import { parseAmount, MoneyError } from './money.mjs';

export const ACCOUNT_TYPES = Object.freeze(['asset', 'liability', 'equity', 'income', 'expense']);
export const SIDES = Object.freeze(['debit', 'credit']);
export const DEBIT = 'debit';
export const CREDIT = 'credit';

export class LedgerError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'LedgerError';
    this.code = code;
    this.details = details;
  }
}

const ACCOUNT_CODE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,19}$/;
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

// Asset and expense balances sit on the debit side; the other three on the credit side.
export function normalBalance(type) {
  if (!ACCOUNT_TYPES.includes(type)) throw new LedgerError('INVALID_ACCOUNT_TYPE', `Unknown account type: ${type}`);
  return type === 'asset' || type === 'expense' ? DEBIT : CREDIT;
}

export function validateAccount(input = {}) {
  const code = String(input.code ?? '').trim();
  const name = String(input.name ?? '').trim();
  const type = String(input.type ?? '').trim();
  if (!ACCOUNT_CODE.test(code)) throw new LedgerError('INVALID_ACCOUNT_CODE', `Account code must be 1-20 characters of letters, digits, dot, dash or underscore: ${code || '(empty)'}`);
  if (!name || name.length > 120) throw new LedgerError('INVALID_ACCOUNT_NAME', 'Account name is required and at most 120 characters');
  if (!ACCOUNT_TYPES.includes(type)) throw new LedgerError('INVALID_ACCOUNT_TYPE', `Account type must be one of ${ACCOUNT_TYPES.join(', ')}`);
  return { code, name, type };
}

export function validateDate(value) {
  const text = String(value ?? '').trim();
  const match = ISO_DATE.exec(text);
  if (!match) throw new LedgerError('INVALID_DATE', `Entry date must be YYYY-MM-DD: ${text || '(empty)'}`);
  const [, year, month, day] = match.map(Number);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  if (parsed.getUTCFullYear() !== year || parsed.getUTCMonth() !== month - 1 || parsed.getUTCDate() !== day) {
    throw new LedgerError('INVALID_DATE', `Not a real calendar date: ${text}`);
  }
  return text;
}

function assertCurrency(value) {
  const code = String(value ?? '').trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(code)) throw new LedgerError('INVALID_CURRENCY', `Currency must be an ISO 4217 code: ${value || '(empty)'}`);
  return code;
}

function safeSum(values) {
  let total = 0;
  for (const value of values) {
    total += value;
    if (!Number.isSafeInteger(total)) throw new LedgerError('AMOUNT_OVERFLOW', 'Total exceeds the safe integer range');
  }
  return total;
}

function normalizeLine(raw, index, currency) {
  if (!raw || typeof raw !== 'object') throw new LedgerError('INVALID_LINE', `Line ${index + 1} must be an object`);
  const accountId = String(raw.accountId ?? '').trim();
  if (!accountId) throw new LedgerError('INVALID_LINE', `Line ${index + 1} needs an accountId`);
  const side = String(raw.side ?? '').trim().toLowerCase();
  if (!SIDES.includes(side)) throw new LedgerError('INVALID_SIDE', `Line ${index + 1} side must be debit or credit`);
  let amountMinor = raw.amountMinor;
  if (amountMinor === undefined && raw.amount !== undefined) {
    try {
      amountMinor = parseAmount(raw.amount, currency);
    } catch (error) {
      if (error instanceof MoneyError) throw new LedgerError(error.code, `Line ${index + 1}: ${error.message}`);
      throw error;
    }
  }
  if (typeof amountMinor === 'bigint') {
    if (amountMinor > BigInt(Number.MAX_SAFE_INTEGER) || amountMinor < BigInt(Number.MIN_SAFE_INTEGER)) {
      throw new LedgerError('AMOUNT_OVERFLOW', `Line ${index + 1} amount is out of range`);
    }
    amountMinor = Number(amountMinor);
  }
  if (typeof amountMinor !== 'number' || !Number.isSafeInteger(amountMinor)) {
    throw new LedgerError('INVALID_AMOUNT', `Line ${index + 1} amount must be a whole number of minor units`);
  }
  if (amountMinor <= 0) throw new LedgerError('INVALID_AMOUNT', `Line ${index + 1} amount must be greater than zero`);
  const description = raw.description === undefined || raw.description === null ? null : String(raw.description).trim() || null;
  return { lineNo: index + 1, accountId, side, amountMinor, description };
}

// Returns {date, memo, currency, reference, lines:[{lineNo,accountId,side,amountMinor,description}]}.
// Throws LedgerError with a stable code. Debits must equal credits, otherwise the
// entry is rejected with UNBALANCED_ENTRY and never reaches storage.
export function validateEntry(input = {}, options = {}) {
  const date = validateDate(input.date);
  const currency = assertCurrency(input.currency);
  const memo = input.memo === undefined || input.memo === null ? '' : String(input.memo).trim();
  if (memo.length > 500) throw new LedgerError('INVALID_MEMO', 'Memo is limited to 500 characters');
  const reference = input.reference === undefined || input.reference === null ? null : String(input.reference).trim() || null;
  if (reference && reference.length > 120) throw new LedgerError('INVALID_REFERENCE', 'Reference is limited to 120 characters');
  if (!Array.isArray(input.lines)) throw new LedgerError('INVALID_LINES', 'Entry lines must be an array');

  const lines = input.lines.map((line, index) => normalizeLine(line, index, currency));
  if (lines.length < 2) throw new LedgerError('INVALID_LINES', 'A journal entry needs at least two lines');

  const accounts = options.accounts;
  if (accounts) {
    const byId = accounts instanceof Map ? accounts : new Map(accounts.map((account) => [account.id, account]));
    for (const line of lines) {
      const account = byId.get(line.accountId);
      if (!account) throw new LedgerError('UNKNOWN_ACCOUNT', `Line ${line.lineNo} references an unknown account`, { accountId: line.accountId });
      if (account.isActive === false || account.is_active === false) {
        throw new LedgerError('INACTIVE_ACCOUNT', `Line ${line.lineNo} references an inactive account`, { accountId: line.accountId });
      }
    }
  }

  const { debit, credit } = totalsOf(lines);
  if (debit !== credit) {
    throw new LedgerError('UNBALANCED_ENTRY', `Debits ${debit} do not equal credits ${credit}`, { debit, credit, difference: debit - credit });
  }
  return { date, memo, currency, reference, lines };
}

export function totalsOf(lines = []) {
  const debit = safeSum(lines.filter((line) => line.side === DEBIT).map((line) => line.amountMinor));
  const credit = safeSum(lines.filter((line) => line.side === CREDIT).map((line) => line.amountMinor));
  return { debit, credit };
}

export function isBalanced(lines = []) {
  const { debit, credit } = totalsOf(lines);
  return debit === credit && debit > 0;
}

// Trial balance over any set of postings. `accounts` defines the rows, including
// accounts with no activity. balanceMinor is signed debit minus credit.
export function trialBalance(accounts = [], entries = []) {
  const rows = new Map();
  for (const account of accounts) {
    rows.set(account.id, {
      accountId: account.id,
      code: account.code,
      name: account.name,
      type: account.type,
      debitMinor: 0,
      creditMinor: 0,
      balanceMinor: 0,
    });
  }
  for (const entry of entries) {
    for (const line of entry.lines || []) {
      let row = rows.get(line.accountId);
      if (!row) {
        row = { accountId: line.accountId, code: null, name: null, type: null, debitMinor: 0, creditMinor: 0, balanceMinor: 0 };
        rows.set(line.accountId, row);
      }
      if (line.side === DEBIT) row.debitMinor += line.amountMinor;
      else row.creditMinor += line.amountMinor;
      row.balanceMinor = row.debitMinor - row.creditMinor;
    }
  }
  const list = [...rows.values()].sort((a, b) => String(a.code ?? '').localeCompare(String(b.code ?? '')) || a.accountId.localeCompare(b.accountId));
  const debitTotal = safeSum(list.map((row) => row.debitMinor));
  const creditTotal = safeSum(list.map((row) => row.creditMinor));
  return { rows: list, debitTotal, creditTotal, balanced: debitTotal === creditTotal, difference: debitTotal - creditTotal };
}

// Signed balance in the account's natural direction: positive means normal.
export function naturalBalance(accountType, debitMinor, creditMinor) {
  return normalBalance(accountType) === DEBIT ? debitMinor - creditMinor : creditMinor - debitMinor;
}
