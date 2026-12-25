-- منصة خلك بيسك - مخطط قاعدة البيانات (SQLite)
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  name              TEXT    NOT NULL,
  phone             TEXT    UNIQUE,
  telegram_id       TEXT    UNIQUE,
  telegram_username TEXT,
  telegram_name     TEXT,
  plan_code         TEXT    NOT NULL DEFAULT 'free',
  plan_expires_at   TEXT,
  created_at        TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  last_login_at     TEXT
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash   TEXT PRIMARY KEY,
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  csrf_token   TEXT    NOT NULL,
  ip           TEXT,
  user_agent   TEXT,
  created_at   TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  last_seen_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  expires_at   TEXT    NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS otp_codes (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  phone       TEXT    NOT NULL,
  purpose     TEXT    NOT NULL DEFAULT 'login',       -- login | link
  user_id     INTEGER REFERENCES users(id) ON DELETE CASCADE,
  code_hash   TEXT    NOT NULL,
  expires_at  TEXT    NOT NULL,
  attempts    INTEGER NOT NULL DEFAULT 0,
  consumed_at TEXT,
  ip          TEXT,
  created_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_otp_phone ON otp_codes(phone, created_at);
CREATE INDEX IF NOT EXISTS idx_otp_user ON otp_codes(user_id, created_at);

CREATE TABLE IF NOT EXISTS lessons (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  slug            TEXT    UNIQUE NOT NULL,
  subject         TEXT    NOT NULL,                   -- math | physics | chemistry | biology
  subject_label   TEXT    NOT NULL,
  title           TEXT    NOT NULL,
  teacher         TEXT    NOT NULL,
  lessons_count   INTEGER NOT NULL DEFAULT 1,
  duration        TEXT    NOT NULL,
  icon            TEXT    NOT NULL,
  tag             TEXT    NOT NULL,
  summary         TEXT    NOT NULL DEFAULT '',
  content_json    TEXT    NOT NULL,                   -- JSON array of content blocks
  has_truth_table INTEGER NOT NULL DEFAULT 0,
  is_free         INTEGER NOT NULL DEFAULT 0,
  sort_order      INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS lesson_progress (
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  lesson_id    INTEGER NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
  completed_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (user_id, lesson_id)
);

CREATE TABLE IF NOT EXISTS questions (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  subject        TEXT    NOT NULL,
  subject_label  TEXT    NOT NULL,
  question       TEXT    NOT NULL,
  options_json   TEXT    NOT NULL,
  correct_index  INTEGER NOT NULL,
  explanation    TEXT    NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_questions_subject ON questions(subject);

CREATE TABLE IF NOT EXISTS quiz_attempts (
  id                TEXT    PRIMARY KEY,              -- UUID v4 (unguessable)
  user_id           INTEGER REFERENCES users(id) ON DELETE SET NULL,
  subject           TEXT    NOT NULL,
  question_ids_json TEXT    NOT NULL,
  answers_json      TEXT    NOT NULL DEFAULT '{}',
  score             INTEGER NOT NULL DEFAULT 0,
  total             INTEGER NOT NULL,
  started_at        TEXT    NOT NULL,
  expires_at        TEXT    NOT NULL,
  finished_at       TEXT
);
CREATE INDEX IF NOT EXISTS idx_attempts_user ON quiz_attempts(user_id, started_at);

CREATE TABLE IF NOT EXISTS study_plans (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  days       INTEGER NOT NULL,
  hours      INTEGER NOT NULL,
  plan_json  TEXT    NOT NULL,
  created_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_plans_user ON study_plans(user_id, created_at);

CREATE TABLE IF NOT EXISTS plans (
  code          TEXT    PRIMARY KEY,
  name          TEXT    NOT NULL,
  tagline       TEXT    NOT NULL DEFAULT '',
  price         INTEGER NOT NULL DEFAULT 0,
  period        TEXT    NOT NULL DEFAULT '',
  features_json TEXT    NOT NULL DEFAULT '[]',
  is_featured   INTEGER NOT NULL DEFAULT 0,
  badge         TEXT,
  cta           TEXT    NOT NULL DEFAULT '',
  sort_order    INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS orders (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  ref         TEXT    UNIQUE NOT NULL,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  plan_code   TEXT    NOT NULL REFERENCES plans(code),
  amount      INTEGER NOT NULL,
  status      TEXT    NOT NULL DEFAULT 'pending',     -- pending | approved | rejected
  created_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  reviewed_at TEXT,
  reviewed_by INTEGER REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_orders_user ON orders(user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);

-- طلبات الدخول عبر تلجرام (رابط البوت + التحقق من /start)
CREATE TABLE IF NOT EXISTS tg_login_requests (
  token             TEXT PRIMARY KEY,                 -- 48 حرف hex عشوائي (صالح 10 دقائق، لمرة واحدة)
  purpose           TEXT    NOT NULL DEFAULT 'login', -- login | link
  user_id           INTEGER REFERENCES users(id) ON DELETE CASCADE,
  status            TEXT    NOT NULL DEFAULT 'pending', -- pending | confirmed | consumed
  telegram_id       TEXT,
  telegram_username TEXT,
  telegram_name     TEXT,
  created_at        TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  expires_at        TEXT    NOT NULL,
  confirmed_at      TEXT,
  consumed_at       TEXT
);
CREATE INDEX IF NOT EXISTS idx_tg_req_expires ON tg_login_requests(expires_at);

-- حالة بسيطة مشتركة (مثل آخر update_id تمت معالجته من تلجرام)
CREATE TABLE IF NOT EXISTS app_state (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
