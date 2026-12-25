'use strict';

const express = require('express');
const crypto = require('crypto');
const config = require('../config');
const { db } = require('../db');
const { normalizeSaudiPhone, formatPhone, maskPhone, toLatinDigits } = require('../utils/phone');
const { hashOtp, createSession, destroySession, verifyTelegramAuth, decorateUser } = require('../services/auth');
const { sendOtpSms } = require('../services/sms');
const { isValidName, cleanName, safeEqual, safeNext } = require('../utils/helpers');
const { otpRequestLimiter, otpVerifyLimiter, telegramLimiter } = require('../middleware/security');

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

function getFreshUser(id) {
  return decorateUser(db.prepare('SELECT * FROM users WHERE id = ?').get(id));
}

/* ------------------------------------------------------------------ */
/*  Phone OTP — request                                                */
/* ------------------------------------------------------------------ */
router.post('/otp/request', otpRequestLimiter, async (req, res) => {
  const phone = normalizeSaudiPhone(req.body.phone);
  if (!phone) {
    return res.status(400).json({ error: 'أدخل رقم جوال سعودي صحيح يبدأ بـ 05 (مثال: 05XXXXXXXX).' });
  }

  const isLink = Boolean(req.user);
  const purpose = isLink ? 'link' : 'login';
  const existing = db.prepare('SELECT id, name FROM users WHERE phone = ?').get(phone);

  if (isLink) {
    if (existing && existing.id === req.user.id) {
      return res.status(400).json({ error: 'هذا الرقم مرتبط بحسابك بالفعل.' });
    }
    if (existing) {
      return res.status(409).json({ error: 'هذا الرقم مرتبط بحساب آخر. استخدم رقماً مختلفاً.' });
    }
  } else if (!existing) {
    // New account: require a valid name up front so verification can create the user atomically.
    if (!isValidName(req.body.name)) {
      return res.status(400).json({ error: 'أدخل اسمك الكامل (حرفان على الأقل) لإنشاء حساب جديد.', code: 'NAME_REQUIRED' });
    }
  }

  const now = Date.now();
  const hourAgo = new Date(now - 3600 * 1000).toISOString();
  const recent = db
    .prepare('SELECT created_at FROM otp_codes WHERE phone = ? AND purpose = ? AND created_at > ? ORDER BY id DESC')
    .all(phone, purpose, hourAgo);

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
  const expiresAt = new Date(now + config.otp.ttlSeconds * 1000).toISOString();
  const info = db
    .prepare(
      `INSERT INTO otp_codes (phone, purpose, user_id, code_hash, expires_at, ip)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run(phone, purpose, isLink ? req.user.id : existing ? existing.id : null, hashOtp(phone, purpose, code), expiresAt, String(req.ip || '').slice(0, 64));

  try {
    await sendOtpSms(phone, code);
  } catch (err) {
    console.error('[SMS] فشل إرسال الرمز:', err.message);
    db.prepare('DELETE FROM otp_codes WHERE id = ?').run(info.lastInsertRowid);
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
});

/* ------------------------------------------------------------------ */
/*  Phone OTP — verify                                                 */
/* ------------------------------------------------------------------ */
router.post('/otp/verify', otpVerifyLimiter, (req, res) => {
  const phone = normalizeSaudiPhone(req.body.phone);
  if (!phone) return res.status(400).json({ error: 'رقم الجوال غير صحيح.' });

  const code = toLatinDigits(String(req.body.code || '')).replace(/\D/g, '');
  if (code.length !== config.otp.length) {
    return res.status(400).json({ error: `أدخل رمز التحقق المكوّن من ${config.otp.length} أرقام.` });
  }

  const isLink = Boolean(req.user);
  const purpose = isLink ? 'link' : 'login';

  const row = db
    .prepare('SELECT * FROM otp_codes WHERE phone = ? AND purpose = ? AND consumed_at IS NULL ORDER BY id DESC LIMIT 1')
    .get(phone, purpose);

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
    db.prepare('UPDATE otp_codes SET attempts = ? WHERE id = ?').run(attempts, row.id);
    const left = Math.max(0, config.otp.maxAttempts - attempts);
    return res.status(400).json({ error: 'رمز التحقق غير صحيح.', code: 'OTP_INVALID', attemptsLeft: left });
  }

  // Validate everything that could fail *before* consuming the single-use code.
  let existingUser = null;
  if (!isLink) {
    existingUser = db.prepare('SELECT * FROM users WHERE phone = ?').get(phone);
    if (!existingUser && !isValidName(req.body.name)) {
      return res.status(400).json({ error: 'أدخل اسمك الكامل لإنشاء حساب جديد.', code: 'NAME_REQUIRED' });
    }
  }

  // Single use: only the request that flips consumed_at wins.
  const consumed = db.prepare('UPDATE otp_codes SET consumed_at = ? WHERE id = ? AND consumed_at IS NULL').run(new Date().toISOString(), row.id);
  if (consumed.changes !== 1) {
    return res.status(400).json({ error: 'تم استخدام هذا الرمز بالفعل. اطلب رمزاً جديداً.', code: 'OTP_USED' });
  }

  const nowIso = new Date().toISOString();

  /* ---- Linking a phone to the signed-in account ---- */
  if (isLink) {
    try {
      db.prepare('UPDATE users SET phone = ? WHERE id = ?').run(phone, req.user.id);
    } catch (err) {
      if (String(err.code).startsWith('SQLITE_CONSTRAINT')) {
        return res.status(409).json({ error: 'هذا الرقم مرتبط بحساب آخر.' });
      }
      throw err;
    }
    return res.json({ ok: true, linked: true, user: publicUser(getFreshUser(req.user.id)) });
  }

  /* ---- Login / sign-up ---- */
  let user = existingUser;
  if (!user) {
    try {
      const info = db
        .prepare('INSERT INTO users (name, phone, last_login_at) VALUES (?, ?, ?)')
        .run(cleanName(req.body.name), phone, nowIso);
      user = db.prepare('SELECT * FROM users WHERE id = ?').get(info.lastInsertRowid);
    } catch (err) {
      if (!String(err.code).startsWith('SQLITE_CONSTRAINT')) throw err;
      user = db.prepare('SELECT * FROM users WHERE phone = ?').get(phone);
    }
  } else {
    db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').run(nowIso, user.id);
  }

  if (req.user) destroySession(req, res); // never keep a previous identity's session alive
  createSession(user.id, req, res);
  const fresh = getFreshUser(user.id);
  return res.json({ ok: true, user: publicUser(fresh), redirect: safeNext(req.body.next, '/account') });
});

/* ------------------------------------------------------------------ */
/*  Telegram Login Widget callback (verified server-side)              */
/* ------------------------------------------------------------------ */
router.post('/telegram', telegramLimiter, (req, res) => {
  if (!config.telegram.enabled) {
    return res.status(503).json({ error: 'تسجيل الدخول عبر تلجرام غير مفعّل حالياً.' });
  }

  const body = req.body || {};
  const cookieValue = String(req.cookies[config.telegram.stateCookie] || '');
  const sep = cookieValue.indexOf(':');
  const purpose = sep >= 0 ? cookieValue.slice(0, sep) : '';
  const stateToken = sep >= 0 ? cookieValue.slice(sep + 1) : '';

  if (!stateToken || typeof body.state !== 'string' || !safeEqual(body.state, stateToken)) {
    return res.status(400).json({ error: 'انتهت صلاحية جلسة الربط. أعد تحميل الصفحة وحاول مجدداً.', code: 'TG_STATE' });
  }
  res.clearCookie(config.telegram.stateCookie, { path: '/' });

  const verified = verifyTelegramAuth(body, config.telegram.botToken, config.telegram.maxAgeSeconds);
  if (!verified.ok) {
    return res.status(400).json({ error: 'تعذر التحقق من حساب تلجرام. حاول مرة أخرى.', code: 'TG_INVALID' });
  }

  const tg = verified.user;
  const displayName = cleanName(`${tg.firstName} ${tg.lastName}`.trim() || tg.username || 'طالب تلجرام');
  const nowIso = new Date().toISOString();

  try {
    /* ---- Link Telegram to the signed-in account ---- */
    if (req.user && purpose === 'link') {
      const owner = db.prepare('SELECT id FROM users WHERE telegram_id = ?').get(tg.id);
      if (owner && owner.id !== req.user.id) {
        return res.status(409).json({ error: 'حساب تلجرام هذا مرتبط بحساب آخر.' });
      }
      db.prepare('UPDATE users SET telegram_id = ?, telegram_username = ?, telegram_name = ? WHERE id = ?').run(
        tg.id,
        tg.username || null,
        displayName,
        req.user.id
      );
      return res.json({ ok: true, linked: true, user: publicUser(getFreshUser(req.user.id)), redirect: '/account?linked=telegram' });
    }

    /* ---- Login / sign-up with Telegram ---- */
    let user = db.prepare('SELECT * FROM users WHERE telegram_id = ?').get(tg.id);
    if (!user) {
      const info = db
        .prepare('INSERT INTO users (name, telegram_id, telegram_username, telegram_name, last_login_at) VALUES (?, ?, ?, ?, ?)')
        .run(displayName, tg.id, tg.username || null, displayName, nowIso);
      user = db.prepare('SELECT * FROM users WHERE id = ?').get(info.lastInsertRowid);
    } else {
      db.prepare('UPDATE users SET telegram_username = ?, telegram_name = ?, last_login_at = ? WHERE id = ?').run(
        tg.username || null,
        displayName,
        nowIso,
        user.id
      );
    }

    if (req.user) destroySession(req, res);
    createSession(user.id, req, res);
    return res.json({ ok: true, user: publicUser(getFreshUser(user.id)), redirect: safeNext(body.next, '/account') });
  } catch (err) {
    if (String(err.code).startsWith('SQLITE_CONSTRAINT')) {
      return res.status(409).json({ error: 'تعارض في الحساب، حاول مرة أخرى.' });
    }
    throw err;
  }
});

module.exports = router;
