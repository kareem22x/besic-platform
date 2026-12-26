'use strict';

const crypto = require('crypto');
const config = require('../config');
const db = require('../db');
const { sha256, randomToken } = require('../utils/helpers');

/** Hash an OTP bound to phone + purpose so a leaked DB row cannot be replayed elsewhere. */
function hashOtp(phone, purpose, code) {
  return crypto.createHmac('sha256', config.otpSecret).update(`${phone}|${purpose}|${code}`).digest('hex');
}

/** Create a server-side session and set the httpOnly cookie. Returns the CSRF token. */
async function createSession(userId, req, res) {
  const token = randomToken(32);
  const csrfToken = randomToken(24);
  const now = new Date().toISOString();
  const expiresAt = new Date(Date.now() + config.sessionDays * 24 * 3600 * 1000).toISOString();
  const ua = String(req.get('user-agent') || '').slice(0, 255);

  // Limit concurrent sessions per user (keeps the table small, revokes stale devices).
  const active = await db.all('SELECT token_hash FROM sessions WHERE user_id = ? ORDER BY last_seen_at DESC', [userId]);
  for (const row of active.slice(9)) {
    await db.run('DELETE FROM sessions WHERE token_hash = ?', [row.token_hash]);
  }

  await db.run(
    'INSERT INTO sessions (token_hash, user_id, csrf_token, ip, user_agent, created_at, last_seen_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    [sha256(token), userId, csrfToken, String(req.ip || '').slice(0, 64), ua, now, now, expiresAt]
  );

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
async function destroySession(req, res) {
  const token = req.cookies && req.cookies[config.sessionCookie];
  if (token) await db.run('DELETE FROM sessions WHERE token_hash = ?', [sha256(token)]);
  res.clearCookie(config.sessionCookie, { path: '/' });
}

function isAdminRow(row) {
  if (!row) return false;
  if (row.role === 'admin') return true;
  if (row.phone && config.adminPhones.includes(row.phone)) return true;
  if (row.telegram_id && config.adminTelegramIds.includes(String(row.telegram_id))) return true;
  return false;
}

/** Turn a DB user row into the shape used by views / API responses. */
function decorateUser(row) {
  if (!row) return null;
  const paidActive = Boolean(
    row.plan_code && row.plan_code !== 'free' && row.plan_expires_at && new Date(row.plan_expires_at).getTime() > Date.now()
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
    isBlocked: Boolean(row.is_blocked),
    createdAt: row.created_at,
    lastLoginAt: row.last_login_at,
  };
}

/** Free lessons are open to everyone; paid lessons require an active paid plan (admins see everything). */
function canAccessLesson(user, lesson) {
  if (!lesson) return false;
  if (lesson.is_free) return true;
  if (!user) return false;
  if (user.isAdmin) return true;
  return Boolean(user.isPaid);
}

module.exports = { hashOtp, createSession, destroySession, decorateUser, canAccessLesson, isAdminRow };
