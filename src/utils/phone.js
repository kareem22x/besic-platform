'use strict';

const ARABIC_DIGITS = '٠١٢٣٤٥٦٧٨٩';
const PERSIAN_DIGITS = '۰۱۲۳۴۵۶۷۸۹';

/**
 * Convert Arabic-Indic / Persian digits to Latin digits and strip separators.
 */
function toLatinDigits(input) {
  return String(input)
    .replace(/[٠-٩]/g, (d) => String(ARABIC_DIGITS.indexOf(d)))
    .replace(/[۰-۹]/g, (d) => String(PERSIAN_DIGITS.indexOf(d)));
}

/**
 * Normalize any common Saudi mobile format to E.164 (+9665XXXXXXXX).
 * Accepted inputs: 05XXXXXXXX, 5XXXXXXXX, 9665XXXXXXXX, +9665XXXXXXXX, 009665XXXXXXXX
 * Returns null when the value is not a valid Saudi mobile number.
 */
function normalizeSaudiPhone(input) {
  if (typeof input !== 'string' && typeof input !== 'number') return null;
  let s = toLatinDigits(input).trim().replace(/[\s\-().]/g, '');
  if (!s) return null;

  if (/^05\d{8}$/.test(s)) s = '+966' + s.slice(1);
  else if (/^5\d{8}$/.test(s)) s = '+966' + s;
  else if (/^9665\d{8}$/.test(s)) s = '+' + s;
  else if (/^009665\d{8}$/.test(s)) s = '+' + s.slice(2);

  return /^\+9665\d{8}$/.test(s) ? s : null;
}

/**
 * Format +9665XXXXXXXX for display: +966 5X XXX XXXX
 */
function formatPhone(e164) {
  const m = /^\+966(5\d)(\d{3})(\d{4})$/.exec(String(e164 || ''));
  if (!m) return e164 || '';
  return `+966 ${m[1]} ${m[2]} ${m[3]}`;
}

/**
 * Hide the middle of a phone number for confirmation screens: +966 5X *** XXXX
 */
function maskPhone(e164) {
  const m = /^\+966(5\d)\d{3}(\d{4})$/.exec(String(e164 || ''));
  if (!m) return '••••';
  return `+966 ${m[1]} *** ${m[2]}`;
}

module.exports = { normalizeSaudiPhone, formatPhone, maskPhone, toLatinDigits };
