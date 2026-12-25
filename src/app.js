'use strict';

const path = require('path');
const express = require('express');
const helmet = require('helmet');
const cookieParser = require('cookie-parser');

const config = require('./config');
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
        scriptSrc: ["'self'", 'https://telegram.org', (req, res) => `'nonce-${res.locals.cspNonce}'`],
        styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
        fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
        imgSrc: ["'self'", 'data:', 'https://telegram.org', 'https://t.me'],
        connectSrc: ["'self'"],
        frameSrc: ['https://oauth.telegram.org', 'https://telegram.org'],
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
app.use(express.json({ limit: '16kb' }));
app.use(express.urlencoded({ extended: false, limit: '16kb' }));
app.use(sameOrigin);

/* ---- Health check & favicon ---- */
app.get('/healthz', (req, res) => res.json({ ok: true }));
app.get('/favicon.ico', (req, res) => res.redirect(301, '/favicon.svg'));

/* ---- API (rate limited; guests limited to auth endpoints; CSRF on writes) ---- */
app.use('/api', apiLimiter, apiGuard);
app.use('/api/auth', authRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api', apiRoutes);

/* ---- Pages ---- */
app.use('/', pageRoutes);

/* ---- 404 ---- */
app.use((req, res) => {
  if (req.path.startsWith('/api/')) return res.status(404).json({ error: 'العنوان غير موجود.' });
  return res.status(404).render('404', {
    page: '404',
    title: 'الصفحة غير موجودة | خلك بيسك',
    description: '',
  });
});

/* ---- Error handler ---- */
app.use((err, req, res, next) => {
  if (err && (err.type === 'entity.parse.failed' || err.type === 'entity.too.large')) {
    return res.status(400).json({ error: 'طلب غير صالح.' });
  }
  console.error('[ERROR]', err && err.stack ? err.stack : err);
  if (res.headersSent) return next(err);
  if (req.path.startsWith('/api/')) return res.status(500).json({ error: 'حدث خطأ غير متوقع، حاول مرة أخرى.' });
  return res.status(500).render('500', {
    page: '500',
    title: 'خطأ غير متوقع | خلك بيسك',
    description: '',
  });
});

module.exports = app;
