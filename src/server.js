'use strict';

const app = require('./app');
const config = require('./config');
const { cleanupExpired } = require('./db');

const server = app.listen(config.port, config.host, () => {
  console.log(`\n🚀 منصة خلك بيسك تعمل الآن على: http://localhost:${config.port}`);
  console.log(`   البيئة: ${config.isProd ? 'إنتاج' : 'تطوير'} | قاعدة البيانات: ${config.dbFile}`);
  if (config.sms.provider === 'console') {
    console.log('   مزوّد SMS: console (وضع التطوير) — رمز التحقق يُطبع في الطرفية' + (config.sms.devShowOtp ? ' ويظهر في شاشة التحقق.' : '.'));
  }
  if (config.sms.demoOtpMode) {
    console.warn('   تحذير: DEMO_OTP_MODE=1 — رمز التحقق يظهر في المتصفح. لا تستخدمه مع بيانات حقيقية.');
  }
  if (!config.telegram.enabled) {
    console.log('   تلجرام: غير مفعّل — أضف TELEGRAM_BOT_TOKEN و TELEGRAM_BOT_USERNAME في ملف .env');
  } else {
    console.log(`   تلجرام: مفعّل عبر @${config.telegram.botUsername} (رابط البوت + getUpdates)`);
  }
});

const timer = setInterval(cleanupExpired, 60 * 60 * 1000);
timer.unref();

function shutdown() {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
