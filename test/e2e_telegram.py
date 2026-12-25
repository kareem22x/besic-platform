"""
اختبار تكامل كامل لتسجيل الدخول عبر تلجرام (رابط البوت + getUpdates).

يشغّل خادماً وهمياً يحاكي Telegram Bot API على المنفذ 3999، ثم يشغّل الموقع على
المنفذ 3001 بقاعدة بيانات مؤقتة، ويمرّر التدفق كاملاً: إنشاء الطلب، رسالة /start،
تأكيد الدخول، الربط بحساب جوال، تعارض الحسابات، انتهاء الصلاحية، وتعدد النسخ.

التشغيل:  python test/e2e_telegram.py
"""

import http.cookiejar
import json
import os
import random
import re
import sqlite3
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BASE = 'http://127.0.0.1:3001'
MOCK_PORT = 3999
MOCK = f'http://127.0.0.1:{MOCK_PORT}'
BOT_TOKEN = '123456:TEST-token-for-telegram-e2e'
BOT_USER = 'besic_test_bot'
DB_FILE = os.path.join(ROOT, 'data', 'test-telegram.db')

# ---------------- mock Telegram Bot API ----------------
LOCK = threading.Lock()
UPDATES = []
SENT = []
NEXT_UPDATE = [100]


class MockTelegram(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def _send(self, obj, code=200):
        data = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_POST(self):
        length = int(self.headers.get('Content-Length') or 0)
        try:
            body = json.loads(self.rfile.read(length) or b'{}')
        except Exception:
            body = {}
        method = self.path.rsplit('/', 1)[-1]

        if method == 'getUpdates':
            offset = int(body.get('offset') or 0)
            with LOCK:
                if offset:
                    # Like Telegram: updates with id < offset are confirmed and dropped.
                    UPDATES[:] = [u for u in UPDATES if u['update_id'] >= offset]
                result = list(UPDATES)
            return self._send({'ok': True, 'result': result})

        if method == 'sendMessage':
            with LOCK:
                SENT.append({'chat_id': body.get('chat_id'), 'text': body.get('text')})
                mid = len(SENT)
            return self._send({'ok': True, 'result': {'message_id': mid, 'chat': {'id': body.get('chat_id')}, 'text': body.get('text')}})

        if method == 'setMyCommands':
            return self._send({'ok': True, 'result': True})

        return self._send({'ok': False, 'description': f'unknown method {method}'}, 404)


def push_start(token, tg_id, first='عبدالله', last='القحطاني', username='abdullah_tg'):
    """Simulate the user pressing «Start» in the bot (Telegram sends /start <payload>)."""
    with LOCK:
        uid = NEXT_UPDATE[0]
        NEXT_UPDATE[0] += 1
        text = '/start' + ((' ' + token) if token else '')
        UPDATES.append({
            'update_id': uid,
            'message': {
                'message_id': uid,
                'chat': {'id': tg_id, 'type': 'private'},
                'from': {'id': tg_id, 'first_name': first, 'last_name': last, 'username': username},
                'text': text,
            },
        })
        return uid


def pending_updates():
    with LOCK:
        return [u['update_id'] for u in UPDATES]


def replies():
    with LOCK:
        return list(SENT)


# ---------------- HTTP helpers ----------------
def make_client():
    cj = http.cookiejar.CookieJar()
    op = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(cj))
    op.addheaders = [('User-Agent', 'tg-e2e')]

    def req(method, path, data=None, headers=None):
        h = {'Accept': 'application/json'}
        if headers:
            h.update(headers)
        body = None
        if data is not None:
            body = json.dumps(data).encode()
            h['Content-Type'] = 'application/json'
        r = urllib.request.Request(BASE + path, data=body, headers=h, method=method)
        try:
            with op.open(r, timeout=30) as resp:
                return resp.status, resp.read().decode('utf-8'), dict(resp.headers)
        except urllib.error.HTTPError as e:
            return e.code, e.read().decode('utf-8'), dict(e.headers)

    return req, cj


def j(raw):
    try:
        return json.loads(raw)
    except Exception:
        return raw


def csrf_of(raw):
    m = re.search(r'name="csrf-token" content="([^"]+)"', raw)
    return m.group(1) if m else ''


ok_count = 0
fail_count = 0


def check(name, cond, extra=''):
    global ok_count, fail_count
    if cond:
        ok_count += 1
        print('PASS', name)
    else:
        fail_count += 1
        print('FAIL', name, extra)


def random_phone():
    return '055' + ''.join(str(random.randint(0, 9)) for _ in range(7))


def phone_login(req, phone, name):
    st, raw, _ = req('POST', '/api/auth/otp/request', {'phone': phone, 'name': name})
    code = j(raw).get('devCode') if st == 200 else None
    st2, raw2, _ = req('POST', '/api/auth/otp/verify', {'phone': phone, 'code': code, 'name': name})
    return st2 == 200 and j(raw2).get('ok') is True, f'{st} {raw[:120]} | {st2} {raw2[:120]}'


def start_app():
    for suffix in ('', '-wal', '-shm'):
        try:
            os.remove(DB_FILE + suffix)
        except FileNotFoundError:
            pass
    env = dict(os.environ)
    env.update({
        'PORT': '3001',
        'HOST': '127.0.0.1',
        'NODE_ENV': 'development',
        'DB_FILE': DB_FILE,
        'TELEGRAM_BOT_TOKEN': BOT_TOKEN,
        'TELEGRAM_BOT_USERNAME': BOT_USER,
        'TELEGRAM_API_BASE': MOCK,
        'TELEGRAM_POLL': '1',
        'TELEGRAM_POLL_INTERVAL_MS': '0',
        'TELEGRAM_UNKNOWN_GRACE_MS': '1200',
        'ADMIN_PHONES': '0500000000',
        'SUPPORT_TELEGRAM': BOT_USER,
    })
    proc = subprocess.Popen(
        ['node', 'src/server.js'], cwd=ROOT, env=env,
        stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
    )
    for _ in range(80):
        if proc.poll() is not None:
            break
        try:
            with urllib.request.urlopen(BASE + '/healthz', timeout=1) as r:
                if r.status == 200:
                    return proc
        except Exception:
            time.sleep(0.25)
    proc.terminate()
    out = proc.stdout.read().decode('utf-8', 'replace') if proc.stdout else ''
    print(out[-2500:])
    sys.exit('test server did not start')


def main():
    mock = ThreadingHTTPServer(('127.0.0.1', MOCK_PORT), MockTelegram)
    threading.Thread(target=mock.serve_forever, daemon=True).start()
    proc = start_app()

    try:
        g, _ = make_client()

        # 1. login page uses the bot deep link, not the external widget
        st, raw, _ = g('GET', '/login')
        check('login page renders telegram button', st == 200 and 'tg-login-btn' in raw and 'tg-waiting' in raw, str(st))
        check('no external telegram widget script', 'telegram-widget' not in raw and 'telegram.org/js' not in raw)
        check('old tg-state meta removed', 'tg-state' not in raw)

        # 2. guest starts a telegram login request
        st, raw, _ = g('POST', '/api/auth/telegram/start', {})
        d = j(raw)
        token1 = d.get('token', '')
        check('start returns token + deep link', st == 200 and len(token1) == 48 and d.get('url') == f'https://t.me/{BOT_USER}?start={token1}', f'{st} {raw[:160]}')
        check('purpose is login for guests', d.get('purpose') == 'login', raw[:120])

        # 3. before pressing Start -> pending
        st, raw, _ = g('POST', '/api/auth/telegram/status', {'token': token1})
        check('status pending before confirmation', st == 200 and j(raw).get('status') == 'pending', f'{st} {raw[:120]}')

        # 4. user presses Start in the bot -> confirmed on next poll
        push_start(token1, 777)
        st, raw, _ = g('POST', '/api/auth/telegram/status', {'token': token1, 'next': '/account'})
        d = j(raw)
        user1 = d.get('user') or {}
        check('status confirms and logs in', st == 200 and user1.get('name') == 'عبدالله القحطاني' and user1.get('telegramUsername') == 'abdullah_tg' and d.get('redirect') == '/account', f'{st} {raw[:200]}')
        check('bot replied with login confirmation', any('تم تسجيل الدخول' in m['text'] and m['chat_id'] == 777 for m in replies()), str(replies()[-2:]))

        # 5. session works (and yields the CSRF token for subsequent writes)
        st, raw, _ = g('GET', '/account')
        check('account page shows telegram account', st == 200 and 'عبدالله القحطاني' in raw and '@abdullah_tg' in raw, str(st))
        csrf_g = csrf_of(raw)

        # 6. token is single use
        st, raw, _ = g('POST', '/api/auth/telegram/status', {'token': token1}, {'X-CSRF-Token': csrf_g})
        check('token cannot be reused', st == 409 and j(raw).get('code') == 'TG_USED', f'{st} {raw[:120]}')

        # 7. same telegram logs in again -> same account, no duplicate
        g2, _ = make_client()
        st, raw, _ = g2('POST', '/api/auth/telegram/start', {})
        token2 = j(raw).get('token', '')
        push_start(token2, 777)
        st, raw, _ = g2('POST', '/api/auth/telegram/status', {'token': token2})
        d = j(raw)
        check('returning telegram user gets the same account', st == 200 and (d.get('user') or {}).get('id') == user1.get('id'), f'{st} {raw[:200]}')

        # 8. malformed / unknown tokens
        st, raw, _ = g('POST', '/api/auth/telegram/status', {'token': 'xyz'}, {'X-CSRF-Token': csrf_g})
        check('malformed token rejected', st == 400, f'{st} {raw[:120]}')
        st, raw, _ = g('POST', '/api/auth/telegram/status', {'token': 'c' * 48}, {'X-CSRF-Token': csrf_g})
        check('unknown token -> expired', st == 404 and j(raw).get('code') == 'TG_EXPIRED', f'{st} {raw[:120]}')

        # 9. expired request is rejected (and the bot tells the user)
        g3, _ = make_client()
        st, raw, _ = g3('POST', '/api/auth/telegram/start', {})
        token3 = j(raw).get('token', '')
        con = sqlite3.connect(DB_FILE)
        con.execute("UPDATE tg_login_requests SET expires_at = '2000-01-01T00:00:00.000Z' WHERE token = ?", (token3,))
        con.commit()
        con.close()
        push_start(token3, 556)
        st, raw, _ = g3('POST', '/api/auth/telegram/status', {'token': token3})
        check('expired request -> 410', st == 410 and j(raw).get('code') == 'TG_EXPIRED', f'{st} {raw[:120]}')
        check('bot replied that the link expired', any('انتهت صلاحية' in m['text'] and m['chat_id'] == 556 for m in replies()), str(replies()[-2:]))

        # 10. bare /start gets a welcome message
        push_start('', 556, username='someone')
        st, raw, _ = g3('POST', '/api/auth/telegram/status', {'token': 'd' * 48})
        check('bare /start -> welcome reply', any('أهلاً بك' in m['text'] and m['chat_id'] == 556 for m in replies()), str(replies()[-2:]))

        # 11. phone user links telegram from the account page
        p1, _ = make_client()
        ok, extra = phone_login(p1, random_phone(), 'نورة الشهري')
        check('phone account created', ok, extra)
        st, raw, _ = p1('GET', '/account')
        csrf1 = csrf_of(raw)
        st, raw, _ = p1('POST', '/api/auth/telegram/start', {}, {'X-CSRF-Token': csrf1})
        d = j(raw)
        token_link = d.get('token', '')
        check('signed-in user gets a link request', st == 200 and d.get('purpose') == 'link', f'{st} {raw[:160]}')
        push_start(token_link, 888, 'نورة', 'الشهري', 'noura_tg')
        st, raw, _ = p1('POST', '/api/auth/telegram/status', {'token': token_link}, {'X-CSRF-Token': csrf1})
        d = j(raw)
        check('telegram linked to the phone account', st == 200 and d.get('linked') is True and d.get('redirect') == '/account?linked=telegram', f'{st} {raw[:200]}')
        st, raw, _ = p1('GET', '/account?linked=telegram')
        check('account page shows linked telegram', st == 200 and '@noura_tg' in raw and 'تم ربط حساب تلجرام' in raw, str(st))
        st, raw, _ = p1('POST', '/api/auth/telegram/start', {}, {'X-CSRF-Token': csrf1})
        check('already linked account cannot start another link', st == 400, f'{st} {raw[:120]}')

        # 12. authenticated writes require CSRF
        st, raw, _ = p1('POST', '/api/auth/telegram/start', {})
        check('authenticated start requires csrf', st == 403 and j(raw).get('code') == 'CSRF', f'{st} {raw[:120]}')
        st, raw, _ = p1('POST', '/api/auth/telegram/status', {'token': 'e' * 48})
        check('authenticated status requires csrf', st == 403 and j(raw).get('code') == 'CSRF', f'{st} {raw[:120]}')

        # 13. a telegram account owned by someone else cannot be linked again
        p2, _ = make_client()
        ok, extra = phone_login(p2, random_phone(), 'لمى الدوسري')
        check('second phone account created', ok, extra)
        st, raw, _ = p2('GET', '/account')
        csrf2 = csrf_of(raw)
        st, raw, _ = p2('POST', '/api/auth/telegram/start', {}, {'X-CSRF-Token': csrf2})
        token_link2 = j(raw).get('token', '')
        push_start(token_link2, 888, 'نورة', 'الشهري', 'noura_tg')
        st, raw, _ = p2('POST', '/api/auth/telegram/status', {'token': token_link2}, {'X-CSRF-Token': csrf2})
        check('cannot link a telegram owned by another account', st == 409, f'{st} {raw[:150]}')

        # 14. a link request belongs to the account that created it
        st, raw, _ = p2('POST', '/api/auth/telegram/start', {}, {'X-CSRF-Token': csrf2})
        token_link3 = j(raw).get('token', '')
        push_start(token_link3, 999, 'لمى', 'الدوسري', 'lama_tg')
        st, raw, _ = p1('POST', '/api/auth/telegram/status', {'token': token_link3}, {'X-CSRF-Token': csrf1})
        check('another account cannot consume a link request', st == 403, f'{st} {raw[:150]}')

        # 15. unknown token is held (not confirmed) so another instance can still pick it up
        g4, _ = make_client()
        st, raw, _ = g4('POST', '/api/auth/telegram/start', {})
        token4 = j(raw).get('token', '')
        unknown_uid = push_start('f' * 48, 321, username='stranger')
        st, raw, _ = g4('POST', '/api/auth/telegram/status', {'token': token4})
        check('unknown token poll still pending for owner', st == 200 and j(raw).get('status') == 'pending', f'{st} {raw[:120]}')
        check('unknown token update is not confirmed', unknown_uid in pending_updates(), str(pending_updates()))
        time.sleep(1.5)
        st, raw, _ = g4('POST', '/api/auth/telegram/status', {'token': token4})
        st, raw, _ = g4('POST', '/api/auth/telegram/status', {'token': token4})
        check('unknown token confirmed after grace period', unknown_uid not in pending_updates(), str(pending_updates()))
        check('stranger told the link expired', any('انتهت صلاحية' in m['text'] and m['chat_id'] == 321 for m in replies()), str(replies()[-2:]))

        # 16. no duplicate telegram user rows
        con = sqlite3.connect(DB_FILE)
        rows = con.execute("SELECT COUNT(*) FROM users WHERE telegram_id = '777'").fetchone()[0]
        con.close()
        check('one user row per telegram id', rows == 1, str(rows))

    finally:
        try:
            proc.terminate()
            proc.wait(timeout=5)
        except Exception:
            proc.kill()
        mock.shutdown()
        for suffix in ('', '-wal', '-shm'):
            try:
                os.remove(DB_FILE + suffix)
            except OSError:
                pass

    print(f'\n==== TELEGRAM RESULT: {ok_count} passed, {fail_count} failed ====')
    sys.exit(1 if fail_count else 0)


if __name__ == '__main__':
    main()
