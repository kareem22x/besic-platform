(function () {
  'use strict';
  var B = window.Besic;
  var form = document.getElementById('planner-form');
  if (!B || !form) return;

  var daysEl = document.getElementById('plan-days');
  var hoursEl = document.getElementById('plan-hours');
  var output = document.getElementById('plan-output');
  var summary = document.getElementById('plan-summary');
  var note = document.getElementById('plan-saved-note');
  var submit = document.getElementById('plan-submit');

  var ICONS = { math: 'sqrt', physics: 'atom', chemistry: 'flask', biology: 'dna' };

  function render(data) {
    summary.hidden = false;
    summary.textContent = '';
    [
      ['إجمالي ساعات المذاكرة', data.totalHours + ' ساعة'],
      ['نصيب كل مادة', data.perSubjectHours + ' ساعة'],
      ['المدة', data.days + ' يوم'],
      ['يومياً', data.hours + ' ساعات'],
    ].forEach(function (pair) {
      var span = document.createElement('span');
      span.appendChild(document.createTextNode(pair[0] + ': '));
      var b = document.createElement('b');
      b.textContent = pair[1];
      span.appendChild(b);
      summary.appendChild(span);
    });

    output.textContent = '';
    data.plan.forEach(function (p, i) {
      var card = document.createElement('div');
      card.className = 'plan-card';
      card.style.animationDelay = i * 70 + 'ms';
      card.appendChild(B.svgIcon(ICONS[p.key] || 'book'));

      var h = document.createElement('h4');
      h.textContent = p.name;
      card.appendChild(h);

      var hrs = document.createElement('div');
      hrs.className = 'hours';
      hrs.textContent = p.hours + ' ساعة';
      card.appendChild(hrs);

      var tip = document.createElement('p');
      tip.textContent = p.tip;
      card.appendChild(tip);

      output.appendChild(card);
    });

    note.textContent = '';
    if (data.saved) {
      note.className = 'plan-saved-note is-saved';
      note.appendChild(B.svgIcon('check-circle'));
      note.appendChild(document.createTextNode(' تم حفظ الخطة في حسابك.'));
    } else {
      note.className = 'plan-saved-note is-guest';
      note.appendChild(document.createTextNode('سجّل دخولك لحفظ خططك ومتابعتها من حسابك. '));
      var link = document.createElement('a');
      link.className = 'link';
      link.href = '/login?next=%2Fplanner';
      link.textContent = 'تسجيل الدخول';
      note.appendChild(link);
    }
  }

  async function generate() {
    B.setLoading(submit, true);
    try {
      var data = await B.api('/api/planner', {
        method: 'POST',
        body: { days: Number(daysEl.value), hours: Number(hoursEl.value) },
      });
      render(data);
    } catch (err) {
      B.toast(err.message, 'error');
    } finally {
      B.setLoading(submit, false);
    }
  }

  form.addEventListener('submit', function (e) {
    e.preventDefault();
    generate();
  });

  generate();
})();
