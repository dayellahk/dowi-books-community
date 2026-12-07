// Report serialisation. Pure functions only: the numbers come from the ledger
// modules, and this file turns them into interchange formats. CSV follows
// RFC 4180: CRLF line endings, fields quoted only when they need it.

import { formatAmount } from './money.mjs';
import { LedgerError } from './ledger.mjs';

const NEEDS_QUOTING = /[",\r\n]/;
// A spreadsheet treats a cell starting with one of these as a formula. Prefix an
// apostrophe so a hostile account name cannot execute on the accountant's laptop.
const FORMULA_LEAD = /^[=+\-@\t\r]/;

export function csvText(value) {
  const text = value === null || value === undefined ? '' : String(value);
  const safe = FORMULA_LEAD.test(text) ? `'${text}` : text;
  return NEEDS_QUOTING.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

function amountCell(minor, currency) {
  if (!Number.isSafeInteger(minor)) throw new LedgerError('INVALID_REPORT', `Amount must be a whole number of minor units: ${minor}`);
  return formatAmount(minor, currency);
}

// Trial balance as CSV: one row per account, then a total row. `balanceMinor` is
// signed debit minus credit, the same convention as the JSON report.
export const TRIAL_BALANCE_CSV_COLUMNS = Object.freeze(['Code', 'Account', 'Type', 'Debit', 'Credit', 'Balance']);

export function trialBalanceCsv(report, { currency = 'HKD' } = {}) {
  if (!report || !Array.isArray(report.rows)) throw new LedgerError('INVALID_REPORT', 'A trial balance report is required');
  const lines = [TRIAL_BALANCE_CSV_COLUMNS.map(csvText).join(',')];
  for (const row of report.rows) {
    lines.push([
      csvText(row.code),
      csvText(row.name),
      csvText(row.type),
      amountCell(row.debitMinor, currency),
      amountCell(row.creditMinor, currency),
      amountCell(row.balanceMinor, currency),
    ].join(','));
  }
  lines.push([
    csvText('Total'),
    '',
    '',
    amountCell(report.debitTotal, currency),
    amountCell(report.creditTotal, currency),
    amountCell(report.difference, currency),
  ].join(','));
  return `${lines.join('\r\n')}\r\n`;
}

export function trialBalanceFilename(asOf) {
  return `trial-balance-${asOf || 'all'}.csv`;
}
