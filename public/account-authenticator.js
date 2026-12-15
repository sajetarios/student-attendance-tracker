'use strict';
(() => {
  const el = id => document.getElementById(id);
  const begin = el('mfaBegin');
  const confirm = el('mfaConfirm');
  const status = el('mfaStatus');
  let prefix, pending;

  function showStatus(message, error = false) {
    status.toggleAttribute('data-error', error);
    status.textContent = message;
  }

  function useAccountTheme(user) {
    try {
      const key = 'attendance-dashboard-appearance:' + (user.schoolId || 'platform') + ':' + user.userId;
      const choice = user.role === 'PRINCIPAL'
        ? localStorage.getItem('attendigo.principal.theme')
        : localStorage.getItem(key);
      document.documentElement.dataset.theme = ['light', 'dark', 'system'].includes(choice) ? choice : 'light';
    } catch {}
  }

  async function request(url, body) {
    const response = await fetch(url, {
      cache:'no-store', credentials:'same-origin',
      ...(body && {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body)})
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data) {
      const message = url === '/api/auth/me' && response.status === 401
        ? 'Sign in to manage your authenticator.'
        : data?.error || 'Account security is unavailable. Check your connection and try again.';
      throw Error(message);
    }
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
      showStatus('Two-step sign-in setup is reserved for eligible staff and administrator accounts.');
      return;
    }
    useAccountTheme(user);
    el('mfaBack').href = user.role === 'PRINCIPAL' ? '/principal.html' : '/portal.html';
    el('mfaBack').textContent = 'Back to workspace';
    prefix = '/api/auth/' + (user.role === 'SUPER_ADMIN' ? 'platform' : 'school') + '/mfa';
    if (user.role === 'SUPER_ADMIN') el('mfaSignIn').href = '/portal-login.html?mode=platform';
    const result = await request(prefix);
    if (!result.available) {
      showStatus('Authenticator setup is unavailable. Contact your Attendigo operator.', true);
      return;
    }
    showStatus(result.enrolled
      ? `Two-step sign-in is active. Unused recovery codes: ${result.recoveryCodesRemaining}. Replacing your authenticator requires a recent sign-in with a second factor.`
      : 'Two-step sign-in is available for your account.');
    el('mfaBeginButton').textContent = result.enrolled ? 'Replace authenticator' : 'Start setup';
    el('mfaSetupTitle').textContent = result.enrolled ? 'Add Attendigo to your new authenticator' : 'Add Attendigo to your authenticator';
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
      showStatus('Setup started. Complete the steps below to activate your authenticator.');
      el('mfaSetupTitle').focus();
    } catch (error) { showStatus(error.message, true); }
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
      showStatus('Two-step sign-in is active. Wait for a fresh code in your authenticator before signing in.');
      el('mfaSignIn').focus();
    } catch (error) { showStatus(error.message, true); }
    finally {
      el('mfaCode').value = '';
      el('mfaConfirmPassword').value = '';
      submit.disabled = false;
    }
  });

  el('mfaCancel').addEventListener('click', () => {
    if (confirm.querySelector('button[type=submit]').disabled) return;
    reset();
    showStatus('Setup cancelled.');
    el('mfaPassword').focus();
  });
  load().catch(error => showStatus(error.message, true));
})();
