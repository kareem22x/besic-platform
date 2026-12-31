'use strict';

const express = require('express');
const crypto = require('crypto');
const multer = require('multer');
const config = require('../config');
const db = require('../db');
const { requireAdminPage, verifyFormCsrf, noStore } = require('../middleware/security');
const { setSettings } = require('../services/settings');
const { uploadBuffer, removeObject } = require('../services/storage');
const { logRedirects } = require('../services/activity');
const { normalizeSaudiPhone } = require('../utils/phone');
const { isValidName, cleanName, ah } = require('../utils/helpers');

const router = express.Router();

/* ------------------------------------------------------------------ */
/*  Helpers                                                            */
/* ------------------------------------------------------------------ */
const OK_MESSAGES = {
  saved: 'تم الحفظ بنجاح.',
  created: 'تمت الإضافة بنجاح.',
  deleted: 'تم الحذف.',
  approved: 'تم اعتماد الطلب وتفعيل الباقة.',
  rejected: 'تم رفض الطلب.',
  uploaded: 'تم رفع الملف بنجاح.',
  settings: 'تم حفظ الإعدادات.',
};
const ERR_MESSAGES = {
  fields: 'يرجى تعبئة الحقول المطلوبة بشكل صحيح.',
  phone: 'رقم الجوال غير صالح أو مستخدم لحساب آخر.',
  self: 'لا يمكنك تنفيذ هذا الإجراء على حسابك الحالي.',
  upload: 'تعذر رفع الملف. تأكد من النوع والحجم (الحد الأقصى 4MB).',
  upload_big: 'حجم الملف أكبر من الحد المسموح.',
  duplicate: 'العنصر موجود مسبقاً.',
  notfound: 'العنصر المطلوب غير موجود.',
  file: 'تعذر حفظ بيانات الملف.',
  questions: 'أضف نص السؤال وخيارين صحيحين على الأقل.',
};

function str(v, max = 500) {
  return String(v == null ? '' : v).trim().slice(0, max);
}
function int(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n) : fallback;
}
function flag(v) {
  return v === '1' || v === 'on' || v === true || v === 'true' ? 1 : 0;
}
function parseJson(text, fallback) {
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}
function newId(bytes = 6) {
  return crypto.randomBytes(bytes).toString('hex');
}
function dateToIsoEnd(value) {
  const s = str(value, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const d = new Date(`${s}T23:59:59`);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}
function localDateKey(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function isoToDateInput(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : localDateKey(d);
}
function sizeLabel(bytes) {
  const n = Number(bytes || 0);
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

router.use(noStore, requireAdminPage);
router.use(logRedirects());

router.use((req, res, next) => {
  res.locals.okMsg = OK_MESSAGES[req.query.ok] || '';
  res.locals.errMsg = ERR_MESSAGES[req.query.err] || '';
  res.locals.adminPath = req.path;
  res.locals.sizeLabel = sizeLabel;
  res.locals.isoToDateInput = isoToDateInput;
  next();
});

/* ------------------------------------------------------------------ */
/*  Overview                                                           */
/* ------------------------------------------------------------------ */
router.get('/', ah(async (req, res) => {
  const count = async (sql, params = []) => Number((await db.get(sql, params)).c || 0);
  const [
    users, paidUsers, lessons, subjects, quizzes, questions, files, pendingReviews, pendingOrders, attempts,
  ] = await Promise.all([
    count('SELECT COUNT(*) AS c FROM users'),
    count("SELECT COUNT(*) AS c FROM users WHERE plan_code != 'free' AND plan_expires_at > ?", [new Date().toISOString()]),
    count('SELECT COUNT(*) AS c FROM lessons'),
    count('SELECT COUNT(*) AS c FROM subjects'),
    count('SELECT COUNT(*) AS c FROM quizzes'),
    count('SELECT COUNT(*) AS c FROM quiz_questions'),
    count('SELECT COUNT(*) AS c FROM files'),
    count('SELECT COUNT(*) AS c FROM reviews WHERE is_approved = 0'),
    count("SELECT COUNT(*) AS c FROM orders WHERE status = 'pending'"),
    count('SELECT COUNT(*) AS c FROM quiz_attempts WHERE finished_at IS NOT NULL'),
  ]);

  const recentUsers = await db.all('SELECT * FROM users ORDER BY created_at DESC LIMIT 6');
  const pending = await db.all(
    `SELECT o.*, u.name AS user_name, p.name AS plan_name FROM orders o
     LEFT JOIN users u ON u.id = o.user_id LEFT JOIN plans p ON p.code = o.plan_code
     WHERE o.status = 'pending' ORDER BY o.created_at ASC LIMIT 5`
  );
  const recentAttempts = await db.all(
    'SELECT * FROM quiz_attempts WHERE finished_at IS NOT NULL ORDER BY started_at DESC LIMIT 6'
  );

  // Last 7 days registrations (portable: group local date in JS so buckets match the labels)
  const since = new Date();
  since.setHours(0, 0, 0, 0);
  since.setDate(since.getDate() - 6);
  const rows = await db.all('SELECT created_at FROM users WHERE created_at >= ?', [since.toISOString()]);
  const days = [];
  for (let i = 0; i < 7; i++) {
    const d = new Date(since.getFullYear(), since.getMonth(), since.getDate() + i);
    const key = localDateKey(d);
    days.push({
      key,
      label: `${d.getDate()}/${d.getMonth() + 1}`,
      count: rows.filter((r) => {
        const c = new Date(r.created_at);
        return !Number.isNaN(c.getTime()) && localDateKey(c) === key;
      }).length,
    });
  }
  const maxDay = Math.max(1, ...days.map((d) => d.count));

  res.render('admin/overview', {
    page: 'admin',
    adminTitle: 'نظرة عامة',
    title: `لوحة التحكم | ${res.locals.site.site_name}`,
    description: '',
    stats: { users, paidUsers, lessons, subjects, quizzes, questions, files, pendingReviews, pendingOrders, attempts },
    recentUsers,
    pending,
    recentAttempts,
    days,
    maxDay,
  });
}));

/* ------------------------------------------------------------------ */
/*  Students                                                           */
/* ------------------------------------------------------------------ */
router.get('/students', ah(async (req, res) => {
  const q = str(req.query.q, 80);
  const pageNum = Math.max(1, int(req.query.page, 1));
  const perPage = 20;
  const params = [];
  let where = '1=1';
  if (q) {
    where += ' AND (LOWER(u.name) LIKE ? OR LOWER(COALESCE(u.phone, \'\')) LIKE ? OR LOWER(COALESCE(u.telegram_username, \'\')) LIKE ?)';
    const like = `%${q.toLowerCase()}%`;
    params.push(like, like, like);
  }
  const total = Number((await db.get(`SELECT COUNT(*) AS c FROM users u WHERE ${where}`, params)).c || 0);
  const users = await db.all(
    `SELECT u.*, (SELECT COUNT(*) FROM quiz_attempts a WHERE a.user_id = u.id AND a.finished_at IS NOT NULL) AS attempts_count
     FROM users u WHERE ${where} ORDER BY u.created_at DESC LIMIT ? OFFSET ?`,
    [...params, perPage, (pageNum - 1) * perPage]
  );
  const plans = await db.all('SELECT code, name FROM plans ORDER BY sort_order');
  const planNames = Object.fromEntries(plans.map((p) => [p.code, p.name]));

  res.render('admin/students', {
    page: 'admin',
    adminTitle: 'إدارة الطلاب',
    title: 'الطلاب | لوحة التحكم',
    description: '',
    users,
    plans,
    planNames,
    q,
    pageNum,
    pages: Math.max(1, Math.ceil(total / perPage)),
    total,
  });
}));

router.post('/students/create', verifyFormCsrf, ah(async (req, res) => {
  const name = cleanName(req.body.name);
  if (!isValidName(name)) return res.redirect('/admin/students?err=fields');
  let phone = null;
  if (str(req.body.phone, 20)) {
    phone = normalizeSaudiPhone(req.body.phone);
    if (!phone) return res.redirect('/admin/students?err=phone');
  }
  const plan = await db.get('SELECT code FROM plans WHERE code = ?', [str(req.body.plan_code, 30) || 'free']);
  const now = new Date().toISOString();
  try {
    await db.run('INSERT INTO users (id, name, phone, plan_code, plan_expires_at, role, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', [
      crypto.randomUUID(),
      name,
      phone,
      plan ? plan.code : 'free',
      dateToIsoEnd(req.body.plan_expires_at),
      str(req.body.role, 10) === 'admin' ? 'admin' : 'student',
      now,
    ]);
  } catch (err) {
    if (db.isUniqueViolation(err)) return res.redirect('/admin/students?err=phone');
    throw err;
  }
  return res.redirect('/admin/students?ok=created');
}));

/* تصدير قائمة الطلاب CSV (يفتح في Excel بالعربية) */
router.get('/students/export', ah(async (req, res) => {
  const rows = await db.all(
    `SELECT u.*, (SELECT COUNT(*) FROM quiz_attempts a WHERE a.user_id = u.id AND a.finished_at IS NOT NULL) AS attempts_count
     FROM users u ORDER BY u.created_at DESC`
  );
  const plans = await db.all('SELECT code, name FROM plans');
  const planNames = Object.fromEntries(plans.map((p) => [p.code, p.name]));
  const esc = (v) => {
    const s = v == null ? '' : String(v);
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const header = ['الاسم', 'الجوال', 'الباقة', 'انتهاء الباقة', 'الدور', 'محظور', 'عدد المحاكيات', 'تاريخ التسجيل', 'آخر دخول', 'معرّف تلجرام', 'اسم المستخدم تلجرام'];
  const lines = [header.map(esc).join(',')];
  for (const r of rows) {
    lines.push(
      [
        r.name,
        r.phone || '',
        planNames[r.plan_code] || r.plan_code || '',
        r.plan_expires_at || '',
        r.role === 'admin' ? 'مشرف' : 'طالب',
        r.is_blocked ? 'نعم' : 'لا',
        r.attempts_count || 0,
        r.created_at || '',
        r.last_login_at || '',
        r.telegram_id || '',
        r.telegram_username ? `@${r.telegram_username}` : '',
      ]
        .map(esc)
        .join(',')
    );
  }
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="besic-students.csv"');
  res.send('\uFEFF' + lines.join('\r\n'));
}));

router.get('/students/:id', ah(async (req, res, next) => {
  const user = await db.get('SELECT * FROM users WHERE id = ?', [req.params.id]);
  if (!user) return res.redirect('/admin/students?err=notfound');
  const plans = await db.all('SELECT code, name FROM plans ORDER BY sort_order');
  const [attempts, orders, doneCount] = await Promise.all([
    db.all('SELECT * FROM quiz_attempts WHERE user_id = ? AND finished_at IS NOT NULL ORDER BY started_at DESC LIMIT 8', [user.id]),
    db.all('SELECT * FROM orders WHERE user_id = ? ORDER BY created_at DESC LIMIT 8', [user.id]),
    db.get('SELECT COUNT(*) AS c FROM lesson_progress WHERE user_id = ?', [user.id]),
  ]);
  res.render('admin/student-edit', {
    page: 'admin',
    adminTitle: 'إدارة الطلاب',
    title: `${user.name} | لوحة التحكم`,
    description: '',
    student: user,
    plans,
    attempts: attempts.map((a) => ({ ...a, percent: a.total ? Math.round((a.score / a.total) * 100) : 0 })),
    orders,
    doneCount: Number(doneCount.c || 0),
  });
}));

router.post('/students/:id', verifyFormCsrf, ah(async (req, res) => {
  const user = await db.get('SELECT * FROM users WHERE id = ?', [req.params.id]);
  if (!user) return res.redirect('/admin/students?err=notfound');
  const name = cleanName(req.body.name);
  if (!isValidName(name)) return res.redirect(`/admin/students/${user.id}?err=fields`);

  let phone = null;
  if (str(req.body.phone, 20)) {
    phone = normalizeSaudiPhone(req.body.phone);
    if (!phone) return res.redirect(`/admin/students/${user.id}?err=phone`);
  }
  const plan = await db.get('SELECT code FROM plans WHERE code = ?', [str(req.body.plan_code, 30) || 'free']);
  const role = str(req.body.role, 10) === 'admin' ? 'admin' : 'student';
  const blocked = flag(req.body.is_blocked);

  if (user.id === req.user.id && (role !== 'admin' || blocked)) {
    return res.redirect(`/admin/students/${user.id}?err=self`);
  }

  try {
    await db.run('UPDATE users SET name = ?, phone = ?, plan_code = ?, plan_expires_at = ?, role = ?, is_blocked = ? WHERE id = ?', [
      name,
      phone,
      plan ? plan.code : 'free',
      dateToIsoEnd(req.body.plan_expires_at),
      role,
      blocked,
      user.id,
    ]);
    if (blocked) await db.run('DELETE FROM sessions WHERE user_id = ?', [user.id]);
  } catch (err) {
    if (db.isUniqueViolation(err)) return res.redirect(`/admin/students/${user.id}?err=phone`);
    throw err;
  }
  return res.redirect(`/admin/students/${user.id}?ok=saved`);
}));

router.post('/students/:id/delete', verifyFormCsrf, ah(async (req, res) => {
  if (req.params.id === req.user.id) return res.redirect(`/admin/students/${req.user.id}?err=self`);
  await db.run('DELETE FROM users WHERE id = ?', [req.params.id]);
  return res.redirect('/admin/students?ok=deleted');
}));

/* ------------------------------------------------------------------ */
/*  Subjects                                                           */
/* ------------------------------------------------------------------ */
router.get('/subjects', ah(async (req, res) => {
  const subjects = await db.all(
    `SELECT s.*,
            (SELECT COUNT(*) FROM lessons l WHERE l.subject_id = s.id) AS lessons_count,
            (SELECT COUNT(*) FROM quizzes q WHERE q.subject_id = s.id) AS quizzes_count,
            (SELECT COUNT(*) FROM files f WHERE f.subject_id = s.id) AS files_count
     FROM subjects s ORDER BY s.sort_order, s.title`
  );
  res.render('admin/subjects', {
    page: 'admin',
    adminTitle: 'إدارة المواد',
    title: 'المواد | لوحة التحكم',
    description: '',
    subjects: subjects.map((s) => ({
      ...s,
      lessons_count: Number(s.lessons_count || 0),
      quizzes_count: Number(s.quizzes_count || 0),
      files_count: Number(s.files_count || 0),
    })),
  });
}));

function subjectPayload(body) {
  return {
    title: str(body.title, 80),
    description: str(body.description, 400),
    icon: str(body.icon, 30) || 'book',
    color: /^#[0-9a-fA-F]{6}$/.test(String(body.color || '')) ? String(body.color) : '#0E4C5E',
    sort_order: int(body.sort_order, 0),
    is_published: flag(body.is_published),
  };
}

router.post('/subjects', verifyFormCsrf, ah(async (req, res) => {
  const p = subjectPayload(req.body);
  if (p.title.length < 2) return res.redirect('/admin/subjects?err=fields');
  const now = new Date().toISOString();
  await db.run(
    'INSERT INTO subjects (id, title, description, icon, color, sort_order, is_published, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [newId(), p.title, p.description, p.icon, p.color, p.sort_order, p.is_published, now, now]
  );
  return res.redirect('/admin/subjects?ok=created');
}));

router.post('/subjects/:id', verifyFormCsrf, ah(async (req, res) => {
  const p = subjectPayload(req.body);
  if (p.title.length < 2) return res.redirect('/admin/subjects?err=fields');
  await db.run(
    'UPDATE subjects SET title = ?, description = ?, icon = ?, color = ?, sort_order = ?, is_published = ?, updated_at = ? WHERE id = ?',
    [p.title, p.description, p.icon, p.color, p.sort_order, p.is_published, new Date().toISOString(), req.params.id]
  );
  return res.redirect('/admin/subjects?ok=saved');
}));

router.post('/subjects/:id/delete', verifyFormCsrf, ah(async (req, res) => {
  await db.run('DELETE FROM subjects WHERE id = ?', [req.params.id]);
  return res.redirect('/admin/subjects?ok=deleted');
}));

/* ------------------------------------------------------------------ */
/*  Lessons                                                            */
/* ------------------------------------------------------------------ */
router.get('/lessons', ah(async (req, res) => {
  const q = str(req.query.q, 80);
  const subjectId = str(req.query.subject, 40);
  const params = [];
  let where = '1=1';
  if (subjectId) {
    where += ' AND l.subject_id = ?';
    params.push(subjectId);
  }
  if (q) {
    where += ' AND LOWER(l.title) LIKE ?';
    params.push(`%${q.toLowerCase()}%`);
  }
  const lessons = await db.all(
    `SELECT l.*, s.title AS subject_title, s.color AS subject_color
     FROM lessons l LEFT JOIN subjects s ON s.id = l.subject_id
     WHERE ${where} ORDER BY s.sort_order, l.sort_order, l.created_at DESC`,
    params
  );
  const subjects = await db.all('SELECT id, title FROM subjects ORDER BY sort_order, title');
  res.render('admin/lessons', {
    page: 'admin',
    adminTitle: 'إدارة الدروس',
    title: 'الدروس | لوحة التحكم',
    description: '',
    lessons,
    subjects,
    q,
    subjectId,
  });
}));

router.get('/lessons/new', ah(async (req, res) => {
  const subjects = await db.all('SELECT id, title FROM subjects ORDER BY sort_order, title');
  res.render('admin/lesson-form', {
    page: 'admin',
    adminTitle: 'إدارة الدروس',
    title: 'إضافة درس | لوحة التحكم',
    description: '',
    lesson: null,
    subjects,
    selectedSubject: str(req.query.subject, 40),
  });
}));

function lessonPayload(body) {
  return {
    title: str(body.title, 160),
    subject_id: str(body.subject_id, 40) || null,
    summary: str(body.summary, 500),
    content: String(body.content || '').slice(0, 200000),
    video_url: str(body.video_url, 500),
    duration_min: Math.max(0, Math.min(1000, int(body.duration_min, 0))),
    sort_order: int(body.sort_order, 0),
    is_free: flag(body.is_free),
    is_published: flag(body.is_published),
  };
}

router.post('/lessons', verifyFormCsrf, ah(async (req, res) => {
  const p = lessonPayload(req.body);
  if (p.title.length < 2) return res.redirect('/admin/lessons/new?err=fields');
  const now = new Date().toISOString();
  const id = newId();
  await db.run(
    `INSERT INTO lessons (id, subject_id, title, summary, content, video_url, duration_min, is_free, is_published, sort_order, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, p.subject_id, p.title, p.summary, p.content, p.video_url, p.duration_min, p.is_free, p.is_published, p.sort_order, now, now]
  );
  return res.redirect('/admin/lessons?ok=created');
}));

router.get('/lessons/:id', ah(async (req, res) => {
  const lesson = await db.get('SELECT * FROM lessons WHERE id = ?', [req.params.id]);
  if (!lesson) return res.redirect('/admin/lessons?err=notfound');
  const subjects = await db.all('SELECT id, title FROM subjects ORDER BY sort_order, title');
  res.render('admin/lesson-form', {
    page: 'admin',
    adminTitle: 'إدارة الدروس',
    title: `تعديل: ${lesson.title} | لوحة التحكم`,
    description: '',
    lesson,
    subjects,
    selectedSubject: lesson.subject_id || '',
  });
}));

router.post('/lessons/:id', verifyFormCsrf, ah(async (req, res) => {
  const p = lessonPayload(req.body);
  if (p.title.length < 2) return res.redirect(`/admin/lessons/${req.params.id}?err=fields`);
  await db.run(
    `UPDATE lessons SET subject_id = ?, title = ?, summary = ?, content = ?, video_url = ?, duration_min = ?, is_free = ?, is_published = ?, sort_order = ?, updated_at = ?
     WHERE id = ?`,
    [p.subject_id, p.title, p.summary, p.content, p.video_url, p.duration_min, p.is_free, p.is_published, p.sort_order, new Date().toISOString(), req.params.id]
  );
  return res.redirect(`/admin/lessons/${req.params.id}?ok=saved`);
}));

router.post('/lessons/:id/delete', verifyFormCsrf, ah(async (req, res) => {
  await db.run('DELETE FROM lessons WHERE id = ?', [req.params.id]);
  return res.redirect('/admin/lessons?ok=deleted');
}));

/* ------------------------------------------------------------------ */
/*  Quizzes + questions                                                */
/* ------------------------------------------------------------------ */
router.get('/quizzes', ah(async (req, res) => {
  const quizzes = await db.all(
    `SELECT q.*, s.title AS subject_title,
            (SELECT COUNT(*) FROM quiz_questions qq WHERE qq.quiz_id = q.id) AS questions_count,
            (SELECT COUNT(*) FROM quiz_attempts a WHERE a.quiz_id = q.id AND a.finished_at IS NOT NULL) AS attempts_count
     FROM quizzes q LEFT JOIN subjects s ON s.id = q.subject_id ORDER BY q.created_at DESC`
  );
  const subjects = await db.all('SELECT id, title FROM subjects ORDER BY sort_order, title');
  res.render('admin/quizzes', {
    page: 'admin',
    adminTitle: 'إدارة محاكيات الاختبار',
    title: 'المحاكيات | لوحة التحكم',
    description: '',
    quizzes: quizzes.map((q) => ({ ...q, questions_count: Number(q.questions_count || 0), attempts_count: Number(q.attempts_count || 0) })),
    subjects,
  });
}));

function quizPayload(body) {
  return {
    title: str(body.title, 160),
    subject_id: str(body.subject_id, 40) || null,
    description: str(body.description, 500),
    duration_min: Math.max(1, Math.min(600, int(body.duration_min, 20))),
    pass_percent: Math.max(0, Math.min(100, int(body.pass_percent, 60))),
    is_published: flag(body.is_published),
  };
}

router.post('/quizzes', verifyFormCsrf, ah(async (req, res) => {
  const p = quizPayload(req.body);
  if (p.title.length < 2) return res.redirect('/admin/quizzes?err=fields');
  const now = new Date().toISOString();
  const id = newId();
  await db.run(
    'INSERT INTO quizzes (id, subject_id, title, description, duration_min, pass_percent, is_published, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [id, p.subject_id, p.title, p.description, p.duration_min, p.pass_percent, p.is_published, now, now]
  );
  return res.redirect(`/admin/quizzes/${id}?ok=created`);
}));

router.get('/quizzes/:id', ah(async (req, res) => {
  const quiz = await db.get('SELECT * FROM quizzes WHERE id = ?', [req.params.id]);
  if (!quiz) return res.redirect('/admin/quizzes?err=notfound');
  const subjects = await db.all('SELECT id, title FROM subjects ORDER BY sort_order, title');
  const rows = await db.all('SELECT * FROM quiz_questions WHERE quiz_id = ? ORDER BY sort_order, id', [quiz.id]);
  const questions = rows.map((q) => {
    const options = parseJson(q.options_json, []);
    return {
      ...q,
      options,
      optionsPadded: [0, 1, 2, 3].map((i) => options[i] || ''),
    };
  });
  res.render('admin/quiz-edit', {
    page: 'admin',
    adminTitle: 'إدارة محاكيات الاختبار',
    title: `تعديل: ${quiz.title} | لوحة التحكم`,
    description: '',
    quiz,
    subjects,
    questions,
  });
}));

router.post('/quizzes/:id', verifyFormCsrf, ah(async (req, res) => {
  const p = quizPayload(req.body);
  if (p.title.length < 2) return res.redirect(`/admin/quizzes/${req.params.id}?err=fields`);
  await db.run(
    'UPDATE quizzes SET subject_id = ?, title = ?, description = ?, duration_min = ?, pass_percent = ?, is_published = ?, updated_at = ? WHERE id = ?',
    [p.subject_id, p.title, p.description, p.duration_min, p.pass_percent, p.is_published, new Date().toISOString(), req.params.id]
  );
  return res.redirect(`/admin/quizzes/${req.params.id}?ok=saved`);
}));

router.post('/quizzes/:id/delete', verifyFormCsrf, ah(async (req, res) => {
  await db.run('DELETE FROM quiz_questions WHERE quiz_id = ?', [req.params.id]);
  await db.run('DELETE FROM quizzes WHERE id = ?', [req.params.id]);
  return res.redirect('/admin/quizzes?ok=deleted');
}));

/** Build options + validate question payload. Returns null when invalid. */
function questionPayload(body) {
  const raw = [0, 1, 2, 3].map((i) => str(body[`option${i}`], 300));
  const correct = int(body.correct_index, -1);
  if (!str(body.question, 2000) || raw.filter(Boolean).length < 2) return null;
  if (correct < 0 || correct > 3 || !raw[correct]) return null;
  return {
    question: str(body.question, 2000),
    options: raw.filter(Boolean),
    correct_index: correct,
    explanation: str(body.explanation, 1000),
    sort_order: int(body.sort_order, 0),
  };
}

router.post('/quizzes/:id/questions', verifyFormCsrf, ah(async (req, res) => {
  const quiz = await db.get('SELECT id FROM quizzes WHERE id = ?', [req.params.id]);
  if (!quiz) return res.redirect('/admin/quizzes?err=notfound');
  const p = questionPayload(req.body);
  if (!p) return res.redirect(`/admin/quizzes/${quiz.id}?err=questions`);
  await db.run(
    'INSERT INTO quiz_questions (id, quiz_id, question, options_json, correct_index, explanation, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [newId(8), quiz.id, p.question, JSON.stringify(p.options), p.correct_index, p.explanation, p.sort_order]
  );
  return res.redirect(`/admin/quizzes/${quiz.id}?ok=created`);
}));

router.post('/questions/:id', verifyFormCsrf, ah(async (req, res) => {
  const q = await db.get('SELECT * FROM quiz_questions WHERE id = ?', [req.params.id]);
  if (!q) return res.redirect('/admin/quizzes?err=notfound');
  const p = questionPayload(req.body);
  if (!p) return res.redirect(`/admin/quizzes/${q.quiz_id}?err=questions`);
  await db.run('UPDATE quiz_questions SET question = ?, options_json = ?, correct_index = ?, explanation = ?, sort_order = ? WHERE id = ?', [
    p.question,
    JSON.stringify(p.options),
    p.correct_index,
    p.explanation,
    p.sort_order,
    q.id,
  ]);
  return res.redirect(`/admin/quizzes/${q.quiz_id}?ok=saved`);
}));

router.post('/questions/:id/delete', verifyFormCsrf, ah(async (req, res) => {
  const q = await db.get('SELECT quiz_id FROM quiz_questions WHERE id = ?', [req.params.id]);
  await db.run('DELETE FROM quiz_questions WHERE id = ?', [req.params.id]);
  return res.redirect(q ? `/admin/quizzes/${q.quiz_id}?ok=deleted` : '/admin/quizzes?ok=deleted');
}));

/* ------------------------------------------------------------------ */
/*  Files                                                              */
/* ------------------------------------------------------------------ */
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.uploadMaxBytes, files: 1 },
});

router.get('/files', ah(async (req, res) => {
  const files = await db.all(
    `SELECT f.*, s.title AS subject_title, l.title AS lesson_title
     FROM files f LEFT JOIN subjects s ON s.id = f.subject_id LEFT JOIN lessons l ON l.id = f.lesson_id
     ORDER BY f.created_at DESC`
  );
  const subjects = await db.all('SELECT id, title FROM subjects ORDER BY sort_order, title');
  const lessons = await db.all('SELECT id, title FROM lessons ORDER BY sort_order, created_at DESC');
  res.render('admin/files', {
    page: 'admin',
    adminTitle: 'إدارة الملفات',
    title: 'الملفات | لوحة التحكم',
    description: '',
    files,
    subjects,
    lessons,
  });
}));

// Multer must parse the multipart body before the CSRF check can read req.body._csrf.
router.post('/files', upload.single('file'), verifyFormCsrf, ah(async (req, res) => {
  const title = str(req.body.title, 160);
  if (!title || !req.file) return res.redirect('/admin/files?err=fields');
  let stored;
  try {
    stored = await uploadBuffer(req.file.buffer, req.file.originalname, req.file.mimetype);
  } catch (err) {
    console.warn('[admin] upload failed:', err.message);
    return res.redirect('/admin/files?err=upload');
  }
  const now = new Date().toISOString();
  const subjectId = str(req.body.subject_id, 40) || null;
  const lessonId = str(req.body.lesson_id, 40) || null;
  await db.run(
    `INSERT INTO files (id, title, description, subject_id, lesson_id, file_url, storage_path, file_name, file_type, size_bytes, is_published, downloads, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
    [
      newId(),
      title,
      str(req.body.description, 500),
      subjectId,
      lessonId,
      stored.url,
      stored.storagePath,
      stored.fileName,
      stored.fileType,
      stored.size,
      flag(req.body.is_published),
      now,
      now,
    ]
  );
  return res.redirect('/admin/files?ok=uploaded');
}));

router.post('/files/:id', verifyFormCsrf, ah(async (req, res) => {
  const title = str(req.body.title, 160);
  if (!title) return res.redirect('/admin/files?err=fields');
  await db.run('UPDATE files SET title = ?, description = ?, subject_id = ?, lesson_id = ?, is_published = ?, updated_at = ? WHERE id = ?', [
    title,
    str(req.body.description, 500),
    str(req.body.subject_id, 40) || null,
    str(req.body.lesson_id, 40) || null,
    flag(req.body.is_published),
    new Date().toISOString(),
    req.params.id,
  ]);
  return res.redirect('/admin/files?ok=saved');
}));

router.post('/files/:id/delete', verifyFormCsrf, ah(async (req, res) => {
  const file = await db.get('SELECT * FROM files WHERE id = ?', [req.params.id]);
  if (file) {
    await removeObject(file.storage_path);
    await db.run('DELETE FROM files WHERE id = ?', [file.id]);
  }
  return res.redirect('/admin/files?ok=deleted');
}));

/* ------------------------------------------------------------------ */
/*  Reviews                                                            */
/* ------------------------------------------------------------------ */
router.get('/reviews', ah(async (req, res) => {
  const reviews = await db.all(
    `SELECT r.*, u.phone AS user_phone FROM reviews r LEFT JOIN users u ON u.id = r.user_id
     ORDER BY r.is_approved ASC, r.created_at DESC`
  );
  res.render('admin/reviews', {
    page: 'admin',
    adminTitle: 'إدارة التقييمات',
    title: 'التقييمات | لوحة التحكم',
    description: '',
    reviews,
  });
}));

router.post('/reviews', verifyFormCsrf, ah(async (req, res) => {
  const name = cleanName(req.body.name);
  const comment = str(req.body.comment, 600);
  const stars = Math.max(1, Math.min(5, int(req.body.stars, 5)));
  if (!isValidName(name) || comment.length < 5) return res.redirect('/admin/reviews?err=fields');
  await db.run('INSERT INTO reviews (id, user_id, name, label, stars, comment, is_approved, created_at) VALUES (?, NULL, ?, ?, ?, ?, ?, ?)', [
    newId(8),
    name,
    str(req.body.label, 40),
    stars,
    comment,
    flag(req.body.is_approved),
    new Date().toISOString(),
  ]);
  return res.redirect('/admin/reviews?ok=created');
}));

router.post('/reviews/:id', verifyFormCsrf, ah(async (req, res) => {
  const action = str(req.body.action, 20);
  const review = await db.get('SELECT * FROM reviews WHERE id = ?', [req.params.id]);
  if (!review) return res.redirect('/admin/reviews?err=notfound');
  if (action === 'approve') {
    await db.run('UPDATE reviews SET is_approved = 1 WHERE id = ?', [review.id]);
    return res.redirect('/admin/reviews?ok=approved');
  } else if (action === 'hide') {
    await db.run('UPDATE reviews SET is_approved = 0 WHERE id = ?', [review.id]);
    return res.redirect('/admin/reviews?ok=saved');
  } else {
    const name = cleanName(req.body.name) || review.name;
    const comment = str(req.body.comment, 600) || review.comment;
    await db.run('UPDATE reviews SET name = ?, label = ?, stars = ?, comment = ? WHERE id = ?', [
      name,
      str(req.body.label, 40),
      Math.max(1, Math.min(5, int(req.body.stars, review.stars))),
      comment,
      review.id,
    ]);
  }
  return res.redirect('/admin/reviews?ok=saved');
}));

router.post('/reviews/:id/delete', verifyFormCsrf, ah(async (req, res) => {
  await db.run('DELETE FROM reviews WHERE id = ?', [req.params.id]);
  return res.redirect('/admin/reviews?ok=deleted');
}));

/* ------------------------------------------------------------------ */
/*  Orders                                                             */
/* ------------------------------------------------------------------ */
router.get('/orders', ah(async (req, res) => {
  const status = ['pending', 'approved', 'rejected'].includes(req.query.status) ? req.query.status : '';
  const rows = await db.all(
    `SELECT o.*, u.name AS user_name, u.phone AS user_phone, u.telegram_username AS user_tg, p.name AS plan_name
     FROM orders o LEFT JOIN users u ON u.id = o.user_id LEFT JOIN plans p ON p.code = o.plan_code
     ${status ? 'WHERE o.status = ?' : ''} ORDER BY CASE WHEN o.status = 'pending' THEN 0 ELSE 1 END, o.created_at DESC LIMIT 200`,
    status ? [status] : []
  );
  res.render('admin/orders', {
    page: 'admin',
    adminTitle: 'إدارة الطلبات والاشتراكات',
    title: 'الطلبات | لوحة التحكم',
    description: '',
    orders: rows,
    status,
  });
}));

router.post('/orders/:id', verifyFormCsrf, ah(async (req, res) => {
  const action = str(req.body.action, 20);
  const order = await db.get('SELECT * FROM orders WHERE id = ?', [req.params.id]);
  if (!order) return res.redirect('/admin/orders?err=notfound');
  if (order.status !== 'pending') return res.redirect('/admin/orders?err=duplicate');

  const nowIso = new Date().toISOString();
  if (action === 'reject') {
    await db.run("UPDATE orders SET status = 'rejected', reviewed_at = ?, reviewed_by = ? WHERE id = ? AND status = 'pending'", [nowIso, req.user.id, order.id]);
    return res.redirect('/admin/orders?ok=rejected');
  }
  if (action !== 'approve') return res.redirect('/admin/orders?err=fields');

  const plan = await db.get('SELECT * FROM plans WHERE code = ?', [order.plan_code]);
  if (!plan) return res.redirect('/admin/orders?err=notfound');
  const expiresAt = new Date(Date.now() + 180 * 24 * 3600 * 1000).toISOString();

  const done = await db.tx(async (t) => {
    const changed = await t.run("UPDATE orders SET status = 'approved', reviewed_at = ?, reviewed_by = ? WHERE id = ? AND status = 'pending'", [
      nowIso,
      req.user.id,
      order.id,
    ]);
    if (changed.changes !== 1) return false;
    await t.run('UPDATE users SET plan_code = ?, plan_expires_at = ? WHERE id = ?', [plan.code, expiresAt, order.user_id]);
    return true;
  });
  return res.redirect(done ? '/admin/orders?ok=approved' : '/admin/orders?err=duplicate');
}));

/* ------------------------------------------------------------------ */
/*  Plans                                                              */
/* ------------------------------------------------------------------ */
router.get('/plans', ah(async (req, res) => {
  const plans = (await db.all('SELECT * FROM plans ORDER BY sort_order')).map((p) => ({
    ...p,
    features: parseJson(p.features_json, []),
    featuresText: parseJson(p.features_json, [])
      .map((f) => `${f.included ? '+' : '-'} ${f.text}`)
      .join('\n'),
  }));
  res.render('admin/plans', {
    page: 'admin',
    adminTitle: 'إدارة الباقات',
    title: 'الباقات | لوحة التحكم',
    description: '',
    plans,
  });
}));

router.post('/plans/:code', verifyFormCsrf, ah(async (req, res) => {
  const code = str(req.params.code, 30);
  const existing = await db.get('SELECT * FROM plans WHERE code = ?', [code]);
  if (!existing) return res.redirect('/admin/plans?err=notfound');
  const features = String(req.body.features || '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 12)
    .map((line) => ({
      text: line.replace(/^[+-]\s*/, '').slice(0, 160),
      included: !line.startsWith('-'),
    }));
  const name = str(req.body.name, 80);
  if (name.length < 2) return res.redirect('/admin/plans?err=fields');
  await db.run(
    'UPDATE plans SET name = ?, tagline = ?, price = ?, period = ?, features_json = ?, is_featured = ?, badge = ?, cta = ?, sort_order = ? WHERE code = ?',
    [
      name,
      str(req.body.tagline, 160),
      Math.max(0, int(req.body.price, 0)),
      str(req.body.period, 60),
      JSON.stringify(features),
      flag(req.body.is_featured),
      str(req.body.badge, 40) || null,
      str(req.body.cta, 60),
      int(req.body.sort_order, 0),
      code,
    ]
  );
  return res.redirect('/admin/plans?ok=saved');
}));

/* ------------------------------------------------------------------ */
/*  Analytics — تقارير وتحليلات المنصة                                  */
/* ------------------------------------------------------------------ */
router.get('/analytics', ah(async (req, res) => {
  const count = async (sql, params = []) => Number((await db.get(sql, params)).c || 0);
  const [users, paidUsers, lessonsCount, filesCount, quizzesCount, subjectsCount, attemptsCount, pendingOrders, approvedOrders] = await Promise.all([
    count('SELECT COUNT(*) AS c FROM users'),
    count("SELECT COUNT(*) AS c FROM users WHERE plan_code != 'free' AND (plan_expires_at IS NULL OR plan_expires_at > ?)", [new Date().toISOString()]),
    count('SELECT COUNT(*) AS c FROM lessons WHERE is_published = 1'),
    count('SELECT COUNT(*) AS c FROM files WHERE is_published = 1'),
    count('SELECT COUNT(*) AS c FROM quizzes WHERE is_published = 1'),
    count('SELECT COUNT(*) AS c FROM subjects'),
    count('SELECT COUNT(*) AS c FROM quiz_attempts WHERE finished_at IS NOT NULL'),
    count("SELECT COUNT(*) AS c FROM orders WHERE status = 'pending'"),
    count("SELECT COUNT(*) AS c FROM orders WHERE status = 'approved'"),
  ]);

  // تسجيلات آخر 30 يوماً (مفاتيح محلية)
  const since = new Date();
  since.setHours(0, 0, 0, 0);
  since.setDate(since.getDate() - 29);
  const regRows = await db.all('SELECT created_at FROM users WHERE created_at >= ?', [since.toISOString()]);
  const days = [];
  for (let i = 0; i < 30; i++) {
    const d = new Date(since.getFullYear(), since.getMonth(), since.getDate() + i);
    const key = localDateKey(d);
    const c = regRows.filter((r) => {
      const dt = new Date(r.created_at);
      return !Number.isNaN(dt.getTime()) && localDateKey(dt) === key;
    }).length;
    days.push({ label: `${d.getDate()}/${d.getMonth() + 1}`, count: c });
  }
  const maxDay = Math.max(1, ...days.map((d) => d.count));
  const monthTotal = days.reduce((s, d) => s + d.count, 0);

  // أداء المحاكيات: عدد المحاولات، المتوسط، نسبة النجاح
  const quizRows = await db.all('SELECT id, title, pass_percent, is_published FROM quizzes ORDER BY created_at DESC');
  const attemptsAll = await db.all('SELECT quiz_id, quiz_title, score, total, user_id FROM quiz_attempts WHERE finished_at IS NOT NULL');
  const byQuiz = new Map();
  for (const a of attemptsAll) {
    const key = a.quiz_id || 'deleted';
    if (!byQuiz.has(key)) byQuiz.set(key, { attempts: 0, sum: 0, passed: 0, students: new Set(), title: a.quiz_title || 'محاكي محذوف' });
    const g = byQuiz.get(key);
    const pct = a.total ? (a.score / a.total) * 100 : 0;
    g.attempts += 1;
    g.sum += pct;
    g.students.add(a.user_id);
    const pass = Number((quizRows.find((q) => q.id === a.quiz_id) || {}).pass_percent || 60);
    if (pct >= pass) g.passed += 1;
  }
  const quizStats = quizRows
    .map((q) => {
      const g = byQuiz.get(q.id) || { attempts: 0, sum: 0, passed: 0, students: new Set() };
      return {
        id: q.id,
        title: q.title,
        is_published: q.is_published,
        pass_percent: q.pass_percent,
        attempts: g.attempts,
        students: g.students.size,
        avg: g.attempts ? Math.round(g.sum / g.attempts) : 0,
        passRate: g.attempts ? Math.round((g.passed / g.attempts) * 100) : 0,
      };
    })
    .sort((a, b) => b.attempts - a.attempts);

  // تقدم المواد: دروس منشورة، مرات الإكمال، نسبة الإكمال
  const subjectRows = await db.all(
    `SELECT s.id, s.title, s.icon, s.color,
       (SELECT COUNT(*) FROM lessons l WHERE l.subject_id = s.id AND l.is_published = 1) AS lessons_count,
       (SELECT COUNT(*) FROM quizzes q WHERE q.subject_id = s.id AND q.is_published = 1) AS quizzes_count,
       (SELECT COUNT(*) FROM files f WHERE f.subject_id = s.id AND f.is_published = 1) AS files_count
     FROM subjects s ORDER BY s.sort_order, s.created_at`
  );
  const progRows = await db.all(
    'SELECT l.subject_id AS subject_id, COUNT(*) AS c FROM lesson_progress lp JOIN lessons l ON l.id = lp.lesson_id WHERE l.is_published = 1 GROUP BY l.subject_id'
  );
  const progMap = new Map(progRows.map((r) => [r.subject_id, Number(r.c || 0)]));
  const subjectStats = subjectRows.map((s) => {
    const completions = progMap.get(s.id) || 0;
    const possible = Number(s.lessons_count || 0) * Math.max(1, users);
    return {
      ...s,
      completions,
      percent: possible ? Math.min(100, Math.round((completions / possible) * 100)) : 0,
    };
  });

  // أفضل الطلاب
  const topRaw = await db.all(
    `SELECT u.id, u.name, COUNT(*) AS attempts, AVG(a.score * 1.0 / a.total) AS avg_ratio, MAX(a.score * 1.0 / a.total) AS best_ratio
     FROM quiz_attempts a JOIN users u ON u.id = a.user_id
     WHERE a.finished_at IS NOT NULL AND a.total > 0
     GROUP BY u.id, u.name ORDER BY avg_ratio DESC LIMIT 8`
  );
  const topStudents = topRaw.map((r) => ({
    id: r.id,
    name: r.name,
    attempts: Number(r.attempts || 0),
    avg: Math.round(Number(r.avg_ratio || 0) * 100),
    best: Math.round(Number(r.best_ratio || 0) * 100),
  }));

  // الطلبات والاشتراكات
  const orderStats = await db.all('SELECT status, COUNT(*) AS c, SUM(amount) AS total FROM orders GROUP BY status');
  const orderMap = { pending: { c: 0, total: 0 }, approved: { c: 0, total: 0 }, rejected: { c: 0, total: 0 } };
  for (const o of orderStats) orderMap[o.status] = { c: Number(o.c || 0), total: Number(o.total || 0) };
  const revenue = orderMap.approved.total;

  res.render('admin/analytics', {
    page: 'admin',
    adminTitle: 'التحليلات والتقارير',
    title: 'التحليلات | لوحة التحكم',
    description: '',
    totals: { users, paidUsers, lessonsCount, filesCount, quizzesCount, subjectsCount, attemptsCount, pendingOrders, approvedOrders },
    days,
    maxDay,
    monthTotal,
    quizStats,
    subjectStats,
    topStudents,
    orderMap,
    revenue,
  });
}));

/* ------------------------------------------------------------------ */
/*  Announcements — إعلانات تظهر شريطاً أعلى الموقع العام              */
/* ------------------------------------------------------------------ */
const TONES = ['info', 'success', 'warn'];

router.get('/announcements', ah(async (req, res) => {
  const announcements = await db.all('SELECT * FROM announcements ORDER BY created_at DESC');
  res.render('admin/announcements', {
    page: 'admin',
    adminTitle: 'الإعلانات',
    title: 'الإعلانات | لوحة التحكم',
    description: '',
    announcements,
  });
}));

router.post('/announcements', verifyFormCsrf, ah(async (req, res) => {
  const title = str(req.body.title, 120);
  const body = str(req.body.body, 400);
  const tone = TONES.includes(str(req.body.tone, 10)) ? str(req.body.tone, 10) : 'info';
  const isActive = flag(req.body.is_active);
  if (title.length < 2 || body.length < 2) return res.redirect('/admin/announcements?err=fields');
  await db.run('INSERT INTO announcements (id, title, body, tone, is_active, created_at) VALUES (?, ?, ?, ?, ?, ?)', [
    newId(6),
    title,
    body,
    tone,
    isActive,
    new Date().toISOString(),
  ]);
  return res.redirect('/admin/announcements?ok=created');
}));

router.post('/announcements/:id', verifyFormCsrf, ah(async (req, res) => {
  const row = await db.get('SELECT * FROM announcements WHERE id = ?', [req.params.id]);
  if (!row) return res.redirect('/admin/announcements?err=notfound');
  const title = str(req.body.title, 120);
  const body = str(req.body.body, 400);
  const tone = TONES.includes(str(req.body.tone, 10)) ? str(req.body.tone, 10) : 'info';
  const isActive = flag(req.body.is_active);
  if (title.length < 2 || body.length < 2) return res.redirect('/admin/announcements?err=fields');
  await db.run('UPDATE announcements SET title = ?, body = ?, tone = ?, is_active = ? WHERE id = ?', [title, body, tone, isActive, row.id]);
  return res.redirect('/admin/announcements?ok=saved');
}));

router.post('/announcements/:id/delete', verifyFormCsrf, ah(async (req, res) => {
  await db.run('DELETE FROM announcements WHERE id = ?', [req.params.id]);
  return res.redirect('/admin/announcements?ok=deleted');
}));

/* ------------------------------------------------------------------ */
/*  Activity log — سجل إجراءات المشرفين                                 */
/* ------------------------------------------------------------------ */
router.get('/activity', ah(async (req, res) => {
  const pageNum = Math.max(1, int(req.query.page, 1));
  const perPage = 40;
  const total = Number((await db.get('SELECT COUNT(*) AS c FROM activity_log')).c || 0);
  const rows = await db.all('SELECT * FROM activity_log ORDER BY created_at DESC LIMIT ? OFFSET ?', [perPage, (pageNum - 1) * perPage]);
  res.render('admin/activity', {
    page: 'admin',
    adminTitle: 'سجل النشاط',
    title: 'سجل النشاط | لوحة التحكم',
    description: '',
    rows,
    pageNum,
    pages: Math.max(1, Math.ceil(total / perPage)),
    total,
  });
}));

/* ------------------------------------------------------------------ */
/*  Settings                                                           */
/* ------------------------------------------------------------------ */
const SETTING_FIELDS = [
  'site_name', 'site_tagline', 'hero_badge', 'hero_title', 'hero_subtitle',
  'about_title', 'about_text', 'cta_title', 'cta_text', 'support_telegram',
  'payment_note', 'footer_about', 'reviews_title', 'reviews_subtitle',
];

router.get('/settings', (req, res) => {
  res.render('admin/settings', {
    page: 'admin',
    adminTitle: 'إعدادات الموقع',
    title: 'الإعدادات | لوحة التحكم',
    description: '',
    fields: SETTING_FIELDS,
    storageDriver: require('../services/storage').driver,
    dbDriver: db.driver,
  });
});

router.post('/settings', verifyFormCsrf, ah(async (req, res) => {
  const values = {};
  for (const key of SETTING_FIELDS) {
    const max = ['hero_subtitle', 'about_text', 'cta_text', 'footer_about', 'payment_note', 'reviews_subtitle'].includes(key) ? 1200 : 200;
    values[key] = str(req.body[key], max);
  }
  values.site_name = values.site_name || 'خلك بيسك';
  values.support_telegram = values.support_telegram.replace(/^@/, '');
  await setSettings(values);
  return res.redirect('/admin/settings?ok=settings');
}));

module.exports = router;
