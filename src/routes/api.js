'use strict';

const express = require('express');
const crypto = require('crypto');
const config = require('../config');
const { db, SUBJECTS } = require('../db');
const { shuffle, safeNext } = require('../utils/helpers');
const { canAccessLesson } = require('../services/auth');
const { requireAuth } = require('../middleware/security');

const router = express.Router();

const QUIZ_SUBJECTS = ['all', 'math', 'physics', 'chemistry', 'biology'];
const SECONDS_PER_QUESTION = 45;
const PLAN_TIPS = {
  math: 'تأسيس التبرير والدوال + تجميعات',
  physics: 'حفظ القوانين + مسائل الحركة والكهرباء',
  chemistry: 'الجدول الدوري + الأحماض والعضوية',
  biology: 'مراجعة البطاقات البصرية والتصنيف',
};

function progressStats(userId) {
  const total = db.prepare('SELECT COUNT(*) AS c FROM lessons').get().c;
  const done = userId
    ? db.prepare('SELECT COUNT(*) AS c FROM lesson_progress lp JOIN lessons l ON l.id = lp.lesson_id WHERE lp.user_id = ?').get(userId).c
    : 0;
  return { done, total, percent: total ? Math.round((done / total) * 100) : 0 };
}

/* ------------------------------------------------------------------ */
/*  Lesson progress (saved to the database for signed-in students)     */
/* ------------------------------------------------------------------ */
router.post('/progress/:slug', requireAuth, (req, res) => {
  const lesson = db.prepare('SELECT * FROM lessons WHERE slug = ?').get(req.params.slug);
  if (!lesson) return res.status(404).json({ error: 'الدرس غير موجود.' });
  if (!canAccessLesson(req.user, lesson)) {
    return res.status(403).json({ error: 'هذا الدرس متاح ضمن الباقة المدفوعة.', code: 'LOCKED' });
  }

  const completed = req.body.completed === true || req.body.completed === 'true' || req.body.completed === 1;
  if (completed) {
    db.prepare('INSERT OR IGNORE INTO lesson_progress (user_id, lesson_id) VALUES (?, ?)').run(req.user.id, lesson.id);
  } else {
    db.prepare('DELETE FROM lesson_progress WHERE user_id = ? AND lesson_id = ?').run(req.user.id, lesson.id);
  }
  return res.json({ ok: true, completed, slug: lesson.slug, ...progressStats(req.user.id) });
});

/* ------------------------------------------------------------------ */
/*  Quiz simulator                                                     */
/* ------------------------------------------------------------------ */
function resultBadge(pct) {
  if (pct >= 80) return 'بطل التحصيلي! ما شاء الله';
  if (pct >= 50) return 'أداء ممتاز وقريب من القمة';
  return 'بداية رائعة.. راجع الشروحات وحاول مجدداً';
}

function resultPayload(attempt) {
  const percent = attempt.total ? Math.round((attempt.score / attempt.total) * 100) : 0;
  return {
    score: attempt.score,
    total: attempt.total,
    percent,
    badge: resultBadge(percent),
    saved: Boolean(attempt.user_id),
  };
}

function finalizeAttempt(attempt) {
  if (attempt.finished_at) return attempt;
  const answers = JSON.parse(attempt.answers_json || '{}');
  let score = 0;
  for (const [qid, choice] of Object.entries(answers)) {
    const q = db.prepare('SELECT correct_index FROM questions WHERE id = ?').get(Number(qid));
    if (q && choice === q.correct_index) score++;
  }
  db.prepare('UPDATE quiz_attempts SET score = ?, finished_at = ? WHERE id = ? AND finished_at IS NULL').run(
    score,
    new Date().toISOString(),
    attempt.id
  );
  return db.prepare('SELECT * FROM quiz_attempts WHERE id = ?').get(attempt.id);
}

/** Attempts are only readable by their owner (signed-in) or by whoever holds the unguessable guest UUID. */
function loadAttempt(req) {
  const id = String(req.params.id || '');
  if (!/^[0-9a-f-]{36}$/.test(id)) return null;
  const attempt = db.prepare('SELECT * FROM quiz_attempts WHERE id = ?').get(id);
  if (!attempt) return null;
  if (attempt.user_id && (!req.user || req.user.id !== attempt.user_id)) return null;
  return attempt;
}

router.post('/quiz/start', (req, res) => {
  const subject = String(req.body.subject || 'all');
  if (!QUIZ_SUBJECTS.includes(subject)) return res.status(400).json({ error: 'مادة غير صالحة.' });

  const pool =
    subject === 'all'
      ? db.prepare('SELECT id FROM questions').all()
      : db.prepare('SELECT id FROM questions WHERE subject = ?').all(subject);
  if (pool.length === 0) return res.status(400).json({ error: 'لا توجد أسئلة لهذه المادة حالياً.' });

  const ids = shuffle(pool.map((q) => q.id));
  const total = ids.length;
  const now = Date.now();
  const attemptId = crypto.randomUUID();

  db.prepare(
    `INSERT INTO quiz_attempts (id, user_id, subject, question_ids_json, total, started_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(
    attemptId,
    req.user ? req.user.id : null,
    subject,
    JSON.stringify(ids),
    total,
    new Date(now).toISOString(),
    new Date(now + total * SECONDS_PER_QUESTION * 1000).toISOString()
  );

  const getQ = db.prepare('SELECT id, subject_label, question, options_json FROM questions WHERE id = ?');
  const questions = ids.map((id) => {
    const q = getQ.get(id);
    return { id: q.id, subjectLabel: q.subject_label, question: q.question, options: JSON.parse(q.options_json) };
  });

  return res.status(201).json({
    ok: true,
    attemptId,
    subject,
    total,
    seconds: total * SECONDS_PER_QUESTION,
    saved: Boolean(req.user),
    questions,
  });
});

router.post('/quiz/:id/answer', (req, res) => {
  const attempt = loadAttempt(req);
  if (!attempt) return res.status(404).json({ error: 'المحاولة غير موجودة.' });
  if (attempt.finished_at) return res.status(409).json({ error: 'انتهت هذه المحاولة.', code: 'FINISHED' });

  if (new Date(attempt.expires_at).getTime() <= Date.now()) {
    const fin = finalizeAttempt(attempt);
    return res.json({ ok: false, expired: true, result: resultPayload(fin) });
  }

  const questionId = Number(req.body.questionId);
  const choice = Number(req.body.choice);
  const ids = JSON.parse(attempt.question_ids_json);
  if (!Number.isInteger(questionId) || !ids.includes(questionId)) {
    return res.status(400).json({ error: 'سؤال غير صالح.' });
  }
  const q = db.prepare('SELECT * FROM questions WHERE id = ?').get(questionId);
  if (!q) return res.status(400).json({ error: 'سؤال غير صالح.' });
  if (!Number.isInteger(choice) || choice < 0 || choice >= JSON.parse(q.options_json).length) {
    return res.status(400).json({ error: 'خيار غير صالح.' });
  }

  const answers = JSON.parse(attempt.answers_json || '{}');
  if (Object.prototype.hasOwnProperty.call(answers, String(questionId))) {
    return res.status(409).json({ error: 'تمت الإجابة على هذا السؤال مسبقاً.', code: 'ANSWERED' });
  }

  answers[String(questionId)] = choice;
  let score = 0;
  for (const [qid, ch] of Object.entries(answers)) {
    const qq = db.prepare('SELECT correct_index FROM questions WHERE id = ?').get(Number(qid));
    if (qq && ch === qq.correct_index) score++;
  }
  db.prepare('UPDATE quiz_attempts SET answers_json = ?, score = ? WHERE id = ?').run(JSON.stringify(answers), score, attempt.id);

  return res.json({
    ok: true,
    correct: choice === q.correct_index,
    correctIndex: q.correct_index,
    explanation: q.explanation,
    score,
    answered: Object.keys(answers).length,
    total: attempt.total,
  });
});

router.post('/quiz/:id/finish', (req, res) => {
  const attempt = loadAttempt(req);
  if (!attempt) return res.status(404).json({ error: 'المحاولة غير موجودة.' });
  const fin = finalizeAttempt(attempt);
  return res.json({ ok: true, result: resultPayload(fin) });
});

/* ------------------------------------------------------------------ */
/*  Study plan generator                                               */
/* ------------------------------------------------------------------ */
router.post('/planner', (req, res) => {
  const days = Number(req.body.days);
  const hours = Number(req.body.hours);
  if (!Number.isInteger(days) || days < 7 || days > 120) {
    return res.status(400).json({ error: 'المدة يجب أن تكون بين 7 و120 يوماً.' });
  }
  if (!Number.isInteger(hours) || hours < 1 || hours > 12) {
    return res.status(400).json({ error: 'ساعات المذاكرة اليومية يجب أن تكون بين 1 و12 ساعة.' });
  }

  const perSubj = Math.max(1, Math.round((days * hours) / 4));
  const plan = SUBJECTS.map((s) => ({ key: s.key, name: s.label, icon: s.icon, hours: perSubj, tip: PLAN_TIPS[s.key] }));

  let saved = false;
  if (req.user) {
    db.prepare('INSERT INTO study_plans (user_id, days, hours, plan_json) VALUES (?, ?, ?, ?)').run(
      req.user.id,
      days,
      hours,
      JSON.stringify(plan)
    );
    const old = db.prepare('SELECT id FROM study_plans WHERE user_id = ? ORDER BY id DESC').all(req.user.id);
    const del = db.prepare('DELETE FROM study_plans WHERE id = ?');
    for (const row of old.slice(10)) del.run(row.id);
    saved = true;
  }

  return res.json({ ok: true, days, hours, totalHours: days * hours, perSubjectHours: perSubj, plan, saved });
});

/* ------------------------------------------------------------------ */
/*  Subscription orders                                                */
/* ------------------------------------------------------------------ */
function orderView(order, planName) {
  return {
    id: order.id,
    ref: order.ref,
    planCode: order.plan_code,
    planName: planName || order.plan_code,
    amount: order.amount,
    status: order.status,
    createdAt: order.created_at,
  };
}

router.post('/orders', requireAuth, (req, res) => {
  const planCode = String(req.body.planCode || '');
  const plan = db.prepare('SELECT * FROM plans WHERE code = ?').get(planCode);
  if (!plan) return res.status(404).json({ error: 'الباقة غير موجودة.' });
  if (plan.price <= 0) return res.status(400).json({ error: 'الباقة المجانية لا تحتاج إلى طلب اشتراك.' });
  if (req.user.effectivePlan === plan.code) {
    return res.status(409).json({ error: 'أنت مشترك في هذه الباقة بالفعل.' });
  }

  const pending = db
    .prepare("SELECT * FROM orders WHERE user_id = ? AND plan_code = ? AND status = 'pending' ORDER BY id DESC LIMIT 1")
    .get(req.user.id, plan.code);
  if (pending) {
    return res.json({ ok: true, existing: true, order: orderView(pending, plan.name), paymentNote: config.paymentNote });
  }

  const ref = 'BS-' + crypto.randomBytes(3).toString('hex').toUpperCase() + '-' + String(Date.now()).slice(-4);
  const info = db
    .prepare('INSERT INTO orders (ref, user_id, plan_code, amount) VALUES (?, ?, ?, ?)')
    .run(ref, req.user.id, plan.code, plan.price);
  const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(info.lastInsertRowid);
  return res.status(201).json({ ok: true, order: orderView(order, plan.name), paymentNote: config.paymentNote });
});

module.exports = router;
