(function () {
  'use strict';
  var B = window.Besic;
  var dialog = document.getElementById('order-dialog');
  if (!B || !dialog) return;

  var confirmStep = document.getElementById('order-step-confirm');
  var doneStep = document.getElementById('order-step-done');
  var nameEl = document.getElementById('order-plan-name');
  var priceEl = document.getElementById('order-plan-price');
  var errorEl = document.getElementById('order-error');
  var confirmBtn = document.getElementById('order-confirm-btn');
  var refEl = document.getElementById('order-ref');
  var noteEl = document.getElementById('order-payment-note');
  var current = null;

  function openDialog(btn) {
    current = {
      code: btn.dataset.orderPlan,
      name: btn.dataset.planName,
      price: btn.dataset.planPrice,
    };
    nameEl.textContent = current.name;
    priceEl.textContent = current.price + ' ريال';
    errorEl.hidden = true;
    errorEl.textContent = '';
    confirmStep.hidden = false;
    doneStep.hidden = true;
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
  }

  function closeDialog() {
    if (typeof dialog.close === 'function') dialog.close();
    else dialog.removeAttribute('open');
  }

  document.querySelectorAll('[data-order-plan]').forEach(function (btn) {
    btn.addEventListener('click', function () { openDialog(btn); });
  });

  dialog.querySelectorAll('[data-dialog-close]').forEach(function (btn) {
    btn.addEventListener('click', closeDialog);
  });

  dialog.addEventListener('click', function (e) {
    if (e.target === dialog) closeDialog();
  });

  confirmBtn.addEventListener('click', async function () {
    if (!current) return;
    errorEl.hidden = true;
    B.setLoading(confirmBtn, true);
    try {
      var data = await B.api('/api/orders', { method: 'POST', body: { planCode: current.code } });
      refEl.textContent = data.order.ref;
      if (data.paymentNote) noteEl.textContent = data.paymentNote;
      confirmStep.hidden = true;
      doneStep.hidden = false;
      B.toast(
        data.existing ? 'لديك طلب قيد المراجعة لهذه الباقة بالفعل.' : 'تم إنشاء طلب الاشتراك بنجاح.',
        'success'
      );
    } catch (err) {
      if (err.status === 401) {
        window.location.href = '/login?next=%2Fpricing';
        return;
      }
      errorEl.textContent = err.message;
      errorEl.hidden = false;
    } finally {
      B.setLoading(confirmBtn, false);
    }
  });
})();
