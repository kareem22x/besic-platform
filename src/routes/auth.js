'use strict';

const express = require('express');
const crypto = require('crypto');
const config = require('../config');
const db = require('../db');
const { newId } = require('../db/seed');
const { normalizeSaudiPhone, formatPhone, maskPhone, toLatinDigits } = require('../utils/phone');
const { hashOtp, createSession, destroySession, decorateUser } = require('../services/auth');
const { sendOtpSms } = require('../services/sms');
const telegram = require('../services/telegram');
const { isValidName, cleanName, safeEqual, safeNext, ah } = require('../utils/helpers');
const { otpRequestLimiter, otpVerifyLimiter, telegramLimiter, telegramStatusLimiter } = require('../middleware/security');

const router = express.Router();

function publicUser(u) {
  if (!u) return null;
  return {
    id: u.id,
    name: u.name,
    phone: u.phone || null,
    maskedPhone: u.phone ? maskPhone(u.phone) : null,
    planCode: u.effectivePlan || u.planCode || 'free',
    isPaid: Boolean(u.isPaid),
    isAdmin: Boolean(u.isAdmin),
    hasTelegram: Boolean(u.telegramId),
    telegramUsername: u.telegramUsername || null,
  };
}

async function getFreshUser(id) {
  return decorateUser(await db.get('SELECT * FROM users WHERE id = ?', [id]));
}

/* ------------------------------------------------------------------ */
/*  Phone OTP — request                                                */
/* ------------------------------------------------------------------ */
router.post('/otp/request', otpRequestLimiter, ah(async (req, res) => {
  const phone = normalizeSaudiPhone(req.body.phone);
  if (!phone) {
    return res.status(400).json({ error: 'أدخل رقم جوال سعودي صحيح يبدأ بـ 05 (مثال: 05XXXXXXXX).' });
  }

  const isLink = Boolean(req.user);
  const purpose = isLink ? 'link' : 'login';
  const existing = await db.get('SELECT id, name, is_blocked FROM users WHERE phone = ?', [phone]);

  if (isLink) {
    if (existing && existing.id === req.user.id) {
      return res.status(400).json({ error: 'هذا الرقم مرتبط بحسابك بالفعل.' });
    }
    if (existing) {
      return res.status(409).json({ error: 'هذا الرقم مرتبط بحساب آخر. استخدم رقماً مختلفاً.' });
    }
  } else {
    if (existing && existing.is_blocked) {
      return res.status(403).json({ error: 'هذا الحساب موقوف. تواصل مع الدعم.', code: 'ACCOUNT_BLOCKED' });
    }
    if (!existing && !isValidName(req.body.name)) {
      // New account: require a valid name up front so verification can create the user atomically.
      return res.status(400).json({ error: 'أدخل اسمك الكامل (حرفان على الأقل) لإنشاء حساب جديد.', code: 'NAME_REQUIRED' });
    }
  }

  const now = Date.now();
  const hourAgo = new Date(now - 3600 * 1000).toISOString();
  const recent = await db.all(
    'SELECT created_at FROM otp_codes WHERE phone = ? AND purpose = ? AND created_at > ? ORDER BY created_at DESC',
    [phone, purpose, hourAgo]
  );

  if (recent.length >= config.otp.maxPerPhonePerHour) {
    return res.status(429).json({ error: 'تم طلب رمز التحقق عدة مرات لهذا الرقم. حاول بعد قليل.' });
  }
  if (recent.length > 0) {
    const waitMs = config.otp.resendSeconds * 1000 - (now - new Date(recent[0].created_at).getTime());
    if (waitMs > 0) {
      const retryAfter = Math.ceil(waitMs / 1000);
      return res.status(429).json({ error: `انتظر ${retryAfter} ثانية قبل إعادة إرسال الرمز.`, retryAfter });
    }
  }

  const code = crypto.randomInt(0, 10 ** config.otp.length).toString().padStart(config.otp.length, '0');
  const otpId = newId(8);
  const expiresAt = new Date(now + config.otp.ttlSeconds * 1000).toISOString();
  await db.run(
    `INSERT INTO otp_codes (id, phone, purpose, user_id, code_hash, expires_at, ip, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [otpId, phone, purpose, isLink ? req.user.id : existing ? existing.id : null, hashOtp(phone, purpose, code), expiresAt, String(req.ip || '').slice(0, 64), new Date(now).toISOString()]
  );

  try {
    await sendOtpSms(phone, code);
  } catch (err) {
    console.error('[SMS] فشل إرسال الرمز:', err.message);
    await db.run('DELETE FROM otp_codes WHERE id = ?', [otpId]);
    return res.status(502).json({ error: 'تعذر إرسال رمز التحقق حالياً. حاول بعد قليل أو تواصل مع الدعم.' });
  }

  const payload = {
    ok: true,
    phone: formatPhone(phone),
    masked: maskPhone(phone),
    expiresIn: config.otp.ttlSeconds,
    resendAfter: config.otp.resendSeconds,
  };
  if (config.sms.devShowOtp) payload.devCode = code;
  return res.json(payload);
}));

/* ------------------------------------------------------------------ */
/*  Phone OTP — verify                                                 */
/* ------------------------------------------------------------------ */
router.post('/otp/verify', otpVerifyLimiter, ah(async (req, res) => {
  const phone = normalizeSaudiPhone(req.body.phone);
  if (!phone) return res.status(400).json({ error: 'رقم الجوال غير صحيح.' });

  const code = toLatinDigits(String(req.body.code || '')).replace(/\D/g, '');
  if (code.length !== config.otp.length) {
    return res.status(400).json({ error: `أدخل رمز التحقق المكوّن من ${config.otp.length} أرقام.` });
  }

  const isLink = Boolean(req.user);
  const purpose = isLink ? 'link' : 'login';

  const row = await db.get(
    'SELECT * FROM otp_codes WHERE phone = ? AND purpose = ? AND consumed_at IS NULL ORDER BY created_at DESC LIMIT 1',
    [phone, purpose]
  );

  if (!row) {
    return res.status(400).json({ error: 'لا يوجد رمز تحقق صالح لهذا الرقم. اطلب رمزاً جديداً.', code: 'OTP_MISSING' });
  }
  if (new Date(row.expires_at).getTime() <= Date.now()) {
    return res.status(400).json({ error: 'انتهت صلاحية رمز التحقق. اطلب رمزاً جديداً.', code: 'OTP_EXPIRED' });
  }
  if (row.attempts >= config.otp.maxAttempts) {
    return res.status(429).json({ error: 'تجاوزت عدد المحاولات المسموح بها. اطلب رمزاً جديداً.', code: 'OTP_LOCKED' });
  }

  const valid = safeEqual(hashOtp(phone, purpose, code), row.code_hash);
  if (!valid) {
    const attempts = row.attempts + 1;
    await db.run('UPDATE otp_codes SET attempts = ? WHERE id = ?', [attempts, row.id]);
    const left = Math.max(0, config.otp.maxAttempts - attempts);
    return res.status(400).json({ error: 'رمز التحقق غير صحيح.', code: 'OTP_INVALID', attemptsLeft: left });
  }

  // Validate everything that could fail *before* consuming the single-use code.
  let existingUser = null;
  if (!isLink) {
    existingUser = await db.get('SELECT * FROM users WHERE phone = ?', [phone]);
    if (existingUser && existingUser.is_blocked) {
      return res.status(403).json({ error: 'هذا الحساب موقوف. تواصل مع الدعم.', code: 'ACCOUNT_BLOCKED' });
    }
    if (!existingUser && !isValidName(req.body.name)) {
      return res.status(400).json({ error: 'أدخل اسمك الكامل لإنشاء حساب جديد.', code: 'NAME_REQUIRED' });
    }
  }

  // Single use: only the request that flips consumed_at wins.
  const consumed = await db.run('UPDATE otp_codes SET consumed_at = ? WHERE id = ? AND consumed_at IS NULL', [new Date().toISOString(), row.id]);
  if (consumed.changes !== 1) {
    return res.status(400).json({ error: 'تم استخدام هذا الرمز بالفعل. اطلب رمزاً جديداً.', code: 'OTP_USED' });
  }

  const nowIso = new Date().toISOString();

  /* ---- Linking a phone to the signed-in account ---- */
  if (isLink) {
    try {
      await db.run('UPDATE users SET phone = ? WHERE id = ?', [phone, req.user.id]);
    } catch (err) {
      if (db.isUniqueViolation(err)) {
        return res.status(409).json({ error: 'هذا الرقم مرتبط بحساب آخر.' });
      }
      throw err;
    }
    return res.json({ ok: true, linked: true, user: publicUser(await getFreshUser(req.user.id)) });
  }

  /* ---- Login / sign-up ---- */
  let user = existingUser;
  if (!user) {
    try {
      const id = crypto.randomUUID();
      await db.run('INSERT INTO users (id, name, phone, last_login_at, created_at) VALUES (?, ?, ?, ?, ?)', [
        id,
        cleanName(req.body.name),
        phone,
        nowIso,
        nowIso,
      ]);
      user = await db.get('SELECT * FROM users WHERE id = ?', [id]);
    } catch (err) {
      if (!db.isUniqueViolation(err)) throw err;
      user = await db.get('SELECT * FROM users WHERE phone = ?', [phone]);
    }
  } else {
    await db.run('UPDATE users SET last_login_at = ? WHERE id = ?', [nowIso, user.id]);
  }

  if (req.user) await destroySession(req, res); // never keep a previous identity's session alive
  await createSession(user.id, req, res);
  const fresh = await getFreshUser(user.id);
  return res.json({ ok: true, user: publicUser(fresh), redirect: safeNext(req.body.next, '/account') });
}));

/* ------------------------------------------------------------------ */
/*  Telegram login via bot deep link (t.me/<bot>?start=<token>)        */
/* ------------------------------------------------------------------ */
router.post('/telegram/start', telegramLimiter, ah(async (req, res) => {
  if (!telegram.enabled()) {
    return res.status(503).json({ error: 'تسجيل الدخول عبر تلجرام غير مفعّل حالياً.' });
  }
  if (req.user && req.user.telegramId) {
    return res.status(400).json({ error: 'حسابك مربوط بحساب تلجرام بالفعل.' });
  }

  const request = await telegram.createLoginRequest(req.user ? req.user.id : null);
  return res.json({
    ok: true,
    token: request.token,
    url: request.url,
    purpose: request.purpose,
    expiresIn: request.expiresIn,
  });
}));

router.post('/telegram/status', telegramStatusLimiter, ah(async (req, res) => {
  if (!telegram.enabled()) {
    return res.status(503).json({ error: 'تسجيل الدخول عبر تلجرام غير مفعّل حالياً.' });
  }

  const token = String(req.body.token || '');
  if (!/^[a-f0-9]{48}$/.test(token)) {
    return res.status(400).json({ error: 'طلب غير صالح.' });
  }

  // Pull fresh updates from Telegram so a /start <token> message confirms the request.
  await telegram.pollOnce();

  const request = await telegram.getRequest(token);
  if (!request) {
    return res.status(404).json({ error: 'انتهت صلاحية طلب الدخول. اضغط للبدء من جديد.', code: 'TG_EXPIRED' });
  }
  if (request.status === 'pending') {
    if (new Date(request.expires_at).getTime() <= Date.now()) {
      return res.status(410).json({ error: 'انتهت صلاحية الرابط (10 دقائق). اضغط للبدء من جديد.', code: 'TG_EXPIRED' });
    }
    return res.json({ ok: true, status: 'pending' });
  }
  if (request.status === 'consumed') {
    return res.status(409).json({ error: 'تم استخدام هذا الرابط بالفعل. أعد المحاولة.', code: 'TG_USED' });
  }

  // A link request may only be consumed by the account that created it.
  if (request.purpose === 'link') {
    if (!req.user) {
      return res.status(401).json({ error: 'انتهت جلستك. سجّل الدخول ثم أعد ربط تلجرام.', code: 'AUTH_REQUIRED' });
    }
    if (request.user_id && request.user_id !== req.user.id) {
      return res.status(403).json({ error: 'هذا الطلب يخص حساباً آخر.' });
    }
  }

  // Confirmed → consume atomically so the token works exactly once.
  const consumed = await db.run("UPDATE tg_login_requests SET status = 'consumed', consumed_at = ? WHERE token = ? AND status = 'confirmed'", [
    new Date().toISOString(),
    token,
  ]);
  if (consumed.changes !== 1) {
    return res.status(409).json({ error: 'تم استخدام هذا الرابط بالفعل. أعد المحاولة.', code: 'TG_USED' });
  }

  const tg = { id: request.telegram_id, username: request.telegram_username, name: request.telegram_name };
  const nowIso = new Date().toISOString();

  /* ---- Link Telegram to the signed-in account ---- */
  if (request.purpose === 'link') {
    if (!req.user) {
      return res.status(401).json({ error: 'انتهت جلستك. سجّل الدخول ثم أعد ربط تلجرام.', code: 'AUTH_REQUIRED' });
    }
    try {
      const owner = await db.get('SELECT id FROM users WHERE telegram_id = ?', [tg.id]);
      if (owner && owner.id !== req.user.id) {
        return res.status(409).json({ error: 'حساب تلجرام هذا مرتبط بحساب آخر.' });
      }
      await db.run('UPDATE users SET telegram_id = ?, telegram_username = ?, telegram_name = ? WHERE id = ?', [
        tg.id,
        tg.username || null,
        tg.name,
        req.user.id,
      ]);
    } catch (err) {
      if (db.isUniqueViolation(err)) return res.status(409).json({ error: 'حساب تلجرام هذا مرتبط بحساب آخر.' });
      throw err;
    }
    return res.json({ ok: true, linked: true, user: publicUser(await getFreshUser(req.user.id)), redirect: '/account?linked=telegram' });
  }

  /* ---- Login / sign-up with Telegram ---- */
  let user = await db.get('SELECT * FROM users WHERE telegram_id = ?', [tg.id]);
  if (user && user.is_blocked) {
    return res.status(403).json({ error: 'هذا الحساب موقوف. تواصل مع الدعم.', code: 'ACCOUNT_BLOCKED' });
  }
  if (!user) {
    try {
      const id = crypto.randomUUID();
      await db.run(
        'INSERT INTO users (id, name, telegram_id, telegram_username, telegram_name, last_login_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [id, tg.name, tg.id, tg.username || null, tg.name, nowIso, nowIso]
      );
      user = await db.get('SELECT * FROM users WHERE id = ?', [id]);
    } catch (err) {
      if (!db.isUniqueViolation(err)) throw err;
      user = await db.get('SELECT * FROM users WHERE telegram_id = ?', [tg.id]);
    }
  } else {
    await db.run('UPDATE users SET telegram_username = ?, telegram_name = ?, last_login_at = ? WHERE id = ?', [
      tg.username || null,
      tg.name,
      nowIso,
      user.id,
    ]);
  }

  if (req.user) await destroySession(req, res);
  await createSession(user.id, req, res);
  return res.json({ ok: true, user: publicUser(await getFreshUser(user.id)), redirect: safeNext(req.body.next, '/account') });
}));

module.exports = router;
