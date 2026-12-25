(function () {
  'use strict';
  var B = window.Besic;
  var app = document.getElementById('quiz-app');
  if (!B || !app) return;

  var els = {
    tabs: app.querySelectorAll('[data-quiz-subject]'),
    badge: document.getElementById('quiz-badge'),
    counter: document.getElementById('quiz-counter'),
    timer: document.getElementById('quiz-timer'),
    timerText: document.getElementById('quiz-timer-text'),
    score: document.getElementById('quiz-score'),
    progress: document.getElementById('quiz-progress'),
    start: document.getElementById('quiz-start'),
    startTitle: document.getElementById('quiz-start-title'),
    startDesc: document.getElementById('quiz-start-desc'),
    ruleCount: document.getElementById('rule-count'),
    startBtn: document.getElementById('quiz-start-btn'),
    loading: document.getElementById('quiz-loading'),
    step: document.getElementById('quiz-step'),
    question: document.getElementById('quiz-question'),
    options: document.getElementById('quiz-options'),
    explain: document.getElementById('quiz-explain'),
    explainIcon: document.getElementById('quiz-explain-icon'),
    explainTitle: document.getElementById('quiz-explain-title'),
    explainText: document.getElementById('quiz-explain-text'),
    nextBtn: document.getElementById('quiz-next-btn'),
    nextLabel: document.getElementById('quiz-next-label'),
    result: document.getElementById('quiz-result'),
    resultBadge: document.getElementById('result-badge'),
    resultDesc: document.getElementById('result-desc'),
    resultPercent: document.getElementById('result-percent'),
    resultFraction: document.getElementById('result-fraction'),
    resultNote: document.getElementById('result-save-note'),
    retryBtn: document.getElementById('quiz-retry-btn'),
  };

  var LABELS = { all: 'شامل', math: 'الرياضيات', physics: 'الفيزياء', chemistry: 'الكيمياء', biology: 'الأحياء' };
  var SECONDS_PER_Q = Number(app.dataset.secondsPerQuestion) || 45;

  var state = {
    subject: app.dataset.initialSubject || 'all',
    attempt: null,
    questions: [],
    total: 0,
    index: 0,
    score: 0,
    answered: false,
    finished: false,
    loading: false,
    timer: null,
    deadline: 0,
  };

  function show(el) { el.hidden = false; }
  function hide(el) { el.hidden = true; }
  function letter(i) { return ['أ', 'ب', 'ج', 'د'][i] || String(i + 1); }
  function pad(n) { return String(n).padStart(2, '0'); }
  function fmt(sec) { sec = Math.max(0, sec); return pad(Math.floor(sec / 60)) + ':' + pad(sec % 60); }

  function activeCount() {
    var tab = app.querySelector('[data-quiz-subject="' + state.subject + '"] .count');
    return tab ? Number(tab.textContent) || 0 : 0;
  }

  function updateStartInfo() {
    var count = activeCount();
    els.ruleCount.textContent = count + ' أسئلة';
    els.startTitle.textContent = state.subject === 'all'
      ? 'جاهز تبدأ الاختبار الشامل؟'
      : 'جاهز تبدأ اختبار ' + (LABELS[state.subject] || '') + '؟';
    els.startDesc.textContent =
      'يتكون الاختبار من ' + count + ' أسئلة تُعرض بترتيب عشوائي. الوقت المخصص ' +
      Math.ceil((count * SECONDS_PER_Q) / 60) + ' دقائق (' + SECONDS_PER_Q + ' ثانية لكل سؤال)، وبعد كل إجابة يظهر الحل التفصيلي.';
    els.counter.textContent = '—';
    els.timerText.textContent = '00:00';
    els.timer.classList.remove('is-low');
    els.score.textContent = '0';
    els.progress.style.width = '0%';
  }

  function setSubject(subject) {
    state.subject = subject;
    els.tabs.forEach(function (t) {
      var active = t.dataset.quizSubject === subject;
      t.classList.toggle('is-active', active);
      t.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    els.badge.textContent = LABELS[subject] || subject;
    updateStartInfo();
  }

  /* ---------- المؤقت (الخادم هو المرجع النهائي لانتهاء الوقت) ---------- */
  function stopTimer() {
    if (state.timer) {
      clearInterval(state.timer);
      state.timer = null;
    }
  }

  function tick() {
    if (!state.attempt || state.finished) return;
    var left = Math.max(0, Math.ceil((state.deadline - Date.now()) / 1000));
    els.timerText.textContent = fmt(left);
    els.timer.classList.toggle('is-low', left <= 30);
    if (left <= 0) {
      stopTimer();
      finishQuiz(true);
    }
  }

  function startTimer(seconds) {
    stopTimer();
    state.deadline = Date.now() + seconds * 1000;
    tick();
    state.timer = setInterval(tick, 500);
  }

  /* ---------- بدء الاختبار ---------- */
  async function startQuiz() {
    if (state.loading) return;
    state.loading = true;
    stopTimer();
    hide(els.start);
    hide(els.result);
    hide(els.step);
    show(els.loading);
    B.setLoading(els.startBtn, true);

    try {
      var data = await B.api('/api/quiz/start', { method: 'POST', body: { subject: state.subject } });
      state.attempt = data.attemptId;
      state.questions = data.questions;
      state.total = data.total;
      state.index = 0;
      state.score = 0;
      state.answered = false;
      state.finished = false;
      els.score.textContent = '0';
      hide(els.loading);
      show(els.step);
      startTimer(data.seconds);
      renderQuestion();
    } catch (err) {
      hide(els.loading);
      show(els.start);
      B.toast(err.message, 'error');
    } finally {
      state.loading = false;
      B.setLoading(els.startBtn, false);
    }
  }

  /* ---------- عرض السؤال ---------- */
  function renderQuestion() {
    var q = state.questions[state.index];
    state.answered = false;
    els.badge.textContent = q.subjectLabel;
    els.counter.textContent = 'السؤال ' + (state.index + 1) + ' من ' + state.total;
    els.progress.style.width = ((state.index / state.total) * 100) + '%';
    els.question.textContent = q.question;
    els.options.textContent = '';

    q.options.forEach(function (opt, i) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'quiz-option';
      var l = document.createElement('span');
      l.className = 'option-letter';
      l.textContent = letter(i);
      var t = document.createElement('span');
      t.textContent = opt;
      t.setAttribute('dir', 'auto');
      btn.appendChild(l);
      btn.appendChild(t);
      btn.addEventListener('click', function () { answer(i, btn); });
      els.options.appendChild(btn);
    });

    hide(els.explain);
    hide(els.nextBtn);
  }

  /* ---------- الإجابة (التحقق على الخادم) ---------- */
  async function answer(choice, btn) {
    if (state.answered || state.finished || !state.attempt) return;
    state.answered = true;

    var q = state.questions[state.index];
    var buttons = Array.prototype.slice.call(els.options.children);
    buttons.forEach(function (b) { b.disabled = true; });

    try {
      var data = await B.api('/api/quiz/' + state.attempt + '/answer', {
        method: 'POST',
        body: { questionId: q.id, choice: choice },
      });

      if (data.expired) {
        applyResult(data.result, true);
        return;
      }

      state.score = data.score;
      els.score.textContent = String(data.score);

      buttons.forEach(function (b, i) {
        if (i === data.correctIndex) b.classList.add('is-correct');
        else if (i === choice) b.classList.add('is-wrong');
        else b.classList.add('is-dim');
      });

      els.explain.className = 'quiz-explain ' + (data.correct ? 'is-ok' : 'is-bad');
      els.explainIcon.textContent = '';
      els.explainIcon.appendChild(B.svgIcon(data.correct ? 'check-circle' : 'sparkles'));
      els.explainTitle.textContent = data.correct ? 'إجابة صحيحة!' : 'الحل التفصيلي:';
      els.explainText.textContent = data.explanation;
      show(els.explain);

      els.nextLabel.textContent = state.index === state.total - 1 ? 'عرض النتيجة' : 'السؤال التالي';
      show(els.nextBtn);
    } catch (err) {
      if (err.status === 409 && err.code === 'FINISHED') {
        finishQuiz();
        return;
      }
      state.answered = false;
      buttons.forEach(function (b) { b.disabled = false; });
      B.toast(err.message, 'error');
    }
  }

  function next() {
    if (!state.answered || state.finished) return;
    if (state.index < state.total - 1) {
      state.index += 1;
      renderQuestion();
    } else {
      finishQuiz();
    }
  }

  /* ---------- إنهاء الاختبار وعرض النتيجة ---------- */
  async function finishQuiz(auto) {
    if (state.finished) return;
    state.finished = true;
    stopTimer();
    try {
      var data = await B.api('/api/quiz/' + state.attempt + '/finish', { method: 'POST', body: {} });
      applyResult(data.result, auto);
    } catch (err) {
      state.finished = false;
      B.toast(err.message, 'error');
    }
  }

  function applyResult(result, auto) {
    state.finished = true;
    stopTimer();
    hide(els.step);
    hide(els.loading);
    hide(els.start);
    show(els.result);

    els.badge.textContent = LABELS[state.subject] || state.subject;
    els.counter.textContent = 'اكتمل الاختبار';
    els.timerText.textContent = '00:00';
    els.timer.classList.remove('is-low');
    els.progress.style.width = '100%';

    els.resultPercent.textContent = result.percent + '%';
    els.resultFraction.textContent = result.score + '/' + result.total;
    els.resultBadge.textContent = result.badge;
    els.resultDesc.textContent = auto
      ? 'انتهى الوقت المخصص للاختبار، وهذه نتيجة إجاباتك.'
      : result.percent >= 80
        ? 'مستواك ممتاز! حافظ عليه وراجع الأخطاء البسيطة قبل الاختبار.'
        : result.percent >= 50
          ? 'مستواك جيد وتقدر توصل للقمة بمراجعة الدروس والتجميعات.'
          : 'لا بأس، راجع الشروحات ثم أعد الاختبار وستلاحظ الفرق.';

    els.resultNote.textContent = '';
    els.resultNote.classList.remove('is-saved');
    if (result.saved) {
      els.resultNote.textContent = 'تم حفظ النتيجة في حسابك.';
      els.resultNote.classList.add('is-saved');
    } else {
      els.resultNote.appendChild(document.createTextNode('سجّل دخولك لحفظ نتائجك ومتابعة تقدمك. '));
      var link = document.createElement('a');
      link.className = 'link';
      link.href = '/login?next=%2Fquiz';
      link.textContent = 'تسجيل الدخول';
      els.resultNote.appendChild(link);
    }
  }

  function backToStart() {
    stopTimer();
    state.attempt = null;
    state.questions = [];
    state.finished = false;
    state.answered = false;
    hide(els.step);
    hide(els.result);
    hide(els.loading);
    show(els.start);
    updateStartInfo();
  }

  /* ---------- الأحداث ---------- */
  els.tabs.forEach(function (tab) {
    tab.addEventListener('click', function () {
      if (state.attempt && !state.finished) {
        B.toast('أنهِ الاختبار الحالي أولاً قبل تغيير المادة.', 'info');
        return;
      }
      backToStart();
      setSubject(tab.dataset.quizSubject);
    });
  });

  els.startBtn.addEventListener('click', startQuiz);
  els.nextBtn.addEventListener('click', next);
  els.retryBtn.addEventListener('click', backToStart);

  setSubject(state.subject);
})();
