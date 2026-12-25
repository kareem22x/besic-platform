'use strict';

/**
 * حذف قاعدة البيانات وإعادة إنشائها بالمحتوى التعليمي الافتراضي.
 * الاستخدام: npm run reset-db
 */
const fs = require('fs');
const config = require('../config');

for (const suffix of ['', '-wal', '-shm']) {
  const file = config.dbFile + suffix;
  if (fs.existsSync(file)) fs.rmSync(file);
}

require('../db');
console.log('✅ تم إعادة تهيئة قاعدة البيانات:', config.dbFile);
