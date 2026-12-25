'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

const { normalizeSaudiPhone, formatPhone, maskPhone } = require('../src/utils/phone');
const { isValidName, safeNext, safeEqual, sha256 } = require('../src/utils/helpers');
const { verifyTelegramAuth, hashOtp } = require('../src/services/auth');

/* ---------- Saudi phone normalization ---------- */
test('normalizes all common Saudi mobile formats to E.164', () => {
  assert.equal(normalizeSaudiPhone('0551234567'), '+966551234567');
  assert.equal(normalizeSaudiPhone('551234567'), '+966551234567');
  assert.equal(normalizeSaudiPhone('+966 55 123 4567'), '+966551234567');
  assert.equal(normalizeSaudiPhone('966551234567'), '+966551234567');
  assert.equal(normalizeSaudiPhone('00966551234567'), '+966551234567');
  assert.equal(normalizeSaudiPhone('٠٥٥١٢٣٤٥٦٧'), '+966551234567'); // Arabic-Indic digits
  assert.equal(normalizeSaudiPhone('05-5123-4567'), '+966551234567');
});

test('rejects non-Saudi or malformed numbers', () => {
  for (const bad of ['', '12345', '0451234567', '+971501234567', '05512345678', '055123456', 'abc', null, undefined, {}, '++966551234567']) {
    assert.equal(normalizeSaudiPhone(bad), null, `should reject: ${String(bad)}`);
  }
});

test('formats and masks phone numbers for display', () => {
  assert.equal(formatPhone('+966551234567'), '+966 55 123 4567');
  assert.equal(maskPhone('+966551234567'), '+966 55 *** 4567');
});

/* ---------- helpers ---------- */
test('name validation accepts Arabic/Latin names and rejects markup', () => {
  assert.equal(isValidName('عبدالله القحطاني'), true);
  assert.equal(isValidName('Abdullah Al-Qahtani'), true);
  assert.equal(isValidName('س'), false);
  assert.equal(isValidName('<script>alert(1)</script>'), false);
  assert.equal(isValidName('12345'), false);
  assert.equal(isValidName(''), false);
});

test('safeNext blocks open redirects', () => {
  assert.equal(safeNext('/pricing'), '/pricing');
  assert.equal(safeNext('//evil.com'), '/account');
  assert.equal(safeNext('https://evil.com'), '/account');
  assert.equal(safeNext('/\\evil.com'), '/account');
  assert.equal(safeNext('/ok\r\nLocation: x'), '/account');
  assert.equal(safeNext(null), '/account');
});

test('safeEqual and sha256 behave as expected', () => {
  assert.equal(safeEqual('abc', 'abc'), true);
  assert.equal(safeEqual('abc', 'abd'), false);
  assert.equal(safeEqual('abc', 'abcd'), false);
  assert.equal(sha256('x').length, 64);
});

/* ---------- Telegram Login Widget verification ---------- */
const BOT_TOKEN = '123456:TEST-token-for-unit-tests';

function signTelegram(fields, token = BOT_TOKEN) {
  const dataCheckString = Object.keys(fields)
    .sort()
    .map((k) => `${k}=${fields[k]}`)
    .join('\n');
  const secretKey = crypto.createHash('sha256').update(token).digest();
  const hash = crypto.createHmac('sha256', secretKey).update(dataCheckString).digest('hex');
  return { ...fields, hash };
}

function telegramPayload(overrides = {}) {
  return {
    id: 987654321,
    first_name: 'عبدالله',
    last_name: 'القحطاني',
    username: 'abdullah_test',
    auth_date: Math.floor(Date.now() / 1000),
    ...overrides,
  };
}

test('accepts a correctly signed Telegram payload', () => {
  const payload = signTelegram(telegramPayload());
  const res = verifyTelegramAuth(payload, BOT_TOKEN, 86400);
  assert.equal(res.ok, true);
  assert.equal(res.user.id, '987654321');
  assert.equal(res.user.username, 'abdullah_test');
  assert.equal(res.user.firstName, 'عبدالله');
});

test('rejects tampered Telegram payloads (signature mismatch)', () => {
  const payload = signTelegram(telegramPayload());
  const res = verifyTelegramAuth({ ...payload, id: 111111111 }, BOT_TOKEN, 86400);
  assert.equal(res.ok, false);
  assert.equal(res.error, 'bad_signature');
});

test('rejects payload signed with a different bot token', () => {
  const payload = signTelegram(telegramPayload(), '999:OTHER-bot-token');
  const res = verifyTelegramAuth(payload, BOT_TOKEN, 86400);
  assert.equal(res.ok, false);
  assert.equal(res.error, 'bad_signature');
});

test('rejects expired Telegram auth_date', () => {
  const old = Math.floor(Date.now() / 1000) - 2 * 86400;
  const payload = signTelegram(telegramPayload({ auth_date: old }));
  const res = verifyTelegramAuth(payload, BOT_TOKEN, 86400);
  assert.equal(res.ok, false);
  assert.equal(res.error, 'expired');
});

test('ignores extra unsigned fields (state/next) sent by the browser', () => {
  const payload = { ...signTelegram(telegramPayload()), state: 'abc', next: '/pricing' };
  const res = verifyTelegramAuth(payload, BOT_TOKEN, 86400);
  assert.equal(res.ok, true);
});

test('rejects missing or malformed hash and id', () => {
  assert.equal(verifyTelegramAuth({ ...telegramPayload(), hash: 'zz' }, BOT_TOKEN).ok, false);
  assert.equal(verifyTelegramAuth({ ...telegramPayload() }, BOT_TOKEN).ok, false);
  const badId = signTelegram(telegramPayload({ id: 'abc' }));
  assert.equal(verifyTelegramAuth(badId, BOT_TOKEN).error, 'invalid_id');
});

/* ---------- OTP hashing ---------- */
test('OTP hash is deterministic and bound to phone + purpose', () => {
  const a = hashOtp('+966551234567', 'login', '123456');
  const b = hashOtp('+966551234567', 'login', '123456');
  assert.equal(a, b);
  assert.notEqual(a, hashOtp('+966551234567', 'link', '123456'));
  assert.notEqual(a, hashOtp('+966551234568', 'login', '123456'));
  assert.notEqual(a, hashOtp('+966551234567', 'login', '123457'));
});
