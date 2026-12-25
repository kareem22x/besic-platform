import json, re, sys, sqlite3, urllib.request, urllib.parse, urllib.error, http.cookiejar

BASE = 'http://127.0.0.1:3000'
cj = http.cookiejar.CookieJar()
opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(cj))
opener.addheaders = [('User-Agent', 'e2e-test')]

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
        with opener.open(r) as resp:
            return resp.status, resp.read().decode('utf-8'), dict(resp.headers)
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode('utf-8'), dict(e.headers)

def j(raw):
    try: return json.loads(raw)
    except Exception: return raw

import random
STUDENT = '055' + ''.join(str(random.randint(0,9)) for _ in range(7))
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

# 0. guest can use quiz + planner (not saved) but not protected endpoints
st, raw, _ = req('POST', '/api/planner', {'days': 14, 'hours': 2})
d = j(raw)
check('guest planner works without saving', st == 200 and d.get('saved') is False and len(d.get('plan', [])) == 4, f'{st} {raw[:150]}')
st, raw, _ = req('POST', '/api/quiz/start', {'subject': 'all'})
d = j(raw)
check('guest quiz start', st == 201 and d.get('saved') is False and d.get('total') == 12, f'{st} {raw[:150]}')
gid = d.get('attemptId'); gq = d.get('questions', [])
st, raw, _ = req('POST', f'/api/quiz/{gid}/answer', {'questionId': gq[0]['id'], 'choice': 0})
check('guest quiz answer', st == 200 and 'explanation' in j(raw), f'{st} {raw[:150]}')
st, raw, _ = req('POST', f'/api/quiz/{gid}/finish', {})
d = j(raw)
check('guest quiz finish not saved', st == 200 and d.get('result', {}).get('saved') is False and d['result'].get('total') == 12, f'{st} {raw[:150]}')
st, raw, _ = req('POST', '/api/progress/math-logic', {'completed': True})
check('guest progress still requires auth', st == 401, f'{st} {raw[:120]}')
st, raw, _ = req('POST', '/api/orders', {'planCode': 'vip'})
check('guest orders still require auth', st == 401, f'{st} {raw[:120]}')

# 1. invalid phone
st, raw, _ = req('POST', '/api/auth/otp/request', {'phone': '12345', 'name': 'عبدالله'})
check('invalid phone rejected', st == 400, f'{st} {raw[:120]}')

# 2. valid phone, new user without name
st, raw, _ = req('POST', '/api/auth/otp/request', {'phone': STUDENT})
check('new user requires name', st == 400 and j(raw).get('code') == 'NAME_REQUIRED', f'{st} {raw[:120]}')

# 3. valid request with name
st, raw, _ = req('POST', '/api/auth/otp/request', {'phone': STUDENT, 'name': 'عبدالله القحطاني'})
d = j(raw)
check('otp request ok', st == 200 and d.get('ok') and d.get('devCode'), f'{st} {raw[:200]}')
code = d.get('devCode')
phone = d.get('phone')
print('   devCode =', code, '| phone =', phone)

# 4. resend too soon -> 429
st, raw, _ = req('POST', '/api/auth/otp/request', {'phone': STUDENT, 'name': 'عبدالله القحطاني'})
check('resend cooldown', st == 429, f'{st} {raw[:120]}')

# 5. wrong code
st, raw, _ = req('POST', '/api/auth/otp/verify', {'phone': STUDENT, 'code': '000000' if code != '000000' else '111111', 'name': 'عبدالله القحطاني'})
check('wrong otp rejected', st == 400 and j(raw).get('code') == 'OTP_INVALID', f'{st} {raw[:150]}')

# 6. correct code
st, raw, _ = req('POST', '/api/auth/otp/verify', {'phone': STUDENT, 'code': code, 'name': 'عبدالله القحطاني', 'next': '/pricing'})
d = j(raw)
check('otp verify ok', st == 200 and d.get('ok') and d.get('redirect') == '/pricing' and d.get('user', {}).get('name') == 'عبدالله القحطاني', f'{st} {raw[:200]}')
check('session cookie set', any(c.name == 'besic_sid' for c in cj), str([c.name for c in cj]))

# 8. account page
st, raw, _ = req('GET', '/account')
check('account page ok', st == 200 and 'عبدالله' in raw, str(st))
m = re.search(r'name="csrf-token" content="([^"]+)"', raw)
csrf = m.group(1) if m else ''
check('csrf meta present', bool(csrf))

check('tg-next meta present, old tg-state meta gone', ('name="tg-next"' in raw) and ('tg-state' not in raw))

# 8b. profile page (الملف الشخصي) + no fake testimonials on the home page
st, home_raw, _ = req('GET', '/')
check('home has no fake testimonials', all(n not in home_raw for n in ('فيصل الدوسري', 'رهف العتيبي', 'عمر الزهراني')) and 'testimonials-grid' not in home_raw)

st, raw, _ = req('GET', '/profile')
check('profile page ok', st == 200 and 'الملف الشخصي' in raw and 'عبدالله القحطاني' in raw and 'ملخص النشاط' in raw, str(st))
check('header avatar chip links to profile', 'href="/profile" class="user-chip"' in raw)

def profile_post(data):
    body = urllib.parse.urlencode(data).encode()
    r = urllib.request.Request(BASE + '/profile', data=body, headers={'Content-Type': 'application/x-www-form-urlencoded'}, method='POST')
    with opener.open(r) as resp:
        return resp.status, resp.read().decode(), resp.geturl()

st, raw, url = profile_post({'_csrf': csrf, 'name': '12345'})
check('profile rejects invalid name', 'error=name' in url, url)
st, raw, url = profile_post({'_csrf': csrf, 'name': 'عبدالله بن محمد القحطاني'})
check('profile saves valid name', 'saved=1' in url, url)
st, raw, _ = req('GET', '/profile?saved=1')
check('profile shows saved banner and new name', 'تم حفظ التعديلات بنجاح' in raw and 'عبدالله بن محمد القحطاني' in raw, str(st))
st, raw, url = profile_post({'_csrf': csrf, 'name': 'عبدالله القحطاني'})
check('profile restores name', 'saved=1' in url, url)
st, raw, _ = req('GET', '/profile')
check('profile stats reflect activity so far', 'دروس مكتملة' in raw and 'اختبارات مكتملة' in raw)

# 7. reuse code (account page already captured above) -> fails (with session CSRF; replay without CSRF is blocked even earlier)
st, raw, _ = req('POST', '/api/auth/otp/verify', {'phone': STUDENT, 'code': code, 'name': 'عبدالله القحطاني'}, {'X-CSRF-Token': csrf})
check('otp single-use', st == 400 and j(raw).get('code') in ('OTP_USED', 'OTP_MISSING'), f'{st} {raw[:150]}')


# 9. progress without csrf -> 403
st, raw, _ = req('POST', '/api/progress/math-logic', {'completed': True})
check('progress without csrf blocked', st == 403 and j(raw).get('code') == 'CSRF', f'{st} {raw[:120]}')

# 10. progress with csrf
H = {'X-CSRF-Token': csrf}
st, raw, _ = req('POST', '/api/progress/math-logic', {'completed': True}, H)
d = j(raw)
check('progress saved', st == 200 and d.get('completed') is True and d.get('done') == 1 and d.get('total') == 8, f'{st} {raw[:200]}')

# 11. locked lesson progress -> 403
st, raw, _ = req('POST', '/api/progress/math-functions', {'completed': True}, H)
check('locked lesson blocked', st == 403 and j(raw).get('code') == 'LOCKED', f'{st} {raw[:150]}')

# 12. locked lesson page does not leak content
st, raw, _ = req('GET', '/courses/math-functions')
check('locked lesson page hides content', st == 200 and 'هذا الدرس ضمن الباقة المدفوعة' in raw and 'قوانين أساسية' not in raw, str(st))
st, raw, _ = req('GET', '/courses/math-logic')
check('free lesson page shows content', st == 200 and 'روابط منطقية لازم تحفظها' in raw, str(st))

# 13. quiz flow
st, raw, _ = req('POST', '/api/quiz/start', {'subject': 'math'}, H)
d = j(raw)
check('quiz start', st == 201 and d.get('total') == 3 and len(d.get('questions', [])) == 3, f'{st} {raw[:200]}')
check('quiz start hides answers', all('correct' not in q and 'explanation' not in q for q in d.get('questions', [])))
aid = d.get('attemptId'); qs = d.get('questions', [])
st, raw, _ = req('POST', f'/api/quiz/{aid}/answer', {'questionId': qs[0]['id'], 'choice': 0}, H)
d1 = j(raw)
check('quiz answer returns explanation', st == 200 and 'correct' in d1 and d1.get('explanation'), f'{st} {raw[:200]}')
st, raw, _ = req('POST', f'/api/quiz/{aid}/answer', {'questionId': qs[0]['id'], 'choice': 1}, H)
check('double answer blocked', st == 409, f'{st} {raw[:120]}')
st, raw, _ = req('POST', f'/api/quiz/{aid}/answer', {'questionId': 9999, 'choice': 0}, H)
check('foreign question blocked', st == 400, f'{st} {raw[:120]}')
st, raw, _ = req('POST', f'/api/quiz/{aid}/finish', {}, H)
d = j(raw)
check('quiz finish', st == 200 and d.get('ok') and d.get('result', {}).get('total') == 3 and d['result'].get('saved') is True, f'{st} {raw[:200]}')
print('   quiz result:', d.get('result'))

# 14. guest cannot read another user's attempt
cj2 = http.cookiejar.CookieJar()
op2 = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(cj2))
r = urllib.request.Request(BASE + f'/api/quiz/{aid}/finish', data=b'{}', headers={'Content-Type': 'application/json'}, method='POST')
try:
    op2.open(r); st2 = 200
except urllib.error.HTTPError as e:
    st2 = e.code
check('other client cannot access attempt', st2 in (401, 404), str(st2))

# 15. planner
st, raw, _ = req('POST', '/api/planner', {'days': 30, 'hours': 4}, H)
d = j(raw)
check('planner', st == 200 and d.get('saved') is True and d.get('perSubjectHours') == 30 and len(d.get('plan', [])) == 4, f'{st} {raw[:200]}')
st, raw, _ = req('POST', '/api/planner', {'days': 500, 'hours': 4}, H)
check('planner validation', st == 400, f'{st} {raw[:120]}')

# 16. orders
st, raw, _ = req('POST', '/api/orders', {'planCode': 'vip'}, H)
d = j(raw)
check('order created', st == 201 and d.get('order', {}).get('status') == 'pending' and d.get('order', {}).get('amount') == 249, f'{st} {raw[:200]}')
ref = d['order']['ref']; oid = d['order']['id']
st, raw, _ = req('POST', '/api/orders', {'planCode': 'vip'}, H)
d = j(raw)
check('duplicate pending order reused', st == 200 and d.get('existing') is True and d.get('order', {}).get('ref') == ref, f'{st} {raw[:200]}')
st, raw, _ = req('POST', '/api/orders', {'planCode': 'free'}, H)
check('free plan order rejected', st == 400, f'{st} {raw[:120]}')
st, raw, _ = req('POST', '/api/orders', {'planCode': 'hack', 'amount': 1}, H)
check('unknown plan rejected', st == 404, f'{st} {raw[:120]}')

# 17. non-admin cannot approve
st, raw, _ = req('POST', f'/api/admin/orders/{oid}', {'action': 'approve'}, H)
check('non-admin blocked from admin api', st == 403, f'{st} {raw[:120]}')
st, raw, _ = req('GET', '/admin')
check('non-admin admin page 403', st == 403, str(st))

# 18. still locked before approval
st, raw, _ = req('GET', '/courses/math-functions')
check('still locked before approval', 'هذا الدرس ضمن الباقة المدفوعة' in raw)

# 19. login as admin (0500000000)
con = sqlite3.connect('data/besic.db')
con.execute("UPDATE otp_codes SET created_at = '2000-01-01T00:00:00.000Z' WHERE phone = '+966500000000'")
con.commit(); con.close()
cj.clear()
st, raw, _ = req('POST', '/api/auth/otp/request', {'phone': '0500000000', 'name': 'مدير المنصة'})
d = j(raw); acode = d.get('devCode')
check('admin otp request', st == 200 and acode, f'{st} {raw[:200]}')
st, raw, _ = req('POST', '/api/auth/otp/verify', {'phone': '0500000000', 'code': acode, 'name': 'مدير المنصة'})
d = j(raw)
check('admin login', st == 200 and d.get('user', {}).get('isAdmin') is True, f'{st} {raw[:200]}')
st, raw, _ = req('GET', '/admin')
check('admin page ok', st == 200 and ref in raw, str(st))
csrf = re.search(r'name="csrf-token" content="([^"]+)"', raw).group(1)
H = {'X-CSRF-Token': csrf}
st, raw, _ = req('POST', f'/api/admin/orders/{oid}', {'action': 'approve'}, H)
d = j(raw)
check('admin approve', st == 200 and d.get('status') == 'approved' and d.get('planCode') == 'vip', f'{st} {raw[:200]}')
st, raw, _ = req('POST', f'/api/admin/orders/{oid}', {'action': 'approve'}, H)
check('double approve blocked', st == 409, f'{st} {raw[:120]}')

# 20. student is now VIP
con = sqlite3.connect('data/besic.db')
con.execute("UPDATE otp_codes SET created_at = '2000-01-01T00:00:00.000Z' WHERE phone = ?", ('+966' + STUDENT[1:],))
con.commit(); con.close()
cj.clear()
st, raw, _ = req('POST', '/api/auth/otp/request', {'phone': STUDENT})
d = j(raw); code2 = d.get('devCode')
check('existing user login request without name', st == 200 and code2, f'{st} {raw[:200]}')
st, raw, _ = req('POST', '/api/auth/otp/verify', {'phone': STUDENT, 'code': code2})
d = j(raw)
check('existing user login', st == 200 and d.get('user', {}).get('isPaid') is True and d.get('user', {}).get('planCode') == 'vip', f'{st} {raw[:200]}')
st, raw, _ = req('GET', '/courses/math-functions')
check('lesson unlocked after approval', st == 200 and 'قوانين أساسية' in raw and 'هذا الدرس ضمن الباقة المدفوعة' not in raw, str(st))
csrf = re.search(r'name="csrf-token" content="([^"]+)"', raw).group(1)
H = {'X-CSRF-Token': csrf}
st, raw, _ = req('POST', '/api/progress/math-functions', {'completed': True}, H)
d = j(raw)
check('progress on unlocked lesson', st == 200 and d.get('done') == 2, f'{st} {raw[:200]}')

# 21. logout without CSRF token must NOT destroy the session
st, raw, _ = req('POST', '/logout')
st, raw, _ = req('GET', '/account')
check('logout without csrf ignored', st == 200 and 'تسجيل الخروج' in raw, str(st))

# 22. logout with form CSRF token
body = urllib.parse.urlencode({'_csrf': csrf}).encode()
r = urllib.request.Request(BASE + '/logout', data=body, headers={'Content-Type': 'application/x-www-form-urlencoded'}, method='POST')
with opener.open(r) as resp:
    st = resp.status
    raw = resp.read().decode()
check('logout redirects home', st == 200 and 'تأسس صح' in raw, str(st))

# 23. old session invalid after logout -> account redirects to login page
st, raw, _ = req('GET', '/account')
check('account redirects to login after logout', st == 200 and 'سجّل دخولك وتابع تقدمك' in raw, str(st))

print('\n==== RESULT:', ok_count, 'passed,', fail_count, 'failed ====')
sys.exit(1 if fail_count else 0)
