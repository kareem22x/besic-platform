(function () {
  'use strict';

  var root = document.documentElement;
  var reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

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

  /* ---------- هيدر عند التمرير ---------- */
  var header = document.getElementById('site-header');
  if (header) {
    var onScroll = function () {
      header.classList.toggle('is-scrolled', window.scrollY > 12);
    };
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
  }

  /* ---------- ظهور العناصر عند التمرير (Reveal) ---------- */
  var revealEls = document.querySelectorAll('.reveal');
  if (revealEls.length) {
    if (reduceMotion || !('IntersectionObserver' in window)) {
      revealEls.forEach(function (el) { el.classList.add('in'); });
    } else {
      var revealObserver = new IntersectionObserver(function (entries) {
        entries.forEach(function (entry) {
          if (entry.isIntersecting) {
            entry.target.classList.add('in');
            revealObserver.unobserve(entry.target);
          }
        });
      }, { threshold: 0.05, rootMargin: '0px 0px -20px 0px' });
      revealEls.forEach(function (el) { revealObserver.observe(el); });
    }
  }

  /* ---------- عدّادات الأرقام ---------- */
  function animateCount(el) {
    var target = parseFloat(el.getAttribute('data-count') || '0');
    if (!isFinite(target)) return;
    var decimals = parseInt(el.getAttribute('data-decimals') || '0', 10) || 0;
    var duration = 1400;
    var start = null;

    function format(val) {
      var fixed = val.toFixed(decimals);
      var parts = fixed.split('.');
      parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',');
      return parts.join('.');
    }

    if (reduceMotion) {
      el.textContent = format(target);
      return;
    }

    function step(ts) {
      if (!start) start = ts;
      var progress = Math.min((ts - start) / duration, 1);
      var eased = 1 - Math.pow(1 - progress, 3);
      el.textContent = format(target * eased);
      if (progress < 1) requestAnimationFrame(step);
      else el.textContent = format(target);
    }
    requestAnimationFrame(step);
  }

  var counters = document.querySelectorAll('[data-count]');
  if (counters.length) {
    if (!('IntersectionObserver' in window)) {
      counters.forEach(animateCount);
    } else {
      var countObserver = new IntersectionObserver(function (entries) {
        entries.forEach(function (entry) {
          if (entry.isIntersecting) {
            animateCount(entry.target);
            countObserver.unobserve(entry.target);
          }
        });
      }, { threshold: 0.4 });
      counters.forEach(function (el) { countObserver.observe(el); });
    }
  }

  /* ---------- تأكيد النماذج (data-confirm) ---------- */
  document.addEventListener('submit', function (e) {
    var form = e.target;
    if (!form || !form.matches || !form.matches('form[data-confirm]')) return;
    var msg = form.getAttribute('data-confirm') || 'هل أنت متأكد؟';
    if (!window.confirm(msg)) {
      e.preventDefault();
      e.stopPropagation();
    }
  }, true);

  /* ---------- شريط الإعلانات ---------- */
  document.querySelectorAll('[data-announce]').forEach(function (el) {
    var id = el.getAttribute('data-announce');
    var key = 'besic-announce-' + id;
    try {
      if (localStorage.getItem(key) === '1') {
        el.remove();
        return;
      }
    } catch (e) {}
    var btn = el.querySelector('[data-announce-close]');
    if (btn) {
      btn.addEventListener('click', function () {
        el.remove();
        try { localStorage.setItem(key, '1'); } catch (e) {}
      });
    }
  });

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
