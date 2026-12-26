'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

// Mock Telegram Bot API so we can exercise pollOnce() (getUpdates + sendMessage) offline.
const TMP_DB = path.join(os.tmpdir(), `besic-tgpoll-${process.pid}.db`);
let mock;
let baseUrl;
const sent = [];
let pending = [];
let nextUpdateId = 100;

const mockServer = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => (raw += c));
  req.on('end', () => {
    const body = raw ? JSON.parse(raw) : {};
    const method = req.url.split('/').pop();
    res.setHeader('Content-Type', 'application/json');
    if (method === 'getUpdates') {
      const offset = Number(body.offset || 0);
      const list = pending.filter((u) => u.update_id >= offset);
      res.end(JSON.stringify({ ok: true, result: list }));
    } else if (method === 'sendMessage') {
      sent.push({ chat_id: body.chat_id, text: body.text });
      res.end(JSON.stringify({ ok: true, result: { message_id: 1 } }));
    } else {
      res.end(JSON.stringify({ ok: true, result: true }));
    }
  });
});

function startUpdate(token, from = {}) {
  const id = nextUpdateId++;
  const user = { id: 777000111, first_name: 'طالب', username: 'student_tg', ...from };
  return {
    update_id: id,
    message: { message_id: id, chat: { id: user.id, type: 'private' }, from: user, text: token === null ? '/start' : `/start ${token}` },
  };
}

test.before(async () => {
  await new Promise((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${mockServer.address().port}`;
  process.env.DB_FILE = TMP_DB;
  process.env.DATABASE_URL = '';
  process.env.TELEGRAM_BOT_TOKEN = '123456:TEST-token';
  process.env.TELEGRAM_BOT_USERNAME = 'besic_poll_bot';
  process.env.TELEGRAM_POLL = '1';
  process.env.TELEGRAM_API_BASE = baseUrl;
  process.env.TELEGRAM_POLL_INTERVAL_MS = '0';
  process.env.TELEGRAM_UNKNOWN_GRACE_MS = '5000';
  mock = require('../src/services/telegram');
  const db = require('../src/db');
  await db.ready();
});

test.after(() => {
  mockServer.close();
  for (const suffix of ['', '-wal', '-shm']) {
    try {
      fs.unlinkSync(TMP_DB + suffix);
    } catch (_) {
      /* ignore */
    }
  }
});

test('pollOnce confirms a known token even when an unknown update sits ahead of it in the queue', async () => {
  const db = require('../src/db');
  const req = await mock.createLoginRequest(null);
  const unknown = startUpdate('a'.repeat(48), { id: 888000222, first_name: 'غريب' });
  const known = startUpdate(req.token);
  pending = [unknown, known];

  const res = await mock.pollOnce();
  assert.equal(res.polled, true);

  // The valid request is confirmed right away — no head-of-line blocking.
  const row = await mock.getRequest(req.token);
  assert.equal(row.status, 'confirmed');
  assert.equal(row.telegram_id, '777000111');
  assert.equal(sent.length, 1, 'only the confirmation reply for the known token is sent');
  assert.equal(sent[0].chat_id, 777000111);
  assert.match(sent[0].text, /تم تسجيل الدخول/);
  assert.equal(sent.some((m) => m.chat_id === 888000222), false, 'no reply for the held unknown token during the grace period');

  // Offset is pinned at the unknown update so it is re-delivered, but everything after it was processed.
  const offset = await db.get("SELECT value FROM app_state WHERE key = 'tg_offset'");
  assert.equal(Number(offset.value), unknown.update_id);
});

test('unknown update is released after the grace period with an expiry reply, then the queue advances', async () => {
  const db = require('../src/db');
  const unknown = pending[0];
  const sentBefore = sent.length;

  // Still inside the grace period → still held, no reply.
  await mock.pollOnce();
  assert.equal(sent.length, sentBefore);

  // Simulate the grace period elapsing.
  await db.run("UPDATE app_state SET value = ? WHERE key = 'tg_holds'", [JSON.stringify([{ id: unknown.update_id, at: Date.now() - 10000 }])]);
  await mock.pollOnce();

  assert.equal(sent.length, sentBefore + 1);
  assert.equal(sent[sent.length - 1].chat_id, 888000222);
  assert.match(sent[sent.length - 1].text, /انتهت صلاحية الرابط/);

  const offset = await db.get("SELECT value FROM app_state WHERE key = 'tg_offset'");
  assert.equal(Number(offset.value), pending[1].update_id + 1); // whole batch is now confirmed

  // Holds are cleared and the already-confirmed update is not re-confirmed or replied to again.
  const holds = await db.get("SELECT value FROM app_state WHERE key = 'tg_holds'");
  assert.equal(holds, null);
  await mock.pollOnce();
  assert.equal(sent.length, sentBefore + 1);
});

test('concurrent pollOnce calls collapse into one request', async () => {
  const results = await Promise.all([mock.pollOnce(), mock.pollOnce(), mock.pollOnce()]);
  assert.equal(results.filter((r) => r.polled).length <= 1, true);
});
