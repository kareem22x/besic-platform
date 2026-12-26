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
 */

const config = require('../config');
const db = require('../db');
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

async function getState(key) {
  const row = await db.get('SELECT value FROM app_state WHERE key = ?', [key]);
  return row ? row.value : null;
}

async function setState(key, value) {
  await db.run('INSERT INTO app_state (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', [key, String(value)]);
}

async function clearState(key) {
  await db.run('DELETE FROM app_state WHERE key = ?', [key]);
}

/** Create a pending Telegram login request. userId is set only when linking to a signed-in account. */
async function createLoginRequest(userId) {
  const token = randomToken(24); // 48 hex chars — fits Telegram's 64-char start payload limit
  const now = Date.now();
  const createdAt = new Date(now).toISOString();
  const expiresAt = new Date(now + REQUEST_TTL_MS).toISOString();

  await db.run('DELETE FROM tg_login_requests WHERE expires_at <= ?', [new Date(now - 24 * 3600 * 1000).toISOString()]);
  await db.run('INSERT INTO tg_login_requests (token, purpose, user_id, created_at, expires_at) VALUES (?, ?, ?, ?, ?)', [
    token,
    userId ? 'link' : 'login',
    userId || null,
    createdAt,
    expiresAt,
  ]);

  return {
    token,
    purpose: userId ? 'link' : 'login',
    expiresAt,
    expiresIn: Math.round(REQUEST_TTL_MS / 1000),
    url: `https://t.me/${config.telegram.botUsername}?start=${token}`,
  };
}

async function getRequest(token) {
  if (typeof token !== 'string' || !/^[a-f0-9]{48}$/.test(token)) return null;
  return (await db.get('SELECT * FROM tg_login_requests WHERE token = ?', [token])) || null;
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

  const request = await getRequest(payload);
  if (!request) {
    // Unknown token: this request may belong to another instance sharing the same bot.
    return { handled: true, action: 'missing', chatId: msg.chat.id };
  }
  if (request.status !== 'pending') {
    return { handled: true, action: 'already' };
  }
  if (new Date(request.expires_at).getTime() <= Date.now()) {
    await replyFn(msg.chat.id, 'انتهت صلاحية الرابط (10 دقائق). اطلب رابطاً جديداً من الموقع.');
    return { handled: true, action: 'expired' };
  }

  const name = cleanName(`${from.first_name || ''} ${from.last_name || ''}`.trim() || from.username || 'طالب تلجرام');
  const changed = await db.run(
    `UPDATE tg_login_requests
     SET status = 'confirmed', telegram_id = ?, telegram_username = ?, telegram_name = ?, confirmed_at = ?
     WHERE token = ? AND status = 'pending'`,
    [String(from.id), from.username || null, name, new Date().toISOString(), payload]
  );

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
 * Unknown tokens (not in this instance's DB) are held for a grace period so another instance sharing the
 * same bot can claim them. Holds never block later updates in the batch: they are processed immediately
 * and the offset is only pinned back to the earliest still-held update so it gets re-delivered next poll.
 */
async function loadHolds() {
  try {
    const raw = (await getState('tg_holds')) || (await getState('tg_hold'));
    const parsed = JSON.parse(raw || '[]');
    if (Array.isArray(parsed)) return parsed.filter((h) => h && typeof h.id === 'number' && typeof h.at === 'number');
    if (parsed && typeof parsed.id === 'number') return [{ id: parsed.id, at: Number(parsed.at) || Date.now() }];
  } catch (_) {
    /* ignore malformed state */
  }
  return [];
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
    const offset = Number((await getState('tg_offset')) || 0);
    const params = { timeout: 0, allowed_updates: ['message'] };
    if (offset > 0) params.offset = offset;
    const updates = (await callApi('getUpdates', params, 6000)) || [];

    const startedAt = Date.now();
    let holds = (await loadHolds()).filter((h) => h.id >= offset && startedAt - h.at < 60 * 60 * 1000);
    let holdsChanged = false;
    let nextOffset = offset;
    let blockedBy = null;

    for (const update of updates) {
      const updateId = update && update.update_id;
      if (typeof updateId !== 'number') continue;
      const held = holds.find((h) => h.id === updateId);
      let result;
      try {
        result = await processUpdate(update);
      } catch (err) {
        console.warn('[telegram] processUpdate failed:', err.message);
        result = { handled: false };
      }

      if (result.action === 'missing') {
        if (!held) {
          // First time we see this token: hold it (another instance may own it) but keep processing the rest.
          holds.push({ id: updateId, at: Date.now() });
          holdsChanged = true;
          if (blockedBy == null || updateId < blockedBy) blockedBy = updateId;
          continue;
        }
        if (Date.now() - held.at < UNKNOWN_GRACE_MS) {
          if (blockedBy == null || updateId < blockedBy) blockedBy = updateId;
          continue;
        }
        // Still unclaimed after the grace period: genuinely stale link — tell the user and move on.
        await sendReply(result.chatId, 'انتهت صلاحية الرابط. اطلب رابطاً جديداً من صفحة تسجيل الدخول في الموقع.');
        holds = holds.filter((h) => h.id !== updateId);
        holdsChanged = true;
      } else if (held) {
        holds = holds.filter((h) => h.id !== updateId);
        holdsChanged = true;
      }

      if (blockedBy == null && updateId >= nextOffset) nextOffset = updateId + 1;
    }

    if (blockedBy != null) nextOffset = blockedBy; // keep held updates (and anything after) for re-delivery
    if (holdsChanged) {
      if (holds.length) await setState('tg_holds', JSON.stringify(holds));
      else await clearState('tg_holds');
      await clearState('tg_hold'); // legacy single-hold key
    }
    if (nextOffset !== offset) await setState('tg_offset', nextOffset);
    return { polled: true, count: updates.length, held: holds.length };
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
