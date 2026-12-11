(() => {
  'use strict';
  const status = document.getElementById('studentOfflinePageStatus');
  let initializing = null;
  function unprepared(message) {
    window.StudentQrOffline.disable();
    status.textContent = message;
    document.getElementById('studentQrReady').textContent = 'Reconnect and sign in to prepare offline scanning.';
    document.getElementById('studentScanQr').disabled = true;
    for (const id of ['studentQrPendingCount', 'studentQrReviewCount']) {
      const el = document.getElementById(id);
      if (el) el.textContent = '—';
    }
    document.getElementById('studentQrQueueItems').replaceChildren();
    document.getElementById('studentQrQueueStatus').textContent = 'Queue status unavailable until prepared.';
  }
  function rememberVerifiedUser(user, expiresAt) {
    try {
      sessionStorage.setItem('schoolAttendance.user', JSON.stringify(user));
      if (expiresAt) sessionStorage.setItem('schoolAttendance.expiresAt', expiresAt);
    } catch {}
  }
  async function restoreSignedContext() {
    const claims = await window.AttendigoOfflineAuthorizationStore?.authorize?.('STUDENT');
    if (!claims || claims.role !== 'STUDENT') return false;
    const snapshot = await window.AttendigoOfflineSnapshots?.read?.(claims);
    if (!snapshot?.data?.student) return false;
    if (!await window.StudentQrOffline.enableForVerifiedClaims(claims)) return false;
    rememberVerifiedUser({role:'STUDENT', schoolId:claims.schoolId, studentAccountId:claims.accountId}, new Date(claims.expiresAt).toISOString());
    window.StudentClassQrScanner.enable({role:'STUDENT', schoolId:claims.schoolId, studentAccountId:claims.accountId});
    status.textContent = 'Offline ready — scans are saved on this device until the school server verifies them.';
    await window.StudentQrOffline.render();
    return true;
  }
  async function initialize() {
    try {
      if (navigator.onLine === false) throw Error('Offline');
      const controller = typeof AbortController === 'function' ? new AbortController() : null;
      const timer = controller ? setTimeout(() => controller.abort(), 12000) : null;
      let r;
      try { r = await fetch('/api/auth/me', {credentials:'same-origin', cache:'no-store', ...(controller ? {signal:controller.signal} : {})}); }
      finally { if (timer !== null) clearTimeout(timer); }
      if ([401, 403, 428].includes(r.status)) {
        window.AttendigoOfflineAccount?.clear();
        try { await window.AttendigoOfflineAuthorizationStore?.revokeAll?.('STUDENT'); } catch {}
        unprepared('Sign in to your Student Portal online first. Saved scans remain on this device.');
        return;
      }
      if (!r.ok) throw Error('Unavailable');
      const data = await r.json(), user = data.user;
      if (user?.role !== 'STUDENT' || user.mustChangePassword) {
        window.AttendigoOfflineAccount?.record(user, data.expiresAt);
        unprepared('A verified student account with a changed initial password is required.');
        return;
      }
      rememberVerifiedUser(user, data.expiresAt);
      await window.StudentQrOffline.enable(user, data.expiresAt);
      window.StudentClassQrScanner.enable(user);
      status.textContent = 'Online — scan or synchronize pending records.';
      void window.AttendigoOffline?.sync?.();
    } catch {
      try { if (await restoreSignedContext()) return; } catch {}
      if (window.StudentQrOffline.restoreCapture()) {
        window.StudentClassQrScanner.enable();
        status.textContent = 'Offline capture only — reconnect to verify your session and sync.';
        void window.StudentQrOffline.render().catch(() => {});
      } else unprepared('Offline scanning is not prepared or its authorization expired. Reconnect to your Student Portal, or ask your teacher to record attendance.');
    }
  }
  function init() {
    if (!initializing) initializing = initialize().finally(() => { initializing = null; });
    return initializing;
  }
  window.AttendigoOfflineAccount?.watch(() => {
    if (!window.AttendigoOfflineAccount.current('STUDENT')) void init();
  });
  void init();
  window.addEventListener('online', () => { void init(); });
  window.addEventListener('attendigo:connectivity-restored', () => { void init(); });
  window.addEventListener('offline', () => {
    if (window.StudentQrOffline.ready()) status.textContent = 'Offline capture only — reconnect to verify your session and sync.';
  });
})();
