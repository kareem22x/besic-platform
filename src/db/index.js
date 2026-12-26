'use strict';

/**
 * طبقة قاعدة البيانات (غير متزامنة) — تعمل بمحرّكين:
 *  - PostgreSQL (Supabase) عندما يكون DATABASE_URL مضبوطاً — للاستخدام في الإنتاج.
 *  - SQLite المدمجة في Node (node:sqlite) محلياً وللاختبارات.
 *
 * كل الاستعلامات تُكتب بعلامات ? وتُحوَّل تلقائياً إلى $1..$n لـ PostgreSQL.
 */

const fs = require('fs');
const path = require('path');
const config = require('../config');
const { seedDefaults } = require('./seed');

const usePg = Boolean(config.databaseUrl);

let pool = null;
let sqlite = null;
let readyPromise = null;

function toPgSql(sql) {
  let i = 0;
  return sql.replace(/\?/g, () => `$${++i}`);
}

function normalizeParams(params) {
  return (params || []).map((p) => {
    if (p === undefined) return null;
    if (typeof p === 'boolean') return p ? 1 : 0;
    return p;
  });
}

/* ----------------------------- SQLite engine ----------------------------- */
function initSqlite() {
  const { DatabaseSync } = require('node:sqlite');
  fs.mkdirSync(path.dirname(config.dbFile), { recursive: true });
  sqlite = new DatabaseSync(config.dbFile);
  try {
    sqlite.exec('PRAGMA journal_mode = WAL');
  } catch (err) {
    console.warn('[db] WAL mode unavailable:', err.message);
  }
  sqlite.exec('PRAGMA foreign_keys = ON');
  sqlite.exec('PRAGMA busy_timeout = 5000');
  const schema = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
  sqlite.exec(schema);
}

function sqliteRun(sql, params) {
  const stmt = sqlite.prepare(sql);
  const info = stmt.run(...normalizeParams(params));
  return { changes: Number(info.changes || 0) };
}
function sqliteAll(sql, params) {
  const stmt = sqlite.prepare(sql);
  return stmt.all(...normalizeParams(params));
}

/* --------------------------- PostgreSQL engine --------------------------- */
function initPg() {
  const { Pool } = require('pg');
  const conn = config.databaseUrl;
  const needSsl = !/sslmode=disable/.test(conn) && !/localhost|127\.0\.0\.1/.test(conn);
  pool = new Pool({
    connectionString: conn,
    max: Number(process.env.PG_POOL_MAX || 3),
    idleTimeoutMillis: 10000,
    connectionTimeoutMillis: 10000,
    ssl: needSsl ? { rejectUnauthorized: false } : false,
  });
  pool.on('error', (err) => console.warn('[db] pg pool error:', err.message));
}

async function pgRun(sql, params, client) {
  const res = await (client || pool).query(toPgSql(sql), normalizeParams(params));
  return { changes: Number(res.rowCount || 0) };
}
async function pgAll(sql, params, client) {
  const res = await (client || pool).query(toPgSql(sql), normalizeParams(params));
  return res.rows;
}

/* ------------------------------- Public API ------------------------------ */
async function init() {
  if (usePg) {
    initPg();
    if (process.env.DB_AUTO_MIGRATE === '1') {
      const schema = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
      await pool.query(schema);
      await seedDefaults({ all, get, run });
    }
  } else {
    initSqlite();
    await seedDefaults({ all, get, run });
  }
}

/** Resolves once the database is ready (idempotent). */
function ready() {
  if (!readyPromise) readyPromise = init();
  return readyPromise;
}

async function all(sql, params = []) {
  if (usePg) return pgAll(sql, params);
  return sqliteAll(sql, params);
}

async function get(sql, params = []) {
  const rows = await all(sql, params);
  return rows[0] || null;
}

async function run(sql, params = []) {
  if (usePg) return pgRun(sql, params);
  return sqliteRun(sql, params);
}

/** Run fn inside a transaction. fn receives { all, get, run } bound to the transaction. */
async function tx(fn) {
  if (usePg) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const t = {
        all: (sql, params = []) => pgAll(sql, params, client),
        get: async (sql, params = []) => (await pgAll(sql, params, client))[0] || null,
        run: (sql, params = []) => pgRun(sql, params, client),
      };
      const result = await fn(t);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch (_) {
        /* ignore */
      }
      throw err;
    } finally {
      client.release();
    }
  }
  sqlite.exec('BEGIN IMMEDIATE');
  try {
    const result = await fn({ all, get, run });
    sqlite.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      sqlite.exec('ROLLBACK');
    } catch (_) {
      /* ignore */
    }
    throw err;
  }
}

/** True for UNIQUE / PRIMARY KEY violations (node:sqlite or PostgreSQL). */
function isUniqueViolation(err) {
  if (!err) return false;
  if (err.code === '23505') return true;
  const code = err.errcode != null ? Number(err.errcode) : null;
  if (code === 19 || code === 2067 || code === 1555) return true;
  return /SQLITE_CONSTRAINT/i.test(String(err.code || '')) || /UNIQUE constraint failed|PRIMARY KEY/i.test(String(err.message || ''));
}

/** Best-effort cleanup of expired sessions / OTP rows / stale Telegram requests. */
async function cleanupExpired() {
  const now = new Date().toISOString();
  const dayAgo = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
  try {
    await run('DELETE FROM sessions WHERE expires_at <= ?', [now]);
    await run('DELETE FROM otp_codes WHERE created_at <= ?', [dayAgo]);
    await run('DELETE FROM tg_login_requests WHERE expires_at <= ?', [dayAgo]);
  } catch (err) {
    console.warn('[db] cleanup skipped:', err.message);
  }
}

module.exports = {
  usePg,
  ready,
  all,
  get,
  run,
  tx,
  isUniqueViolation,
  cleanupExpired,
  driver: usePg ? 'postgres' : 'sqlite',
};
