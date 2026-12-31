'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { normalizeSaudiPhone } = require('./utils/phone');

// Captured before dotenv loads so values coming from .env don't count as "set by the platform".
const explicitHost = process.env.HOST;
const injectedPort = process.env.PORT;

require('dotenv').config({ path: path.resolve(__dirname, '..', '.env') });

const ROOT = path.resolve(__dirname, '..');
const isProd = process.env.NODE_ENV === 'production';
// Vercel's filesystem is read-only except /tmp: keep the SQLite file (and runtime secrets) there.
const isVercel = Boolean(process.env.VERCEL);
const dataDir = isVercel && !process.env.DATA_DIR ? '/tmp/besic-data' : path.resolve(ROOT, process.env.DATA_DIR || 'data');
fs.mkdirSync(dataDir, { recursive: true });

const SECRETS_FILE = path.join(dataDir, 'runtime-secrets.json');

function loadRuntimeSecrets() {
  try {
    return JSON.parse(fs.readFileSync(SECRETS_FILE, 'utf8'));
  } catch {
    return {};
  }
}

const runtimeSecrets = loadRuntimeSecrets();
let secretsDirty = false;

/** Use env value when provided, otherwise generate once and persist (gitignored). */
function secret(envKey, fileKey) {
  if (process.env[envKey]) return process.env[envKey];
  if (!runtimeSecrets[fileKey]) {
    runtimeSecrets[fileKey] = crypto.randomBytes(48).toString('hex');
    secretsDirty = true;
  }
  return runtimeSecrets[fileKey];
}

const sessionSecret = secret('SESSION_SECRET', 'sessionSecret');
const otpSecret = secret('OTP_SECRET', 'otpSecret');

if (secretsDirty) {
  fs.writeFileSync(SECRETS_FILE, JSON.stringify(runtimeSecrets, null, 2), { mode: 0o600 });
}

const smsProvider = (process.env.SMS_PROVIDER || 'console').toLowerCase();
const telegramBotToken = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
const telegramBotUsername = (process.env.TELEGRAM_BOT_USERNAME || '').trim().replace(/^@/, '');
// Demo-only flag (never commit to production env): shows the OTP on the verify screen when no real SMS gateway exists.
const demoOtpMode = smsProvider === 'console' && process.env.DEMO_OTP_MODE === '1';

const config = {
  root: ROOT,
  isProd,
  isVercel,
  dataDir,
  port: Number(process.env.PORT) || 3000,
  // Hosting platforms inject PORT and expect the app on all interfaces; locally stay loopback-only.
  host: explicitHost || (injectedPort ? '0.0.0.0' : process.env.HOST || '127.0.0.1'),
  dbFile: process.env.DB_FILE ? path.resolve(ROOT, process.env.DB_FILE) : path.join(dataDir, 'besic.db'),

  // PostgreSQL / Supabase (الإنتاج). عند تركه فارغاً يُستخدم SQLite محلياً.
  databaseUrl: (process.env.DATABASE_URL || '').trim(),

  // Supabase Storage لرفع الملفات (اختياري؛ بدونه تُحفظ الملفات محلياً في public/uploads).
  supabase: {
    url: (process.env.SUPABASE_URL || '').trim().replace(/\/+$/, ''),
    serviceKey: (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim(),
    bucket: (process.env.SUPABASE_BUCKET || 'files').trim(),
    get configured() {
      return Boolean(this.url && this.serviceKey);
    },
  },
  // Vercel: the project folder is read-only, so uploads live in /tmp (served by /uploads/:name).
  uploadDir: isVercel && !process.env.UPLOAD_DIR ? path.join(os.tmpdir(), 'besic-uploads') : path.join(ROOT, 'public', 'uploads'),
  uploadMaxBytes: Number(process.env.UPLOAD_MAX_MB || 4) * 1024 * 1024,

  sessionSecret,
  otpSecret,
  sessionCookie: 'besic_sid',
  sessionDays: 30,
  secureCookies: process.env.COOKIE_SECURE ? process.env.COOKIE_SECURE === 'true' : isProd,
  trustProxy: process.env.TRUST_PROXY === '1' || isVercel,

  otp: {
    length: 6,
    ttlSeconds: 300,
    resendSeconds: 60,
    maxAttempts: 5,
    maxPerPhonePerHour: 5,
  },

  sms: {
    provider: smsProvider,
    twilio: {
      accountSid: process.env.TWILIO_ACCOUNT_SID || '',
      authToken: process.env.TWILIO_AUTH_TOKEN || '',
      from: process.env.TWILIO_FROM || '',
    },
    webhook: {
      url: process.env.SMS_WEBHOOK_URL || '',
      token: process.env.SMS_WEBHOOK_TOKEN || '',
    },
    // Only for local development with the console provider: returns the OTP to the
    // browser so the flow can be tested without an SMS gateway. Never true in production
    // unless DEMO_OTP_MODE=1 is explicitly set for a throwaway demo deployment.
    devShowOtp: (!isProd && smsProvider === 'console' && process.env.DEV_SHOW_OTP !== '0') || demoOtpMode,
    demoOtpMode,
  },

  telegram: {
    botToken: telegramBotToken,
    botUsername: telegramBotUsername,
    // Overridable so tests can point at a local mock of the Bot API.
    apiBase: (process.env.TELEGRAM_API_BASE || 'https://api.telegram.org').replace(/\/+$/, ''),
    // Login via bot deep link relies on getUpdates polling; disable on instances that must not
    // consume the bot's updates (only one backend per bot should poll).
    polling: process.env.TELEGRAM_POLL !== '0',
    minPollIntervalMs: Number(process.env.TELEGRAM_POLL_INTERVAL_MS || 1200),
    // How long an update for an unknown token is held before it is treated as a stale link.
    unknownGraceMs: Number(process.env.TELEGRAM_UNKNOWN_GRACE_MS || 12000),
    // Bot is usable for login only when it is configured and allowed to poll updates.
    enabled: Boolean(telegramBotToken && telegramBotUsername) && process.env.TELEGRAM_POLL !== '0',
    configured: Boolean(telegramBotToken && telegramBotUsername),
  },

  adminPhones: (process.env.ADMIN_PHONES || '')
    .split(',')
    .map((p) => normalizeSaudiPhone(p))
    .filter(Boolean),
  adminTelegramIds: (process.env.ADMIN_TELEGRAM_IDS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),

  paymentNote:
    process.env.PAYMENT_NOTE ||
    'لتفعيل الاشتراك: أرسل رقم الطلب إلى حساب الدعم عبر تلجرام، وسيتم تأكيد الدفع وتفعيل الباقة في حسابك خلال دقائق.',
  supportTelegram: (process.env.SUPPORT_TELEGRAM || '').trim().replace(/^@/, ''),
};

module.exports = config;
