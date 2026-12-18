'use strict';
(() => {
  if (document.getElementById('mfaBegin')) return initialize(document);
  const buttons = document.querySelectorAll('[data-mfa-open]');
  let panel;
  function close() {
    panel?.cleanup();
    panel?.remove();
    panel = null;
  }
  async function open(button) {
    close();
    const menu = button.closest('.account-dropdown');
    const trigger = menu?.parentElement.querySelector('button[aria-expanded]');
    if (menu) {
      menu.hidden = true;
      trigger?.setAttribute('aria-expanded','false');
    }
    const disclosure = button.closest('details');
    const summary = disclosure?.querySelector(':scope > summary');
    if (summary?.getClientRects().length) disclosure.open = false;
    const host = panel = document.createElement('section');
    host.setAttribute('aria-label','Two-step verification');
    host.dataset.mfaPanel = '';
    host.tabIndex = -1;
    const header = document.querySelector('header.parent-head, header.student-header');
    if (header) header.after(host);
    else (document.querySelector('#principalContent, .content-wrap') || document.body).prepend(host);
    const root = host.attachShadow({mode:'open'});
    const back = document.createElement('button');
    back.type = 'button';
    back.id = 'mfaBack';
    back.className = 'secondary-action';
    back.textContent = 'Close settings';
    back.onclick = () => {
      close();
      const returnFocus = summary && !disclosure.open ? summary : trigger || button;
      returnFocus.focus();
    };
    const message = document.createElement('p');
    message.setAttribute('role','status');
    message.textContent = 'Opening two-step verification…';
    root.append(back,message);
    host.focus();
    host.scrollIntoView({block:'center'});
    const theme = () => {
      const data = document.documentElement.dataset;
      host.dataset.theme = data.uiTheme || data.theme || document.body.dataset.theme || 'system';
    };
    theme();
    const observer = new MutationObserver(theme);
    observer.observe(document.documentElement,{attributes:true,attributeFilter:['data-ui-theme','data-theme']});
    observer.observe(document.body,{attributes:true,attributeFilter:['data-theme']});
    host.cleanup = () => observer.disconnect();
    try {
      if (!navigator.onLine) throw Error();
      const response = await fetch('/account-authenticator.html',{cache:'no-store'});
      if (!response.ok) throw Error();
      const template = new DOMParser().parseFromString(await response.text(),'text/html');
      if (host !== panel) return;
      const page = template.querySelector('.security-page');
      if (!page) throw Error();
      const style = document.createElement('link');
      style.rel = 'stylesheet';
      style.href = '/account-authenticator.css?v=3';
      page.prepend(back);
      root.replaceChildren(style,page);
      initialize(root);
      host.scrollIntoView({block:'start'});
    } catch {
      message.textContent = 'Connect to Attendigo to manage two-step verification. Your offline settings haven’t changed.';
    }
  }
  window.AttendigoAuthenticator = Object.freeze({open});
  buttons.forEach(button => button.addEventListener('click', event => {
    event.preventDefault();
    open(button);
  }));
  window.addEventListener('pagehide',close);
  document.addEventListener('click', event => {
    if (panel && event.target.closest('[data-section], [data-page], [data-view], #principalOpenHelp, #logoutButton, #studentLogout')) close();
  },true);

  function initialize(root) {
    const el = id => root.getElementById(id);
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
      begin.reset();
      pending = null;
      el('mfaQr').removeAttribute('src');
      confirm.reset();
      confirm.hidden = true;
      el('mfaManualKey').textContent = '';
      el('mfaRecoveryCodes').replaceChildren();
      begin.hidden = false;
    }

    async function load() {
      const {user} = await request('/api/auth/me');
      if (!['SUPER_ADMIN','SCHOOL_ADMIN','PRINCIPAL','DEPARTMENT_HEAD','TEACHER','PARENT','STUDENT','GATE_KEEPER'].includes(user?.role)) {
        showStatus('Two-step sign-in setup is unavailable for this account.');
        return;
      }
      if (root === document) {
        useAccountTheme(user);
        el('mfaBack').href = ({PRINCIPAL:'/principal.html',STUDENT:'/student-portal.html',PARENT:'/parent-portal.html'})[user.role] || '/portal.html';
        el('mfaBack').textContent = 'Back to workspace';
      }
      if (user.role === 'STUDENT') el('mfaSignIn').href = '/portal-login.html?mode=student';
      prefix = '/api/auth/' + (user.role === 'SUPER_ADMIN' ? 'platform' : 'school') + '/mfa';
      if (user.role === 'SUPER_ADMIN') el('mfaSignIn').href = '/portal-login.html?mode=platform';
      const result = await request(prefix);
      if (!result.available) {
        showStatus('Authenticator setup is unavailable. Contact your Attendigo operator.', true);
        return;
      }
      document.querySelectorAll('[data-mfa-state]').forEach(badge => {
        badge.textContent = result.enrolled ? 'On' : 'Off';
      });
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
        if (!begin.isConnected) return;
        pending = result.pending;
        el('mfaQr').src = result.qr;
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
        document.querySelectorAll('[data-mfa-state]').forEach(badge => { badge.textContent = 'On'; });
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
    if (root === document) {
      window.addEventListener('pagehide', () => { reset(); begin.hidden = true; });
      window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
    }
    load().catch(error => showStatus(error.message, true));
  }
})();
