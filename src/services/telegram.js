'use strict';

/**
 * تسجيل الدخول عبر تلجرام بطريقة «رابط البوت» (Deep Link):
 *
 * 1) الموقع ينشئ طلب دخول برمز عشوائي (48 حرف hex) صالح 10 دقائق.
 * 2) المستخدم يفتح https://t.me/<bot>?start=<token> ويضغط «ابدأ» داخل تلجرام.
 * 3) البوت يستلم /start <token> عبر getUpdates، فيؤكّد الطلب ويرسل رسالة للمستخدم.
 * 4) المتصفح يستعلم عن حالة الطلب، وعند التأكيد يُنشأ/يُربط الحساب وتُفتح الجلسة.
 *
 * لا يحتاج إعداد نطاق في BotFather، ويعمل على أي نطاق (localhost، Vercel، خادم خاص).
 *
 * ملاحظة تعدد النسخ: إن كان البوت يعمل مع أكثر من نسخة من الموقع (مثلاً محلياً وعلى
 * Vercel) فإن النسخة التي لا تعرف الرمز لا تؤكّد التحديث في تلجرام ولا تردّ عليه،
 * بل تتركه لإحدى عشرة ثانية كي تلتقطه النسخة المالكة للطلب — فلا يضيع الدخول.
 */

const config = require('../config');
const { db } = require('../db');
const { randomToken, cleanName } = require('../utils/helpers');

const API_BASE = config.telegram.apiBase;
const REQUEST_TTL_MS = 10 * 60 * 1000;
const UNKNOWN_GRACE_MS = config.telegram.unknownGraceMs;
let polling = false;
let lastPollAt = 0;

function enabled() {
  return config.telegram.enabled;
}

async function callApi(method, payload, timeoutMs = 8000) {
  const res = await fetch(`${API_BASE}/bot${config.telegram.botToken}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload || {}),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.ok === false) {
    const err = new Error(`Telegram ${method} failed: ${data.description || res.status}`);
    err.telegram = data;
    throw err;
  }
  return data.result;
}

function getState(key) {
  const row = db.prepare('SELECT value FROM app_state WHERE key = ?').get(key);
  return row ? row.value : null;
}

function setState(key, value) {
  db.prepare(
    'INSERT INTO app_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  ).run(key, String(value));
}

function clearState(key) {
  db.prepare('DELETE FROM app_state WHERE key = ?').run(key);
}

/** Create a pending Telegram login request. userId is set only when linking to a signed-in account. */
function createLoginRequest(userId) {
  const token = randomToken(24); // 48 hex chars — fits Telegram's 64-char start payload limit
  const now = Date.now();
  const expiresAt = new Date(now + REQUEST_TTL_MS).toISOString();

  db.prepare('DELETE FROM tg_login_requests WHERE expires_at <= ?').run(new Date(now - 24 * 3600 * 1000).toISOString());
  db.prepare('INSERT INTO tg_login_requests (token, purpose, user_id, expires_at) VALUES (?, ?, ?, ?)').run(
    token,
    userId ? 'link' : 'login',
    userId || null,
    expiresAt
  );

  return {
    token,
    purpose: userId ? 'link' : 'login',
    expiresAt,
    expiresIn: Math.round(REQUEST_TTL_MS / 1000),
    url: `https://t.me/${config.telegram.botUsername}?start=${token}`,
  };
}

function getRequest(token) {
  if (typeof token !== 'string' || !/^[a-f0-9]{48}$/.test(token)) return null;
  return db.prepare('SELECT * FROM tg_login_requests WHERE token = ?').get(token) || null;
}

async function sendReply(chatId, text) {
  try {
    await callApi('sendMessage', { chat_id: chatId, text, disable_web_page_preview: true });
  } catch (err) {
    console.warn('[telegram] sendMessage failed:', err.message);
  }
}

/**
 * Process one incoming Telegram update (message). `replyFn` is injectable for tests.
 * Returns a small descriptor of what happened. Never touches the network by itself.
 */
async function processUpdate(update, replyFn = sendReply) {
  const msg = update && (update.message || update.edited_message);
  if (!msg || !msg.chat || !msg.from) return { handled: false };

  const text = String(msg.text || '').trim();
  if (!/^\/start(@\w+)?(\s|$)/.test(text)) return { handled: false };

  const payload = text.split(/\s+/)[1] || '';
  const from = msg.from;

  if (!payload) {
    await replyFn(
      msg.chat.id,
      'أهلاً بك في منصة خلك بيسك! لتسجيل الدخول ارجع إلى الموقع واضغط زر «الدخول عبر تلجرام» ثم افتح الرابط هنا واضغط «ابدأ».'
    );
    return { handled: true, action: 'welcome' };
  }

  if (!/^[a-f0-9]{48}$/.test(payload)) {
    await replyFn(msg.chat.id, 'الرابط غير صالح. اطلب رابطاً جديداً من صفحة تسجيل الدخول في الموقع.');
    return { handled: true, action: 'invalid' };
  }

  const request = getRequest(payload);
  if (!request) {
    // Unknown token: this request may belong to another instance sharing the same bot.
    // Stay silent and let pollOnce() hold the update for a grace period.
    return { handled: true, action: 'missing', chatId: msg.chat.id };
  }
  if (request.status !== 'pending') {
    // Already confirmed/consumed (e.g. a repeated update) — stay quiet instead of replying twice.
    return { handled: true, action: 'already' };
  }
  if (new Date(request.expires_at).getTime() <= Date.now()) {
    await replyFn(msg.chat.id, 'انتهت صلاحية الرابط (10 دقائق). اطلب رابطاً جديداً من الموقع.');
    return { handled: true, action: 'expired' };
  }

  const name = cleanName(`${from.first_name || ''} ${from.last_name || ''}`.trim() || from.username || 'طالب تلجرام');
  const changed = db
    .prepare(
      `UPDATE tg_login_requests
       SET status = 'confirmed', telegram_id = ?, telegram_username = ?, telegram_name = ?, confirmed_at = ?
       WHERE token = ? AND status = 'pending'`
    )
    .run(String(from.id), from.username || null, name, new Date().toISOString(), payload);

  if (changed.changes !== 1) return { handled: true, action: 'already' };

  await replyFn(
    msg.chat.id,
    request.purpose === 'link'
      ? 'تم ربط حساب تلجرام بحسابك في منصة خلك بيسك. ارجع إلى المتصفح.'
      : 'تم تسجيل الدخول إلى منصة خلك بيسك. ارجع إلى المتصفح لإكمال الدخول.'
  );
  return { handled: true, action: 'confirmed', token: payload };
}

/**
 * Fetch new updates from Telegram once and process them. Safe to call from every status poll:
 * concurrent calls collapse, and calls within `minPollIntervalMs` are skipped.
 */
async function pollOnce() {
  if (!enabled() || polling) return { polled: false };
  const now = Date.now();
  if (now - lastPollAt < config.telegram.minPollIntervalMs) return { polled: false, throttled: true };
  polling = true;
  lastPollAt = now;
  try {
    const offset = Number(getState('tg_offset') || 0);
    const params = { timeout: 0, allowed_updates: ['message'] };
    if (offset > 0) params.offset = offset;
    const updates = await callApi('getUpdates', params, 6000);

    let nextOffset = offset;
    let hold = null;
    try {
      hold = JSON.parse(getState('tg_hold') || 'null');
    } catch (_) {
      hold = null;
    }

    for (const update of updates || []) {
      const updateId = update && update.update_id;
      let result;
      try {
        result = await processUpdate(update);
      } catch (err) {
        console.warn('[telegram] processUpdate failed:', err.message);
        result = { handled: false };
      }

      if (result.action === 'missing') {
        const t = Date.now();
        if (!hold || hold.id !== updateId) {
          hold = { id: updateId, at: t };
          setState('tg_hold', JSON.stringify(hold));
          break; // don't confirm yet — another instance may own this token
        }
        if (t - hold.at < UNKNOWN_GRACE_MS) break;
        // Still unclaimed after the grace period: genuinely stale link — tell the user and move on.
        await sendReply(result.chatId, 'انتهت صلاحية الرابط. اطلب رابطاً جديداً من صفحة تسجيل الدخول في الموقع.');
        clearState('tg_hold');
        hold = null;
        nextOffset = updateId + 1;
        continue;
      }

      if (hold && hold.id === updateId) {
        clearState('tg_hold');
        hold = null;
      }
      if (typeof updateId === 'number' && updateId >= nextOffset) nextOffset = updateId + 1;
    }

    if (nextOffset !== offset) setState('tg_offset', nextOffset);
    return { polled: true, count: (updates || []).length };
  } catch (err) {
    console.warn('[telegram] getUpdates failed:', err.message);
    return { polled: false, error: err.message };
  } finally {
    polling = false;
  }
}

/** Bot commands shown in Telegram's menu button. Best-effort, never throws. */
async function setCommands() {
  if (!enabled()) return false;
  try {
    await callApi('setMyCommands', {
      commands: [{ command: 'start', description: 'تسجيل الدخول إلى منصة خلك بيسك' }],
    });
    return true;
  } catch (err) {
    console.warn('[telegram] setMyCommands failed:', err.message);
    return false;
  }
}

module.exports = {
  enabled,
  createLoginRequest,
  getRequest,
  processUpdate,
  pollOnce,
  setCommands,
  REQUEST_TTL_MS,
  UNKNOWN_GRACE_MS,
};
