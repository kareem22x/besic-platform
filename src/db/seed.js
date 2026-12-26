'use strict';

const crypto = require('crypto');
const { DEFAULT_SETTINGS, DEFAULT_PLANS, DEFAULT_SUBJECTS } = require('./defaults');

function newId(bytes = 6) {
  return crypto.randomBytes(bytes).toString('hex');
}

/** Seed default settings, plans and subjects only when their tables are empty. Idempotent. */
async function seedDefaults(q) {
  const now = new Date().toISOString();

  const existingSettings = await q.all('SELECT key FROM settings');
  const have = new Set(existingSettings.map((r) => r.key));
  for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
    if (have.has(key)) continue;
    await q.run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO NOTHING', [key, String(value)]);
  }

  const planCount = Number((await q.get('SELECT COUNT(*) AS c FROM plans')).c || 0);
  if (planCount === 0) {
    for (const p of DEFAULT_PLANS) {
      await q.run(
        `INSERT INTO plans (code, name, tagline, price, period, features_json, is_featured, badge, cta, sort_order)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (code) DO NOTHING`,
        [p.code, p.name, p.tagline, p.price, p.period, JSON.stringify(p.features), p.is_featured, p.badge, p.cta, p.sort_order]
      );
    }
  }

  const subjectCount = Number((await q.get('SELECT COUNT(*) AS c FROM subjects')).c || 0);
  if (subjectCount === 0) {
    let order = 1;
    for (const s of DEFAULT_SUBJECTS) {
      await q.run(
        `INSERT INTO subjects (id, title, description, icon, color, sort_order, is_published, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`,
        [newId(), s.title, s.description, s.icon, s.color, order++, now, now]
      );
    }
  }
}

module.exports = { seedDefaults, newId };
