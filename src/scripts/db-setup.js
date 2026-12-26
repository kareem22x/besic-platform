'use strict';

/**
 * تهيئة قاعدة بيانات Supabase (PostgreSQL):
 *   DATABASE_URL="postgresql://..." npm run db:setup
 * ينشئ الجداول + القيم الافتراضية + Bucket التخزين للملفات (إن وُجدت مفاتيح Supabase).
 */

const fs = require('fs');
const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '..', '..', '.env') });

async function main() {
  const url = (process.env.DATABASE_URL || '').trim();
  if (!url) {
    console.error('DATABASE_URL غير مضبوط. ضع Connection String الخاص بـ Supabase في .env أو في البيئة.');
    process.exit(1);
  }

  const { Pool } = require('pg');
  const needSsl = !/sslmode=disable/.test(url) && !/localhost|127\.0\.0\.1/.test(url);
  const pool = new Pool({ connectionString: url, ssl: needSsl ? { rejectUnauthorized: false } : false, max: 2 });

  const schema = fs.readFileSync(path.join(__dirname, '..', 'db', 'schema.sql'), 'utf8');
  await pool.query(schema);
  console.log('✓ تم إنشاء/تحديث الجداول');

  const { seedDefaults } = require('../db/seed');
  const q = {
    all: async (sql, params = []) => (await pool.query(toPg(sql), params)).rows,
    get: async (sql, params = []) => (await pool.query(toPg(sql), params)).rows[0] || null,
    run: async (sql, params = []) => ({ changes: (await pool.query(toPg(sql), params)).rowCount || 0 }),
  };
  await seedDefaults(q);
  console.log('✓ تمت تهيئة الإعدادات والباقات والمواد الافتراضية');

  for (const table of ['users', 'subjects', 'lessons', 'quizzes', 'quiz_questions', 'files', 'reviews', 'plans', 'settings']) {
    const { rows } = await pool.query(`SELECT COUNT(*)::int AS c FROM ${table}`);
    console.log(`  - ${table}: ${rows[0].c}`);
  }

  // Storage bucket للملفات
  const sbUrl = (process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const sbKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  const bucket = (process.env.SUPABASE_BUCKET || 'files').trim();
  if (sbUrl && sbKey) {
    const headers = { apikey: sbKey, Authorization: `Bearer ${sbKey}`, 'Content-Type': 'application/json' };
    const check = await fetch(`${sbUrl}/storage/v1/bucket/${bucket}`, { headers });
    if (check.ok) {
      console.log(`✓ Bucket "${bucket}" موجود`);
    } else {
      const create = await fetch(`${sbUrl}/storage/v1/bucket`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ id: bucket, name: bucket, public: true, file_size_limit: 52428800 }),
      });
      const body = await create.text();
      if (create.ok) console.log(`✓ تم إنشاء Bucket "${bucket}" (عام للقراءة)`);
      else console.log(`! تعذر إنشاء Bucket: ${create.status} ${body.slice(0, 200)}`);
    }
  } else {
    console.log('! مفاتيح SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY غير مضبوطة — رفع الملفات سيبقى محلياً.');
  }

  await pool.end();
}

function toPg(sql) {
  let i = 0;
  return sql.replace(/\?/g, () => `$${++i}`);
}

main().catch((err) => {
  console.error('فشل الإعداد:', err.message);
  process.exit(1);
});
