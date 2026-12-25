(function () {
  'use strict';
  var B = window.Besic;
  if (!B) return;

  function showError(el, msg) {
    if (!el) return;
    el.textContent = msg;
    el.hidden = false;
  }
  function hideError(el) {
    if (!el) return;
    el.hidden = true;
    el.textContent = '';
  }
  function digitsOnly(input, max) {
    input.addEventListener('input', function () {
      input.value = input.value.replace(/\D/g, '').slice(0, max);
    });
  }
  function phoneOnly(input) {
    input.addEventListener('input', function () {
      input.value = input.value.replace(/[^\d+\s-]/g, '').slice(0, 14);
    });
  }

  /* ============================================================
     الدخول عبر تلجرام (رابط البوت: t.me/<bot>?start=<token>)
     ينشئ الخادم طلباً، يُفتح تلجرام، ثم نستعلم عن الحالة حتى التأكيد
     ============================================================ */
  var tgBtn = document.getElementById('tg-login-btn') || document.getElementById('tg-link-btn');
  if (tgBtn) {
    var tgErr = document.getElementById('tg-error') || document.getElementById('tg-link-error');
    var tgWaiting = document.getElementById('tg-waiting');
    var tgOpen = document.getElementById('tg-open-link');
    var tgCancel = document.getElementById('tg-cancel-btn');
    var tgNext = B.getMeta('tg-next') || '/account';
    var tgToken = null;
    var tgDeadline = 0;
    var tgTimer = null;
    var tgBusy = false;
    var tgPollMs = 2000;

    function tgStop() {
      if (tgTimer) clearInterval(tgTimer);
      tgTimer = null;
      tgToken = null;
      tgBusy = false;
      if (tgWaiting) tgWaiting.hidden = true;
      tgBtn.hidden = false;
    }

    async function tgPoll() {
      if (!tgToken || tgBusy) return;
      if (Date.now() > tgDeadline) {
        tgStop();
        showError(tgErr, 'انتهت صلاحية الرابط (10 دقائق). اضغط الزر لإعادة المحاولة.');
        return;
      }
      tgBusy = true;
      try {
        var data = await B.api('/api/auth/telegram/status', { method: 'POST', body: { token: tgToken, next: tgNext } });
        tgBusy = false;
        if (data.status === 'pending') return;

        tgStop();
        if (data.linked) {
          B.toast('تم ربط حساب تلجرام بحسابك بنجاح.', 'success');
          window.location.href = data.redirect || '/account?linked=telegram';
        } else {
          B.toast('تم تسجيل الدخول عبر تلجرام بنجاح.', 'success');
          window.location.href = data.redirect || tgNext || '/account';
        }
      } catch (err) {
        tgBusy = false;
        if (err.code === 'TG_EXPIRED' || err.code === 'TG_USED') {
          tgStop();
          showError(tgErr, err.message);
        }
        // Any other failure (network hiccup / 5xx) → keep polling until the deadline.
      }
    }

    tgBtn.addEventListener('click', async function () {
      hideError(tgErr);
      B.setLoading(tgBtn, true);
      try {
        var data = await B.api('/api/auth/telegram/start', { method: 'POST', body: {} });
        tgToken = data.token;
        tgDeadline = Date.now() + (data.expiresIn || 600) * 1000;
        tgBtn.hidden = true;
        if (tgWaiting) tgWaiting.hidden = false;
        if (tgOpen) tgOpen.href = data.url;
        if (tgCancel) tgCancel.focus();
        try {
          window.open(data.url, '_blank', 'noopener');
        } catch (e) {}
        if (tgTimer) clearInterval(tgTimer);
        tgTimer = setInterval(tgPoll, tgPollMs);
        tgPoll();
      } catch (err) {
        showError(tgErr, err.message);
      } finally {
        B.setLoading(tgBtn, false);
      }
    });

    if (tgCancel) {
      tgCancel.addEventListener('click', function () {
        tgStop();
        hideError(tgErr);
        tgBtn.focus();
      });
    }
  }

  /* ============================================================
     تسجيل الدخول برقم الجوال السعودي + رمز التحقق
     ============================================================ */
  var step1 = document.getElementById('phone-step-1');
  if (step1) {
    var step2 = document.getElementById('phone-step-2');
    var nameInput = document.getElementById('login-name');
    var phoneInput = document.getElementById('login-phone');
    var phoneErr = document.getElementById('phone-error');
    var otpErr = document.getElementById('otp-error');
    var otpInput = document.getElementById('otp-code');
    var reqBtn = document.getElementById('otp-request-btn');
    var verBtn = document.getElementById('otp-verify-btn');
    var resendBtn = document.getElementById('otp-resend-btn');
    var changeBtn = document.getElementById('otp-change-phone');
    var phoneDisplay = document.getElementById('otp-phone-display');
    var devBox = document.getElementById('dev-otp-box');
    var devCode = document.getElementById('dev-otp-code');
    var next = B.getMeta('tg-next') || '/account';
    var pending = null;
    var resendTimer = null;

    phoneOnly(phoneInput);
    digitsOnly(otpInput, 6);

    function startResendCountdown(seconds) {
      clearInterval(resendTimer);
      var left = seconds;
      resendBtn.disabled = true;
      resendBtn.textContent = 'إعادة الإرسال بعد ' + left + ' ث';
      resendTimer = setInterval(function () {
        left -= 1;
        if (left <= 0) {
          clearInterval(resendTimer);
          resendBtn.disabled = false;
          resendBtn.textContent = 'إعادة إرسال الرمز';
        } else {
          resendBtn.textContent = 'إعادة الإرسال بعد ' + left + ' ث';
        }
      }, 1000);
    }

    async function requestOtp(isResend) {
      hideError(phoneErr);
      hideError(otpErr);
      var phone = phoneInput.value.trim();
      var name = nameInput.value.trim();

      if (!phone) {
        showError(phoneErr, 'أدخل رقم الجوال أولاً.');
        phoneInput.focus();
        return;
      }

      if (isResend) {
        resendBtn.disabled = true;
        resendBtn.textContent = 'جاري الإرسال...';
      } else {
        B.setLoading(reqBtn, true);
      }

      try {
        var data = await B.api('/api/auth/otp/request', { method: 'POST', body: { phone: phone, name: name } });
        pending = { phone: phone, name: name };
        phoneDisplay.textContent = data.phone;
        step1.hidden = true;
        step2.hidden = false;
        otpInput.value = '';
        otpInput.focus();
        if (data.devCode) {
          devCode.textContent = data.devCode;
          devBox.hidden = false;
        } else {
          devBox.hidden = true;
        }
        startResendCountdown(data.resendAfter || 60);
        if (isResend) B.toast('تم إرسال رمز تحقق جديد.', 'success');
      } catch (err) {
        if (isResend) {
          showError(otpErr, err.message);
          resendBtn.disabled = false;
          resendBtn.textContent = 'إعادة إرسال الرمز';
        } else {
          showError(phoneErr, err.message);
        }
      } finally {
        B.setLoading(reqBtn, false);
      }
    }

    step1.addEventListener('submit', function (e) {
      e.preventDefault();
      requestOtp(false);
    });

    step2.addEventListener('submit', async function (e) {
      e.preventDefault();
      hideError(otpErr);
      var code = otpInput.value.replace(/\D/g, '');
      if (code.length !== 6) {
        showError(otpErr, 'أدخل رمز التحقق المكوّن من 6 أرقام.');
        otpInput.focus();
        return;
      }
      B.setLoading(verBtn, true);
      try {
        var data = await B.api('/api/auth/otp/verify', {
          method: 'POST',
          body: { phone: pending.phone, code: code, name: pending.name, next: next },
        });
        B.toast('تم تسجيل الدخول بنجاح.', 'success');
        window.location.href = data.redirect || next || '/account';
      } catch (err) {
        showError(otpErr, err.message);
        if (err.code === 'OTP_EXPIRED' || err.code === 'OTP_LOCKED' || err.code === 'OTP_MISSING') {
          resendBtn.disabled = false;
          resendBtn.textContent = 'إعادة إرسال الرمز';
        }
      } finally {
        B.setLoading(verBtn, false);
      }
    });

    resendBtn.addEventListener('click', function () { requestOtp(true); });

    changeBtn.addEventListener('click', function () {
      clearInterval(resendTimer);
      step2.hidden = true;
      step1.hidden = false;
      hideError(otpErr);
      phoneInput.focus();
    });
  }

  /* ============================================================
     ربط رقم الجوال بحساب مسجل (صفحة الحساب)
     ============================================================ */
  var linkForm = document.getElementById('link-phone-form');
  if (linkForm) {
    var linkInput = document.getElementById('link-phone-input');
    var linkCode = document.getElementById('link-phone-code');
    var linkErr = document.getElementById('link-phone-error');
    var linkDev = document.getElementById('link-dev-otp');
    var linkDevCode = document.getElementById('link-dev-code');
    var verifyRow = document.getElementById('link-phone-verify-row');
    var linkBtn = document.getElementById('link-phone-btn');
    var linkHint = document.getElementById('link-phone-hint');
    var linkBtnLabel = linkBtn.querySelector('.btn-label');

    phoneOnly(linkInput);
    digitsOnly(linkCode, 6);

    async function requestLinkCode() {
      hideError(linkErr);
      var phone = linkInput.value.trim();
      if (!phone) {
        showError(linkErr, 'أدخل رقم الجوال أولاً.');
        linkInput.focus();
        return;
      }
      B.setLoading(linkBtn, true);
      try {
        var data = await B.api('/api/auth/otp/request', { method: 'POST', body: { phone: phone } });
        linkInput.readOnly = true;
        verifyRow.hidden = false;
        if (data.devCode) {
          linkDevCode.textContent = data.devCode;
          linkDev.hidden = false;
        } else {
          linkDev.hidden = true;
        }
        linkHint.textContent = 'أدخل الرمز المرسل إلى ' + data.phone + ' ثم اضغط «تأكيد الربط».';
        linkBtnLabel.textContent = 'إعادة إرسال الرمز';
        linkCode.focus();
        B.toast('تم إرسال رمز التحقق.', 'success');
      } catch (err) {
        showError(linkErr, err.message);
      } finally {
        B.setLoading(linkBtn, false);
      }
    }

    linkForm.addEventListener('submit', async function (e) {
      e.preventDefault();
      var submitter = e.submitter;
      if (!submitter || submitter === linkBtn) {
        requestLinkCode();
        return;
      }

      hideError(linkErr);
      var code = linkCode.value.replace(/\D/g, '');
      if (code.length !== 6) {
        showError(linkErr, 'أدخل رمز التحقق المكوّن من 6 أرقام.');
        linkCode.focus();
        return;
      }

      B.setLoading(submitter, true);
      try {
        await B.api('/api/auth/otp/verify', {
          method: 'POST',
          body: { phone: linkInput.value.trim(), code: code },
        });
        B.toast('تم ربط رقم الجوال بحسابك بنجاح.', 'success');
        window.location.href = '/account?linked=phone';
      } catch (err) {
        showError(linkErr, err.message);
      } finally {
        B.setLoading(submitter, false);
      }
    });
  }
})();
