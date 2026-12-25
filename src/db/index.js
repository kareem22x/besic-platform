'use strict';

const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const config = require('../config');
const { SUBJECTS, LESSONS, QUESTIONS, PLANS } = require('./seed-data');

// Node's built-in SQLite (Node >= 22.13, no native dependency — works on any OS/architecture).
const db = new DatabaseSync(config.dbFile);
try {
  db.exec('PRAGMA journal_mode = WAL');
} catch (err) {
  console.warn('[db] WAL mode unavailable:', err.message);
}
db.exec('PRAGMA foreign_keys = ON');
db.exec('PRAGMA busy_timeout = 5000');

const schema = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
db.exec(schema);

/** Run fn inside a transaction; rolls back on any error. Returns a callable wrapper. */
function transaction(fn) {
  return (...args) => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn(...args);
      db.exec('COMMIT');
      return result;
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch (_) {
        /* ignore rollback failures */
      }
      throw err;
    }
  };
}

/** True when an error is a UNIQUE / PRIMARY KEY constraint violation (node:sqlite or better-sqlite3 shape). */
function isUniqueViolation(err) {
  if (!err) return false;
  const code = err.errcode != null ? Number(err.errcode) : null;
  if (code === 19 || code === 2067 || code === 1555) return true;
  return /SQLITE_CONSTRAINT/i.test(String(err.code || '')) || /UNIQUE constraint failed|PRIMARY KEY/i.test(String(err.message || ''));
}

/** Seed content tables only when they are empty (idempotent). */
function seedIfEmpty() {
  const lessonCount = db.prepare('SELECT COUNT(*) AS c FROM lessons').get().c;
  if (lessonCount > 0) return;

  const insertLesson = db.prepare(`
    INSERT INTO lessons (slug, subject, subject_label, title, teacher, lessons_count, duration, icon, tag, summary, content_json, has_truth_table, is_free, sort_order)
    VALUES (@slug, @subject, @subject_label, @title, @teacher, @lessons_count, @duration, @icon, @tag, @summary, @content_json, @has_truth_table, @is_free, @sort_order)
  `);
  const insertQuestion = db.prepare(`
    INSERT INTO questions (subject, subject_label, question, options_json, correct_index, explanation)
    VALUES (@subject, @subject_label, @question, @options_json, @correct_index, @explanation)
  `);
  const insertPlan = db.prepare(`
    INSERT INTO plans (code, name, tagline, price, period, features_json, is_featured, badge, cta, sort_order)
    VALUES (@code, @name, @tagline, @price, @period, @features_json, @is_featured, @badge, @cta, @sort_order)
  `);

  transaction(() => {
    for (const l of LESSONS) {
      insertLesson.run({
        slug: l.slug,
        subject: l.subject,
        subject_label: l.subject_label,
        title: l.title,
        teacher: l.teacher,
        lessons_count: l.lessons_count,
        duration: l.duration,
        icon: l.icon,
        tag: l.tag,
        summary: l.summary,
        content_json: JSON.stringify(l.content),
        has_truth_table: l.has_truth_table,
        is_free: l.is_free,
        sort_order: l.sort_order,
      });
    }
    for (const q of QUESTIONS) {
      insertQuestion.run({
        subject: q.subject,
        subject_label: q.subject_label,
        question: q.question,
        options_json: JSON.stringify(q.options),
        correct_index: q.correct_index,
        explanation: q.explanation,
      });
    }
    for (const p of PLANS) {
      insertPlan.run({
        code: p.code,
        name: p.name,
        tagline: p.tagline,
        price: p.price,
        period: p.period,
        features_json: JSON.stringify(p.features),
        is_featured: p.is_featured,
        badge: p.badge,
        cta: p.cta,
        sort_order: p.sort_order,
      });
    }
  })();
}

function subjectMeta(key) {
  return SUBJECTS.find((s) => s.key === key) || { key, label: key, icon: 'book', color: '#0F3D4C', desc: '' };
}

/** Remove expired sessions and stale OTP rows. */
function cleanupExpired() {
  const now = new Date().toISOString();
  db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now);
  db.prepare('DELETE FROM otp_codes WHERE created_at <= ?').run(new Date(Date.now() - 24 * 3600 * 1000).toISOString());
  db.prepare('DELETE FROM tg_login_requests WHERE expires_at <= ?').run(new Date(Date.now() - 24 * 3600 * 1000).toISOString());
}

seedIfEmpty();
cleanupExpired();

module.exports = { db, transaction, isUniqueViolation, seedIfEmpty, cleanupExpired, subjectMeta, SUBJECTS };
