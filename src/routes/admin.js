'use strict';

const express = require('express');
const { db, transaction } = require('../db');
const { requireAdmin } = require('../middleware/security');

const router = express.Router();

const PLAN_DURATION_DAYS = 180;

/** Approve or reject a pending subscription order (admin only). */
router.post('/orders/:id', requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  const action = String(req.body.action || '');
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'طلب غير صالح.' });
  if (!['approve', 'reject'].includes(action)) return res.status(400).json({ error: 'إجراء غير صالح.' });

  const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
  if (!order) return res.status(404).json({ error: 'الطلب غير موجود.' });
  if (order.status !== 'pending') return res.status(409).json({ error: 'تمت مراجعة هذا الطلب مسبقاً.' });

  const nowIso = new Date().toISOString();

  if (action === 'reject') {
    db.prepare("UPDATE orders SET status = 'rejected', reviewed_at = ?, reviewed_by = ? WHERE id = ? AND status = 'pending'").run(
      nowIso,
      req.user.id,
      id
    );
    return res.json({ ok: true, status: 'rejected' });
  }

  const plan = db.prepare('SELECT * FROM plans WHERE code = ?').get(order.plan_code);
  if (!plan) return res.status(400).json({ error: 'الباقة المرتبطة بالطلب غير موجودة.' });

  const expiresAt = new Date(Date.now() + PLAN_DURATION_DAYS * 24 * 3600 * 1000).toISOString();

  const approve = transaction(() => {
    const changed = db
      .prepare("UPDATE orders SET status = 'approved', reviewed_at = ?, reviewed_by = ? WHERE id = ? AND status = 'pending'")
      .run(nowIso, req.user.id, id);
    if (changed.changes !== 1) return false;
    db.prepare('UPDATE users SET plan_code = ?, plan_expires_at = ? WHERE id = ?').run(plan.code, expiresAt, order.user_id);
    return true;
  });

  if (!approve()) return res.status(409).json({ error: 'تمت مراجعة هذا الطلب مسبقاً.' });
  return res.json({ ok: true, status: 'approved', planCode: plan.code, expiresAt });
});

module.exports = router;
