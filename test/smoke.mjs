/* Production smoke test — read-only checks against a deployed instance.
 * Usage: BASE=https://besic-platform.vercel.app ADMIN_PHONE=0500000000 node test/smoke.mjs
 * Requires DEMO_OTP_MODE=1 (or a dev server) so the OTP code is returned for the admin phone.
 */
const BASE = (process.env.BASE || 'https://besic-platform.vercel.app').replace(/\/$/, '');
const ADMIN_PHONE = process.env.ADMIN_PHONE || '0500000000';

let pass = 0;
let fail = 0;
function ok(cond, label, extra) {
  if (cond) {
    pass++;
    console.log('  PASS  ' + label);
  } else {
    fail++;
    console.log('  FAIL  ' + label + (extra ? ' -> ' + String(extra).slice(0, 240) : ''));
  }
}

class Client {
  constructor() {
    this.cookie = '';
    this.csrf = '';
  }
  async req(path, opts = {}) {
    const headers = Object.assign({}, opts.headers || {});
    if (this.cookie) headers.Cookie = this.cookie;
    if (this.csrf && opts.json !== undefined) headers['X-CSRF-Token'] = this.csrf;
    let body;
    if (opts.json !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(opts.json);
    }
    const res = await fetch(BASE + path, { method: opts.method || (body ? 'POST' : 'GET'), headers, body, redirect: 'manual' });
    const sc = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
    for (const c of sc) {
      const pair = c.split(';')[0];
      if (pair.startsWith('besic_sid=')) this.cookie = pair;
    }
    const text = await res.text();
    const m = text.match(/name="csrf-token" content="([^"]*)"/);
    if (m && m[1]) this.csrf = m[1];
    return { status: res.status, location: res.headers.get('location'), text };
  }
}

console.log('Smoke test against ' + BASE);

// 1. Public pages
const guest = new Client();
for (const p of ['/', '/subjects', '/quizzes', '/files', '/pricing', '/login', '/privacy', '/terms']) {
  const r = await guest.req(p);
  ok(r.status === 200 && !/ReferenceError|TypeError|is not defined/.test(r.text), 'GET ' + p + ' -> 200', r.status);
}
const hz = await guest.req('/healthz');
let health = null;
try {
  health = JSON.parse(hz.text);
} catch (_) {
  /* ignore */
}
ok(hz.status === 200 && health && health.ok === true, '/healthz ok (db=' + (health && health.db) + ')', hz.text);
ok(health && health.db === 'postgres', 'production database is PostgreSQL/Supabase', health && health.db);

// 2. Admin guard
let r = await guest.req('/admin');
ok(r.status === 302 && /\/login/.test(r.location || ''), 'guest redirected from /admin', r.status + ' ' + r.location);
r = await guest.req('/admin/students');
ok(r.status === 302 && /\/login/.test(r.location || ''), 'guest redirected from /admin/students', r.status);

// 3. Admin login via OTP (demo mode)
const admin = new Client();
await admin.req('/login');
let code = null;
for (let attempt = 0; attempt < 3 && !code; attempt++) {
  const r1 = await admin.req('/api/auth/otp/request', { json: { phone: ADMIN_PHONE, name: 'كريم المشرف' } });
  const j1 = JSON.parse(r1.text);
  if (j1.devCode) {
    code = j1.devCode;
    break;
  }
  if (r1.status === 429 && j1.retryAfter) await new Promise((res) => setTimeout(res, (j1.retryAfter + 1) * 1000));
  else {
    console.log('  (otp request failed: ' + r1.text.slice(0, 160) + ')');
    break;
  }
}
ok(!!code, 'OTP issued for admin phone');
if (code) {
  const r2 = await admin.req('/api/auth/otp/verify', { json: { phone: ADMIN_PHONE, code, name: 'كريم المشرف' } });
  const j2 = JSON.parse(r2.text);
  ok(r2.status === 200 && j2.ok && j2.user && j2.user.isAdmin, 'admin login ok', r2.text.slice(0, 200));
  for (const p of ['/admin', '/admin/students', '/admin/subjects', '/admin/lessons', '/admin/quizzes', '/admin/files', '/admin/reviews', '/admin/orders', '/admin/plans', '/admin/settings', '/account', '/profile']) {
    const rp = await admin.req(p);
    ok(rp.status === 200 && !/ReferenceError|TypeError|is not defined/.test(rp.text), 'GET ' + p + ' (admin) -> 200', rp.status);
  }
  r = await admin.req('/');
  ok(r.status === 200 && r.text.includes('stat-num') && r.text.includes('data-count'), 'landing renders stats counters');
  r = await admin.req('/admin/settings');
  ok(r.status === 200 && r.text.includes('إعدادات الموقع'), 'settings page renders');
}

console.log('\nPASS: ' + pass + '   FAIL: ' + fail);
process.exit(fail ? 1 : 0);
