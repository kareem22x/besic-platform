'use strict';

/**
 * سجل النشاط — يسجّل إجراءات المشرفين في لوحة التحكم (إضافة/تعديل/حذف/اعتماد...).
 * الكتابة لا تُفشل العملية الأصلية أبداً.
 */

const crypto = require('node:crypto');
const db = require('../db');

const ACTION_RULES = [
  [/^\/students\/create$/, 'إضافة طالب'],
  [/^\/students\/[^/]+\/delete$/, 'حذف طالب'],
  [/^\/students\/[^/]+$/, 'تعديل بيانات طالب'],
  [/^\/subjects$/, 'إضافة مادة'],
  [/^\/subjects\/[^/]+\/delete$/, 'حذف مادة'],
  [/^\/subjects\/[^/]+$/, 'تعديل مادة'],
  [/^\/lessons$/, 'إضافة درس'],
  [/^\/lessons\/[^/]+\/delete$/, 'حذف درس'],
  [/^\/lessons\/[^/]+$/, 'تعديل درس'],
  [/^\/quizzes\/[^/]+\/questions$/, 'إضافة سؤال'],
  [/^\/quizzes$/, 'إضافة محاكي'],
  [/^\/quizzes\/[^/]+\/delete$/, 'حذف محاكي'],
  [/^\/quizzes\/[^/]+$/, 'تعديل محاكي'],
  [/^\/questions\/[^/]+\/delete$/, 'حذف سؤال'],
  [/^\/questions\/[^/]+$/, 'تعديل سؤال'],
  [/^\/files$/, 'رفع ملف'],
  [/^\/files\/[^/]+\/delete$/, 'حذف ملف'],
  [/^\/files\/[^/]+$/, 'تعديل بيانات ملف'],
  [/^\/reviews$/, 'إضافة تقييم يدوي'],
  [/^\/reviews\/[^/]+\/delete$/, 'حذف تقييم'],
  [/^\/reviews\/[^/]+$/, 'تعديل/مراجعة تقييم'],
  [/^\/orders\/[^/]+$/, 'مراجعة طلب اشتراك'],
  [/^\/plans\/[^/]+$/, 'تعديل باقة'],
  [/^\/settings$/, 'حفظ إعدادات الموقع'],
  [/^\/announcements$/, 'إضافة إعلان'],
  [/^\/announcements\/[^/]+\/delete$/, 'حذف إعلان'],
  [/^\/announcements\/[^/]+$/, 'تعديل إعلان'],
];

function describeAction(path) {
  for (const [re, label] of ACTION_RULES) {
    if (re.test(path)) return label;
  }
  return `إجراء إداري: ${path}`;
}

function describeDetail(path, body) {
  const b = body || {};
  const parts = [];
  const name = String(b.name || b.title || b.question || '').trim().slice(0, 80);
  if (name) parts.push(name);
  if (/^\/orders\//.test(path) && b.action) parts.push(b.action === 'approve' ? 'اعتماد الطلب' : b.action === 'reject' ? 'رفض الطلب' : String(b.action).slice(0, 20));
  if (/^\/reviews\/[^/]+$/.test(path) && b.action) {
    parts.push(b.action === 'approve' ? 'اعتماد' : b.action === 'hide' ? 'إخفاء' : 'تعديل');
  }
  return parts.join(' — ').slice(0, 300);
}

async function logActivity(req, action, detail = '') {
  try {
    const user = req && req.user;
    await db.run(
      'INSERT INTO activity_log (id, user_id, user_name, action, detail, ip, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [
        crypto.randomBytes(6).toString('hex'),
        user ? user.id : null,
        user ? String(user.name || '').slice(0, 80) : '',
        String(action || '').slice(0, 80),
        String(detail || '').slice(0, 300),
        String((req && req.ip) || '').slice(0, 64),
        new Date().toISOString(),
      ]
    );
  } catch (err) {
    console.warn('[activity] log failed:', err.message);
  }
}

/**
 * غلاف حول res.redirect: كل عملية POST ناجحة في لوحة التحكم تنتهي بـ ?ok=...
 * فيُسجَّل الإجراء تلقائياً دون تعديل كل معالج على حدة.
 */
function logRedirects() {
  return function activityLogger(req, res, next) {
    if (req.method !== 'POST') return next();
    const original = res.redirect.bind(res);
    res.redirect = function patchedRedirect(status, url) {
      let code = status;
      let target = url;
      if (typeof status === 'string') {
        target = status;
        code = 302;
      }
      try {
        const loc = String(target || '');
        const okMatch = loc.match(/[?&]ok=([a-z_]+)/);
        if (okMatch) {
          const path = loc.split('?')[0].replace(/^\/admin/, '');
          const action = describeAction(path);
          const detail = describeDetail(path, req.body);
          // لا ننتظر قاعدة البيانات حتى لا يتأخر الرد
          logActivity(req, action, detail);
        }
      } catch (_) {
        /* logging must never break the request */
      }
      return original(code, target);
    };
    next();
  };
}

module.exports = { logActivity, logRedirects, describeAction };
