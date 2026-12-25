'use strict';

const express = require('express');
const config = require('../config');
const { db, SUBJECTS } = require('../db');
const { canAccessLesson, destroySession } = require('../services/auth');
const { requirePageAuth, noStore } = require('../middleware/security');
const { safeNext, safeEqual, isValidName, cleanName } = require('../utils/helpers');
const { maskPhone } = require('../utils/phone');

const router = express.Router();

const SUBJECT_KEYS = ['math', 'physics', 'chemistry', 'biology'];

function parseJson(text, fallback) {
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

function subjectLabel(key) {
  const s = SUBJECTS.find((x) => x.key === key);
  return s ? s.label : 'شامل';
}

function getProgress(userId) {
  const total = db.prepare('SELECT COUNT(*) AS c FROM lessons').get().c;
  const done = userId
    ? db.prepare('SELECT COUNT(*) AS c FROM lesson_progress lp JOIN lessons l ON l.id = lp.lesson_id WHERE lp.user_id = ?').get(userId).c
    : 0;
  return { done, total, percent: total ? Math.round((done / total) * 100) : 0 };
}

function completedLessonIds(userId) {
  if (!userId) return new Set();
  return new Set(db.prepare('SELECT lesson_id FROM lesson_progress WHERE user_id = ?').all(userId).map((r) => r.lesson_id));
}

function decorateLessons(rows, user) {
  const done = completedLessonIds(user ? user.id : null);
  return rows.map((l) => ({
    ...l,
    completed: done.has(l.id),
    locked: !canAccessLesson(user, l),
  }));
}

/* ------------------------------------------------------------------ */
/*  Home                                                               */
/* ------------------------------------------------------------------ */
router.get('/', (req, res) => {
  const rows = db.prepare('SELECT * FROM lessons ORDER BY sort_order').all();
  const lessons = decorateLessons(rows, req.user);
  const subjectCards = SUBJECTS.map((s) => ({
    ...s,
    count: lessons.filter((l) => l.subject === s.key).length,
    freeCount: lessons.filter((l) => l.subject === s.key && l.is_free).length,
  }));

  res.render('index', {
    page: 'home',
    title: 'منصة خلك بيسك | طريقك للـ 100% في التحصيلي',
    description: 'منصة عربية لتبسيط مناهج التحصيلي في الرياضيات والفيزياء والكيمياء والأحياء عبر ملخصات بصرية، محاكي اختبار، وخطة مذاكرة ذكية.',
    lessons,
    featured: lessons.filter((l) => l.is_free),
    subjectCards,
    stats: {
      lessons: lessons.length,
      freeLessons: lessons.filter((l) => l.is_free).length,
      questions: db.prepare('SELECT COUNT(*) AS c FROM questions').get().c,
      subjects: SUBJECTS.length,
    },
    progress: getProgress(req.user ? req.user.id : null),
  });
});

/* ------------------------------------------------------------------ */
/*  Courses list                                                       */
/* ------------------------------------------------------------------ */
router.get('/courses', (req, res) => {
  const subject = SUBJECT_KEYS.includes(req.query.subject) ? req.query.subject : 'all';
  const rows =
    subject === 'all'
      ? db.prepare('SELECT * FROM lessons ORDER BY sort_order').all()
      : db.prepare('SELECT * FROM lessons WHERE subject = ? ORDER BY sort_order').all(subject);
  const lessons = decorateLessons(rows, req.user);

  res.render('courses', {
    page: 'courses',
    title: 'المسارات والشروحات | خلك بيسك',
    description: 'اختر مسارك الدراسي: الرياضيات، الفيزياء، الكيمياء، والأحياء مع ملخصات تفاعلية لكل درس.',
    subject,
    lessons,
    subjectCards: SUBJECTS.map((s) => ({ ...s, count: db.prepare('SELECT COUNT(*) AS c FROM lessons WHERE subject = ?').get(s.key).c })),
    progress: getProgress(req.user ? req.user.id : null),
  });
});

/* ------------------------------------------------------------------ */
/*  Lesson detail                                                      */
/* ------------------------------------------------------------------ */
router.get('/courses/:slug', (req, res, next) => {
  const lesson = db.prepare('SELECT * FROM lessons WHERE slug = ?').get(req.params.slug);
  if (!lesson) return next();

  const locked = !canAccessLesson(req.user, lesson);
  const all = db.prepare('SELECT id, slug, title, subject_label FROM lessons ORDER BY sort_order').all();
  const idx = all.findIndex((l) => l.id === lesson.id);
  const completed = req.user
    ? Boolean(db.prepare('SELECT 1 AS x FROM lesson_progress WHERE user_id = ? AND lesson_id = ?').get(req.user.id, lesson.id))
    : false;

  res.render('lesson', {
    page: 'courses',
    title: `${lesson.title} | خلك بيسك`,
    description: lesson.summary,
    lesson,
    content: locked ? [] : parseJson(lesson.content_json, []),
    locked,
    completed,
    prev: idx > 0 ? all[idx - 1] : null,
    nextLesson: idx >= 0 && idx < all.length - 1 ? all[idx + 1] : null,
    progress: getProgress(req.user ? req.user.id : null),
  });
});

/* ------------------------------------------------------------------ */
/*  Quiz simulator                                                     */
/* ------------------------------------------------------------------ */
router.get('/quiz', (req, res) => {
  const initialSubject = ['all', ...SUBJECT_KEYS].includes(req.query.subject) ? req.query.subject : 'all';
  const counts = Object.fromEntries(
    SUBJECTS.map((s) => [s.key, db.prepare('SELECT COUNT(*) AS c FROM questions WHERE subject = ?').get(s.key).c])
  );
  res.render('quiz', {
    page: 'quiz',
    title: 'محاكي اختبار التحصيلي | خلك بيسك',
    description: 'تدرّب على أسئلة التحصيلي بمؤقت زمني وحل تفصيلي لكل سؤال، وتُحفظ نتائجك في حسابك.',
    initialSubject,
    subjects: SUBJECTS,
    counts,
    totalQuestions: db.prepare('SELECT COUNT(*) AS c FROM questions').get().c,
    secondsPerQuestion: 45,
  });
});

/* ------------------------------------------------------------------ */
/*  Study planner                                                      */
/* ------------------------------------------------------------------ */
router.get('/planner', (req, res) => {
  const savedPlans = req.user
    ? db.prepare('SELECT days, hours, created_at FROM study_plans WHERE user_id = ? ORDER BY id DESC LIMIT 3').all(req.user.id)
    : [];
  res.render('planner', {
    page: 'planner',
    title: 'خطة المذاكرة الذكية | خلك بيسك',
    description: 'ولّد خطة مذاكرة متوازنة للمواد الأربع حسب الأيام المتبقية لاختبارك وساعات مذاكرتك اليومية.',
    savedPlans,
  });
});

/* ------------------------------------------------------------------ */
/*  Pricing                                                            */
/* ------------------------------------------------------------------ */
router.get('/pricing', (req, res) => {
  const plans = db.prepare('SELECT * FROM plans ORDER BY sort_order').all().map((p) => ({
    ...p,
    features: parseJson(p.features_json, []),
  }));
  const pendingByPlan = {};
  if (req.user) {
    for (const o of db.prepare("SELECT * FROM orders WHERE user_id = ? AND status = 'pending' ORDER BY id DESC").all(req.user.id)) {
      if (!pendingByPlan[o.plan_code]) pendingByPlan[o.plan_code] = o;
    }
  }
  res.render('pricing', {
    page: 'pricing',
    title: 'الباقات والاشتراك | خلك بيسك',
    description: 'اختر الباقة المناسبة: مجانية للتجربة، باقة التأسيس، أو الباقة الشاملة VIP.',
    plans,
    pendingByPlan,
  });
});

/* ------------------------------------------------------------------ */
/*  Login                                                              */
/* ------------------------------------------------------------------ */
router.get('/login', noStore, (req, res) => {
  const next = safeNext(req.query.next, '/account');
  if (req.user) return res.redirect(next);

  res.render('login', {
    page: 'login',
    title: 'تسجيل الدخول | خلك بيسك',
    description: 'سجّل الدخول برقم جوالك السعودي عبر رمز التحقق أو بحساب تلجرام.',
    next,
  });
});

/* ------------------------------------------------------------------ */
/*  Account                                                            */
/* ------------------------------------------------------------------ */
router.get('/account', noStore, requirePageAuth, (req, res) => {
  const userId = req.user.id;
  const lessons = decorateLessons(db.prepare('SELECT * FROM lessons ORDER BY sort_order').all(), req.user);
  const attempts = db
    .prepare('SELECT * FROM quiz_attempts WHERE user_id = ? AND finished_at IS NOT NULL ORDER BY started_at DESC LIMIT 8')
    .all(userId)
    .map((a) => ({
      ...a,
      percent: a.total ? Math.round((a.score / a.total) * 100) : 0,
      label: subjectLabel(a.subject),
    }));
  const orders = db
    .prepare(
      `SELECT o.*, p.name AS plan_name FROM orders o JOIN plans p ON p.code = o.plan_code
       WHERE o.user_id = ? ORDER BY o.id DESC LIMIT 10`
    )
    .all(userId);
  const planInfo = Object.fromEntries(
    db.prepare('SELECT code, name, price, period FROM plans').all().map((p) => [p.code, p])
  );
  const savedPlans = db.prepare('SELECT days, hours, created_at FROM study_plans WHERE user_id = ? ORDER BY id DESC LIMIT 3').all(userId);

  res.render('account', {
    page: 'account',
    title: 'حسابي | خلك بيسك',
    description: 'إدارة حسابك وتقدمك الدراسي واشتراكاتك.',
    lessons,
    completedLessons: lessons.filter((l) => l.completed),
    attempts,
    orders,
    planInfo,
    savedPlans,
    progress: getProgress(userId),
    linked: ['telegram', 'phone'].includes(req.query.linked) ? req.query.linked : '',
    maskedPhone: maskPhone(req.user.phone),
  });
});

/* ------------------------------------------------------------------ */
/*  Profile (الملف الشخصي)                                             */
/* ------------------------------------------------------------------ */
function profileData(req) {
  const userId = req.user.id;
  const percents = db
    .prepare('SELECT score, total FROM quiz_attempts WHERE user_id = ? AND finished_at IS NOT NULL')
    .all(userId)
    .map((a) => (a.total ? Math.round((a.score / a.total) * 100) : 0));
  const plan = db.prepare('SELECT name FROM plans WHERE code = ?').get(req.user.effectivePlan);
  const row = db.prepare('SELECT last_login_at FROM users WHERE id = ?').get(userId);

  return {
    progress: getProgress(userId),
    activity: {
      attempts: percents.length,
      best: percents.length ? Math.max(...percents) : 0,
      avg: percents.length ? Math.round(percents.reduce((s, v) => s + v, 0) / percents.length) : 0,
      plans: db.prepare('SELECT COUNT(*) AS c FROM study_plans WHERE user_id = ?').get(userId).c,
      orders: db.prepare('SELECT COUNT(*) AS c FROM orders WHERE user_id = ?').get(userId).c,
    },
    planName: plan ? plan.name : 'الباقة المجانية',
    maskedPhone: maskPhone(req.user.phone),
    lastLoginAt: row ? row.last_login_at : null,
  };
}

router.get('/profile', noStore, requirePageAuth, (req, res) => {
  res.render('profile', {
    page: 'profile',
    title: 'الملف الشخصي | خلك بيسك',
    description: 'بيانات حسابك وإحصاءاتك في منصة خلك بيسك.',
    ...profileData(req),
    saved: req.query.saved === '1',
    error: req.query.error === 'name' ? 'الاسم غير صالح: أدخل حرفين على الأقل، حروف فقط بدون أرقام أو رموز.' : '',
  });
});

router.post('/profile', noStore, requirePageAuth, (req, res) => {
  if (!req.session || !safeEqual(String(req.body._csrf || ''), req.session.csrfToken)) {
    return res.status(403).render('forbidden', {
      page: 'profile',
      title: 'غير مصرح | خلك بيسك',
      description: '',
    });
  }
  const name = cleanName(req.body.name);
  if (!isValidName(name)) return res.redirect('/profile?error=name');
  db.prepare('UPDATE users SET name = ? WHERE id = ?').run(name, req.user.id);
  return res.redirect('/profile?saved=1');
});

/* ------------------------------------------------------------------ */
/*  Admin                                                              */
/* ------------------------------------------------------------------ */
router.get('/admin', noStore, requirePageAuth, (req, res) => {
  if (!req.user.isAdmin) {
    return res.status(403).render('forbidden', {
      page: 'admin',
      title: 'غير مصرح | خلك بيسك',
      description: '',
    });
  }

  const pendingOrders = db
    .prepare(
      `SELECT o.*, u.name AS user_name, u.phone AS user_phone, u.telegram_username AS user_tg, p.name AS plan_name
       FROM orders o JOIN users u ON u.id = o.user_id JOIN plans p ON p.code = o.plan_code
       WHERE o.status = 'pending' ORDER BY o.id ASC`
    )
    .all();
  const stats = {
    users: db.prepare('SELECT COUNT(*) AS c FROM users').get().c,
    paidUsers: db.prepare("SELECT COUNT(*) AS c FROM users WHERE plan_code != 'free' AND plan_expires_at > ?").get(new Date().toISOString()).c,
    attempts: db.prepare('SELECT COUNT(*) AS c FROM quiz_attempts WHERE finished_at IS NOT NULL').get().c,
    pending: pendingOrders.length,
  };
  const recentUsers = db.prepare('SELECT * FROM users ORDER BY id DESC LIMIT 10').all();
  const planNames = Object.fromEntries(db.prepare('SELECT code, name FROM plans').all().map((p) => [p.code, p.name]));

  res.render('admin', {
    page: 'admin',
    title: 'لوحة الإدارة | خلك بيسك',
    description: '',
    pendingOrders,
    stats,
    recentUsers,
    planNames,
  });
});

/* ------------------------------------------------------------------ */
/*  Static legal pages                                                 */
/* ------------------------------------------------------------------ */
router.get('/privacy', (req, res) => {
  res.render('privacy', {
    page: 'privacy',
    title: 'سياسة الخصوصية | خلك بيسك',
    description: 'كيف نجمع بياناتك ونستخدمها ونحميها في منصة خلك بيسك.',
  });
});

router.get('/terms', (req, res) => {
  res.render('terms', {
    page: 'terms',
    title: 'الشروط والأحكام | خلك بيسك',
    description: 'شروط استخدام منصة خلك بيسك والباقات والاشتراكات.',
  });
});

/* ------------------------------------------------------------------ */
/*  Logout (form POST with CSRF token)                                 */
/* ------------------------------------------------------------------ */
router.post('/logout', (req, res) => {
  if (req.user && req.session && safeEqual(String(req.body._csrf || ''), req.session.csrfToken)) {
    destroySession(req, res);
  }
  res.redirect('/');
});

module.exports = router;
