'use strict';

const express = require('express');
const crypto = require('crypto');
const config = require('../config');
const db = require('../db');
const { shuffle, ah } = require('../utils/helpers');
const { canAccessLesson } = require('../services/auth');
const { requireAuth } = require('../middleware/security');

const router = express.Router();

function parseJson(text, fallback) {
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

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

/* ------------------------------------------------------------------ */
/*  Lesson progress (saved to the database for signed-in students)     */
/* ------------------------------------------------------------------ */
router.post('/progress/:id', requireAuth, ah(async (req, res) => {
  const lesson = await db.get('SELECT * FROM lessons WHERE id = ? AND is_published = 1', [req.params.id]);
  if (!lesson) return res.status(404).json({ error: 'الدرس غير موجود.' });
  if (!canAccessLesson(req.user, lesson)) {
    return res.status(403).json({ error: 'هذا الدرس متاح ضمن الباقة المدفوعة.', code: 'LOCKED' });
  }

  const completed = req.body.completed === true || req.body.completed === 'true' || req.body.completed === 1;
  if (completed) {
    await db.run(
      'INSERT INTO lesson_progress (user_id, lesson_id, completed_at) VALUES (?, ?, ?) ON CONFLICT (user_id, lesson_id) DO NOTHING',
      [req.user.id, lesson.id, new Date().toISOString()]
    );
  } else {
    await db.run('DELETE FROM lesson_progress WHERE user_id = ? AND lesson_id = ?', [req.user.id, lesson.id]);
  }
  return res.json({ ok: true, completed, id: lesson.id, ...(await progressStats(req.user.id)) });
}));

/* ------------------------------------------------------------------ */
/*  Quiz simulators                                                    */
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

async function finalizeAttempt(attempt) {
  if (attempt.finished_at) return attempt;
  const answers = parseJson(attempt.answers_json, {});
  let score = 0;
  const ids = parseJson(attempt.question_ids_json, []);
  if (ids.length) {
    const rows = await db.all(
      `SELECT id, correct_index FROM quiz_questions WHERE id IN (${ids.map(() => '?').join(',')})`,
      ids
    );
    const correctById = new Map(rows.map((r) => [r.id, r.correct_index]));
    for (const [qid, choice] of Object.entries(answers)) {
      if (correctById.has(qid) && Number(choice) === Number(correctById.get(qid))) score++;
    }
  }
  await db.run('UPDATE quiz_attempts SET score = ?, finished_at = ? WHERE id = ? AND finished_at IS NULL', [
    score,
    new Date().toISOString(),
    attempt.id,
  ]);
  return db.get('SELECT * FROM quiz_attempts WHERE id = ?', [attempt.id]);
}

/** Attempts are only readable by their owner (signed-in) or by whoever holds the unguessable guest UUID. */
async function loadAttempt(req) {
  const id = String(req.params.id || '');
  if (!/^[0-9a-f-]{36}$/.test(id)) return null;
  const attempt = await db.get('SELECT * FROM quiz_attempts WHERE id = ?', [id]);
  if (!attempt) return null;
  if (attempt.user_id && (!req.user || req.user.id !== attempt.user_id)) return null;
  return attempt;
}

router.post('/quiz/start', ah(async (req, res) => {
  const quizId = String(req.body.quizId || '');
  const quiz = await db.get('SELECT * FROM quizzes WHERE id = ? AND is_published = 1', [quizId]);
  if (!quiz) return res.status(404).json({ error: 'المحاكي غير موجود أو غير متاح حالياً.' });

  const pool = await db.all('SELECT id FROM quiz_questions WHERE quiz_id = ? ORDER BY sort_order, id', [quiz.id]);
  if (pool.length === 0) return res.status(400).json({ error: 'لم تُضف أسئلة لهذا المحاكي بعد.' });

  const ids = shuffle(pool.map((q) => q.id));
  const total = ids.length;
  const now = Date.now();
  const attemptId = crypto.randomUUID();
  const durationSec = Math.max(60, Number(quiz.duration_min || 20) * 60);
  const seconds = Math.min(durationSec, total * 120);

  await db.run(
    `INSERT INTO quiz_attempts (id, user_id, quiz_id, quiz_title, question_ids_json, total, started_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      attemptId,
      req.user ? req.user.id : null,
      quiz.id,
      quiz.title,
      JSON.stringify(ids),
      total,
      new Date(now).toISOString(),
      new Date(now + seconds * 1000).toISOString(),
    ]
  );

  const rows = await db.all(
    `SELECT id, question, options_json FROM quiz_questions WHERE id IN (${ids.map(() => '?').join(',')})`,
    ids
  );
  const byId = new Map(rows.map((r) => [r.id, r]));
  const questions = ids.map((id) => {
    const q = byId.get(id);
    return { id: q.id, question: q.question, options: parseJson(q.options_json, []) };
  });

  return res.status(201).json({
    ok: true,
    attemptId,
    quizId: quiz.id,
    quizTitle: quiz.title,
    total,
    seconds,
    saved: Boolean(req.user),
    questions,
  });
}));

router.post('/quiz/:id/answer', ah(async (req, res) => {
  const attempt = await loadAttempt(req);
  if (!attempt) return res.status(404).json({ error: 'المحاولة غير موجودة.' });
  if (attempt.finished_at) return res.status(409).json({ error: 'انتهت هذه المحاولة.', code: 'FINISHED' });

  if (new Date(attempt.expires_at).getTime() <= Date.now()) {
    const fin = await finalizeAttempt(attempt);
    return res.json({ ok: false, expired: true, result: resultPayload(fin) });
  }

  const questionId = String(req.body.questionId || '');
  const choice = Number(req.body.choice);
  const ids = parseJson(attempt.question_ids_json, []);
  if (!ids.includes(questionId)) return res.status(400).json({ error: 'سؤال غير صالح.' });

  const q = await db.get('SELECT * FROM quiz_questions WHERE id = ?', [questionId]);
  if (!q) return res.status(400).json({ error: 'سؤال غير صالح.' });
  const options = parseJson(q.options_json, []);
  if (!Number.isInteger(choice) || choice < 0 || choice >= options.length) {
    return res.status(400).json({ error: 'خيار غير صالح.' });
  }

  const answers = parseJson(attempt.answers_json, {});
  if (Object.prototype.hasOwnProperty.call(answers, questionId)) {
    return res.status(409).json({ error: 'تمت الإجابة على هذا السؤال مسبقاً.', code: 'ANSWERED' });
  }

  answers[questionId] = choice;
  let score = 0;
  for (const [qid, ch] of Object.entries(answers)) {
    const qq = qid === questionId ? q : await db.get('SELECT correct_index FROM quiz_questions WHERE id = ?', [qid]);
    if (qq && Number(ch) === Number(qq.correct_index)) score++;
  }
  await db.run('UPDATE quiz_attempts SET answers_json = ?, score = ? WHERE id = ?', [JSON.stringify(answers), score, attempt.id]);

  return res.json({
    ok: true,
    correct: choice === Number(q.correct_index),
    correctIndex: Number(q.correct_index),
    explanation: q.explanation || '',
    score,
    answered: Object.keys(answers).length,
    total: attempt.total,
  });
}));

router.post('/quiz/:id/finish', ah(async (req, res) => {
  const attempt = await loadAttempt(req);
  if (!attempt) return res.status(404).json({ error: 'المحاولة غير موجودة.' });
  const fin = await finalizeAttempt(attempt);
  return res.json({ ok: true, result: resultPayload(fin) });
}));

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

router.post('/orders', requireAuth, ah(async (req, res) => {
  const planCode = String(req.body.planCode || '');
  const plan = await db.get('SELECT * FROM plans WHERE code = ?', [planCode]);
  if (!plan) return res.status(404).json({ error: 'الباقة غير موجودة.' });
  if (plan.price <= 0) return res.status(400).json({ error: 'الباقة المجانية لا تحتاج إلى طلب اشتراك.' });
  if (req.user.effectivePlan === plan.code) {
    return res.status(409).json({ error: 'أنت مشترك في هذه الباقة بالفعل.' });
  }

  const pending = await db.get("SELECT * FROM orders WHERE user_id = ? AND plan_code = ? AND status = 'pending' ORDER BY created_at DESC LIMIT 1", [
    req.user.id,
    plan.code,
  ]);
  if (pending) {
    return res.json({ ok: true, existing: true, order: orderView(pending, plan.name), paymentNote: config.paymentNote });
  }

  const ref = 'BS-' + crypto.randomBytes(3).toString('hex').toUpperCase() + '-' + String(Date.now()).slice(-4);
  const id = crypto.randomUUID();
  await db.run('INSERT INTO orders (id, ref, user_id, plan_code, amount, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', [
    id,
    ref,
    req.user.id,
    plan.code,
    plan.price,
    'pending',
    new Date().toISOString(),
  ]);
  const order = await db.get('SELECT * FROM orders WHERE id = ?', [id]);
  return res.status(201).json({ ok: true, order: orderView(order, plan.name), paymentNote: config.paymentNote });
}));

module.exports = router;
