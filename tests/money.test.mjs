import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseAmount, formatAmount, scaleFor, MoneyError } from '../lib/money.mjs';

test('parses decimal strings into minor units without floating point drift', () => {
  assert.equal(parseAmount('1234.56', 'HKD'), 123456);
  assert.equal(parseAmount('0.01', 'HKD'), 1);
  assert.equal(parseAmount('1,000', 'HKD'), 100000);
  assert.equal(parseAmount('999', 'JPY'), 999);
  assert.equal(parseAmount('-2.50', 'USD'), -250);
  assert.equal(parseAmount(12.5, 'HKD'), 1250);
});

test('rejects amounts that would need rounding or are not numeric', () => {
  assert.throws(() => parseAmount('1.005', 'HKD'), (error) => error instanceof MoneyError && error.code === 'INVALID_AMOUNT');
  assert.throws(() => parseAmount('1.234', 'USD'), /Too many decimal places/);
  assert.throws(() => parseAmount('abc'), /Not a decimal amount/);
  assert.throws(() => parseAmount('1.2', 'ZZZ9'), /ISO 4217/);
});

test('formats minor units back to a display string', () => {
  assert.equal(formatAmount(123456, 'HKD'), '1234.56');
  assert.equal(formatAmount(5, 'HKD'), '0.05');
  assert.equal(formatAmount(-250, 'USD'), '-2.50');
  assert.equal(formatAmount(900, 'JPY'), '900');
  assert.equal(scaleFor('JPY'), 0);
});
