(function () {
  'use strict';

  var sidebar = document.getElementById('admin-sidebar');
  var overlay = document.querySelector('.admin-overlay');
  var openBtn = document.querySelector('[data-admin-menu]');
  if (!sidebar || !openBtn) return;

  function setOpen(open) {
    sidebar.classList.toggle('is-open', open);
    if (overlay) overlay.classList.toggle('is-open', open);
    openBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    document.body.style.overflow = open && window.innerWidth <= 900 ? 'hidden' : '';
  }

  openBtn.addEventListener('click', function () {
    setOpen(!sidebar.classList.contains('is-open'));
  });

  if (overlay) {
    overlay.addEventListener('click', function () { setOpen(false); });
  }

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') setOpen(false);
  });

  window.addEventListener('resize', function () {
    if (window.innerWidth > 900) setOpen(false);
  });

  /* إغلاق القائمة عند الضغط على رابط داخلها في الجوال */
  sidebar.addEventListener('click', function (e) {
    var link = e.target.closest('a.admin-link, a.admin-side-link');
    if (link && window.innerWidth <= 900) setOpen(false);
  });
})();
