(function () {
  'use strict';

  var root = document.documentElement;

  /* ---------- الوضع الليلي ---------- */
  document.querySelectorAll('[data-theme-toggle]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var isDark = root.getAttribute('data-theme') === 'dark';
      if (isDark) root.removeAttribute('data-theme');
      else root.setAttribute('data-theme', 'dark');
      try {
        localStorage.setItem('besic-theme', isDark ? 'light' : 'dark');
      } catch (e) {}
    });
  });

  /* ---------- قائمة الجوال ---------- */
  var menuBtn = document.querySelector('[data-menu-toggle]');
  var mobileNav = document.getElementById('mobile-nav');
  if (menuBtn && mobileNav) {
    var closeMenu = function () {
      mobileNav.classList.remove('is-open');
      menuBtn.setAttribute('aria-expanded', 'false');
    };
    menuBtn.addEventListener('click', function () {
      var open = mobileNav.classList.toggle('is-open');
      menuBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') closeMenu();
    });
    window.addEventListener('resize', function () {
      if (window.innerWidth > 1080) closeMenu();
    });
  }

  /* ---------- التنبيهات ---------- */
  var stack = document.getElementById('toast-stack');
  var TOAST_ICONS = { info: 'info', success: 'check-circle', error: 'alert' };

  function svgIcon(name) {
    var NS = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('class', 'icon');
    svg.setAttribute('aria-hidden', 'true');
    var use = document.createElementNS(NS, 'use');
    use.setAttribute('href', '#i-' + name);
    svg.appendChild(use);
    return svg;
  }

  function toast(message, type) {
    if (!stack) return;
    type = type || 'info';
    var el = document.createElement('div');
    el.className = 'toast' + (type !== 'info' ? ' is-' + type : '');
    el.setAttribute('role', 'status');
    el.appendChild(svgIcon(TOAST_ICONS[type] || 'info'));
    var span = document.createElement('span');
    span.textContent = message;
    el.appendChild(span);
    stack.appendChild(el);
    setTimeout(function () {
      el.classList.add('is-leaving');
      setTimeout(function () { el.remove(); }, 260);
    }, 3800);
  }

  /* ---------- أدوات مساعدة ---------- */
  function getMeta(name) {
    var m = document.querySelector('meta[name="' + name + '"]');
    return m ? m.content : '';
  }

  async function api(url, options) {
    options = options || {};
    var headers = { Accept: 'application/json' };
    if (options.body !== undefined) headers['Content-Type'] = 'application/json';
    var csrf = getMeta('csrf-token');
    if (csrf) headers['X-CSRF-Token'] = csrf;

    var res;
    try {
      res = await fetch(url, {
        method: options.method || (options.body !== undefined ? 'POST' : 'GET'),
        headers: headers,
        credentials: 'same-origin',
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      });
    } catch (e) {
      var netErr = new Error('تعذر الاتصال بالخادم. تأكد من اتصالك وحاول مجدداً.');
      netErr.status = 0;
      throw netErr;
    }

    var data = null;
    try { data = await res.json(); } catch (e) {}
    if (!res.ok) {
      var error = new Error((data && data.error) || 'حدث خطأ غير متوقع، حاول مرة أخرى.');
      error.status = res.status;
      error.code = data && data.code;
      error.data = data;
      throw error;
    }
    return data;
  }

  function setLoading(btn, loading) {
    if (!btn) return;
    btn.classList.toggle('is-loading', loading);
    btn.disabled = Boolean(loading);
  }

  window.Besic = {
    toast: toast,
    api: api,
    getMeta: getMeta,
    setLoading: setLoading,
    svgIcon: svgIcon,
  };
})();
