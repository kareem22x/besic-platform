'use strict';

const fs = require('fs');
const path = require('path');
const express = require('express');
const helmet = require('helmet');
const cookieParser = require('cookie-parser');

const config = require('./config');
const db = require('./db');
const { attachContext, sameOrigin, apiLimiter, apiGuard } = require('./middleware/security');
const helpers = require('./utils/helpers');
const { formatPhone, maskPhone } = require('./utils/phone');

const authRoutes = require('./routes/auth');
const adminRoutes = require('./routes/admin');
const apiRoutes = require('./routes/api');
const pageRoutes = require('./routes/pages');

const app = express();

app.disable('x-powered-by');
if (config.trustProxy) app.set('trust proxy', 1);

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, '..', 'views'));

/* ---- View helpers (all values escaped by EJS unless explicitly raw) ---- */
app.locals.icon = (name, cls = 'icon') =>
  `<svg class="${cls}" aria-hidden="true" focusable="false"><use href="#i-${name}"></use></svg>`;
app.locals.formatDateTime = helpers.formatDateTime;
app.locals.formatDate = helpers.formatDate;
app.locals.formatNumber = helpers.formatNumber;
app.locals.formatPhone = formatPhone;
app.locals.maskPhone = maskPhone;
app.locals.siteName = 'خلك بيسك';
app.locals.year = new Date().getFullYear();
app.locals.telegramEnabled = config.telegram.enabled;
app.locals.telegramBotUsername = config.telegram.botUsername;
app.locals.supportTelegram = config.supportTelegram;
app.locals.paymentNote = config.paymentNote;
app.locals.devShowOtp = config.sms.devShowOtp;
app.locals.assetVersion = require('../package.json').version;

/* ---- Core middleware ---- */
app.use(cookieParser());
app.use(attachContext);

/* ---- Security headers (CSP with per-request nonce, no unsafe scripts) ---- */
app.use(
  helmet({
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"],
        baseUri: ["'self'"],
        scriptSrc: ["'self'", 'https://cdn.jsdelivr.net', (req, res) => `'nonce-${res.locals.cspNonce}'`],
        styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
        fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
        imgSrc: ["'self'", 'data:', 'https://*.supabase.co'],
        connectSrc: ["'self'", 'https://dem.rumt-zh.com'],
        frameSrc: ["'self'", 'https://www.youtube-nocookie.com'],
        objectSrc: ["'none'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
        upgradeInsecureRequests: config.isProd ? [] : null,
      },
    },
    crossOriginEmbedderPolicy: false,
    crossOriginResourcePolicy: { policy: 'same-origin' },
    frameguard: { action: 'deny' },
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
    hsts: config.isProd ? { maxAge: 15552000, includeSubDomains: true } : false,
  })
);

/* ---- Static assets ---- */
app.use(
  express.static(path.join(__dirname, '..', 'public'), {
    index: false,
    maxAge: config.isProd ? '7d' : 0,
    etag: true,
  })
);

/* ---- Body parsing + same-origin enforcement for writes ---- */
app.use(express.json({ limit: '32kb' }));
app.use(express.urlencoded({ extended: false, limit: '800kb' }));
app.use(sameOrigin);

/* ---- Uploaded files served from the configured upload dir (works from /tmp on Vercel) ---- */
app.get('/uploads/:name', (req, res, next) => {
  const name = String(req.params.name || '');
  if (!/^[a-f0-9]{8,64}\.[a-z0-9]{2,5}$/.test(name)) return next();
  const file = path.join(config.uploadDir, name);
  if (!fs.existsSync(file)) return next();
  res.setHeader('Cache-Control', 'public, max-age=86400');
  res.sendFile(file);
});

/* ---- Health check & favicon ---- */
app.get('/healthz', (req, res) => res.json({ ok: true, db: db.driver }));
app.get('/favicon.ico', (req, res) => res.redirect(301, '/favicon.svg'));

/* ---- API (rate limited; guests limited to auth endpoints; CSRF on writes) ---- */
app.use('/api', apiLimiter, apiGuard);
app.use('/api/auth', authRoutes);
app.use('/api', apiRoutes);

/* ---- Admin dashboard ---- */
app.use('/admin', adminRoutes);

/* ---- Public pages ---- */
app.use('/', pageRoutes);

/* ---- 404 ---- */
app.use((req, res) => {
  if (req.path.startsWith('/api/')) return res.status(404).json({ error: 'العنوان غير موجود.' });
  return res.status(404).render('404', {
    page: '404',
    title: 'الصفحة غير موجودة',
    description: '',
  });
});

/* ---- Error handler ---- */
app.use((err, req, res, next) => {
  if (err && err.code === 'LIMIT_FILE_SIZE') {
    return res.redirect('/admin/files?err=upload_big');
  }
  if (err && (err.type === 'entity.parse.failed' || err.type === 'entity.too.large')) {
    return res.status(400).json({ error: 'طلب غير صالح.' });
  }
  console.error('[ERROR]', err && err.stack ? err.stack : err);
  if (res.headersSent) return next(err);
  if (req.path.startsWith('/api/')) return res.status(500).json({ error: 'حدث خطأ غير متوقع، حاول مرة أخرى.' });
  return res.status(500).render('500', {
    page: '500',
    title: 'خطأ غير متوقع',
    description: '',
  });
});

module.exports = app;
