'use strict';

const crypto = require('crypto');
const config = require('../config');
const { db } = require('../db');
const { sha256, safeEqual, randomToken } = require('../utils/helpers');

/** Hash an OTP bound to phone + purpose so a leaked DB row cannot be replayed elsewhere. */
function hashOtp(phone, purpose, code) {
  return crypto.createHmac('sha256', config.otpSecret).update(`${phone}|${purpose}|${code}`).digest('hex');
}

/** Create a server-side session and set the httpOnly cookie. Returns the CSRF token. */
function createSession(userId, req, res) {
  const token = randomToken(32);
  const csrfToken = randomToken(24);
  const expiresAt = new Date(Date.now() + config.sessionDays * 24 * 3600 * 1000).toISOString();
  const ua = String(req.get('user-agent') || '').slice(0, 255);

  // Limit concurrent sessions per user (keeps the table small, revokes stale devices).
  const active = db
    .prepare('SELECT token_hash FROM sessions WHERE user_id = ? ORDER BY last_seen_at DESC')
    .all(userId);
  if (active.length >= 10) {
    const del = db.prepare('DELETE FROM sessions WHERE token_hash = ?');
    for (const row of active.slice(9)) del.run(row.token_hash);
  }

  db.prepare('INSERT INTO sessions (token_hash, user_id, csrf_token, ip, user_agent, expires_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(sha256(token), userId, csrfToken, String(req.ip || '').slice(0, 64), ua, expiresAt);

  res.cookie(config.sessionCookie, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.secureCookies,
    maxAge: config.sessionDays * 24 * 3600 * 1000,
    path: '/',
  });
  return csrfToken;
}

/** Revoke the current session and clear the cookie. */
function destroySession(req, res) {
  const token = req.cookies && req.cookies[config.sessionCookie];
  if (token) {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256(token));
  }
  res.clearCookie(config.sessionCookie, { path: '/' });
}

/**
 * Verify data received from the Telegram Login Widget.
 * https://core.telegram.org/widgets/login#checking-authorization
 */
function verifyTelegramAuth(payload, botToken, maxAgeSeconds = 86400) {
  if (!payload || typeof payload !== 'object') return { ok: false, error: 'invalid' };
  const hash = payload.hash;
  if (typeof hash !== 'string' || !/^[a-f0-9]{64}$/i.test(hash)) return { ok: false, error: 'invalid_hash' };

  // Only the fields Telegram actually signs are used, so extra client-sent keys cannot interfere.
  const signedKeys = ['id', 'first_name', 'last_name', 'username', 'photo_url', 'auth_date'];
  const fields = {};
  for (const key of signedKeys) {
    if (payload[key] !== undefined && payload[key] !== null && payload[key] !== '') fields[key] = String(payload[key]);
  }
  if (!fields.id || !fields.auth_date) return { ok: false, error: 'missing_fields' };
  if (!/^\d{1,20}$/.test(fields.id)) return { ok: false, error: 'invalid_id' };

  const dataCheckString = Object.keys(fields)
    .sort()
    .map((k) => `${k}=${fields[k]}`)
    .join('\n');
  const secretKey = crypto.createHash('sha256').update(botToken).digest();
  const computed = crypto.createHmac('sha256', secretKey).update(dataCheckString).digest('hex');
  if (!safeEqual(computed, hash.toLowerCase())) return { ok: false, error: 'bad_signature' };

  const authDate = Number(fields.auth_date);
  if (!Number.isFinite(authDate)) return { ok: false, error: 'bad_auth_date' };
  const age = Math.floor(Date.now() / 1000) - authDate;
  if (age > maxAgeSeconds || age < -300) return { ok: false, error: 'expired' };

  return {
    ok: true,
    user: {
      id: fields.id,
      firstName: fields.first_name || '',
      lastName: fields.last_name || '',
      username: fields.username || '',
      photoUrl: fields.photo_url || '',
    },
  };
}

function isAdminRow(row) {
  if (!row) return false;
  if (row.phone && config.adminPhones.includes(row.phone)) return true;
  if (row.telegram_id && config.adminTelegramIds.includes(String(row.telegram_id))) return true;
  return false;
}

/** Turn a DB user row into the shape used by views / API responses. */
function decorateUser(row) {
  if (!row) return null;
  const paidActive = Boolean(
    row.plan_code !== 'free' && row.plan_expires_at && new Date(row.plan_expires_at).getTime() > Date.now()
  );
  return {
    id: row.id,
    name: row.name,
    phone: row.phone,
    telegramId: row.telegram_id,
    telegramUsername: row.telegram_username,
    planCode: row.plan_code,
    planExpiresAt: row.plan_expires_at,
    effectivePlan: paidActive ? row.plan_code : 'free',
    isPaid: paidActive,
    isAdmin: isAdminRow(row),
    createdAt: row.created_at,
  };
}

function canAccessLesson(user, lesson) {
  if (!lesson) return false;
  if (lesson.is_free) return true;
  return Boolean(user && user.isPaid);
}

module.exports = { hashOtp, createSession, destroySession, verifyTelegramAuth, decorateUser, canAccessLesson, isAdminRow };
