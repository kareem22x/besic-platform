(function () {
  'use strict';
  var B = window.Besic;
  var table = document.getElementById('admin-orders-table');
  if (!B || !table) return;

  table.addEventListener('click', async function (e) {
    var btn = e.target.closest('[data-order-action]');
    if (!btn || btn.disabled) return;

    var action = btn.dataset.orderAction;
    var id = btn.dataset.orderId;
    var approve = action === 'approve';
    var ok = window.confirm(
      approve
        ? 'تأكيد تفعيل الباقة لهذا الطالب لمدة 180 يوماً؟ تأكد من استلام الدفع أولاً.'
        : 'تأكيد رفض هذا الطلب؟'
    );
    if (!ok) return;

    var row = btn.closest('tr');
    row.querySelectorAll('button').forEach(function (b) { b.disabled = true; });

    try {
      await B.api('/api/admin/orders/' + encodeURIComponent(id), { method: 'POST', body: { action: action } });
      B.toast(approve ? 'تم تفعيل الباقة بنجاح.' : 'تم رفض الطلب.', 'success');
      row.remove();
      setTimeout(function () { window.location.reload(); }, 700);
    } catch (err) {
      B.toast(err.message, 'error');
      row.querySelectorAll('button').forEach(function (b) { b.disabled = false; });
    }
  });
})();
