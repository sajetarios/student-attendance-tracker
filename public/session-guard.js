/* Revalidate restored pages before displaying account data without flashing an
 * already-verified dashboard or replacing the native portal on standby/offline. */
(() => {
  const tokenKey = 'schoolAttendance.accessToken';
  const login = '/portal-login.html';
  const studentPage = document.documentElement.dataset.protectedRole === 'STUDENT';
  const initialToken = studentPage ? null : sessionStorage.getItem(tokenKey);
  let checkSequence = 0;
  let checkInFlight = false;
  let validated = false;
  let offlineAuthorized = false;
  let verifiedUserId = null;
  let visibilityVerifyTimer = null;
  // Management navigation must be role-scoped before it is first revealed.
  let roleReady = document.documentElement.dataset.protectedRole !== 'STAFF';
  const hide = () => { document.documentElement.style.visibility = 'hidden'; };
  const show = () => {
    if ((!validated && !offlineAuthorized) || !roleReady) return;
    const error = document.getElementById('sessionGuardError');
    if (error) error.remove();
    const lock = document.getElementById('attendigoOfflineLockNotice');
    if (lock) lock.remove();
    for (const child of document.body.children) child.style.visibility = '';
    document.documentElement.style.visibility = '';
  };
  const redirect = () => { hide(); window.location.replace(login); };
  hide();

  function showErrorOverlay() {
    if (validated || offlineAuthorized || window.AttendigoInlineOffline?.active()) return;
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
  }

  async function tryNativeOfflineHydration() {
    if (!window.AttendigoInlineOffline?.enter) {
      showErrorOverlay();
      return;
    }
    try {
      const ctx = await Promise.resolve(window.AttendigoInlineOffline.enter());
      if (ctx) {
        offlineAuthorized = true;
        const offlineUid = ctx.user?.userId || ctx.user?.studentId || ctx.claims?.accountId || null;
        if (offlineUid && !verifiedUserId) verifiedUserId = offlineUid;
        show();
      } else {
        offlineAuthorized = false;
        // AttendigoInlineOffline displays the fail-closed lock notice when no valid lease exists.
      }
    } catch {
      offlineAuthorized = false;
      showErrorOverlay();
    }
  }

  async function verify({ block = false, silent = false } = {}) {
    // Block only a first visit or browser-history restoration, never an already-verified live dashboard.
    const alreadyVisible = validated || offlineAuthorized;
    if ((block || !alreadyVisible) && !silent) hide();
    const token = sessionStorage.getItem(tokenKey);
    if (!studentPage && initialToken && token !== initialToken) { redirect(); return; }
    if (checkInFlight) return;
    const sequence = ++checkSequence;
    checkInFlight = true;
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 4500) : null;
    try {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) throw new Error('Device offline');
      const response = await fetch('/api/auth/me', {
        cache: 'no-store',
        credentials: 'same-origin',
        headers: {},
        ...(controller ? { signal: controller.signal } : {})
      });
      if (sequence !== checkSequence) return;
      if ([401, 403, 428].includes(response.status)) {
        validated = false;
        offlineAuthorized = false;
        window.__attendigoVerifiedSession = null;
        window.AttendigoOfflineAccount?.clear();
        try { await window.AttendigoOfflineLifecycle?.revokeAll?.(); } catch {}
        if (sessionStorage.getItem(tokenKey) === token) {
          for (const key of [tokenKey, 'schoolAttendance.user', 'schoolAttendance.expiresAt']) sessionStorage.removeItem(key);
        }
        redirect();
        return;
      }
      if (!response.ok) throw new Error('Session validation unavailable (' + response.status + ').');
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
      window.AttendigoOfflineAccount?.record(payload.user, payload.expiresAt);
      window.__attendigoVerifiedSession = { user: payload.user, expiresAt: payload.expiresAt };
      window.AttendigoInlineOffline?.clearOfflineMode?.();
      window.AttendigoConnectivity?.reportOnlineSuccess?.();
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
      offlineAuthorized = false;
      show();
    } catch {
      if (sequence !== checkSequence) return;
      window.AttendigoConnectivity?.reportTransportFailure?.('SESSION_GUARD');
      // If the native dashboard is ALREADY verified and visible (online session
      // encountering standby, resume, airplane mode, or server outage), NEVER
      // hide or replace it! Preserve the exact native UI and scroll position.
      if (validated && !block) {
        return;
      }
      if (offlineAuthorized && !block) {
        return;
      }
      validated = false;
      hide();
      // Transport failure is not an authoritative authentication denial.
      // Hydrate the native dashboard in-place after cryptographic lease verification.
      if (window.AttendigoInlineOffline) {
        void tryNativeOfflineHydration();
        return;
      }
      if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', () => { void tryNativeOfflineHydration(); }, { once: true });
        return;
      }
      showErrorOverlay();
    } finally {
      if (timer !== null) clearTimeout(timer);
      if (sequence === checkSequence) checkInFlight = false;
    }
  }

  document.addEventListener('attendigo:portal-ready', () => {
    roleReady = true;
    show();
  });
  window.addEventListener('attendigo:native-offline-ready', () => {
    offlineAuthorized = true;
    show();
  });
  window.addEventListener('pagehide', event => {
    window.__attendigoVerifiedSession = null;
    if (event?.persisted) {
      ++checkSequence;
      checkInFlight = false;
      validated = false;
      offlineAuthorized = false;
      hide();
    }
  });
  window.addEventListener('pageshow', event => {
    // A history-restored document may belong to an account that already logged out.
    if (event.persisted) {
      validated = false;
      offlineAuthorized = false;
      hide();
      verify({ block: true });
    } else if (!validated && !offlineAuthorized) {
      verify({ block: true });
    }
  });
  window.addEventListener('attendigo:connectivity-restored', () => {
    void verify({ block: false, silent: true });
  });
  window.addEventListener('online', () => {
    if (!validated) void verify({ block: false, silent: true });
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      if (visibilityVerifyTimer !== null && typeof clearTimeout === 'function') { clearTimeout(visibilityVerifyTimer); visibilityVerifyTimer = null; }
      return;
    }
    // Debounce post-standby revalidation so waking from lock screen does not race
    // mobile radio reconnect or disrupt an already-verified native dashboard.
    if (typeof setTimeout !== 'function') {
      if (typeof navigator === 'undefined' || navigator.onLine !== false) void verify({ block: false, silent: true });
      return;
    }
    if (visibilityVerifyTimer !== null) clearTimeout(visibilityVerifyTimer);
    visibilityVerifyTimer = setTimeout(() => {
      visibilityVerifyTimer = null;
      if (!document.hidden && (typeof navigator === 'undefined' || navigator.onLine !== false)) {
        void verify({ block: false, silent: true });
      }
    }, 700);
    visibilityVerifyTimer?.unref?.();
  });
})();
