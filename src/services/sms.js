'use strict';

const config = require('../config');

/**
 * إرسال رمز التحقق عبر SMS.
 * المزوّدون المدعومون: console (تطوير) | twilio | webhook (أي بوابة SMS عبر HTTP)
 * لإضافة مزوّد جديد أضف حالة هنا واستخدمه عبر متغير البيئة SMS_PROVIDER.
 */
async function sendOtpSms(phone, code) {
  const message = `رمز التحقق لمنصة خلك بيسك: ${code}\nصالح لمدة ${Math.round(config.otp.ttlSeconds / 60)} دقائق. لا تشاركه مع أحد.`;

  switch (config.sms.provider) {
    case 'console': {
      // Development only: the code is printed to the server console.
      console.log(`\n[SMS:console] إلى ${phone} → رمز التحقق: ${code}\n`);
      return { channel: 'console' };
    }

    case 'twilio': {
      const { accountSid, authToken, from } = config.sms.twilio;
      if (!accountSid || !authToken || !from) throw new Error('إعدادات Twilio غير مكتملة');
      const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(accountSid)}/Messages.json`, {
        method: 'POST',
        headers: {
          Authorization: 'Basic ' + Buffer.from(`${accountSid}:${authToken}`).toString('base64'),
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({ To: phone, From: from, Body: message }),
        signal: AbortSignal.timeout(10000),
      });
      if (!res.ok) throw new Error(`Twilio error ${res.status}`);
      return { channel: 'twilio' };
    }

    case 'webhook': {
      const { url, token } = config.sms.webhook;
      if (!url) throw new Error('SMS_WEBHOOK_URL غير محدد');
      const headers = { 'Content-Type': 'application/json' };
      if (token) headers.Authorization = `Bearer ${token}`;
      const res = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify({ to: phone, message, code }),
        signal: AbortSignal.timeout(10000),
      });
      if (!res.ok) throw new Error(`SMS webhook error ${res.status}`);
      return { channel: 'webhook' };
    }

    default:
      throw new Error(`مزوّد SMS غير معروف: ${config.sms.provider}`);
  }
}

module.exports = { sendOtpSms };
