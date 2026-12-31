'use strict';

const crypto = require('crypto');
const rateLimit = require('express-rate-limit');
const config = require('../config');
const db = require('../db');
const { sha256, safeEqual } = require('../utils/helpers');
const { decorateUser } = require('../services/auth');
const { getSettings } = require('../services/settings');

/** Per-request context: CSP nonce, session/user resolution, CSRF token for views. */
async function attachContext(req, res, next) {
  res.locals.cspNonce = crypto.randomBytes(16).toString('base64');
  res.locals.currentPath = req.path;
  res.locals.user = null;
  res.locals.csrfToken = '';
  res.locals.site = {};
  res.locals.query = req.query || {};
  req.user = null;
  req.session = null;

  try {
    await db.ready();
    const token = req.cookies ? req.cookies[config.sessionCookie] : null;
    if (token && /^[a-f0-9]{64}$/.test(token)) {
      const row = await db.get(
        `SELECT s.token_hash, s.csrf_token, s.expires_at, u.*
         FROM sessions s JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = ?`,
        [sha256(token)]
      );

      if (row && new Date(row.expires_at).getTime() > Date.now()) {
        if (row.is_blocked) {
          await db.run('DELETE FROM sessions WHERE token_hash = ?', [row.token_hash]);
        } else {
          const user = decorateUser(row);
          req.user = user;
          req.session = { csrfToken: row.csrf_token, expiresAt: row.expires_at };
          res.locals.user = user;
          res.locals.csrfToken = row.csrf_token;
          // Touch last_seen without blocking the response path.
          db.run('UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?', [new Date().toISOString(), row.token_hash]).catch(() => {});
        }
      } else if (row) {
        await db.run('DELETE FROM sessions WHERE token_hash = ?', [row.token_hash]);
      }
    }

    res.locals.site = await getSettings();
    res.locals.announcements = [];
    if (!req.path.startsWith('/admin') && !req.path.startsWith('/api')) {
      try {
        res.locals.announcements = await db.all('SELECT * FROM announcements WHERE is_active = 1 ORDER BY created_at DESC LIMIT 2');
      } catch (_) {
        res.locals.announcements = [];
      }
    }
    next();
  } catch (err) {
    next(err);
  }
}

/** Reject cross-site state-changing requests (defence in depth on top of SameSite cookies + CSRF tokens). */
function sameOrigin(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const origin = req.get('origin');
  if (!origin) return next();
  let host;
  try {
    host = new URL(origin).host;
  } catch {
    return res.status(403).json({ error: 'طلب مرفوض.' });
  }
  if (host !== req.get('host')) return res.status(403).json({ error: 'طلب مرفوض (مصدر غير مطابق).' });
  next();
}

function makeLimiter(windowMs, limit, message) {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    handler: (req, res) => res.status(429).json({ error: message }),
  });
}

// IP limits are generous because many students can share one school/NAT IP;
// the per-phone limits in the OTP route are the primary abuse control.
const apiLimiter = makeLimiter(60 * 1000, 300, 'عدد الطلبات كبير، حاول بعد قليل.');
const otpRequestLimiter = makeLimiter(10 * 60 * 1000, 30, 'محاولات كثيرة لطلب رمز التحقق، حاول بعد 10 دقائق.');
const otpVerifyLimiter = makeLimiter(10 * 60 * 1000, 60, 'محاولات تحقق كثيرة، حاول بعد 10 دقائق.');
const telegramLimiter = makeLimiter(10 * 60 * 1000, 30, 'محاولات كثيرة، حاول بعد قليل.');
// The browser polls the login status every ~2s for up to 10 minutes.
const telegramStatusLimiter = makeLimiter(10 * 60 * 1000, 900, 'عدد كبير من الاستعلامات، انتظر قليلاً.');
const reviewLimiter = makeLimiter(10 * 60 * 1000, 10, 'أرسلت تقييمات كثيرة، حاول بعد قليل.');

/**
 * Guard for /api routes: guests may only reach the auth endpoints,
 * authenticated users must present the per-session CSRF token on writes.
 */
function apiGuard(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();

  if (req.user) {
    const token = req.get('x-csrf-token') || '';
    if (!token || !safeEqual(token, req.session.csrfToken)) {
      return res.status(403).json({ error: 'رمز الحماية غير صالح، أعد تحميل الصفحة وحاول مجدداً.', code: 'CSRF' });
    }
    return next();
  }

  // Guests may use auth endpoints and the quiz simulator (results are simply not saved).
  const guestExact = ['/auth/otp/request', '/auth/otp/verify', '/auth/telegram/start', '/auth/telegram/status'];
  if (guestExact.includes(req.path) || req.path.startsWith('/quiz/')) return next();

  return res.status(401).json({ error: 'يجب تسجيل الدخول أولاً.', code: 'AUTH_REQUIRED' });
}

function requireAuth(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'يجب تسجيل الدخول أولاً.', code: 'AUTH_REQUIRED' });
  next();
}

function requireAdmin(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'يجب تسجيل الدخول أولاً.', code: 'AUTH_REQUIRED' });
  if (!req.user.isAdmin) return res.status(403).json({ error: 'هذه الصفحة مخصصة للمشرفين فقط.' });
  next();
}

/** Redirect guests to the login page, preserving where they wanted to go. */
function requirePageAuth(req, res, next) {
  if (req.user) return next();
  const target = encodeURIComponent(req.originalUrl || '/account');
  return res.redirect(`/login?next=${target}`);
}

/** Admin pages: guests → login, signed-in non-admins → 403 page. */
function requireAdminPage(req, res, next) {
  if (!req.user) {
    const target = encodeURIComponent(req.originalUrl || '/admin');
    return res.redirect(`/login?next=${target}`);
  }
  if (!req.user.isAdmin) {
    return res.status(403).render('forbidden', {
      page: 'admin',
      title: 'غير مصرح | خلك بيسك',
      description: '',
    });
  }
  next();
}

/** Validate the CSRF token on classic HTML form submissions (renders 403 page on failure). */
function verifyFormCsrf(req, res, next) {
  const token = req.body && req.body._csrf;
  if (!req.session || !safeEqual(String(token || ''), req.session.csrfToken)) {
    return res.status(403).render('forbidden', {
      page: 'admin',
      title: 'غير مصرح | خلك بيسك',
      description: '',
    });
  }
  next();
}

function noStore(req, res, next) {
  res.set('Cache-Control', 'no-store');
  next();
}

module.exports = {
  attachContext, sameOrigin, apiLimiter, otpRequestLimiter, otpVerifyLimiter, telegramLimiter, telegramStatusLimiter,
  reviewLimiter, apiGuard, requireAuth, requireAdmin, requirePageAuth, requireAdminPage, verifyFormCsrf, noStore,
};
