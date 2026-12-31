'use strict';

const express = require('express');
const crypto = require('crypto');
const db = require('../db');
const { canAccessLesson, destroySession } = require('../services/auth');
const { requirePageAuth, verifyFormCsrf, noStore } = require('../middleware/security');
const { safeNext, safeEqual, isValidName, cleanName, ah } = require('../utils/helpers');
const { maskPhone } = require('../utils/phone');
const { renderContent } = require('../utils/markdown');

const router = express.Router();

function parseJson(text, fallback) {
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

function durationLabel(min) {
  const m = Number(min || 0);
  if (!m) return '';
  if (m < 60) return `${m} دقيقة`;
  const h = Math.floor(m / 60);
  const r = m % 60;
  return r ? `${h} س ${r} د` : `${h} ساعة`;
}

function videoEmbed(url) {
  const u = String(url || '').trim();
  if (!u) return '';
  const yt = /(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/)|youtu\.be\/)([A-Za-z0-9_-]{6,})/.exec(u);
  if (yt) return { type: 'iframe', src: `https://www.youtube-nocookie.com/embed/${yt[1]}` };
  if (/^https?:\/\//.test(u)) return { type: 'link', src: u };
  return null;
}

/* ------------------------------------------------------------------ */
/*  Shared data helpers                                                */
/* ------------------------------------------------------------------ */
async function progressStats(userId) {
  const total = Number((await db.get('SELECT COUNT(*) AS c FROM lessons WHERE is_published = 1')).c || 0);
  const done = userId
    ? Number(
        (
          await db.get(
            'SELECT COUNT(*) AS c FROM lesson_progress lp JOIN lessons l ON l.id = lp.lesson_id WHERE lp.user_id = ? AND l.is_published = 1',
            [userId]
          )
        ).c || 0
      )
    : 0;
  return { done, total, percent: total ? Math.round((done / total) * 100) : 0 };
}

async function completedLessonIds(userId) {
  if (!userId) return new Set();
  const rows = await db.all('SELECT lesson_id FROM lesson_progress WHERE user_id = ?', [userId]);
  return new Set(rows.map((r) => r.lesson_id));
}

function decorateLessons(rows, user, doneSet) {
  return rows.map((l) => ({
    ...l,
    completed: doneSet.has(l.id),
    locked: !canAccessLesson(user, l),
  }));
}

async function reviewSummary() {
  const row = await db.get('SELECT COUNT(*) AS c, AVG(stars) AS avg FROM reviews WHERE is_approved = 1');
  const count = Number(row.c || 0);
  const avg = count ? Math.round(Number(row.avg) * 10) / 10 : 0;
  const dist = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  const rows = await db.all('SELECT stars, COUNT(*) AS c FROM reviews WHERE is_approved = 1 GROUP BY stars');
  for (const r of rows) dist[Number(r.stars)] = Number(r.c);
  return { count, avg, dist };
}

async function siteStats() {
  const [users, lessons, quizzes, files, subjects, attempts, review] = await Promise.all([
    db.get('SELECT COUNT(*) AS c FROM users'),
    db.get('SELECT COUNT(*) AS c FROM lessons WHERE is_published = 1'),
    db.get('SELECT COUNT(*) AS c FROM quizzes WHERE is_published = 1'),
    db.get('SELECT COUNT(*) AS c FROM files WHERE is_published = 1'),
    db.get('SELECT COUNT(*) AS c FROM subjects WHERE is_published = 1'),
    db.get('SELECT COUNT(*) AS c FROM quiz_attempts WHERE finished_at IS NOT NULL'),
    reviewSummary(),
  ]);
  return {
    users: Number(users.c || 0),
    lessons: Number(lessons.c || 0),
    quizzes: Number(quizzes.c || 0),
    files: Number(files.c || 0),
    subjects: Number(subjects.c || 0),
    attempts: Number(attempts.c || 0),
    rating: review.avg,
    reviews: review.count,
  };
}

/* ------------------------------------------------------------------ */
/*  Home (landing)                                                     */
/* ------------------------------------------------------------------ */
router.get('/', ah(async (req, res) => {
  const [stats, review, subjects, quizzes, files, reviews] = await Promise.all([
    siteStats(),
    reviewSummary(),
    db.all(
      `SELECT s.*, (SELECT COUNT(*) FROM lessons l WHERE l.subject_id = s.id AND l.is_published = 1) AS lessons_count
       FROM subjects s WHERE s.is_published = 1 ORDER BY s.sort_order, s.title`
    ),
    db.all(
      `SELECT q.*, s.title AS subject_title, s.color AS subject_color, s.icon AS subject_icon,
              (SELECT COUNT(*) FROM quiz_questions qq WHERE qq.quiz_id = q.id) AS questions_count
       FROM quizzes q LEFT JOIN subjects s ON s.id = q.subject_id
       WHERE q.is_published = 1 ORDER BY q.created_at DESC LIMIT 3`
    ),
    db.all(
      `SELECT f.*, s.title AS subject_title FROM files f LEFT JOIN subjects s ON s.id = f.subject_id
       WHERE f.is_published = 1 ORDER BY f.created_at DESC LIMIT 4`
    ),
    db.all(
      `SELECT r.*, u.telegram_username AS tg FROM reviews r LEFT JOIN users u ON u.id = r.user_id
       WHERE r.is_approved = 1 ORDER BY r.created_at DESC LIMIT 6`
    ),
  ]);

  let myReview = null;
  if (req.user) myReview = await db.get('SELECT * FROM reviews WHERE user_id = ?', [req.user.id]);

  res.render('index', {
    page: 'home',
    title: `${res.locals.site.site_name} | ${res.locals.site.site_tagline}`,
    description: res.locals.site.hero_subtitle,
    stats,
    review,
    subjects: subjects.map((s) => ({ ...s, lessons_count: Number(s.lessons_count || 0) })),
    quizzes: quizzes.map((q) => ({ ...q, questions_count: Number(q.questions_count || 0) })),
    files,
    reviews,
    myReview,
    reviewSent: req.query.review === 'pending',
  });
}));

/* ------------------------------------------------------------------ */
/*  Subjects                                                           */
/* ------------------------------------------------------------------ */
router.get('/subjects', ah(async (req, res) => {
  const subjects = await db.all(
    `SELECT s.*, (SELECT COUNT(*) FROM lessons l WHERE l.subject_id = s.id AND l.is_published = 1) AS lessons_count
     FROM subjects s WHERE s.is_published = 1 ORDER BY s.sort_order, s.title`
  );
  res.render('subjects', {
    page: 'subjects',
    title: `المواد الدراسية | ${res.locals.site.site_name}`,
    description: 'تصفح مواد التحصيلي: الرياضيات، الفيزياء، الكيمياء، الأحياء وغيرها.',
    subjects: subjects.map((s) => ({ ...s, lessons_count: Number(s.lessons_count || 0) })),
  });
}));

router.get('/subjects/:id', ah(async (req, res, next) => {
  const subject = await db.get('SELECT * FROM subjects WHERE id = ? AND is_published = 1', [req.params.id]);
  if (!subject) return next();

  const [lessons, quizzes, files, done] = await Promise.all([
    db.all('SELECT * FROM lessons WHERE subject_id = ? AND is_published = 1 ORDER BY sort_order, created_at', [subject.id]),
    db.all(
      `SELECT q.*, (SELECT COUNT(*) FROM quiz_questions qq WHERE qq.quiz_id = q.id) AS questions_count
       FROM quizzes q WHERE q.subject_id = ? AND q.is_published = 1 ORDER BY q.created_at DESC`,
      [subject.id]
    ),
    db.all('SELECT * FROM files WHERE subject_id = ? AND is_published = 1 ORDER BY created_at DESC', [subject.id]),
    completedLessonIds(req.user ? req.user.id : null),
  ]);

  res.render('subject', {
    page: 'subjects',
    title: `${subject.title} | ${res.locals.site.site_name}`,
    description: subject.description,
    subject,
    lessons: decorateLessons(lessons, req.user, done),
    quizzes: quizzes.map((q) => ({ ...q, questions_count: Number(q.questions_count || 0) })),
    files,
    progress: await progressStats(req.user ? req.user.id : null),
  });
}));

/* ------------------------------------------------------------------ */
/*  Lesson detail                                                      */
/* ------------------------------------------------------------------ */
router.get('/lessons/:id', ah(async (req, res, next) => {
  const lesson = await db.get('SELECT * FROM lessons WHERE id = ? AND is_published = 1', [req.params.id]);
  if (!lesson) return next();

  const subject = lesson.subject_id ? await db.get('SELECT * FROM subjects WHERE id = ?', [lesson.subject_id]) : null;
  const locked = !canAccessLesson(req.user, lesson);
  const completed = req.user
    ? Boolean(await db.get('SELECT 1 AS x FROM lesson_progress WHERE user_id = ? AND lesson_id = ?', [req.user.id, lesson.id]))
    : false;

  const siblings = lesson.subject_id
    ? await db.all('SELECT id, title FROM lessons WHERE subject_id = ? AND is_published = 1 ORDER BY sort_order, created_at', [lesson.subject_id])
    : await db.all('SELECT id, title FROM lessons WHERE subject_id IS NULL AND is_published = 1 ORDER BY sort_order, created_at');
  const idx = siblings.findIndex((l) => l.id === lesson.id);

  const files = locked ? [] : await db.all('SELECT * FROM files WHERE lesson_id = ? AND is_published = 1', [lesson.id]);

  res.render('lesson', {
    page: 'subjects',
    title: `${lesson.title} | ${res.locals.site.site_name}`,
    description: lesson.summary,
    lesson,
    subject,
    locked,
    completed,
    html: locked ? '' : renderContent(lesson.content),
    video: locked ? null : videoEmbed(lesson.video_url),
    files,
    prev: idx > 0 ? siblings[idx - 1] : null,
    nextLesson: idx >= 0 && idx < siblings.length - 1 ? siblings[idx + 1] : null,
    durationLabel: durationLabel(lesson.duration_min),
  });
}));

/* ------------------------------------------------------------------ */
/*  Quizzes (محاكيات الاختبار)                                         */
/* ------------------------------------------------------------------ */
router.get('/quizzes', ah(async (req, res) => {
  const quizzes = await db.all(
    `SELECT q.*, s.title AS subject_title, s.color AS subject_color, s.icon AS subject_icon,
            (SELECT COUNT(*) FROM quiz_questions qq WHERE qq.quiz_id = q.id) AS questions_count
     FROM quizzes q LEFT JOIN subjects s ON s.id = q.subject_id
     WHERE q.is_published = 1 ORDER BY q.created_at DESC`
  );
  const attempts = req.user
    ? await db.all('SELECT quiz_id, MAX(score) AS best, COUNT(*) AS tries, MAX(total) AS total FROM quiz_attempts WHERE user_id = ? AND finished_at IS NOT NULL GROUP BY quiz_id', [req.user.id])
    : [];
  const bestByQuiz = Object.fromEntries(attempts.map((a) => [a.quiz_id, { best: Number(a.best), total: Number(a.total), tries: Number(a.tries) }]));

  res.render('quizzes', {
    page: 'quizzes',
    title: `محاكيات الاختبار | ${res.locals.site.site_name}`,
    description: 'محاكيات اختبار واقعية بمؤقت زمني وحل تفصيلي لكل سؤال.',
    quizzes: quizzes.map((q) => ({ ...q, questions_count: Number(q.questions_count || 0), best: bestByQuiz[q.id] || null })),
  });
}));

router.get('/quizzes/:id', ah(async (req, res, next) => {
  const quiz = await db.get('SELECT * FROM quizzes WHERE id = ? AND is_published = 1', [req.params.id]);
  if (!quiz) return next();
  const subject = quiz.subject_id ? await db.get('SELECT * FROM subjects WHERE id = ?', [quiz.subject_id]) : null;
  const count = Number((await db.get('SELECT COUNT(*) AS c FROM quiz_questions WHERE quiz_id = ?', [quiz.id])).c || 0);

  res.render('quiz', {
    page: 'quizzes',
    title: `${quiz.title} | ${res.locals.site.site_name}`,
    description: quiz.description,
    quiz,
    subject,
    questionsCount: count,
    durationLabel: durationLabel(quiz.duration_min),
  });
}));

/* ------------------------------------------------------------------ */
/*  Files library                                                      */
/* ------------------------------------------------------------------ */
router.get('/files', ah(async (req, res) => {
  const subjectId = typeof req.query.subject === 'string' ? req.query.subject : '';
  const rows = await db.all(
    `SELECT f.*, s.title AS subject_title, s.color AS subject_color, s.icon AS subject_icon
     FROM files f LEFT JOIN subjects s ON s.id = f.subject_id
     WHERE f.is_published = 1 ${subjectId ? 'AND f.subject_id = ?' : ''}
     ORDER BY f.created_at DESC`,
    subjectId ? [subjectId] : []
  );
  const subjects = await db.all('SELECT id, title FROM subjects WHERE is_published = 1 ORDER BY sort_order, title');

  res.render('files', {
    page: 'files',
    title: `الملفات والملخصات | ${res.locals.site.site_name}`,
    description: 'ملفات PDF وملخصات ومراجعات جاهزة للتحميل.',
    files: rows,
    subjects,
    subjectId,
  });
}));

router.get('/files/:id/download', ah(async (req, res, next) => {
  const file = await db.get('SELECT * FROM files WHERE id = ? AND is_published = 1', [req.params.id]);
  if (!file || !file.file_url) return next();
  await db.run('UPDATE files SET downloads = downloads + 1 WHERE id = ?', [file.id]);
  return res.redirect(302, file.file_url);
}));

/* ------------------------------------------------------------------ */
/*  Pricing                                                            */
/* ------------------------------------------------------------------ */
router.get('/pricing', ah(async (req, res) => {
  const plans = (await db.all('SELECT * FROM plans ORDER BY sort_order')).map((p) => ({
    ...p,
    features: parseJson(p.features_json, []),
  }));
  const pendingByPlan = {};
  if (req.user) {
    const orders = await db.all("SELECT * FROM orders WHERE user_id = ? AND status = 'pending' ORDER BY created_at DESC", [req.user.id]);
    for (const o of orders) if (!pendingByPlan[o.plan_code]) pendingByPlan[o.plan_code] = o;
  }
  res.render('pricing', {
    page: 'pricing',
    title: `الباقات والاشتراك | ${res.locals.site.site_name}`,
    description: 'اختر الباقة المناسبة: مجانية للتجربة، باقة التأسيس، أو الباقة الشاملة VIP.',
    plans,
    pendingByPlan,
  });
}));

/* ------------------------------------------------------------------ */
/*  Login                                                              */
/* ------------------------------------------------------------------ */
router.get('/login', noStore, (req, res) => {
  const next = safeNext(req.query.next, '/account');
  if (req.user) return res.redirect(next);
  res.render('login', {
    page: 'login',
    title: `تسجيل الدخول | ${res.locals.site.site_name}`,
    description: 'سجّل الدخول برقم جوالك السعودي عبر رمز التحقق أو بحساب تلجرام.',
    next,
  });
});

/* ------------------------------------------------------------------ */
/*  Account                                                            */
/* ------------------------------------------------------------------ */
router.get('/account', noStore, requirePageAuth, ah(async (req, res) => {
  const userId = req.user.id;
  const [done, allLessons, attempts, orders, review, plan, subjectRows, progTimes, attemptTimes] = await Promise.all([
    completedLessonIds(userId),
    db.all('SELECT * FROM lessons WHERE is_published = 1 ORDER BY sort_order, created_at'),
    db.all('SELECT * FROM quiz_attempts WHERE user_id = ? AND finished_at IS NOT NULL ORDER BY started_at DESC LIMIT 10', [userId]),
    db.all(
      `SELECT o.*, p.name AS plan_name FROM orders o LEFT JOIN plans p ON p.code = o.plan_code
       WHERE o.user_id = ? ORDER BY o.created_at DESC LIMIT 10`,
      [userId]
    ),
    db.get('SELECT * FROM reviews WHERE user_id = ?', [userId]),
    db.get('SELECT name FROM plans WHERE code = ?', [req.user.effectivePlan]),
    db.all(
      `SELECT s.id, s.title, s.icon, s.color,
         (SELECT COUNT(*) FROM lessons l WHERE l.subject_id = s.id AND l.is_published = 1) AS total,
         (SELECT COUNT(*) FROM lessons l JOIN lesson_progress lp ON lp.lesson_id = l.id AND lp.user_id = ? WHERE l.subject_id = s.id AND l.is_published = 1) AS done
       FROM subjects s ORDER BY s.sort_order, s.created_at`,
      [userId]
    ),
    db.all('SELECT completed_at AS t FROM lesson_progress WHERE user_id = ?', [userId]),
    db.all('SELECT finished_at AS t FROM quiz_attempts WHERE user_id = ? AND finished_at IS NOT NULL', [userId]),
  ]);

  const lessons = decorateLessons(allLessons, req.user, done);
  const attemptsView = attempts.map((a) => ({
    ...a,
    percent: a.total ? Math.round((a.score / a.total) * 100) : 0,
  }));
  const percents = attempts.map((a) => (a.total ? Math.round((a.score / a.total) * 100) : 0));
  const activity = {
    attempts: percents.length,
    avg: percents.length ? Math.round(percents.reduce((s, v) => s + v, 0) / percents.length) : 0,
    best: percents.length ? Math.max(...percents) : 0,
  };

  // تقدم كل مادة
  const subjectsProgress = subjectRows
    .map((s) => {
      const total = Number(s.total || 0);
      const doneCount = Number(s.done || 0);
      return {
        id: s.id,
        title: s.title,
        icon: s.icon || 'book-open',
        color: s.color || '#0E4C5E',
        total,
        done: doneCount,
        percent: total ? Math.round((doneCount / total) * 100) : 0,
      };
    })
    .filter((s) => s.total > 0);

  // الدرس التالي المقترح: أول درس غير مكتمل ومتاح
  const nextLesson = lessons.find((l) => !l.completed && !l.locked) || lessons.find((l) => !l.completed) || null;
  if (nextLesson) {
    const subjRow = nextLesson.subject_id ? await db.get('SELECT title FROM subjects WHERE id = ?', [nextLesson.subject_id]) : null;
    nextLesson.subjectTitle = subjRow ? subjRow.title : '';
  }

  // نشاط آخر 7 أيام (إكمال دروس + محاولات محاكيات)
  const weekStart = new Date();
  weekStart.setHours(0, 0, 0, 0);
  weekStart.setDate(weekStart.getDate() - 6);
  const weekKeys = [];
  for (let i = 0; i < 7; i++) {
    const d = new Date(weekStart.getFullYear(), weekStart.getMonth(), weekStart.getDate() + i);
    weekKeys.push({
      key: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`,
      label: ['أحد', 'إثنين', 'ثلاثاء', 'أربعاء', 'خميس', 'جمعة', 'سبت'][d.getDay()],
      count: 0,
    });
  }
  const keyOf = (v) => {
    const d = new Date(v);
    if (Number.isNaN(d.getTime())) return '';
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };
  for (const row of [...progTimes, ...attemptTimes]) {
    const k = keyOf(row.t);
    const slot = weekKeys.find((d) => d.key === k);
    if (slot) slot.count += 1;
  }
  const weekMax = Math.max(1, ...weekKeys.map((d) => d.count));
  const weekTotal = weekKeys.reduce((s, d) => s + d.count, 0);
  const weekBars = weekKeys.map((d) => ({ label: d.label, count: d.count, height: Math.round((d.count / weekMax) * 100) }));

  // الإنجازات
  const achievements = [
    { key: 'first-lesson', icon: 'book-open', title: 'أول خطوة', desc: 'أكملت أول درس', earned: progressDoneCount(done, allLessons) >= 1 },
    { key: 'five-lessons', icon: 'layers', title: 'مثابر', desc: 'أكملت 5 دروس', earned: progressDoneCount(done, allLessons) >= 5 },
    { key: 'first-quiz', icon: 'zap', title: 'أول محاكي', desc: 'خضت أول محاكي اختبار', earned: percents.length >= 1 },
    { key: 'high-score', icon: 'award', title: 'متفوق', desc: 'حصلت على 80% أو أكثر', earned: activity.best >= 80 },
    { key: 'review', icon: 'star', title: 'صوتك مسموع', desc: 'قيّمت المنصة', earned: Boolean(review) },
    { key: 'subscriber', icon: 'badge-check', title: 'مشترك', desc: 'فعّلت باقة مدفوعة', earned: Boolean(req.user.isPaid) },
  ];

  res.render('account', {
    page: 'account',
    title: `حسابي | ${res.locals.site.site_name}`,
    description: 'إدارة حسابك وتقدمك الدراسي واشتراكاتك.',
    lessons,
    completedLessons: lessons.filter((l) => l.completed),
    attempts: attemptsView,
    orders,
    review,
    progress: await progressStats(userId),
    subjectsProgress,
    nextLesson,
    activity,
    weekBars,
    weekTotal,
    achievements,
    linked: ['telegram', 'phone'].includes(req.query.linked) ? req.query.linked : '',
    maskedPhone: maskPhone(req.user.phone),
    planName: plan ? plan.name : req.user.effectivePlan === 'free' ? 'الباقة المجانية' : req.user.effectivePlan,
  });
}));

function progressDoneCount(done, allLessons) {
  if (!done) return 0;
  const ids = done instanceof Set ? done : new Set(done);
  return allLessons.filter((l) => ids.has(l.id)).length;
}

/* ------------------------------------------------------------------ */
/*  Profile                                                            */
/* ------------------------------------------------------------------ */
async function profileData(req) {
  const userId = req.user.id;
  const [attempts, plan, orders, review] = await Promise.all([
    db.all('SELECT score, total FROM quiz_attempts WHERE user_id = ? AND finished_at IS NOT NULL', [userId]),
    db.get('SELECT name FROM plans WHERE code = ?', [req.user.effectivePlan]),
    db.get('SELECT COUNT(*) AS c FROM orders WHERE user_id = ?', [userId]),
    db.get('SELECT * FROM reviews WHERE user_id = ?', [userId]),
  ]);
  const percents = attempts.map((a) => (a.total ? Math.round((a.score / a.total) * 100) : 0));
  return {
    progress: await progressStats(userId),
    activity: {
      attempts: percents.length,
      best: percents.length ? Math.max(...percents) : 0,
      avg: percents.length ? Math.round(percents.reduce((s, v) => s + v, 0) / percents.length) : 0,
      orders: Number(orders.c || 0),
    },
    planName: plan ? plan.name : 'الباقة المجانية',
    maskedPhone: maskPhone(req.user.phone),
    lastLoginAt: req.user.lastLoginAt,
    review,
  };
}

router.get('/profile', noStore, requirePageAuth, ah(async (req, res) => {
  res.render('profile', {
    page: 'profile',
    title: `الملف الشخصي | ${res.locals.site.site_name}`,
    description: 'بيانات حسابك وإحصاءاتك.',
    ...(await profileData(req)),
    saved: req.query.saved === '1',
    error: req.query.error === 'name' ? 'الاسم غير صالح: أدخل حرفين على الأقل، حروف فقط بدون أرقام أو رموز.' : '',
  });
}));

router.post('/profile', noStore, requirePageAuth, verifyFormCsrf, ah(async (req, res) => {
  const name = cleanName(req.body.name);
  if (!isValidName(name)) return res.redirect('/profile?error=name');
  await db.run('UPDATE users SET name = ? WHERE id = ?', [name, req.user.id]);
  return res.redirect('/profile?saved=1');
}));

/* ------------------------------------------------------------------ */
/*  Reviews — students submit a rating (approved by admin)             */
/* ------------------------------------------------------------------ */
router.post('/reviews', noStore, requirePageAuth, verifyFormCsrf, ah(async (req, res) => {
  const stars = Math.max(1, Math.min(5, Number(req.body.stars) || 0));
  const comment = String(req.body.comment || '').trim().slice(0, 600);
  const label = String(req.body.label || '').trim().slice(0, 40);
  if (!stars || comment.length < 5) return res.redirect('/?review=invalid#reviews');

  const existing = await db.get('SELECT id FROM reviews WHERE user_id = ?', [req.user.id]);
  const now = new Date().toISOString();
  if (existing) {
    await db.run('UPDATE reviews SET stars = ?, comment = ?, label = ?, is_approved = 0, created_at = ? WHERE id = ?', [
      stars,
      comment,
      label,
      now,
      existing.id,
    ]);
  } else {
    await db.run('INSERT INTO reviews (id, user_id, name, label, stars, comment, is_approved, created_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?)', [
      crypto.randomBytes(8).toString('hex'),
      req.user.id,
      req.user.name,
      label,
      stars,
      comment,
      now,
    ]);
  }
  return res.redirect('/?review=pending#reviews');
}));

/* ------------------------------------------------------------------ */
/*  Static legal pages                                                 */
/* ------------------------------------------------------------------ */
router.get('/privacy', (req, res) => {
  res.render('privacy', {
    page: 'privacy',
    title: `سياسة الخصوصية | ${res.locals.site.site_name}`,
    description: 'كيف نجمع بياناتك ونستخدمها ونحميها.',
  });
});

router.get('/terms', (req, res) => {
  res.render('terms', {
    page: 'terms',
    title: `الشروط والأحكام | ${res.locals.site.site_name}`,
    description: 'شروط استخدام المنصة والباقات والاشتراكات.',
  });
});

/* ------------------------------------------------------------------ */
/*  Logout (form POST with CSRF token)                                 */
/* ------------------------------------------------------------------ */
router.post('/logout', ah(async (req, res) => {
  if (req.user && req.session && safeEqual(String(req.body._csrf || ''), req.session.csrfToken)) {
    await destroySession(req, res);
  }
  res.redirect('/');
}));

module.exports = router;
