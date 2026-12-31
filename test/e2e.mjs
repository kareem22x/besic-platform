/* End-to-end functional test for the new BESIC platform (local SQLite server on :3000) */
const BASE = process.env.BASE || 'http://127.0.0.1:3000';

let pass = 0, fail = 0;
function ok(cond, label, extra) {
  if (cond) { pass++; console.log('  PASS  ' + label); }
  else { fail++; console.log('  FAIL  ' + label + (extra ? ' -> ' + String(extra).slice(0, 300) : '')); }
}

class Client {
  constructor() { this.cookie = ''; this.csrf = ''; }
  async req(path, opts = {}) {
    const headers = Object.assign({}, opts.headers || {});
    if (this.cookie) headers.Cookie = this.cookie;
    if (this.csrf && opts.json !== undefined) headers['X-CSRF-Token'] = this.csrf;
    let body;
    if (opts.json !== undefined) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(opts.json); }
    else if (opts.form) { headers['Content-Type'] = 'application/x-www-form-urlencoded'; body = new URLSearchParams(opts.form).toString(); }
    else if (opts.body) body = opts.body;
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
  async requestOtp(phone, name) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const r1 = await this.req('/api/auth/otp/request', { json: { phone, name } });
      const j1 = JSON.parse(r1.text);
      if (j1.ok && j1.devCode) return j1;
      if (r1.status === 429 && j1.retryAfter) {
        console.log('  (waiting ' + j1.retryAfter + 's for OTP cooldown...)');
        await new Promise((res) => setTimeout(res, (j1.retryAfter + 1) * 1000));
        continue;
      }
      return j1;
    }
    return {};
  }
  async loginAdmin(phone, name) {
    await this.req('/login');
    const j1 = await this.requestOtp(phone, name);
    const r2 = await this.req('/api/auth/otp/verify', { json: { phone, code: j1.devCode, name } });
    const j2 = JSON.parse(r2.text);
    await this.req('/admin');
    return j2;
  }
  async loginUser(phone, name) {
    await this.req('/login');
    const j1 = await this.requestOtp(phone, name);
    const r2 = await this.req('/api/auth/otp/verify', { json: { phone, code: j1.devCode, name } });
    const j2 = JSON.parse(r2.text);
    await this.req('/profile');
    return j2;
  }
}

const rand = () => String(Math.floor(1000000 + Math.random() * 8999999));
const adminPhone = '0500000000';
const studentPhone = '0555' + rand().slice(0, 6);

const admin = new Client();

console.log('\n== 1. Admin login ==');
const adm = await admin.loginAdmin(adminPhone, 'كريم المشرف');
ok(adm.ok && adm.user && adm.user.isAdmin, 'admin login ok', JSON.stringify(adm));

console.log('\n== 2. Settings ==');
let r = await admin.req('/admin/settings');
ok(r.status === 200, 'GET /admin/settings 200');
const settingsForm = {
  _csrf: admin.csrf,
  site_name: 'خلك بيسك', site_tagline: 'منصة التحصيلي الذكية',
  hero_badge: 'منصة التحصيلي الذكية', hero_title: 'خلّك بيسك في التحصيلي',
  hero_subtitle: 'دروس ومحاكيات اختبار وملفات في مكان واحد.',
  about_title: 'منصة تعليمية متكاملة', about_text: 'نص تجريبي للتعريف بالمنصة.',
  cta_title: 'ابدأ الآن', cta_text: 'انضم لآلاف الطلاب.',
  support_telegram: 'kmkmak_bot', payment_note: 'أرسل رقم الطلب للدعم.',
  footer_about: 'منصة خلك بيسك للتحصيلي.',
  reviews_title: 'ماذا يقول طلابنا؟', reviews_subtitle: 'آراء حقيقية من طلاب المنصة.',
};
r = await admin.req('/admin/settings', { form: settingsForm });
ok(r.status === 302 && /ok=settings/.test(r.location || ''), 'POST /admin/settings saved', r.location);

console.log('\n== 3. Subjects ==');
r = await admin.req('/admin/subjects', { form: { _csrf: admin.csrf, title: 'الرياضيات', description: 'أساسيات الرياضيات للتحصيلي', icon: 'sqrt', color: '#0E4C5E', sort_order: '1', is_published: 'on' } });
ok(r.status === 302 && /ok=created/.test(r.location || ''), 'create subject', r.location);
r = await admin.req('/admin/subjects');
const subjId = (r.text.match(/\/admin\/subjects\/([a-f0-9]{6,})\/delete/) || [])[1];
ok(!!subjId, 'subject id found', subjId);
ok(r.text.includes('الرياضيات'), 'subject listed');
// update
r = await admin.req('/admin/subjects/' + subjId, { form: { _csrf: admin.csrf, title: 'الرياضيات', description: 'أساسيات الرياضيات للتحصيلي (محدّث)', icon: 'sqrt', color: '#0E4C5E', sort_order: '1', is_published: 'on' } });
ok(r.status === 302 && /ok=saved/.test(r.location || ''), 'update subject', r.location);

console.log('\n== 4. Lessons ==');
const lessonForm = {
  _csrf: admin.csrf, title: 'الدرس الأول: النسبة والتناسب', subject_id: subjId,
  summary: 'ملخص سريع للنسبة والتناسب', content: '# النسبة والتناسب\n\n**مهم** جداً.\n\n- النسبة\n- التناسب\n\n> نصيحة: حل التمارين.',
  video_url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', duration_min: '15', sort_order: '1', is_free: 'on', is_published: 'on',
};
r = await admin.req('/admin/lessons', { form: lessonForm });
ok(r.status === 302 && /ok=created/.test(r.location || ''), 'create lesson', r.location);
r = await admin.req('/admin/lessons');
const lessonId = (r.text.match(/\/admin\/lessons\/([a-f0-9]{6,})/) || [])[1];
ok(!!lessonId, 'lesson id found', lessonId);
ok(r.text.includes('الدرس الأول'), 'lesson listed');
r = await admin.req('/admin/lessons/' + lessonId);
ok(r.status === 200 && r.text.includes('النسبة والتناسب'), 'lesson edit page');

console.log('\n== 5. Quiz + questions ==');
r = await admin.req('/admin/quizzes', { form: { _csrf: admin.csrf, title: 'محاكي الرياضيات', subject_id: subjId, description: 'اختبار تجريبي', duration_min: '10', pass_percent: '50', is_published: 'on' } });
ok(r.status === 302 && /\/admin\/quizzes\/[a-f0-9]+\?ok=created/.test(r.location || ''), 'create quiz', r.location);
const quizId = (r.location.match(/\/admin\/quizzes\/([a-f0-9]+)/) || [])[1];
ok(!!quizId, 'quiz id', quizId);
const q1 = { _csrf: admin.csrf, question: 'كم يساوي 2 + 2؟', option0: '3', option1: '4', option2: '5', option3: '6', correct_index: '1', explanation: '2 + 2 = 4', sort_order: '1' };
const q2 = { _csrf: admin.csrf, question: 'كم يساوي 3 × 3؟', option0: '6', option1: '9', option2: '12', option3: '3', correct_index: '1', explanation: '3 × 3 = 9', sort_order: '2' };
r = await admin.req('/admin/quizzes/' + quizId + '/questions', { form: q1 });
ok(r.status === 302 && /ok=created/.test(r.location || ''), 'add question 1', r.location);
r = await admin.req('/admin/quizzes/' + quizId + '/questions', { form: q2 });
ok(r.status === 302 && /ok=created/.test(r.location || ''), 'add question 2', r.location);
r = await admin.req('/admin/quizzes/' + quizId);
ok(r.status === 200 && r.text.includes('كم يساوي 2 + 2'), 'quiz edit page shows question');
const qid = (r.text.match(/\/admin\/questions\/([a-f0-9]+)\/delete/) || [])[1];
ok(!!qid, 'question id found', qid);
r = await admin.req('/admin/questions/' + qid, { form: Object.assign({}, q1, { question: 'كم يساوي 2 + 2 ؟ (معدل)', option1: '4', correct_index: '1' }) });
ok(r.status === 302 && /ok=saved/.test(r.location || ''), 'update question', r.location);

console.log('\n== 6. Files upload ==');
const fd = new FormData();
fd.append('_csrf', admin.csrf);
fd.append('title', 'ملخص الرياضيات PDF');
fd.append('description', 'ملخص شامل');
fd.append('subject_id', subjId);
fd.append('lesson_id', lessonId);
fd.append('is_published', 'on');
fd.append('file', new Blob(['%PDF-1.4 test content'], { type: 'application/pdf' }), 'summary.pdf');
r = await admin.req('/admin/files', { body: fd });
ok(r.status === 302 && /ok=uploaded/.test(r.location || ''), 'upload file', r.location + ' ' + (r.text || '').slice(0, 200));
r = await admin.req('/admin/files');
const fileId = (r.text.match(/\/admin\/files\/([a-f0-9]+)\/delete/) || [])[1];
ok(!!fileId && r.text.includes('ملخص الرياضيات PDF'), 'file listed', fileId);
r = await admin.req('/files/' + fileId + '/download');
ok(r.status === 302 && r.location && r.location.startsWith('/uploads/'), 'file download redirect', r.location);
r = await admin.req('/admin/files');
ok(r.status === 200 && r.text.includes('ملخص الرياضيات PDF'), 'files page ok');

console.log('\n== 7. Reviews ==');
r = await admin.req('/admin/reviews', { form: { _csrf: admin.csrf, name: 'طالب تجريبي', label: 'ثالث ثانوي', stars: '5', comment: 'منصة رائعة جداً وشرح واضح.', is_approved: 'on' } });
ok(r.status === 302 && /ok=created/.test(r.location || ''), 'add review', r.location);
r = await admin.req('/admin/reviews');
const reviewId = (r.text.match(/\/admin\/reviews\/([a-f0-9]+)\/delete/) || [])[1];
ok(!!reviewId, 'review id', reviewId);
// pending review as student later

console.log('\n== 8. Landing page content ==');
r = await admin.req('/');
ok(r.status === 200 && r.text.includes('الرياضيات') && r.text.includes('محاكي الرياضيات') && r.text.includes('ملخص الرياضيات PDF'), 'landing shows content');
ok(r.text.includes('طالب تجريبي') && r.text.includes('منصة رائعة'), 'landing shows approved review');
ok(/data-count="\d+"/.test(r.text) && r.text.includes('stat-num'), 'landing counters rendered');
ok(r.text.includes('hero-title'), 'hero present');
r = await admin.req('/subjects');
ok(r.status === 200 && r.text.includes('الرياضيات'), '/subjects shows subject');
r = await admin.req('/subjects/' + subjId);
ok(r.status === 200 && r.text.includes('الدرس الأول'), '/subjects/:id shows lesson');
r = await admin.req('/lessons/' + lessonId);
ok(r.status === 200 && r.text.includes('prose-content') && r.text.includes('<strong>مهم</strong>'), '/lessons/:id renders markdown');
ok(r.text.includes('youtube-nocookie.com/embed/dQw4w9WgXcQ'), 'lesson embeds youtube-nocookie');
r = await admin.req('/quizzes');
ok(r.status === 200 && r.text.includes('محاكي الرياضيات'), '/quizzes lists quiz');
r = await admin.req('/quizzes/' + quizId);
ok(r.status === 200 && r.text.includes('quiz-begin-btn'), '/quizzes/:id renders quiz');

console.log('\n== 9. Guest quiz flow ==');
const guest = new Client();
r = await guest.req('/quizzes/' + quizId);
let st = await guest.req('/api/quiz/start', { json: { quizId } });
let start = JSON.parse(st.text);
ok(st.status === 201 && start.ok && start.total === 2 && start.questions.length === 2 && start.saved === false, 'guest quiz start', st.text.slice(0, 200));
ok(typeof start.seconds === 'number' && start.seconds <= 600 && start.seconds >= 60, 'guest quiz seconds', start.seconds);
let ans1 = await guest.req('/api/quiz/' + start.attemptId + '/answer', { json: { questionId: start.questions[0].id, choice: 1 } });
let a1 = JSON.parse(ans1.text);
ok(ans1.status === 200 && a1.ok && typeof a1.correct === 'boolean' && typeof a1.correctIndex === 'number' && 'explanation' in a1, 'guest answer 1', ans1.text);
let ansDup = await guest.req('/api/quiz/' + start.attemptId + '/answer', { json: { questionId: start.questions[0].id, choice: 0 } });
ok(ansDup.status === 409, 'duplicate answer rejected', ansDup.status);
let ans2 = await guest.req('/api/quiz/' + start.attemptId + '/answer', { json: { questionId: start.questions[1].id, choice: 0 } });
ok(ans2.status === 200, 'guest answer 2', ans2.text.slice(0, 120));
let fin = await guest.req('/api/quiz/' + start.attemptId + '/finish', { json: {} });
let finJ = JSON.parse(fin.text);
ok(fin.status === 200 && finJ.ok && finJ.result && typeof finJ.result.percent === 'number' && finJ.result.saved === false, 'guest finish', fin.text);
ok(start.questions[0].options.length >= 2 && !('correctIndex' in start.questions[0]), 'start payload hides correct answers');

console.log('\n== 10. Student account + progress + order ==');
const student = new Client();
const stLogin = await student.loginUser(studentPhone, 'طالب تجريبي');
ok(stLogin.ok && stLogin.user && stLogin.user.phone, 'student login', JSON.stringify(stLogin).slice(0, 200));
r = await student.req('/account');
ok(r.status === 200 && r.text.includes('طالب تجريبي'), 'account page');
r = await student.req('/profile');
ok(r.status === 200 && r.text.includes('الملف الشخصي') || r.text.includes('ملفك الشخصي'), 'profile page');
// progress toggle
let pr = await student.req('/api/progress/' + lessonId, { json: { completed: true } });
let prJ = JSON.parse(pr.text);
ok(pr.status === 200 && prJ.ok && prJ.completed === true && prJ.done >= 1, 'lesson progress saved', pr.text);
// quiz as student saved
let sst = await student.req('/api/quiz/start', { json: { quizId } });
let sstart = JSON.parse(sst.text);
ok(sst.status === 201 && sstart.saved === true, 'student quiz start saved=true', sst.text.slice(0, 120));
for (const q of sstart.questions) {
  await student.req('/api/quiz/' + sstart.attemptId + '/answer', { json: { questionId: q.id, choice: 1 } });
}
let sfin = await student.req('/api/quiz/' + sstart.attemptId + '/finish', { json: {} });
let sfinJ = JSON.parse(sfin.text);
ok(sfin.status === 200 && sfinJ.result && sfinJ.result.saved === true && sfinJ.result.total === 2, 'student quiz saved', sfin.text);
r = await student.req('/account');
ok(r.status === 200 && r.text.includes('محاكي الرياضيات'), 'account shows attempt');

// review as student (pending)
r = await student.req('/reviews', { form: { _csrf: student.csrf, stars: '4', label: 'طالب', comment: 'تجربة جيدة جداً، شكراً لكم.' } });
ok(r.status === 302 && /review=pending/.test(r.location || ''), 'student review submitted pending', r.location);
r = await admin.req('/admin/reviews');
ok(r.status === 200 && r.text.includes('تجربة جيدة جداً'), 'admin sees pending review');
const pendingRevId = (r.text.match(/\/admin\/reviews\/([a-f0-9]+)/) || [])[1];
ok(!!pendingRevId, 'pending review id');
r = await admin.req('/admin/reviews/' + pendingRevId, { form: { _csrf: admin.csrf, action: 'approve' } });
ok(r.status === 302 && /ok=approved/.test(r.location || ''), 'approve review', r.location);
r = await student.req('/');
ok(r.status === 200 && r.text.includes('تجربة جيدة جداً'), 'approved review visible on landing');

// order
r = await student.req('/pricing');
ok(r.status === 200 && r.text.includes('باقة'), 'pricing page');
let or = await student.req('/api/orders', { json: { planCode: 'foundation' } });
let orJ = JSON.parse(or.text);
ok(or.status === 201 && orJ.ok && orJ.order && orJ.order.ref, 'create order', or.text.slice(0, 200));
let or2 = await student.req('/api/orders', { json: { planCode: 'foundation' } });
let or2J = JSON.parse(or2.text);
ok(or2.status === 200 && or2J.existing === true, 'duplicate pending order reused', or2.text.slice(0, 120));
r = await admin.req('/admin/orders?status=pending');
ok(r.status === 200 && r.text.includes(orJ.order.ref), 'admin sees pending order');
const orderId = (r.text.match(/\/admin\/orders\/([a-f0-9-]{36})/) || [])[1];
ok(!!orderId, 'order id', orderId);
r = await admin.req('/admin/orders/' + orderId, { form: { _csrf: admin.csrf, action: 'approve' } });
ok(r.status === 302 && /ok=approved/.test(r.location || ''), 'approve order', r.location);
r = await student.req('/account');
ok(r.status === 200 && r.text.includes('مفعّل'), 'student account shows approved order');
r = await student.req('/lessons/' + lessonId);
ok(r.status === 200, 'lesson accessible after payment');

console.log('\n== 11. Students admin ==');
r = await admin.req('/admin/students');
ok(r.status === 200 && r.text.includes('طالب تجريبي'), 'students list shows student');
const studentId = (r.text.match(/\/admin\/students\/([0-9a-f-]{36})/) || [])[1];
ok(!!studentId, 'student id', studentId);
r = await admin.req('/admin/students/' + studentId);
ok(r.status === 200 && r.text.includes('طالب تجريبي'), 'student edit page');
// block student
r = await admin.req('/admin/students/' + studentId, { form: { _csrf: admin.csrf, name: 'طالب تجريبي', phone: studentPhone, plan_code: 'foundation', role: 'student', is_blocked: 'on' } });
ok(r.status === 302 && /ok=saved/.test(r.location || ''), 'block student', r.location);
r = await student.req('/account');
ok(r.status === 302, 'blocked student session invalidated', r.status);
// create student manually
const manualPhone = '0555' + rand().slice(0, 6);
r = await admin.req('/admin/students/create', { form: { _csrf: admin.csrf, name: 'طالب يدوي', phone: manualPhone, plan_code: 'vip', role: 'student' } });
ok(r.status === 302 && /ok=created/.test(r.location || ''), 'create student manually', r.location);

console.log('\n== 12. Plans admin ==');
r = await admin.req('/admin/plans');
ok(r.status === 200 && r.text.includes('foundation'), 'plans page');
r = await admin.req('/admin/plans/foundation', { form: { _csrf: admin.csrf, name: 'باقة التأسيس', tagline: 'الأفضل للطلاب', price: '149', period: 'ريال / شهرياً', badge: 'الأكثر طلباً', cta: 'اشترك الآن', sort_order: '1', is_featured: 'on', features: '+ كل ما في المجاني\n+ جميع الدروس\n- بدون دعم' } });
ok(r.status === 302 && /ok=saved/.test(r.location || ''), 'update plan', r.location);
r = await admin.req('/pricing');
ok(r.status === 200 && r.text.includes('جميع الدروس'), 'pricing reflects plan features');

console.log('\n== 13. Admin overview & access control ==');
r = await admin.req('/admin');
ok(r.status === 200 && r.text.includes('إجمالي الطلاب'), 'admin overview');
const guest2 = new Client();
r = await guest2.req('/admin');
ok(r.status === 302 && /\/login/.test(r.location || ''), 'guest redirected from /admin');
const student2 = new Client();
await student2.loginUser('0566' + rand().slice(0, 6), 'طالب غير مشرف');
r = await student2.req('/admin');
ok(r.status === 403, 'non-admin gets 403 on /admin', r.status);
r = await student2.req('/admin/students');
ok(r.status === 403, 'non-admin gets 403 on /admin/students', r.status);

console.log('\n== 14. Announcements, analytics, activity log, CSV export ==');
await admin.req('/admin/announcements');
r = await admin.req('/admin/announcements', { form: { _csrf: admin.csrf, title: 'إعلان اختبار', body: 'نص إعلان تجريبي يظهر أعلى الموقع', tone: 'info', is_active: '1' } });
ok(r.status === 302 && /ok=created/.test(r.location || ''), 'create announcement', r.status + ' ' + r.location);
r = await admin.req('/admin/announcements');
const anId = (r.text.match(/action="\/admin\/announcements\/([a-f0-9]+)"/) || [])[1];
ok(Boolean(anId), 'announcement listed with id');
const guest3 = new Client();
r = await guest3.req('/');
ok(r.text.includes('إعلان اختبار') && r.text.includes('announce-info'), 'active announcement banner on public home');
r = await admin.req('/admin/announcements/' + anId, { form: { _csrf: admin.csrf, title: 'إعلان اختبار', body: 'نص إعلان تجريبي يظهر أعلى الموقع', tone: 'info' } });
ok(r.status === 302 && /ok=saved/.test(r.location || ''), 'update announcement (hide)');
r = await guest3.req('/');
ok(!r.text.includes('إعلان اختبار'), 'hidden announcement no longer shown');
r = await admin.req('/admin/announcements/' + anId + '/delete', { form: { _csrf: admin.csrf } });
ok(r.status === 302 && /ok=deleted/.test(r.location || ''), 'delete announcement');

r = await admin.req('/admin/analytics');
ok(r.status === 200 && r.text.includes('تسجيلات آخر 30 يوماً') && r.text.includes('أداء محاكيات الاختبار'), 'analytics page renders');
ok(r.text.includes('أفضل الطلاب') && r.text.includes('ملخص الطلبات'), 'analytics sections render');

await new Promise((res) => setTimeout(res, 300));
r = await admin.req('/admin/activity');
ok(r.status === 200 && r.text.includes('سجل النشاط'), 'activity log page renders');
ok(r.text.includes('إضافة إعلان') && r.text.includes('كريم المشرف'), 'activity log recorded admin action');

r = await admin.req('/admin/students/export');
ok(r.status === 200 && /text\/csv/.test(r.headers ? r.headers['content-type'] || '' : '') || r.text.includes('الاسم,الجوال'), 'students CSV export');
ok(r.text.includes('الباقة') && r.text.includes('طالب غير مشرف'), 'CSV contains students');

r = await student2.req('/account');
ok(r.status === 200 && r.text.includes('نسبة التقدم') && r.text.includes('إنجازاتك') && r.text.includes('نشاطك هذا الأسبوع'), 'student dashboard renders new panels');
ok(r.text.includes('تقدمك الدراسي') && r.text.includes('باقتك الحالية'), 'student dashboard keeps core panels');

console.log('\n========================================');
console.log('PASS: ' + pass + '   FAIL: ' + fail);
console.log('========================================');
process.exit(fail ? 1 : 0);
