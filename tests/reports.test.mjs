import { test } from 'node:test';
import assert from 'node:assert/strict';
import { trialBalanceCsv, trialBalanceFilename, csvText, TRIAL_BALANCE_CSV_COLUMNS } from '../lib/reports.mjs';

const REPORT = {
  asOf: '2026-01-31',
  currency: 'HKD',
  rows: [
    { accountId: 'a', code: '1010', name: 'Bank', type: 'asset', debitMinor: 60000, creditMinor: 10000, balanceMinor: 50000 },
    { accountId: 'b', code: '4000', name: 'Sales, "consulting"', type: 'income', debitMinor: 0, creditMinor: 50000, balanceMinor: -50000 },
  ],
  debitTotal: 60000,
  creditTotal: 60000,
  balanced: true,
  difference: 0,
};

test('writes a trial balance as RFC 4180 CSV with a total row', () => {
  const csv = trialBalanceCsv(REPORT, { currency: 'HKD' });
  const lines = csv.split('\r\n');
  assert.equal(lines[0], TRIAL_BALANCE_CSV_COLUMNS.join(','));
  assert.equal(lines[1], '1010,Bank,asset,600.00,100.00,500.00');
  assert.equal(lines[2], '4000,"Sales, ""consulting""",income,0.00,500.00,-500.00');
  assert.equal(lines[3], 'Total,,,600.00,600.00,0.00');
  assert.equal(lines[4], '', 'the file ends with a single trailing CRLF');
  assert.equal(lines.length, 5);
});

test('respects the currency scale: JPY has no minor digits', () => {
  const csv = trialBalanceCsv({
    rows: [{ code: '1010', name: 'Bank', type: 'asset', debitMinor: 1500, creditMinor: 0, balanceMinor: 1500 }],
    debitTotal: 1500,
    creditTotal: 0,
    balanced: false,
    difference: 1500,
  }, { currency: 'JPY' });
  assert.match(csv, /^1010,Bank,asset,1500,0,1500$/m);
});

test('neutralises spreadsheet formulas in text cells but not in amounts', () => {
  assert.equal(csvText('=SUM(A1:A2)'), "'=SUM(A1:A2)");
  assert.equal(csvText('+cmd|calc'), "'+cmd|calc");
  assert.equal(csvText('@import'), "'@import");
  assert.equal(csvText('-2+3'), "'-2+3");
  assert.equal(csvText('Bank'), 'Bank');
  assert.equal(csvText('a"b'), '"a""b"');
  assert.equal(csvText(null), '');
  const csv = trialBalanceCsv({ ...REPORT, rows: [{ ...REPORT.rows[0], name: '=HYPERLINK("http://x")' }] });
  assert.match(csv, /^1010,"'=HYPERLINK\(""http:\/\/x""\)",asset,/m);
  assert.match(csv, /-500\.00|500\.00/);
});

test('an account with no activity still gets a row of zeros', () => {
  const csv = trialBalanceCsv({
    rows: [{ code: '6999', name: 'Unused', type: 'expense', debitMinor: 0, creditMinor: 0, balanceMinor: 0 }],
    debitTotal: 0,
    creditTotal: 0,
    balanced: true,
    difference: 0,
  });
  assert.match(csv, /\r\n6999,Unused,expense,0\.00,0\.00,0\.00\r\n/);
});

test('rejects a missing report and non-integer amounts', () => {
  assert.throws(() => trialBalanceCsv(null), (error) => error.code === 'INVALID_REPORT');
  assert.throws(() => trialBalanceCsv({ rows: [{ code: '1', name: 'x', type: 'asset', debitMinor: 1.5, creditMinor: 0, balanceMinor: 1.5 }] }), (error) => error.code === 'INVALID_REPORT');
});

test('names the download after the report date', () => {
  assert.equal(trialBalanceFilename('2026-01-31'), 'trial-balance-2026-01-31.csv');
  assert.equal(trialBalanceFilename(null), 'trial-balance-all.csv');
});
