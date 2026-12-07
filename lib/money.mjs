// Money is handled as integer minor units (cents) and never as floats.
// 1234.50 HKD is 123450. Anything that would need rounding is rejected rather
// than silently adjusted, because rounding belongs to an explicit policy step.

export const CURRENCY_SCALE = Object.freeze({
  HKD: 2, USD: 2, EUR: 2, GBP: 2, SGD: 2, AUD: 2, CAD: 2, CNY: 2, TWD: 2, JPY: 0,
});

export class MoneyError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'MoneyError';
    this.code = code;
    this.details = details;
  }
}

export function scaleFor(currency) {
  const code = String(currency || '').toUpperCase();
  if (!/^[A-Z]{3}$/.test(code)) throw new MoneyError('INVALID_CURRENCY', `Not an ISO 4217 code: ${currency}`);
  return CURRENCY_SCALE[code] ?? 2;
}

// "1,234.5" -> 123450 for a 2-decimal currency.
export function parseAmount(input, currency = 'HKD') {
  const scale = scaleFor(currency);
  if (typeof input === 'number') {
    if (!Number.isFinite(input)) throw new MoneyError('INVALID_AMOUNT', 'Amount must be a finite number');
    input = input.toFixed(scale);
  }
  if (typeof input !== 'string') throw new MoneyError('INVALID_AMOUNT', 'Amount must be a string or number');
  const raw = input.trim().replace(/,/g, '');
  if (!/^-?\d+(\.\d+)?$/.test(raw)) throw new MoneyError('INVALID_AMOUNT', `Not a decimal amount: ${input}`);
  const negative = raw.startsWith('-');
  const [whole, fraction = ''] = raw.replace(/^-/, '').split('.');
  if (fraction.length > scale) {
    throw new MoneyError('INVALID_AMOUNT', `Too many decimal places for ${currency}: ${input}`);
  }
  const minor = `${whole}${fraction.padEnd(scale, '0')}`.replace(/^0+(?=\d)/, '');
  const value = Number(minor) * (negative ? -1 : 1);
  if (!Number.isSafeInteger(value)) throw new MoneyError('INVALID_AMOUNT', `Amount out of range: ${input}`);
  return value;
}

export function formatAmount(minor, currency = 'HKD') {
  if (!Number.isSafeInteger(minor)) throw new MoneyError('INVALID_AMOUNT', `Minor units must be an integer: ${minor}`);
  const scale = scaleFor(currency);
  const negative = minor < 0;
  const digits = String(Math.abs(minor)).padStart(scale + 1, '0');
  const whole = digits.slice(0, digits.length - scale);
  const fraction = scale ? `.${digits.slice(digits.length - scale)}` : '';
  return `${negative ? '-' : ''}${whole}${fraction}`;
}
