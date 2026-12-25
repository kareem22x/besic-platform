'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// Isolated throwaway database + no network polling for unit tests.
const TMP_DB = path.join(os.tmpdir(), `besic-unit-${process.pid}.db`);
process.env.DB_FILE = TMP_DB;
process.env.TELEGRAM_BOT_TOKEN = '123456:TEST-token-for-unit-tests';
process.env.TELEGRAM_BOT_USERNAME = 'besic_unit_bot';
process.env.TELEGRAM_POLL = '0';

const { normalizeSaudiPhone, formatPhone, maskPhone } = require('../src/utils/phone');
const { isValidName, safeNext, safeEqual, sha256 } = require('../src/utils/helpers');
const { hashOtp } = require('../src/services/auth');
const telegram = require('../src/services/telegram');
const { db } = require('../src/db');

test.after(() => {
  try {
    db.close();
  } catch (_) {
    /* ignore */
  }
  for (const suffix of ['', '-wal', '-shm']) {
    try {
      fs.unlinkSync(TMP_DB + suffix);
    } catch (_) {
      /* ignore */
    }
  }
});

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

/* ---------- Telegram bot deep-link flow ---------- */
function startUpdate(token, from = {}) {
  const user = { id: 987654321, first_name: 'عبدالله', last_name: 'القحطاني', username: 'abdullah_test', ...from };
  return {
    update_id: 1,
    message: {
      message_id: 10,
      chat: { id: user.id, type: 'private' },
      from: user,
      text: `/start${token ? ' ' + token : ''}`,
    },
  };
}

test('telegram login is disabled when polling is off (never touches the network)', async () => {
  assert.equal(telegram.enabled(), false);
  const res = await telegram.pollOnce();
  assert.equal(res.polled, false);
});

test('createLoginRequest issues a 48-hex single-use token with a t.me deep link', () => {
  const req = telegram.createLoginRequest(null);
  assert.match(req.token, /^[a-f0-9]{48}$/);
  assert.equal(req.purpose, 'login');
  assert.equal(req.url, `https://t.me/besic_unit_bot?start=${req.token}`);
  assert.ok(req.expiresIn > 0);
  const row = telegram.getRequest(req.token);
  assert.equal(row.status, 'pending');
  assert.equal(row.user_id, null);
});

test('a /start <token> message confirms the login request exactly once', async () => {
  const req = telegram.createLoginRequest(null);
  const replies = [];
  const reply = async (chatId, text) => replies.push({ chatId, text });

  const res = await telegram.processUpdate(startUpdate(req.token), reply);
  assert.equal(res.action, 'confirmed');
  assert.equal(replies.length, 1);
  assert.match(replies[0].text, /تم تسجيل الدخول/);

  const row = telegram.getRequest(req.token);
  assert.equal(row.status, 'confirmed');
  assert.equal(row.telegram_id, '987654321');
  assert.equal(row.telegram_username, 'abdullah_test');
  assert.equal(row.telegram_name, 'عبدالله القحطاني');

  // Telegram may re-deliver the same update — it must not confirm/reply twice.
  const again = await telegram.processUpdate(startUpdate(req.token), reply);
  assert.equal(again.action, 'already');
  assert.equal(replies.length, 1);
});

test('link requests are tagged as link and reply accordingly', async () => {
  const info = db.prepare("INSERT INTO users (name) VALUES ('طالب اختبار')").run();
  const req = telegram.createLoginRequest(Number(info.lastInsertRowid));
  assert.equal(req.purpose, 'link');
  assert.equal(telegram.getRequest(req.token).user_id, Number(info.lastInsertRowid));

  const replies = [];
  const res = await telegram.processUpdate(startUpdate(req.token, { id: 555, username: 'linker' }), async (c, t) => replies.push(t));
  assert.equal(res.action, 'confirmed');
  assert.match(replies[0], /ربط حساب تلجرام/);
});

test('unknown tokens stay silent (another instance may own them)', async () => {
  const replies = [];
  const res = await telegram.processUpdate(startUpdate('a'.repeat(48)), async (c, t) => replies.push(t));
  assert.equal(res.action, 'missing');
  assert.equal(replies.length, 0);
});

test('expired requests are rejected without confirming', async () => {
  const req = telegram.createLoginRequest(null);
  db.prepare("UPDATE tg_login_requests SET expires_at = '2000-01-01T00:00:00.000Z' WHERE token = ?").run(req.token);
  const replies = [];
  const res = await telegram.processUpdate(startUpdate(req.token), async (c, t) => replies.push(t));
  assert.equal(res.action, 'expired');
  assert.equal(telegram.getRequest(req.token).status, 'pending');
  assert.match(replies[0], /انتهت صلاحية/);
});

test('bare /start and malformed payloads get helpful replies; other messages are ignored', async () => {
  const replies = [];
  const reply = async (c, t) => replies.push(t);

  assert.equal((await telegram.processUpdate(startUpdate(''), reply)).action, 'welcome');
  assert.match(replies[0], /أهلاً بك/);

  assert.equal((await telegram.processUpdate(startUpdate('not-a-valid-token!'), reply)).action, 'invalid');
  assert.match(replies[1], /غير صالح/);

  const other = { update_id: 2, message: { chat: { id: 1 }, from: { id: 1 }, text: 'مرحبا' } };
  assert.equal((await telegram.processUpdate(other, reply)).handled, false);
  assert.equal((await telegram.processUpdate({}, reply)).handled, false);
  assert.equal(replies.length, 2);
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
