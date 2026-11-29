/* Portal lifecycle coordinator for automatic offline authorization, encrypted
 * role-scoped snapshot provisioning, renewal, reachability probing, UI theme
 * synchronization, Teacher QR grant policy prefetching, and atomic browser-wide
 * revocation on sign-out or session invalidation.
 * Never persists bearer tokens and never deletes queued attendance records. */
(() => {
  'use strict';
  const ROLES = new Set(['SCHOOL_ADMIN', 'DEPARTMENT_HEAD', 'PRINCIPAL', 'TEACHER', 'GATE_KEEPER', 'PARENT', 'STUDENT']);
  let lastUser = null;
  let snapshotInFlight = null;
  let persistenceRequested = false;
  let provisioningFlight = null;
  let provisioningIdentity = null;
  let retryTimer = null;
  let readinessState = {status:'NOT_STARTED'};
  function publishReadiness(status, detail = {}) {
    readinessState = {status,...detail};
    // All seven portals show the real readiness state. No account information
    // is displayed, and no offline permissions are granted by this indicator.
    const indicator = document.getElementById?.('offlineDeviceReadiness');
    if (indicator) {
      const ready = status === 'READY';
      const partial = status === 'SNAPSHOT_READY';
      indicator.hidden = false;
      indicator.textContent = ready ? 'Offline ready on this device' :
        partial ? 'Offline class records saved · preparing QR access' :
        status === 'PREPARING' ? 'Preparing offline access…' :
        status === 'LOCKED' || status === 'ACCOUNT_CHANGED' ? 'Offline access locked · reconnect and sign in' :
        'Offline access not ready · reconnect to finish preparation';
      indicator.dataset.ready = ready ? 'true' : 'false';
    }
    try { window.dispatchEvent(new CustomEvent('attendigo:offline-readiness', {detail:readinessState})); } catch {}
  }
  function retryPreparation(user) {
    if (retryTimer !== null) clearTimeout(retryTimer);
    retryTimer = setTimeout(() => {
      retryTimer = null;
      if (lastUser === user && navigator.onLine !== false && !document.hidden)
        void provisionAndSnapshot(user);
    }, 15000);
  }
  const lifecycleDiag = {
    lastProvisionStatus: null,
    lastProvisionAt: null,
    lastSnapshotStatus: null,
    lastSnapshotAt: null,
    qrGrantsFetched: 0,
    qrGrantsSkipped: 0
  };

  function captureUiPreferences(claims, schoolBrandColor) {
    let preference = 'light';
    let resolved = 'light';
    try {
      const accountKey = 'attendance-dashboard-appearance:' + String(claims.schoolId || 'platform') + ':' + String(claims.accountId || 'guest');
      let stored = typeof localStorage !== 'undefined' ? localStorage.getItem(accountKey) : null;
      if (!stored && claims.role === 'PRINCIPAL' && typeof localStorage !== 'undefined') {
        const principalStored = localStorage.getItem('attendigo.principal.theme');
        if (principalStored === 'light' || principalStored === 'dark') stored = principalStored;
      }
      if (stored === 'light' || stored === 'dark' || stored === 'system') preference = stored;
      const domTheme = document.documentElement?.dataset?.uiTheme || document.documentElement?.dataset?.theme;
      if (domTheme === 'light' || domTheme === 'dark') resolved = domTheme;
      else if (preference === 'dark') resolved = 'dark';
      else if (preference === 'system' && window.matchMedia?.('(prefers-color-scheme: dark)')?.matches) resolved = 'dark';
    } catch {}
    let brandColor = null;
    try {
      const cssBrand = document.documentElement?.style?.getPropertyValue?.('--brand')?.trim();
      if (/^#[0-9a-f]{6}$/i.test(cssBrand || '')) brandColor = cssBrand;
    } catch {}
    if (!brandColor && /^#[0-9a-f]{6}$/i.test(String(schoolBrandColor || ''))) {
      brandColor = String(schoolBrandColor);
    }
    return { themePreference: preference, resolvedTheme: resolved, brandColor };
  }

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
      return {
        ok: Boolean(res.ok && data.ok),
        dbAvailable: Boolean(data.dbAvailable),
        offlineSigningConfigured: Boolean(data.offlineSigningConfigured),
        status: res.status,
        serverTime: data.serverTime || null
      };
    } catch {
      return { ok: false, dbAvailable: false, unreachable: true };
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
  }

  async function refreshTeacherQrGrants(claims, snapshotData) {
    if (claims.role !== 'TEACHER' || !snapshotData?.teacher?.periods?.length) return snapshotData;
    const store = window.AttendigoOfflineAuthorizationStore;
    const devicePublicKey = store?.getDevicePublicKey ? await store.getDevicePublicKey('TEACHER') : null;
    const grants = {};
    const grantStatus = {};
    let fetched = 0;
    let skipped = 0;
    const finalizedSet = new Set(
      (snapshotData.teacher.finalizations || []).filter(f => f.finalized).map(f => String(f.periodId))
    );
    const suspended = snapshotData.calendarException &&
      (snapshotData.calendarException.type === 'CLOSED' || snapshotData.calendarException.type === 'CLASS_SUSPENSION');

    const allPeriods = snapshotData.teacher.periods;
    const eligibleCandidates = [];
    for (const period of allPeriods) {
      const pid = period.periodId;
      const policy = period.schedulePolicy || null;
      if (policy && policy.eligible === false) {
        grantStatus[pid] = {
          status: policy.code || 'NOT_SCHEDULED_TODAY',
          message: policy.reason || 'Offline QR is unavailable for this class today.'
        };
        skipped += 1;
        continue;
      }
      if (!policy && period.scheduledToday === false) {
        grantStatus[pid] = { status: 'NOT_SCHEDULED_TODAY', message: 'Not scheduled for today’s Manila school day.' };
        skipped += 1;
        continue;
      }
      if (period.isAssignedTeacher === false) {
        grantStatus[pid] = { status: 'NOT_ASSIGNED_TEACHER', message: 'Class Adviser view only — only the assigned subject teacher can issue class QR.' };
        skipped += 1;
        continue;
      }
      if (finalizedSet.has(String(pid))) {
        grantStatus[pid] = { status: 'FINALIZED', message: 'Class register is already finalized for today.' };
        skipped += 1;
        continue;
      }
      if (!policy && suspended) {
        grantStatus[pid] = { status: 'SUSPENDED', message: 'Classes are suspended today according to the school calendar.' };
        skipped += 1;
        continue;
      }
      eligibleCandidates.push(period);
    }
    for (const period of eligibleCandidates.slice(0, 24)) {
      const pid = period.periodId;
      if (!devicePublicKey) {
        grantStatus[pid] = { status: 'UNAVAILABLE', message: 'Device offline signing key is still initializing. Reconnect once to retry.' };
        skipped += 1;
        continue;
      }
      try {
        const res = await fetch('/api/class-qr/offline-grant', {
          method: 'POST',
          credentials: 'same-origin',
          cache: 'no-store',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            periodId: pid,
            schoolDate: snapshotData.serverDate,
            devicePublicKey
          })
        });
        const body = await res.json().catch(() => ({}));
        if (res.ok && body?.payload && body?.signature) {
          grants[pid] = body;
          grantStatus[pid] = {
            status: 'READY',
            startsAt: body.startsAt || null,
            closesAt: body.closesAt || null,
            message: 'Offline class QR grant authorized for today’s scheduled window.'
          };
          fetched += 1;
        } else {
          grantStatus[pid] = {
            status: body.code || (res.status === 409 ? 'WINDOW_ENDED' : res.status === 403 ? 'NOT_ASSIGNED_TEACHER' : 'UNAVAILABLE'),
            message: body.error || 'Offline QR grant is not available for this class window.'
          };
          skipped += 1;
        }
      } catch {
        grantStatus[pid] = { status: 'UNAVAILABLE', message: 'Unable to reach school server for offline QR grant.' };
        skipped += 1;
      }
    }
    lifecycleDiag.qrGrantsFetched = fetched;
    lifecycleDiag.qrGrantsSkipped = skipped;
    return {
      ...snapshotData,
      teacher: { ...snapshotData.teacher, offlineQrGrants: grants, offlineQrGrantStatus: grantStatus }
    };
  }

  function teacherNeedsGrantRefresh(cached) {
    if (!cached?.data?.teacher?.periods?.length) return false;
    const grants = cached.data.teacher.offlineQrGrants || {};
    const statuses = cached.data.teacher.offlineQrGrantStatus || {};
    const now = Date.now();
    const skipStatuses = new Set([
      'WINDOW_ENDED', 'FINALIZED', 'FINALIZED_REGISTER', 'SUSPENDED', 'CLASS_SUSPENDED',
      'SCHOOL_CLOSED', 'NOT_ASSIGNED_TEACHER', 'NOT_SCHEDULED_TODAY', 'NON_OPERATING_DAY',
      'WEEKEND_UNSCHEDULED', 'CANCELLED_CLASS', 'AFTER_SHORTENED_DISMISSAL', 'NOT_SELECTED_SPECIAL_CLASS'
    ]);
    for (const p of cached.data.teacher.periods) {
      if (p.schedulePolicy?.eligible === false) continue;
      if (p.scheduledToday === false || p.isAssignedTeacher === false) continue;
      const g = grants[p.periodId];
      if (g?.closesAt && Date.parse(g.closesAt) > now) continue;
      const st = statuses[p.periodId]?.status;
      if (skipStatuses.has(st)) continue;
      return true;
    }
    return false;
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
        if (res.status === 304) {
          // Even when the DB snapshot ETag is unchanged, refresh missing Teacher QR
          // grants (e.g., after signing key configuration or morning login) and
          // sync any updated Attendigo theme preference into the cached snapshot.
          try {
            const cached = await window.AttendigoOfflineSnapshots.read(claims);
            if (cached?.data) {
              const latestUi = captureUiPreferences(claims, cached.data.school?.brandColor);
              const uiChanged = JSON.stringify(cached.data.uiPreferences || null) !== JSON.stringify(latestUi);
              const needQr = claims.role === 'TEACHER' && teacherNeedsGrantRefresh(cached);
              if (uiChanged || needQr) {
                let updatedData = { ...cached.data, uiPreferences: latestUi };
                if (needQr) updatedData = await refreshTeacherQrGrants(claims, updatedData);
                await window.AttendigoOfflineSnapshots.save(claims, {
                  etag: cached.etag,
                  generatedAt: cached.generatedAt,
                  serverDate: cached.serverDate,
                  data: updatedData
                });
              }
            }
          } catch {}
          lifecycleDiag.lastSnapshotStatus = 'UNCHANGED';
          lifecycleDiag.lastSnapshotAt = new Date().toISOString();
          return { status: 'UNCHANGED' };
        }
        if ([401, 403, 428].includes(res.status)) {
          if (res.status === 401) await revokeAll();
          lifecycleDiag.lastSnapshotStatus = 'LOCKED';
          return { status: 'LOCKED' };
        }
        if (!res.ok) {
          lifecycleDiag.lastSnapshotStatus = 'HTTP_' + res.status;
          return { status: 'UNAVAILABLE' };
        }
        const payload = await res.json();
        if (payload.role !== claims.role || String(payload.schoolId) !== claims.schoolId ||
            String(payload.accountId) !== claims.accountId) {
          return { status: 'ACCOUNT_CHANGED' };
        }
        let enrichedData = {
          ...payload.data,
          uiPreferences: captureUiPreferences(claims, payload.data?.school?.brandColor)
        };
        // Persist the base snapshot before optional network QR enrichment. An
        // interruption must not discard the already downloaded roster/schedule.
        if (claims.role === 'TEACHER') {
          const previous = await window.AttendigoOfflineSnapshots.read(claims);
          // Avoid replacing a complete same-day snapshot with a partial one
          // during a routine refresh. A fresh epoch must first save its base.
          if (!previous || previous.serverDate !== payload.serverDate) {
            await window.AttendigoOfflineSnapshots.save(claims, {...payload, data:enrichedData});
            publishReadiness('SNAPSHOT_READY',{role:claims.role});
          }
        }
        enrichedData = await refreshTeacherQrGrants(claims, enrichedData);
        const saved = await window.AttendigoOfflineSnapshots.save(claims, {
          ...payload,
          data: enrichedData
        });
        lifecycleDiag.lastSnapshotStatus = 'SAVED';
        lifecycleDiag.lastSnapshotAt = saved.syncedAt;
        window.dispatchEvent(new CustomEvent('attendigo:offline-snapshot-updated', {
          detail: { role: claims.role, syncedAt: saved.syncedAt }
        }));
        return { status: 'SAVED', syncedAt: saved.syncedAt };
      } catch {
        lifecycleDiag.lastSnapshotStatus = 'UNAVAILABLE';
        return { status: 'UNAVAILABLE' };
      } finally {
        snapshotInFlight = null;
      }
    })();
    return snapshotInFlight;
  }

  function provisionAndSnapshot(user) {
    const identity = JSON.stringify([user?.role,user?.schoolId,user?.studentAccountId || user?.userId,user?.departmentId ?? null]);
    if (provisioningFlight) {
      if (provisioningIdentity === identity) return provisioningFlight;
      // A verified identity change must not inherit the previous account's result.
      return provisioningFlight.catch(() => {}).then(() => provisionAndSnapshot(user));
    }
    provisioningIdentity = identity;
    provisioningFlight = prepare(user).finally(() => { provisioningFlight = null; provisioningIdentity = null; });
    return provisioningFlight;
  }

  async function prepare(user) {
    if (!user || !ROLES.has(user.role) || user.mustChangePassword) {
      return { status: 'INELIGIBLE' };
    }
    lastUser = user;
    publishReadiness('PREPARING');
    // On a cookie-restored cold browser reopen, sessionStorage may be empty until
    // portal scripts finish loading; sync the server-verified user identity (never
    // a bearer token) so unified outbox auto-sync and Sync Center resolve the owner.
    try {
      const existing = JSON.parse(sessionStorage.getItem('schoolAttendance.user') || '{}');
      const incomingId = user.role === 'STUDENT' ? (user.studentAccountId || user.userId) : user.userId;
      const existingId = existing.role === 'STUDENT' ? (existing.studentAccountId || existing.userId) : existing.userId;
      if (String(existing.schoolId || '') !== String(user.schoolId || '') ||
          String(existingId || '') !== String(incomingId || '') || existing.role !== user.role) {
        sessionStorage.setItem('schoolAttendance.user', JSON.stringify(user));
      }
      if (window.AttendigoOffline?.refreshStatus) void window.AttendigoOffline.refreshStatus();
    } catch {}
    if (!persistenceRequested && window.AttendigoOffline?.requestPersistentStorage) {
      persistenceRequested = true;
      void window.AttendigoOffline.requestPersistentStorage();
    }
    if (!window.AttendigoOfflineProvisioning?.provision) {
      publishReadiness('UNAVAILABLE', {reason:'PROVISIONING_MODULE'});
      retryPreparation(user);
      return { status: 'UNAVAILABLE' };
    }
    const result = await window.AttendigoOfflineProvisioning.provision(user);
    lifecycleDiag.lastProvisionStatus = result?.status || 'UNKNOWN';
    lifecycleDiag.lastProvisionAt = new Date().toISOString();
    if (result?.status === 'READY' && window.AttendigoOfflineAuthorizationStore?.authorize) {
      const claims = await window.AttendigoOfflineAuthorizationStore.authorize(user.role);
      if (claims) {
        const refreshed = await refreshSnapshot(claims);
        const snapshot = await window.AttendigoOfflineSnapshots?.read?.(claims);
        if (snapshot && ['SAVED','UNCHANGED'].includes(refreshed?.status)) {
          publishReadiness('READY', {role:claims.role, expiresAt:claims.expiresAt});
          if (retryTimer !== null) { clearTimeout(retryTimer); retryTimer = null; }
        } else {
          publishReadiness('SNAPSHOT_UNAVAILABLE', {role:claims.role});
          retryPreparation(user);
        }
      } else {
        publishReadiness('AUTHORIZATION_UNAVAILABLE');
        retryPreparation(user);
      }
    } else if (result?.status === 'LOCKED' || result?.status === 'ACCOUNT_CHANGED') {
      publishReadiness(result.status,{reason:result.reason,httpStatus:result.httpStatus});
      await window.AttendigoOfflineSnapshots?.clearAll?.();
    } else {
      publishReadiness(result?.status || 'UNAVAILABLE',{reason:result?.reason,httpStatus:result?.httpStatus});
      retryPreparation(user);
    }
    if (result?.status !== 'LOCKED' && result?.status !== 'ACCOUNT_CHANGED' &&
        navigator.onLine !== false && window.AttendigoOffline?.sync) {
      void window.AttendigoOffline.sync();
    }
    return result;
  }

  async function revokeAll() {
    lastUser = null;
    if (retryTimer !== null) { clearTimeout(retryTimer); retryTimer = null; }
    publishReadiness('LOCKED');
    try { window.__attendigoVerifiedSession = null; } catch {}
    try { window.AttendigoOfflineAccount?.clear?.(); } catch {}
    try { await window.AttendigoOfflineAuthorizationStore?.revokeAll?.(); } catch {}
    try { await window.AttendigoOfflineSnapshots?.clearAll?.(); } catch {}
    return true;
  }

  async function signOut() {
    await revokeAll();
    try {
      sessionStorage.removeItem('schoolAttendance.accessToken');
      sessionStorage.removeItem('schoolAttendance.user');
      sessionStorage.removeItem('schoolAttendance.expiresAt');
    } catch {}
  }

  window.addEventListener('attendigo:session-verified', event => {
    const user = event?.detail?.user;
    if (user) void provisionAndSnapshot(user);
  });

  window.addEventListener('online', () => {
    if (lastUser) void provisionAndSnapshot(lastUser);
  });

  document.addEventListener('dashboard-theme-change', () => {
    if (lastUser && navigator.onLine !== false) {
      void (async () => {
        try {
          const claims = await window.AttendigoOfflineAuthorizationStore?.authorize?.(lastUser.role);
          if (!claims) return;
          const cached = await window.AttendigoOfflineSnapshots?.read?.(claims);
          if (!cached?.data) return;
          const updated = { ...cached.data, uiPreferences: captureUiPreferences(claims, cached.data.school?.brandColor) };
          await window.AttendigoOfflineSnapshots.save(claims, {
            etag: cached.etag, generatedAt: cached.generatedAt, serverDate: cached.serverDate, data: updated
          });
        } catch {}
      })();
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && navigator.onLine !== false && lastUser) {
      void provisionAndSnapshot(lastUser);
    }
  });

  window.AttendigoOfflineLifecycle = Object.freeze({
    checkReachability,
    provisionAndSnapshot,
    refreshSnapshot,
    revokeAll,
    signOut,
    getDiagnostics: () => ({ ...lifecycleDiag }),
    getReadiness: () => ({...readinessState})
  });

  if (window.__attendigoVerifiedSession?.user) {
    void provisionAndSnapshot(window.__attendigoVerifiedSession.user);
  }
})();
