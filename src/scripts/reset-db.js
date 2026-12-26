'use strict';

/**
 * حذف قاعدة SQLite المحلية وإعادة إنشائها بالقيم الافتراضية.
 * الاستخدام: npm run reset-db (لا يؤثر على Supabase)
 */
const fs = require('fs');
const config = require('../config');

if (config.databaseUrl) {
  console.error('DATABASE_URL مضبوط (Supabase) — هذا السكربت يحذف قاعدة SQLite المحلية فقط.');
  process.exit(1);
}

for (const suffix of ['', '-wal', '-shm']) {
  const file = config.dbFile + suffix;
  if (fs.existsSync(file)) fs.rmSync(file);
}

const db = require('../db');
db.ready()
  .then(() => {
    console.log('✅ تم إعادة تهيئة قاعدة البيانات المحلية:', config.dbFile);
    process.exit(0);
  })
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
