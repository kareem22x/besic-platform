import json, re, sys, time, hmac, hashlib, random, sqlite3, urllib.request, urllib.parse, urllib.error, http.cookiejar

BASE = 'http://127.0.0.1:3001'
BOT_TOKEN = '123456:TEST-token-for-telegram-e2e'

def make_jar():
    cj = http.cookiejar.CookieJar()
    return cj, urllib.request.build_opener(urllib.request.HTTPCookieProcessor(cj))

def call(opener, method, path, data=None, headers=None, form=False):
    h = {'Accept': 'application/json'}
    if headers: h.update(headers)
    body = None
    if data is not None:
        if form:
            body = urllib.parse.urlencode(data).encode(); h['Content-Type'] = 'application/x-www-form-urlencoded'
        else:
            body = json.dumps(data).encode(); h['Content-Type'] = 'application/json'
    r = urllib.request.Request(BASE + path, data=body, headers=h, method=method)
    try:
        with opener.open(r) as resp:
            return resp.status, resp.read().decode('utf-8')
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode('utf-8')

def sign(fields, token=BOT_TOKEN):
    dcs = '\n'.join(f'{k}={fields[k]}' for k in sorted(fields))
    secret = hashlib.sha256(token.encode()).digest()
    return hmac.new(secret, dcs.encode(), hashlib.sha256).hexdigest()

def tg_payload(tg_id, first='عبدالله', last='القحطاني', username='abdullah_tg'):
    p = {'id': tg_id, 'first_name': first, 'last_name': last, 'username': username, 'auth_date': int(time.time())}
    p['hash'] = sign(p)
    return p

ok = fail = 0
def check(name, cond, extra=''):
    global ok, fail
    if cond: ok += 1; print('PASS', name)
    else: fail += 1; print('FAIL', name, extra)

# 0. unauthenticated endpoint requires state
cj, op = make_jar()
st, raw = call(op, 'GET', '/login')
state = re.search(r'name="tg-state" content="([^"]+)"', raw).group(1)
check('login page renders telegram widget', 'telegram-widget.js' in raw and 'data-telegram-login="besic_test_bot"' in raw and bool(state), f'{st}')
check('state cookie set (httpOnly)', any(c.name == 'besic_tg_state' for c in cj))

tg_id = str(random.randint(100000000, 999999999))
payload = tg_payload(tg_id)

# 1. missing state -> 400
st, raw = call(op, 'POST', '/api/auth/telegram', {**payload, 'state': 'wrong'})
check('rejects wrong state', st == 400 and json.loads(raw).get('code') == 'TG_STATE', f'{st} {raw[:120]}')

# state cookie cleared on failure? it is cleared before verification; fetch a new one
st, raw = call(op, 'GET', '/login')
state = re.search(r'name="tg-state" content="([^"]+)"', raw).group(1)

# 2. bad signature -> 400
bad = dict(payload); bad['id'] = str(int(tg_id) + 1)
st, raw = call(op, 'POST', '/api/auth/telegram', {**bad, 'state': state, 'next': '/pricing'})
check('rejects tampered payload', st == 400 and json.loads(raw).get('code') == 'TG_INVALID', f'{st} {raw[:120]}')

# 3. valid login
st, raw = call(op, 'GET', '/login')
state = re.search(r'name="tg-state" content="([^"]+)"', raw).group(1)
st, raw = call(op, 'POST', '/api/auth/telegram', {**payload, 'state': state, 'next': '//evil.com'})
d = json.loads(raw)
check('telegram login succeeds', st == 200 and d.get('ok') and d['user']['hasTelegram'] and d['user']['name'] == 'عبدالله القحطاني', f'{st} {raw[:200]}')
check('open redirect blocked in telegram login', d.get('redirect') == '/account', str(d.get('redirect')))
check('session cookie set after telegram login', any(c.name == 'besic_sid' for c in cj))

st, raw = call(op, 'GET', '/account')
check('account page shows telegram identity', st == 200 and 'abdullah_tg' in raw and 'عبدالله' in raw, str(st))

# 4. same telegram id logs into same account (no duplicate)
cj2, op2 = make_jar()
st, raw = call(op2, 'GET', '/login')
state2 = re.search(r'name="tg-state" content="([^"]+)"', raw).group(1)
st, raw = call(op2, 'POST', '/api/auth/telegram', {**payload, 'state': state2})
d = json.loads(raw)
check('second login reuses same account', st == 200 and d['user']['hasTelegram'], f'{st} {raw[:160]}')

con = sqlite3.connect('data/besic.db')
cnt = con.execute('SELECT COUNT(*) FROM users WHERE telegram_id = ?', (tg_id,)).fetchone()[0]
check('no duplicate user created', cnt == 1, str(cnt))

# 5. linking telegram to a phone account + conflict
phone = '055' + ''.join(str(random.randint(0, 9)) for _ in range(7))
e164 = '+966' + phone[1:]
con.execute("UPDATE otp_codes SET created_at='2000-01-01T00:00:00.000Z' WHERE phone = ?", (e164,)); con.commit()

cj3, op3 = make_jar()
st, raw = call(op3, 'POST', '/api/auth/otp/request', {'phone': phone, 'name': 'نورة الشهري'})
code = json.loads(raw).get('devCode')
st, raw = call(op3, 'POST', '/api/auth/otp/verify', {'phone': phone, 'code': code, 'name': 'نورة الشهري'})
check('phone account created for linking', st == 200 and json.loads(raw)['user']['hasTelegram'] is False, f'{st} {raw[:150]}')

st, raw = call(op3, 'GET', '/account')
link_state = re.search(r'name="tg-state" content="([^"]+)"', raw).group(1)
csrf = re.search(r'name="csrf-token" content="([^"]+)"', raw).group(1)
check('account page exposes link state', bool(link_state))
check('account page renders link widget', 'telegram-widget.js' in raw)

# another telegram account links to this phone account
tg2 = str(random.randint(100000000, 999999999))
st, raw = call(op3, 'POST', '/api/auth/telegram', {**tg_payload(tg2, 'نورة', 'الشهري', 'noura_tg'), 'state': link_state}, headers={'X-CSRF-Token': csrf})
d = json.loads(raw)
check('telegram linked to signed-in account', st == 200 and d.get('linked') is True and d['user']['hasTelegram'] and d['user']['telegramUsername'] == 'noura_tg', f'{st} {raw[:200]}')

row = con.execute('SELECT phone, telegram_id FROM users WHERE phone = ?', (e164,)).fetchone()
check('db row has both phone and telegram', row and row[0] == e164 and row[1] == tg2, str(row))

# conflict: a phone user without telegram tries to link abdullah's telegram (owned by another account) -> 409
phone2 = '055' + ''.join(str(random.randint(0, 9)) for _ in range(7))
e164_2 = '+966' + phone2[1:]
con.execute("UPDATE otp_codes SET created_at='2000-01-01T00:00:00.000Z' WHERE phone = ?", (e164_2,)); con.commit()
cj4, op4 = make_jar()
st, raw = call(op4, 'POST', '/api/auth/otp/request', {'phone': phone2, 'name': 'لمى الدوسري'})
code2 = json.loads(raw).get('devCode')
st, raw = call(op4, 'POST', '/api/auth/otp/verify', {'phone': phone2, 'code': code2, 'name': 'لمى الدوسري'})
check('second phone account created', st == 200, f'{st} {raw[:120]}')
st, raw = call(op4, 'GET', '/account')
s5 = re.search(r'name="tg-state" content="([^"]+)"', raw).group(1)
csrf4 = re.search(r'name="csrf-token" content="([^"]+)"', raw).group(1)
st, raw = call(op4, 'POST', '/api/auth/telegram', {**payload, 'state': s5}, headers={'X-CSRF-Token': csrf4})
check('cannot link a telegram owned by another account', st == 409, f'{st} {raw[:150]}')

# fresh telegram links successfully to the second phone account
tg3 = str(random.randint(100000000, 999999999))
st, raw = call(op4, 'GET', '/account')
s6 = re.search(r'name="tg-state" content="([^"]+)"', raw).group(1)
st, raw = call(op4, 'POST', '/api/auth/telegram', {**tg_payload(tg3, 'لمى', 'الدوسري', 'lama_tg'), 'state': s6}, headers={'X-CSRF-Token': csrf4})
check('fresh telegram links to second account', st == 200 and json.loads(raw).get('linked') is True, f'{st} {raw[:150]}')

# authenticated telegram endpoint without CSRF header is rejected
st, raw = call(op4, 'POST', '/api/auth/telegram', {**payload, 'state': 'anything'})
check('authenticated telegram post requires csrf', st == 403 and json.loads(raw).get('code') == 'CSRF', f'{st} {raw[:120]}')

con.close()
print(f'\n==== TELEGRAM RESULT: {ok} passed, {fail} failed ====')
sys.exit(1 if fail else 0)
