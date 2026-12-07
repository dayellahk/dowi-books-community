// Default chart of accounts for a new organisation. Codes follow the common
// 1xxx assets / 2xxx liabilities / 3xxx equity / 4xxx income / 5-6xxx expense
// layout, which keeps imports from other bookkeeping tools easy to map.

export const DEFAULT_CHART = Object.freeze([
  { code: '1000', name: 'Cash on hand', type: 'asset' },
  { code: '1010', name: 'Bank account', type: 'asset' },
  { code: '1100', name: 'Accounts receivable', type: 'asset' },
  { code: '1200', name: 'Prepaid expenses', type: 'asset' },
  { code: '1500', name: 'Equipment', type: 'asset' },
  { code: '1510', name: 'Accumulated depreciation', type: 'asset' },
  { code: '2000', name: 'Accounts payable', type: 'liability' },
  { code: '2100', name: 'Accrued liabilities', type: 'liability' },
  { code: '2200', name: 'Sales tax payable', type: 'liability' },
  { code: '2300', name: 'Loans payable', type: 'liability' },
  { code: '3000', name: "Owner's equity", type: 'equity' },
  { code: '3100', name: 'Retained earnings', type: 'equity' },
  { code: '3200', name: 'Drawings', type: 'equity' },
  { code: '4000', name: 'Sales revenue', type: 'income' },
  { code: '4100', name: 'Service revenue', type: 'income' },
  { code: '4200', name: 'Other income', type: 'income' },
  { code: '5000', name: 'Cost of sales', type: 'expense' },
  { code: '6000', name: 'Salaries and wages', type: 'expense' },
  { code: '6100', name: 'Rent', type: 'expense' },
  { code: '6200', name: 'Utilities', type: 'expense' },
  { code: '6300', name: 'Software and subscriptions', type: 'expense' },
  { code: '6400', name: 'Professional fees', type: 'expense' },
  { code: '6500', name: 'Bank charges', type: 'expense' },
  { code: '6600', name: 'Marketing', type: 'expense' },
  { code: '6700', name: 'Travel', type: 'expense' },
  { code: '6900', name: 'Depreciation', type: 'expense' },
]);
