import json, re, random, urllib.request, urllib.error, http.cookiejar, sys

BASE = "https://besic-platform.vercel.app"
cj = http.cookiejar.CookieJar()
op = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(cj))
op.addheaders = [("User-Agent", "besic-prod-smoke/1.0"), ("Accept", "application/json")]

ok = fail = 0
def check(name, cond, extra=""):
    global ok, fail
    if cond:
        ok += 1; print(f"  PASS  {name}")
    else:
        fail += 1; print(f"  FAIL  {name} {extra}")

def call(method, path, body=None, headers=None, follow=True):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(BASE + path, data=data, method=method)
    if data is not None:
        req.add_header("Content-Type", "application/json")
    for k, v in (headers or {}).items():
        req.add_header(k, v)
    try:
        r = op.open(req)
        return r.status, r.read().decode("utf-8", "replace"), dict(r.headers)
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode("utf-8", "replace"), dict(e.headers)

# 1. pages
st, home, _ = call("GET", "/")
check("home 200", st == 200, st)
check("home arabic title", "خلك بيسك" in home)
check("no fake testimonials", "آراء الطلاب" not in home and "فيصل الدوسري" not in home)
check("analytics script present", "workbuddy-analytics" in home)
check("CSP nonce in home", 'nonce="' in home)
st, login, _ = call("GET", "/login")
check("login 200", st == 200, st)
check("tg login button", "tg-login-btn" in login)
st, prof_guest, _ = call("GET", "/profile")
check("profile guest 200 (login page redirect followed)", st == 200 and ("تسجيل الدخول" in prof_guest or "login" in prof_guest.lower()))

# 2. OTP flow
PHONE = "055" + str(random.randint(1000000, 9999999))
st, raw, _ = call("POST", "/api/auth/otp/request", {"phone": PHONE, "name": "طالب تجريبي"})
j = json.loads(raw) if raw.startswith("{") else {}
check("otp request 200", st == 200, (st, raw[:200]))
code = j.get("devCode") or j.get("code")
check("demo otp code returned", bool(code) and len(str(code)) == 6, raw[:200])
if code:
    st, raw, hdr = call("POST", "/api/auth/otp/verify", {"phone": PHONE, "code": str(code), "name": "طالب تجريبي"})
    j2 = json.loads(raw) if raw.startswith("{") else {}
    check("otp verify 200", st == 200 and j2.get("ok") is True, (st, raw[:200]))
    check("session cookie set", any(c.name == "besic_sid" for c in cj), [c.name for c in cj])
    st, prof, _ = call("GET", "/profile")
    check("profile 200 after login", st == 200, st)
    check("profile personal info panel", "المعلومات الشخصية" in prof)
    check("profile activity summary", "ملخص النشاط" in prof)
    check("profile name field", 'id="profile-name"' in prof)
    m = re.search(r'name="csrf-token" content="([^"]+)"', prof)
    csrf = m.group(1) if m else ""
    check("csrf meta present", len(csrf) > 10)

    # 3. telegram start (logged in -> link purpose)
    st, raw, _ = call("POST", "/api/auth/telegram/start", {}, {"X-CSRF-Token": csrf})
    j3 = json.loads(raw) if raw.startswith("{") else {}
    check("tg start 200", st == 200 and j3.get("ok") is True, (st, raw[:200]))
    tok = j3.get("token", "")
    url = j3.get("url", "")
    check("tg token 48 hex", len(tok) == 48)
    check("tg deep link url", url.startswith("https://t.me/kmkmak_bot?start="), url)
    if tok:
        st, raw, _ = call("POST", "/api/auth/telegram/status", {"token": tok, "next": "/account"}, {"X-CSRF-Token": csrf})
        j4 = json.loads(raw) if raw.startswith("{") else {}
        check("tg status pending", st == 200 and j4.get("status") == "pending", (st, raw[:200]))

# 4. admin (fresh guest session)
cj = http.cookiejar.CookieJar()
op = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(cj))
op.addheaders = [("User-Agent", "besic-prod-smoke/1.0"), ("Accept", "application/json")]
st, raw, _ = call("POST", "/api/auth/otp/request", {"phone": "0500000000", "name": "مدير المنصة"})
j = json.loads(raw) if raw.startswith("{") else {}
code = j.get("devCode") or j.get("code")
if st == 429:
    print("  SKIP  admin otp request (cooldown 60s on admin phone from a prior run)")
else:
    check("admin otp request 200", st == 200 and bool(code), (st, raw[:200]))
if code:
    st, raw, _ = call("POST", "/api/auth/otp/verify", {"phone": "0500000000", "code": str(code), "name": "مدير المنصة"})
    j2 = json.loads(raw) if raw.startswith("{") else {}
    check("admin verify 200", st == 200 and j2.get("ok") is True, (st, raw[:200]))
    check("admin flag", bool(j2.get("user", {}).get("isAdmin")), raw[:200])
    st, admin, _ = call("GET", "/admin")
    check("admin page 200", st == 200, st)
    check("admin dashboard rendered", "لوحة" in admin or "الإدارة" in admin)

print(f"\nRESULT: {ok} passed, {fail} failed")
sys.exit(1 if fail else 0)
