import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateEntry, validateAccount, trialBalance, totalsOf, isBalanced, normalBalance, naturalBalance, LedgerError } from '../lib/ledger.mjs';

const ACCOUNTS = [
  { id: 'acc-bank', code: '1010', name: 'Bank', type: 'asset', isActive: true },
  { id: 'acc-ar', code: '1100', name: 'Accounts receivable', type: 'asset', isActive: true },
  { id: 'acc-sales', code: '4000', name: 'Sales revenue', type: 'income', isActive: true },
  { id: 'acc-rent', code: '6100', name: 'Rent', type: 'expense', isActive: true },
  { id: 'acc-old', code: '6999', name: 'Closed expense', type: 'expense', isActive: false },
];

const balancedSale = {
  date: '2026-01-15',
  memo: 'Invoice 001',
  currency: 'HKD',
  reference: 'INV-001',
  lines: [
    { accountId: 'acc-ar', side: 'debit', amount: '1250.00' },
    { accountId: 'acc-sales', side: 'credit', amount: '1250.00' },
  ],
};

test('accepts a balanced journal entry', () => {
  const entry = validateEntry(balancedSale, { accounts: ACCOUNTS });
  assert.equal(entry.date, '2026-01-15');
  assert.equal(entry.currency, 'HKD');
  assert.equal(entry.lines.length, 2);
  assert.deepEqual(totalsOf(entry.lines), { debit: 125000, credit: 125000 });
  assert.equal(isBalanced(entry.lines), true);
});

test('accepts a balanced multi-line entry', () => {
  const entry = validateEntry({
    date: '2026-02-01',
    currency: 'HKD',
    lines: [
      { accountId: 'acc-rent', side: 'debit', amount: '8000.00' },
      { accountId: 'acc-rent', side: 'debit', amount: '500.00' },
      { accountId: 'acc-bank', side: 'credit', amount: '8500.00' },
    ],
  });
  assert.deepEqual(totalsOf(entry.lines), { debit: 850000, credit: 850000 });
});

test('rejects an unbalanced entry and reports the difference', () => {
  assert.throws(
    () => validateEntry({
      date: '2026-01-15',
      currency: 'HKD',
      lines: [
        { accountId: 'acc-ar', side: 'debit', amount: '1250.00' },
        { accountId: 'acc-sales', side: 'credit', amount: '1200.00' },
      ],
    }, { accounts: ACCOUNTS }),
    (error) => {
      assert.ok(error instanceof LedgerError);
      assert.equal(error.code, 'UNBALANCED_ENTRY');
      assert.equal(error.details.difference, 5000);
      return true;
    },
  );
});

test('rejects an unbalanced three-line entry even when each side has two lines', () => {
  assert.throws(
    () => validateEntry({
      date: '2026-01-31',
      currency: 'HKD',
      lines: [
        { accountId: 'acc-rent', side: 'debit', amount: '100.00' },
        { accountId: 'acc-rent', side: 'debit', amount: '050.00' },
        { accountId: 'acc-bank', side: 'credit', amount: '100.00' },
      ],
    }),
    (error) => error.code === 'UNBALANCED_ENTRY',
  );
});

test('rejects a single-line entry, zero amounts and negative amounts', () => {
  assert.throws(() => validateEntry({ date: '2026-01-15', currency: 'HKD', lines: [{ accountId: 'acc-bank', side: 'debit', amount: '10.00' }] }), (e) => e.code === 'INVALID_LINES');
  assert.throws(() => validateEntry({ date: '2026-01-15', currency: 'HKD', lines: [{ accountId: 'acc-bank', side: 'debit', amount: '0.00' }, { accountId: 'acc-sales', side: 'credit', amount: '0.00' }] }), (e) => e.code === 'INVALID_AMOUNT');
  assert.throws(() => validateEntry({ date: '2026-01-15', currency: 'HKD', lines: [{ accountId: 'acc-bank', side: 'debit', amount: '-1.00' }, { accountId: 'acc-sales', side: 'credit', amount: '-1.00' }] }), (e) => e.code === 'INVALID_AMOUNT');
});

test('rejects fractional minor units and unknown sides', () => {
  assert.throws(() => validateEntry({ date: '2026-01-15', currency: 'HKD', lines: [{ accountId: 'a', side: 'debit', amountMinor: 10.5 }, { accountId: 'b', side: 'credit', amountMinor: 10.5 }] }), (e) => e.code === 'INVALID_AMOUNT');
  assert.throws(() => validateEntry({ date: '2026-01-15', currency: 'HKD', lines: [{ accountId: 'a', side: 'left', amountMinor: 10 }, { accountId: 'b', side: 'credit', amountMinor: 10 }] }), (e) => e.code === 'INVALID_SIDE');
});

test('rejects impossible dates and bad currencies', () => {
  assert.throws(() => validateEntry({ date: '2026-02-30', currency: 'HKD', lines: [] }), (e) => e.code === 'INVALID_DATE');
  assert.throws(() => validateEntry({ date: '15/01/2026', currency: 'HKD', lines: [] }), (e) => e.code === 'INVALID_DATE');
  assert.throws(() => validateEntry({ date: '2026-01-15', currency: 'HK', lines: [] }), (e) => e.code === 'INVALID_CURRENCY');
});

test('rejects unknown and inactive accounts when the chart is supplied', () => {
  assert.throws(
    () => validateEntry({ ...balancedSale, lines: [{ accountId: 'missing', side: 'debit', amount: '1.00' }, { accountId: 'acc-sales', side: 'credit', amount: '1.00' }] }, { accounts: ACCOUNTS }),
    (e) => e.code === 'UNKNOWN_ACCOUNT',
  );
  assert.throws(
    () => validateEntry({ ...balancedSale, lines: [{ accountId: 'acc-old', side: 'debit', amount: '1.00' }, { accountId: 'acc-sales', side: 'credit', amount: '1.00' }] }, { accounts: ACCOUNTS }),
    (e) => e.code === 'INACTIVE_ACCOUNT',
  );
});

test('allows the same account on both sides for transfers and corrections', () => {
  const entry = validateEntry({
    date: '2026-03-01',
    currency: 'HKD',
    lines: [
      { accountId: 'acc-bank', side: 'debit', amount: '50.00' },
      { accountId: 'acc-bank', side: 'credit', amount: '50.00' },
    ],
  }, { accounts: ACCOUNTS });
  assert.equal(entry.lines.length, 2);
});

test('validates account definitions and normal balance sides', () => {
  assert.deepEqual(validateAccount({ code: '7000', name: 'Postage', type: 'expense' }), { code: '7000', name: 'Postage', type: 'expense' });
  assert.throws(() => validateAccount({ code: '', name: 'x', type: 'expense' }), (e) => e.code === 'INVALID_ACCOUNT_CODE');
  assert.throws(() => validateAccount({ code: '7000', name: 'x', type: 'profit' }), (e) => e.code === 'INVALID_ACCOUNT_TYPE');
  assert.equal(normalBalance('asset'), 'debit');
  assert.equal(normalBalance('liability'), 'credit');
  assert.equal(naturalBalance('income', 100, 900), 800);
  assert.equal(naturalBalance('expense', 900, 100), 800);
});

test('trial balance nets postings and stays balanced', () => {
  const postings = [
    { currency: 'HKD', lines: [{ accountId: 'acc-ar', side: 'debit', amountMinor: 125000 }, { accountId: 'acc-sales', side: 'credit', amountMinor: 125000 }] },
    { currency: 'HKD', lines: [{ accountId: 'acc-rent', side: 'debit', amountMinor: 40000 }, { accountId: 'acc-bank', side: 'credit', amountMinor: 40000 }] },
    { currency: 'HKD', lines: [{ accountId: 'acc-bank', side: 'debit', amountMinor: 100000 }, { accountId: 'acc-ar', side: 'credit', amountMinor: 100000 }] },
  ];
  const report = trialBalance(ACCOUNTS, postings);
  assert.equal(report.balanced, true);
  assert.equal(report.debitTotal, report.creditTotal);
  assert.equal(report.difference, 0);

  const byCode = new Map(report.rows.map((row) => [row.code, row]));
  assert.equal(byCode.get('1100').balanceMinor, 25000);
  assert.equal(byCode.get('4000').balanceMinor, -125000);
  assert.equal(byCode.get('6100').balanceMinor, 40000);
  assert.equal(byCode.get('1010').balanceMinor, 60000);
  assert.equal(byCode.get('6999').debitMinor, 0, 'accounts without activity are still listed');
});

test('trial balance flags a corrupt set of postings', () => {
  const report = trialBalance(ACCOUNTS, [
    { lines: [{ accountId: 'acc-bank', side: 'debit', amountMinor: 100 }, { accountId: 'acc-sales', side: 'credit', amountMinor: 90 }] },
  ]);
  assert.equal(report.balanced, false);
  assert.equal(report.difference, 10);
});
