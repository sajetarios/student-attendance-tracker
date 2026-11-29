/* Portal lifecycle coordinator for automatic offline authorization, encrypted
 * role-scoped snapshot provisioning, renewal, reachability probing, and atomic
 * browser-wide revocation on sign-out or session invalidation.
 * Never persists bearer tokens and never deletes queued attendance records. */
(() => {
  'use strict';
  const ROLES = new Set(['SCHOOL_ADMIN', 'DEPARTMENT_HEAD', 'PRINCIPAL', 'TEACHER', 'GATE_KEEPER', 'PARENT', 'STUDENT']);
  let lastUser = null;
  let snapshotInFlight = null;
  let persistenceRequested = false;

  async function checkReachability(timeoutMs = 4000) {
    if (navigator.onLine === false) return { ok: false, dbAvailable: false, offline: true };
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
    try {
      const res = await fetch('/api/offline/reachability', {
        credentials: 'same-origin',
        cache: 'no-store',
        ...(controller ? { signal: controller.signal } : {})
      });
      const data = await res.json().catch(() => ({}));
      return { ok: Boolean(res.ok && data.ok), dbAvailable: Boolean(data.dbAvailable), status: res.status, serverTime: data.serverTime || null };
    } catch {
      return { ok: false, dbAvailable: false, unreachable: true };
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
  }

  async function refreshTeacherQrGrants(claims, snapshotData) {
    if (claims.role !== 'TEACHER' || !snapshotData?.teacher?.periods?.length) return snapshotData;
    const store = window.AttendigoOfflineAuthorizationStore;
    if (!store?.getDevicePublicKey) return snapshotData;
    const devicePublicKey = await store.getDevicePublicKey('TEACHER');
    if (!devicePublicKey) return snapshotData;
    const grants = {};
    const todayPeriods = snapshotData.teacher.periods.filter(p => p.scheduledToday !== false).slice(0, 12);
    for (const period of todayPeriods) {
      try {
        const res = await fetch('/api/class-qr/offline-grant', {
          method: 'POST',
          credentials: 'same-origin',
          cache: 'no-store',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            periodId: period.periodId,
            schoolDate: snapshotData.serverDate,
            devicePublicKey
          })
        });
        if (res.ok) {
          const grant = await res.json();
          if (grant?.payload && grant?.signature) grants[period.periodId] = grant;
        }
      } catch { /* Non-fatal: class may already be closed or offline signing key unconfigured. */ }
    }
    return {
      ...snapshotData,
      teacher: { ...snapshotData.teacher, offlineQrGrants: grants }
    };
  }

  async function refreshSnapshot(claims) {
    if (!claims || !window.AttendigoOfflineSnapshots) return { status: 'SKIPPED' };
    if (snapshotInFlight) return snapshotInFlight;
    snapshotInFlight = (async () => {
      try {
        const etag = await window.AttendigoOfflineSnapshots.getEtag(claims);
        const headers = etag ? { 'If-None-Match': etag } : {};
        const controller = typeof AbortController === 'function' ? new AbortController() : null;
        const timer = controller ? setTimeout(() => controller.abort(), 10000) : null;
        let res;
        try {
          res = await fetch('/api/offline/snapshot', {
            credentials: 'same-origin',
            cache: 'no-store',
            redirect: 'error',
            headers,
            ...(controller ? { signal: controller.signal } : {})
          });
        } finally {
          if (timer !== null) clearTimeout(timer);
        }
        if (res.status === 304) return { status: 'UNCHANGED' };
        if ([401, 403, 428].includes(res.status)) {
          if (res.status === 401) await revokeAll();
          return { status: 'LOCKED' };
        }
        if (!res.ok) return { status: 'UNAVAILABLE' };
        const payload = await res.json();
        if (payload.role !== claims.role || String(payload.schoolId) !== claims.schoolId ||
            String(payload.accountId) !== claims.accountId) {
          return { status: 'ACCOUNT_CHANGED' };
        }
        const enrichedData = await refreshTeacherQrGrants(claims, payload.data);
        const saved = await window.AttendigoOfflineSnapshots.save(claims, {
          ...payload,
          data: enrichedData
        });
        window.dispatchEvent(new CustomEvent('attendigo:offline-snapshot-updated', {
          detail: { role: claims.role, syncedAt: saved.syncedAt }
        }));
        return { status: 'SAVED', syncedAt: saved.syncedAt };
      } catch {
        return { status: 'UNAVAILABLE' };
      } finally {
        snapshotInFlight = null;
      }
    })();
    return snapshotInFlight;
  }

  async function provisionAndSnapshot(user) {
    if (!user || !ROLES.has(user.role) || user.mustChangePassword) {
      return { status: 'INELIGIBLE' };
    }
    lastUser = user;
    // On a cookie-restored cold browser reopen, sessionStorage may be empty until
    // portal scripts finish loading; sync the server-verified user identity (never
    // a bearer token) so unified outbox auto-sync resolves the verified owner.
    try {
      const existing = JSON.parse(sessionStorage.getItem('schoolAttendance.user') || '{}');
      const incomingId = user.role === 'STUDENT' ? (user.studentAccountId || user.userId) : user.userId;
      const existingId = existing.role === 'STUDENT' ? (existing.studentAccountId || existing.userId) : existing.userId;
      if (String(existing.schoolId || '') !== String(user.schoolId || '') ||
          String(existingId || '') !== String(incomingId || '') || existing.role !== user.role) {
        sessionStorage.setItem('schoolAttendance.user', JSON.stringify(user));
      }
    } catch {}
    if (!persistenceRequested && window.AttendigoOffline?.requestPersistentStorage) {
      persistenceRequested = true;
      void window.AttendigoOffline.requestPersistentStorage();
    }
    if (!window.AttendigoOfflineProvisioning?.provision) {
      return { status: 'UNAVAILABLE' };
    }
    const result = await window.AttendigoOfflineProvisioning.provision(user);
    if (result?.status === 'READY' && window.AttendigoOfflineAuthorizationStore?.authorize) {
      const claims = await window.AttendigoOfflineAuthorizationStore.authorize(user.role);
      if (claims) {
        await refreshSnapshot(claims);
        if (navigator.onLine !== false && window.AttendigoOffline?.sync) {
          void window.AttendigoOffline.sync();
        }
      }
    } else if (result?.status === 'LOCKED' || result?.status === 'ACCOUNT_CHANGED') {
      await window.AttendigoOfflineSnapshots?.clearAll?.();
    }
    return result;
  }

  async function revokeAll() {
    lastUser = null;
    try { window.__attendigoVerifiedSession = null; } catch {}
    try { window.AttendigoOfflineAccount?.clear?.(); } catch {}
    try { await window.AttendigoOfflineAuthorizationStore?.revokeAll?.(); } catch {}
    try { await window.AttendigoOfflineSnapshots?.clearAll?.(); } catch {}
    return true;
  }

  async function signOut() {
    return revokeAll();
  }

  window.addEventListener('attendigo:session-verified', event => {
    const user = event?.detail?.user;
    if (user) void provisionAndSnapshot(user);
  });

  window.addEventListener('online', () => {
    if (lastUser) void provisionAndSnapshot(lastUser);
  });

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && navigator.onLine !== false && lastUser) {
      void provisionAndSnapshot(lastUser);
    }
  });

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('message', event => {
      if (event.data?.type === 'ATTENDIGO_BACKGROUND_SYNC' && window.AttendigoOffline?.sync) {
        void window.AttendigoOffline.sync();
      }
    });
  }

  window.AttendigoOfflineLifecycle = Object.freeze({
    provisionAndSnapshot,
    refreshSnapshot,
    checkReachability,
    revokeAll,
    signOut
  });

  if (window.__attendigoVerifiedSession?.user) {
    void provisionAndSnapshot(window.__attendigoVerifiedSession.user);
  }
})();
