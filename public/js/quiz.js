(function () {
  'use strict';

  var B = window.Besic;
  var app = document.getElementById('quiz-app');
  if (!B || !app) return;

  var quizId = app.dataset.quizId;
  var passPercent = Number(app.dataset.pass || 50);
  var canSave = app.dataset.saved === '1';

  var startPanel = document.getElementById('quiz-start');
  var stagePanel = document.getElementById('quiz-stage');
  var resultPanel = document.getElementById('quiz-result');
  var beginBtn = document.getElementById('quiz-begin-btn');

  var progressText = document.getElementById('quiz-progress-text');
  var progressFill = document.getElementById('quiz-progress-fill');
  var timerBox = document.getElementById('quiz-timer');
  var timerLabel = timerBox ? timerBox.querySelector('b') : null;
  var questionText = document.getElementById('quiz-question-text');
  var optionsBox = document.getElementById('quiz-options');
  var feedbackBox = document.getElementById('quiz-feedback');
  var nextBtn = document.getElementById('quiz-next-btn');

  var LETTERS = ['أ', 'ب', 'ج', 'د', 'هـ', 'و', 'ز', 'ح'];
  var CIRC = 326.7;

  var state = {
    attemptId: null,
    questions: [],
    index: 0,
    total: 0,
    score: 0,
    answered: false,
    seconds: 0,
    endsAt: 0,
    timerId: null,
    finishing: false,
  };

  function clearTimer() {
    if (state.timerId) {
      clearInterval(state.timerId);
      state.timerId = null;
    }
  }

  function fmtTime(sec) {
    sec = Math.max(0, Math.ceil(sec));
    var m = Math.floor(sec / 60);
    var s = sec % 60;
    return (m < 10 ? '0' : '') + m + ':' + (s < 10 ? '0' : '') + s;
  }

  function tick() {
    var left = (state.endsAt - Date.now()) / 1000;
    if (timerLabel) timerLabel.textContent = fmtTime(left);
    if (timerBox) timerBox.classList.toggle('is-low', left <= 30);
    if (left <= 0) {
      clearTimer();
      finishQuiz(true);
    }
  }

  function startTimer(seconds) {
    state.seconds = seconds;
    state.endsAt = Date.now() + seconds * 1000;
    if (timerLabel) timerLabel.textContent = fmtTime(seconds);
    clearTimer();
    state.timerId = setInterval(tick, 250);
  }

  function setProgress() {
    if (progressText) progressText.textContent = 'السؤال ' + (state.index + 1) + ' من ' + state.total;
    if (progressFill) {
      var pct = state.total ? Math.round((state.index / state.total) * 100) : 0;
      progressFill.style.width = pct + '%';
    }
  }

  function renderQuestion() {
    var q = state.questions[state.index];
    if (!q) return;
    state.answered = false;

    setProgress();
    if (questionText) questionText.textContent = q.question;
    if (feedbackBox) {
      feedbackBox.hidden = true;
      feedbackBox.className = 'quiz-feedback';
      feedbackBox.innerHTML = '';
    }
    if (nextBtn) {
      nextBtn.hidden = true;
      nextBtn.disabled = false;
      var isLast = state.index === state.total - 1;
      nextBtn.innerHTML = '';
      nextBtn.appendChild(document.createTextNode(isLast ? 'عرض النتيجة' : 'السؤال التالي'));
      var icon = B.svgIcon('arrow-left');
      icon.classList.add('icon-sm');
      nextBtn.appendChild(icon);
    }

    if (optionsBox) {
      optionsBox.innerHTML = '';
      q.options.forEach(function (opt, i) {
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'quiz-option';
        btn.dataset.index = String(i);

        var letter = document.createElement('span');
        letter.className = 'opt-letter';
        letter.textContent = LETTERS[i] || String(i + 1);

        var text = document.createElement('span');
        text.className = 'opt-text';
        text.textContent = opt;

        btn.appendChild(letter);
        btn.appendChild(text);
        btn.addEventListener('click', function () { pickAnswer(i); });
        optionsBox.appendChild(btn);
      });
    }
  }

  function markAnswered(choice, correctIndex) {
    if (!optionsBox) return;
    var buttons = optionsBox.querySelectorAll('.quiz-option');
    buttons.forEach(function (btn) {
      var idx = Number(btn.dataset.index);
      btn.disabled = true;
      if (idx === correctIndex) btn.classList.add('is-correct');
      else if (idx === choice) btn.classList.add('is-wrong');
      else btn.classList.add('is-dim');
    });
  }

  async function pickAnswer(choice) {
    if (state.answered || state.finishing) return;
    state.answered = true;

    var buttons = optionsBox ? optionsBox.querySelectorAll('.quiz-option') : [];
    buttons.forEach(function (btn) { btn.disabled = true; });
    if (buttons[choice]) buttons[choice].classList.add('is-picked');

    var q = state.questions[state.index];
    var res;
    try {
      res = await B.api('/api/quiz/' + encodeURIComponent(state.attemptId) + '/answer', {
        body: { questionId: q.id, choice: choice },
      });
    } catch (err) {
      state.answered = false;
      buttons.forEach(function (btn) { btn.disabled = false; });
      if (buttons[choice]) buttons[choice].classList.remove('is-picked');
      if (err.code === 'FINISHED') return finishQuiz(true);
      B.toast(err.message, 'error');
      return;
    }

    if (res && res.expired) {
      clearTimer();
      return showResult(res.result || {});
    }

    state.score = Number(res.score) || 0;
    markAnswered(choice, Number(res.correctIndex));

    if (feedbackBox) {
      feedbackBox.hidden = false;
      feedbackBox.className = 'quiz-feedback ' + (res.correct ? 'is-correct' : 'is-wrong');
      feedbackBox.innerHTML = '';
      var head = document.createElement('b');
      head.textContent = res.correct ? 'إجابة صحيحة ✓' : 'إجابة خاطئة ✗';
      feedbackBox.appendChild(head);
      if (res.explanation) {
        var span = document.createElement('span');
        span.textContent = res.explanation;
        feedbackBox.appendChild(span);
      }
    }

    if (nextBtn) {
      nextBtn.hidden = false;
      nextBtn.focus();
    }
  }

  function nextQuestion() {
    if (!state.answered || state.finishing) return;
    if (state.index >= state.total - 1) {
      finishQuiz(false);
      return;
    }
    state.index += 1;
    renderQuestion();
  }

  async function finishQuiz(auto) {
    if (state.finishing) return;
    state.finishing = true;
    clearTimer();
    if (nextBtn) nextBtn.disabled = true;

    try {
      var res = await B.api('/api/quiz/' + encodeURIComponent(state.attemptId) + '/finish', { body: {} });
      showResult(res.result || {});
    } catch (err) {
      state.finishing = false;
      if (nextBtn) nextBtn.disabled = false;
      B.toast(err.message || 'تعذر إنهاء المحاكي، حاول مجدداً.', 'error');
    }
  }

  function showResult(result) {
    clearTimer();
    if (stagePanel) stagePanel.hidden = true;
    if (startPanel) startPanel.hidden = true;
    if (resultPanel) resultPanel.hidden = false;

    var percent = Number(result.percent) || 0;
    var passed = percent >= passPercent;
    var score = Number(result.score) || 0;
    var total = Number(result.total) || state.total || 0;

    var ring = document.getElementById('result-ring');
    var ringFg = document.getElementById('result-ring-fg');
    var percentEl = document.getElementById('result-percent');
    var titleEl = document.getElementById('result-title');
    var badgeEl = document.getElementById('result-badge');
    var scoreEl = document.getElementById('result-score');
    var totalEl = document.getElementById('result-total');
    var statusEl = document.getElementById('result-status');
    var savedEl = document.getElementById('result-saved');

    if (ring) {
      ring.classList.toggle('is-pass', passed);
      ring.classList.toggle('is-fail', !passed);
    }
    if (scoreEl) scoreEl.textContent = String(score);
    if (totalEl) totalEl.textContent = String(total);
    if (statusEl) statusEl.textContent = passed ? 'ناجح' : 'لم تنجح';
    if (titleEl) titleEl.textContent = passed ? 'أحسنت! اجتزت المحاكي' : 'لم تجتز المحاكي هذه المرة';
    if (badgeEl) {
      badgeEl.className = 'result-badge ' + (passed ? 'is-pass' : 'is-fail');
      badgeEl.textContent = result.badge || (passed ? 'نتيجة ممتازة' : 'راجع الشروحات وحاول مجدداً');
    }
    if (savedEl) savedEl.hidden = !(result.saved && canSave);

    /* ring animation + counter */
    var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    var targetOffset = CIRC * (1 - Math.max(0, Math.min(100, percent)) / 100);
    if (ringFg) {
      ringFg.style.strokeDasharray = String(CIRC);
      ringFg.style.strokeDashoffset = String(CIRC);
      if (reduce) {
        ringFg.style.strokeDashoffset = String(targetOffset);
      } else {
        requestAnimationFrame(function () {
          requestAnimationFrame(function () {
            ringFg.style.strokeDashoffset = String(targetOffset);
          });
        });
      }
    }
    if (percentEl) {
      if (reduce) {
        percentEl.textContent = percent + '%';
      } else {
        var started = null;
        var dur = 1000;
        var step = function (ts) {
          if (!started) started = ts;
          var p = Math.min((ts - started) / dur, 1);
          var eased = 1 - Math.pow(1 - p, 3);
          percentEl.textContent = Math.round(percent * eased) + '%';
          if (p < 1) requestAnimationFrame(step);
          else percentEl.textContent = percent + '%';
        };
        requestAnimationFrame(step);
      }
    }

    try { resultPanel.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'center' }); } catch (e) {}
  }

  async function begin() {
    if (beginBtn) B.setLoading(beginBtn, true);
    try {
      var data = await B.api('/api/quiz/start', { body: { quizId: quizId } });
      state.attemptId = data.attemptId;
      state.questions = data.questions || [];
      state.total = Number(data.total) || state.questions.length;
      state.index = 0;
      state.score = 0;
      state.finishing = false;

      if (startPanel) startPanel.hidden = true;
      if (resultPanel) resultPanel.hidden = true;
      if (stagePanel) stagePanel.hidden = false;

      startTimer(Number(data.seconds) || 600);
      renderQuestion();
    } catch (err) {
      B.toast(err.message || 'تعذر بدء المحاكي.', 'error');
    } finally {
      if (beginBtn) B.setLoading(beginBtn, false);
    }
  }

  if (beginBtn) beginBtn.addEventListener('click', begin);
  if (nextBtn) nextBtn.addEventListener('click', nextQuestion);

  /* اختصارات لوحة المفاتيح: 1-8 لاختيار الإجابة، Enter للسؤال التالي */
  document.addEventListener('keydown', function (e) {
    if (stagePanel && stagePanel.hidden) return;
    if (e.key === 'Enter' && state.answered && nextBtn && !nextBtn.hidden) {
      e.preventDefault();
      nextQuestion();
      return;
    }
    var n = parseInt(e.key, 10);
    if (!state.answered && n >= 1 && n <= 8) {
      var btn = optionsBox ? optionsBox.querySelector('.quiz-option[data-index="' + (n - 1) + '"]') : null;
      if (btn) btn.click();
    }
  });

  /* تحذير عند مغادرة الصفحة أثناء محاولة جارية */
  window.addEventListener('beforeunload', function (e) {
    if (state.attemptId && !state.finishing && resultPanel && resultPanel.hidden) {
      e.preventDefault();
      e.returnValue = '';
    }
  });
})();
