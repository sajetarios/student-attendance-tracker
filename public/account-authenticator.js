'use strict';
(() => {
  const el = id => document.getElementById(id);
  const begin = el('mfaBegin');
  const confirm = el('mfaConfirm');
  const status = el('mfaStatus');
  let prefix, pending;

  async function request(url, body) {
    const response = await fetch(url, {
      cache:'no-store', credentials:'same-origin',
      ...(body && {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body)})
    });
    const data = await response.json();
    if (!response.ok) throw Error(data.error || 'Account security is unavailable.');
    return data;
  }

  function reset() {
    pending = null;
    confirm.reset();
    confirm.hidden = true;
    el('mfaManualKey').textContent = '';
    el('mfaRecoveryCodes').replaceChildren();
    begin.hidden = false;
  }

  async function load() {
    const {user} = await request('/api/auth/me');
    if (!['SUPER_ADMIN','SCHOOL_ADMIN','PRINCIPAL','DEPARTMENT_HEAD'].includes(user?.role)) {
      status.textContent = 'Two-step sign-in setup is reserved for privileged accounts.';
      return;
    }
    el('mfaBack').href = user.role === 'PRINCIPAL' ? '/principal.html' : '/portal.html';
    el('mfaBack').textContent = 'Back to workspace';
    prefix = '/api/auth/' + (user.role === 'SUPER_ADMIN' ? 'platform' : 'school') + '/mfa';
    const result = await request(prefix);
    if (!result.available) {
      status.textContent = 'Authenticator setup is unavailable. Contact your AttendiGo operator.';
      return;
    }
    status.textContent = result.enrolled
      ? `Two-step sign-in is active. Unused recovery codes: ${result.recoveryCodesRemaining}. Sign in again before replacing your authenticator.`
      : 'Two-step sign-in is available for your account.';
    begin.hidden = false;
  }

  begin.addEventListener('submit', async event => {
    event.preventDefault();
    const submit = begin.querySelector('button');
    if (submit.disabled || !prefix) return;
    submit.disabled = true;
    try {
      const result = await request(prefix + '/begin', {currentPassword:el('mfaPassword').value});
      pending = result.pending;
      el('mfaManualKey').textContent = result.manualKey;
      el('mfaRecoveryCodes').replaceChildren(...result.recoveryCodes.map(code => {
        const item = document.createElement('li');
        item.textContent = code;
        return item;
      }));
      begin.hidden = true;
      confirm.hidden = false;
      status.textContent = 'Enter this key in your authenticator and save the recovery codes before activating.';
      el('mfaManualKey').tabIndex = -1;
      el('mfaManualKey').focus();
    } catch (error) { status.textContent = error.message; }
    finally { begin.reset(); submit.disabled = false; }
  });

  confirm.addEventListener('submit', async event => {
    event.preventDefault();
    const submit = confirm.querySelector('button[type=submit]');
    if (submit.disabled || !pending) return;
    submit.disabled = true;
    try {
      await request(prefix + '/confirm', {
        pending, factor:el('mfaCode').value, currentPassword:el('mfaConfirmPassword').value,
        codesSaved:el('mfaCodesSaved').checked
      });
      reset();
      begin.hidden = true;
      el('mfaBack').hidden = true;
      el('mfaSignIn').hidden = false;
      status.textContent = 'Two-step sign-in is active. Wait for a fresh code in your authenticator before signing in.';
      el('mfaSignIn').focus();
    } catch (error) { status.textContent = error.message; }
    finally {
      el('mfaCode').value = '';
      el('mfaConfirmPassword').value = '';
      submit.disabled = false;
    }
  });

  el('mfaCancel').addEventListener('click', () => {
    if (confirm.querySelector('button[type=submit]').disabled) return;
    reset();
    status.textContent = 'Setup cancelled.';
    el('mfaPassword').focus();
  });
  load().catch(error => { status.textContent = error.message; });
})();
