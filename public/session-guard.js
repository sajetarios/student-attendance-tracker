/* Revalidate restored pages before displaying account data without flashing an already-verified dashboard. */
(() => {
  const tokenKey = 'schoolAttendance.accessToken';
  const login = '/portal-login.html';
  const studentPage = document.documentElement.dataset.protectedRole === 'STUDENT';
  const initialToken = studentPage ? null : sessionStorage.getItem(tokenKey);
  let checkSequence = 0;
  let checkInFlight = false;
  let validated = false;
  let verifiedUserId = null;
  // Management navigation must be role-scoped before it is first revealed.
  let roleReady = document.documentElement.dataset.protectedRole !== 'STAFF';
  const hide = () => { document.documentElement.style.visibility = 'hidden'; };
  const show = () => {
    if (!validated || !roleReady || window.AttendigoInlineOffline?.active()) return;
    const error = document.getElementById('sessionGuardError');
    if (error) error.remove();
    for (const child of document.body.children) child.style.visibility = '';
    document.documentElement.style.visibility = '';
  };
  const redirect = () => { hide(); window.location.replace(login); };
  hide();

  async function verify({ block = false } = {}) {
    // Block a first visit or browser-history restoration, not every tab-focus check.
    if (window.AttendigoInlineOffline?.active()) return;
    if (block || !validated) hide();
    const token = sessionStorage.getItem(tokenKey);
    if (!studentPage && initialToken && token !== initialToken) { redirect(); return; }
    if (checkInFlight) return;
    const sequence = ++checkSequence;
    checkInFlight = true;
    try {
      const response = await fetch('/api/auth/me', {
        cache: 'no-store',
        credentials: 'same-origin',
        headers: {}
      });
      if (sequence !== checkSequence) return;
      if ([401,403,428].includes(response.status)) {
        window.__attendigoVerifiedSession = null;
        window.AttendigoOfflineAccount?.clear();
        try { await window.AttendigoOfflineLifecycle?.revokeAll?.(); } catch {}
        if (sessionStorage.getItem(tokenKey) === token) {
          for (const key of [tokenKey, 'schoolAttendance.user', 'schoolAttendance.expiresAt']) sessionStorage.removeItem(key);
        }
        redirect();
        return;
      }
      if (!response.ok) throw new Error('Session validation unavailable.');
      const payload = await response.json();
      if (sequence !== checkSequence) return;
      const expected = document.documentElement.dataset.protectedRole;
      const role = payload?.user?.role;
      const nextUserId = payload?.user?.userId || payload?.user?.studentId || null;
      if (verifiedUserId && nextUserId && String(verifiedUserId) !== String(nextUserId)) {
        hide();
        window.location.reload();
        return;
      }
      if (nextUserId) verifiedUserId = nextUserId;
      window.AttendigoOfflineAccount?.record(payload.user,payload.expiresAt);
      window.__attendigoVerifiedSession = { user: payload.user, expiresAt: payload.expiresAt };
      try {
        if (typeof CustomEvent === 'function' && typeof window.dispatchEvent === 'function') {
          window.dispatchEvent(new CustomEvent('attendigo:session-verified', {
            detail: { user: payload.user, expiresAt: payload.expiresAt }
          }));
        }
      } catch {}
      if (!role) { redirect(); return; }
      if ((expected === 'STUDENT' && role !== 'STUDENT') ||
          (expected === 'PARENT' && role !== 'PARENT') ||
          (expected === 'PRINCIPAL' && role !== 'PRINCIPAL') ||
          (expected === 'STAFF' && (role === 'STUDENT' || role === 'PARENT'))) {
        hide();
        window.location.replace(role === 'STUDENT' ? '/student-portal.html' :
          role === 'PARENT' ? '/parent-portal.html' :
          role === 'PRINCIPAL' ? '/principal.html' : '/portal.html');
        return;
      }
      if (!studentPage && initialToken && sessionStorage.getItem(tokenKey) !== initialToken) { redirect(); return; }
      validated = true;
      show();
    } catch (error) {
      if (sequence !== checkSequence) return;
      validated = false;
      hide();
      const showErrorOverlay = () => {
        if (validated || window.AttendigoInlineOffline?.active()) return;
        let overlay = document.getElementById('sessionGuardError');
        if (!overlay) {
          overlay = document.createElement('div');
          overlay.id = 'sessionGuardError';
          overlay.setAttribute('role', 'alert');
          overlay.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:#f8fafc;color:#172338;display:grid;place-content:center;text-align:center;padding:24px;font:16px system-ui';
          overlay.innerHTML = '<strong>Unable to verify your session</strong><p>Connect to the internet and reload this page to continue securely.</p><button type="button" style="padding:10px 20px;cursor:pointer">Retry</button>';
          document.body.appendChild(overlay);
          overlay.querySelector('button').addEventListener('click', () => verify({ block: true }));
        }
        document.documentElement.style.visibility = '';
        for (const child of document.body.children) if (child !== overlay) child.style.visibility = 'hidden';
      };
      // Transport failure is not an authoritative authentication denial.
      // Mount the signed native workspace in the existing document once deferred scripts finish.
      const enterOfflineOrFail = () => {
        if (window.AttendigoInlineOffline) {
          Promise.resolve(window.AttendigoInlineOffline.enter()).catch(showErrorOverlay);
        } else {
          showErrorOverlay();
        }
      };
      if (window.AttendigoInlineOffline) {
        enterOfflineOrFail();
        return;
      }
      if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', enterOfflineOrFail, { once: true });
        return;
      }
      showErrorOverlay();
    } finally {
      if (sequence === checkSequence) checkInFlight = false;
    }
  }

  document.addEventListener('attendigo:portal-ready', () => {
    roleReady = true;
    show();
  });
  window.addEventListener('pagehide', () => {
    window.__attendigoVerifiedSession = null;
    ++checkSequence;
    checkInFlight = false;
    validated = false;
    hide();
  });
  window.addEventListener('pageshow', event => {
    // A history-restored document may belong to an account that already logged out.
    if (event.persisted) { validated = false; hide(); }
    verify({ block: event.persisted || !validated });
  });
  window.addEventListener('online', () => { if (!validated) verify({ block: true }); });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) verify({ block: false });
  });
})();
