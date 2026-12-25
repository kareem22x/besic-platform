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
     رد نداء Telegram Login Widget (تسجيل الدخول أو الربط)
     التوقيع يُتحقق منه على الخادم، و state يُطابق كوكي httpOnly
     ============================================================ */
  window.onTelegramAuth = async function (user) {
    var state = B.getMeta('tg-state');
    var next = B.getMeta('tg-next') || '/account';
    var errEl = document.getElementById('tg-error') || document.getElementById('tg-link-error');
    hideError(errEl);
    try {
      var payload = Object.assign({}, user, { state: state, next: next });
      var data = await B.api('/api/auth/telegram', { method: 'POST', body: payload });
      B.toast('تم التحقق من حساب تلجرام بنجاح.', 'success');
      window.location.href = data.redirect || '/account';
    } catch (err) {
      if (errEl) showError(errEl, err.message);
      else B.toast(err.message, 'error');
    }
  };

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
