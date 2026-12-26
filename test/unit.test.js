'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// Isolated throwaway database + no network polling for unit tests.
const TMP_DB = path.join(os.tmpdir(), `besic-unit-${process.pid}.db`);
process.env.DB_FILE = TMP_DB;
process.env.DATABASE_URL = '';
process.env.TELEGRAM_BOT_TOKEN = '123456:TEST-token-for-unit-tests';
process.env.TELEGRAM_BOT_USERNAME = 'besic_unit_bot';
process.env.TELEGRAM_POLL = '0';
process.env.SMS_PROVIDER = 'console';

const { normalizeSaudiPhone, formatPhone, maskPhone } = require('../src/utils/phone');
const { isValidName, safeNext, safeEqual, sha256, cleanName } = require('../src/utils/helpers');
const { renderContent } = require('../src/utils/markdown');
const { hashOtp, canAccessLesson } = require('../src/services/auth');
const telegram = require('../src/services/telegram');
const { getSettings, setSettings } = require('../src/services/settings');
const db = require('../src/db');

test.after(async () => {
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
  assert.equal(cleanName('  <b>سالم</b>  ').includes('<'), false);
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

/* ---------- lesson content renderer ---------- */
test('markdown renderer escapes HTML and renders supported blocks', () => {
  const html = renderContent('# عنوان\n\nنص **عريض** و`كود`\n\n- أول\n- ثانٍ\n\n> اقتباس\n\n<script>alert(1)</script>');
  assert.match(html, /<h2>عنوان<\/h2>/);
  assert.match(html, /<strong>عريض<\/strong>/);
  assert.match(html, /<code>كود<\/code>/);
  assert.match(html, /<ul>\s*<li>أول<\/li>\s*<li>ثانٍ<\/li>\s*<\/ul>/);
  assert.match(html, /<blockquote>اقتباس<\/blockquote>/);
  assert.equal(html.includes('<script>'), false);
  assert.equal(html.includes('&lt;script&gt;'), true);
  assert.equal(renderContent(''), '');
  assert.equal(renderContent(null), '');
});

test('markdown links only allow http(s) and stay safe', () => {
  const html = renderContent('[موقع](https://example.com) [خبيث](javascript:alert(1))');
  assert.match(html, /<a href="https:\/\/example.com" target="_blank" rel="noopener noreferrer">موقع<\/a>/);
  assert.equal(html.includes('href="javascript:'), false);
});

/* ---------- lesson access rules ---------- */
test('lesson access: free lessons for everyone, paid ones for paid/admin users', () => {
  assert.equal(canAccessLesson(null, { is_free: 1 }), true);
  assert.equal(canAccessLesson(null, { is_free: 0 }), false);
  assert.equal(canAccessLesson({ isPaid: false, isAdmin: false }, { is_free: 0 }), false);
  assert.equal(canAccessLesson({ isPaid: true, isAdmin: false }, { is_free: 0 }), true);
  assert.equal(canAccessLesson({ isPaid: false, isAdmin: true }, { is_free: 0 }), true);
});

/* ---------- database: schema, defaults, transactions ---------- */
test('database seeds default settings, plans and subjects', async () => {
  await db.ready();
  assert.equal(db.driver, 'sqlite');

  const settings = await getSettings(true);
  assert.equal(settings.site_name, 'خلك بيسك');
  assert.ok(settings.hero_title.length > 0);

  const plans = await db.all('SELECT code FROM plans ORDER BY sort_order');
  assert.deepEqual(plans.map((p) => p.code), ['free', 'foundation', 'vip']);

  const subjects = await db.all('SELECT id FROM subjects');
  assert.equal(subjects.length, 4);
});

test('settings can be updated and are cached-invalidated', async () => {
  await setSettings({ site_tagline: 'شعار تجريبي' });
  const settings = await getSettings();
  assert.equal(settings.site_tagline, 'شعار تجريبي');
  await setSettings({ site_tagline: 'منصة التحصيلي الذكية' });
});

test('unique constraints are reported via isUniqueViolation', async () => {
  const now = new Date().toISOString();
  await db.run('INSERT INTO users (id, name, phone, created_at) VALUES (?, ?, ?, ?)', ['u-test-1', 'طالب', '+966551110001', now]);
  let err = null;
  try {
    await db.run('INSERT INTO users (id, name, phone, created_at) VALUES (?, ?, ?, ?)', ['u-test-2', 'طالب آخر', '+966551110001', now]);
  } catch (e) {
    err = e;
  }
  assert.ok(err);
  assert.equal(db.isUniqueViolation(err), true);
});

test('transactions roll back on failure', async () => {
  await assert.rejects(
    db.tx(async (t) => {
      await t.run('INSERT INTO subjects (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)', ['tx-sub', 'مادة مؤقتة', new Date().toISOString(), new Date().toISOString()]);
      throw new Error('boom');
    }),
    /boom/
  );
  const row = await db.get('SELECT id FROM subjects WHERE id = ?', ['tx-sub']);
  assert.equal(row, null);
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

test('createLoginRequest issues a 48-hex single-use token with a t.me deep link', async () => {
  const req = await telegram.createLoginRequest(null);
  assert.match(req.token, /^[a-f0-9]{48}$/);
  assert.equal(req.purpose, 'login');
  assert.equal(req.url, `https://t.me/besic_unit_bot?start=${req.token}`);
  assert.ok(req.expiresIn > 0);
  const row = await telegram.getRequest(req.token);
  assert.equal(row.status, 'pending');
  assert.equal(row.user_id, null);
  assert.equal(await telegram.getRequest('not-a-token'), null);
});

test('a /start <token> message confirms the login request exactly once', async () => {
  const req = await telegram.createLoginRequest(null);
  const replies = [];
  const reply = async (chatId, text) => replies.push({ chatId, text });

  const res = await telegram.processUpdate(startUpdate(req.token), reply);
  assert.equal(res.action, 'confirmed');
  assert.equal(replies.length, 1);
  assert.match(replies[0].text, /تم تسجيل الدخول/);

  const row = await telegram.getRequest(req.token);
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
  const now = new Date().toISOString();
  await db.run('INSERT INTO users (id, name, created_at) VALUES (?, ?, ?)', ['u-tg-link', 'طالب اختبار', now]);
  const req = await telegram.createLoginRequest('u-tg-link');
  assert.equal(req.purpose, 'link');
  assert.equal((await telegram.getRequest(req.token)).user_id, 'u-tg-link');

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
  const req = await telegram.createLoginRequest(null);
  await db.run("UPDATE tg_login_requests SET expires_at = '2000-01-01T00:00:00.000Z' WHERE token = ?", [req.token]);
  const replies = [];
  const res = await telegram.processUpdate(startUpdate(req.token), async (c, t) => replies.push(t));
  assert.equal(res.action, 'expired');
  assert.equal((await telegram.getRequest(req.token)).status, 'pending');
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
