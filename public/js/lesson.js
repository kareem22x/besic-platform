(function () {
  'use strict';
  var B = window.Besic;
  if (!B) return;

  /* ================= محاكي جدول قيم الصواب ================= */
  var widget = document.querySelector('[data-truth-widget]');
  if (widget) {
    var state = { p: true, q: false };
    var OPS = [
      { label: 'p ∧ q', fn: function (p, q) { return p && q; } },
      { label: 'p ∨ q', fn: function (p, q) { return p || q; } },
      { label: 'p → q', fn: function (p, q) { return !p || q; } },
      { label: 'p ↔ q', fn: function (p, q) { return p === q; } },
    ];

    var el = function (tag, cls, text) {
      var n = document.createElement(tag);
      if (cls) n.className = cls;
      if (text !== undefined) n.textContent = text;
      return n;
    };

    var render = function () {
      widget.textContent = '';

      var controls = el('div', 'truth-controls');
      ['p', 'q'].forEach(function (name) {
        var btn = el('button', 'truth-toggle');
        btn.type = 'button';
        btn.setAttribute('aria-label', 'تغيير قيمة ' + name);
        btn.appendChild(document.createTextNode(name + ' = '));
        btn.appendChild(el('span', 'val ' + (state[name] ? 't' : 'f'), state[name] ? 'T' : 'F'));
        btn.addEventListener('click', function () {
          state[name] = !state[name];
          render();
        });
        controls.appendChild(btn);
      });
      widget.appendChild(controls);

      var out = el('div', 'truth-output');
      OPS.forEach(function (op) {
        var res = op.fn(state.p, state.q);
        var cell = el('div', 'truth-out');
        cell.appendChild(el('span', 'op', op.label));
        cell.appendChild(el('span', 'truth-badge ' + (res ? 'is-true' : 'is-false'), res ? 'T (صائب)' : 'F (خاطئ)'));
        out.appendChild(cell);
      });
      widget.appendChild(out);

      var hint = el('p', 'truth-hint');
      hint.appendChild(B.svgIcon('info'));
      hint.appendChild(document.createTextNode(' اضغط على p أو q لتغيير قيمتهما، وشاهد نتيجة كل عملية تتغير فوراً.'));
      widget.appendChild(hint);
    };

    render();
  }

  /* ================= زر إكمال الدرس (يُحفظ في قاعدة البيانات) ================= */
  var completeBtn = document.querySelector('[data-complete-lesson]');
  if (completeBtn) {
    completeBtn.addEventListener('click', async function () {
      if (completeBtn.classList.contains('is-loading')) return;
      var slug = completeBtn.getAttribute('data-complete-lesson');
      var isDone = completeBtn.getAttribute('data-completed') === '1';

      B.setLoading(completeBtn, true);
      try {
        var data = await B.api('/api/progress/' + encodeURIComponent(slug), {
          method: 'POST',
          body: { completed: !isDone },
        });
        var nowDone = Boolean(data.completed);
        completeBtn.setAttribute('data-completed', nowDone ? '1' : '0');
        completeBtn.classList.toggle('btn-success', !nowDone);
        completeBtn.classList.toggle('btn-outline', nowDone);
        var label = completeBtn.querySelector('[data-complete-label]');
        if (label) label.textContent = nowDone ? 'تم إكمال الدرس ✓' : 'تم فهم الدرس';

        var row = document.querySelector('.aside-progress-row .value');
        if (row) row.textContent = data.done + ' / ' + data.total + ' (' + data.percent + '%)';
        var bar = document.querySelector('.aside-card .progress-track .progress-fill');
        if (bar) bar.style.width = data.percent + '%';

        B.toast(
          nowDone ? 'ممتاز! تم حفظ إنجازك في حسابك.' : 'تم إلغاء علامة الإكمال عن هذا الدرس.',
          nowDone ? 'success' : 'info'
        );
      } catch (err) {
        if (err.status === 401) {
          window.location.href = '/login?next=' + encodeURIComponent(window.location.pathname);
          return;
        }
        B.toast(err.message, 'error');
      } finally {
        B.setLoading(completeBtn, false);
      }
    });
  }
})();
