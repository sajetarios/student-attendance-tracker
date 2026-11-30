/* Seamless native offline coordinator for Attendigo's seven portals.
 * Never replaces the native dashboard DOM, never hides native navigation,
 * never polls on an aggressive timer, and never reloads on reconnect.
 * Cold offline access AND already-open offline dashboards enforce cryptographic
 * ECDSA P-256 lease verification + non-extractable device key proof-of-possession
 * + canonical route & account match across standby, resume, and extended offline
 * operation while preserving all pending attendance records on lock. */
(() => {
  'use strict';
  const ROUTES = new Set(['/portal.html', '/principal.html', '/student-portal.html', '/parent-portal.html']);
  if (!ROUTES.has(location.pathname)) return;

  const MAX_OFFLINE_RECHECK_MS = 30000;

  let hydrating = null;
  let revalidating = null;
  let activated = false;
  let locked = false;
  let context = null;
  let leaseExpiryTimer = null;
  let trackedIdentity = null;
  let trackedSessionExpiresAt = null;
  let leaseEverVerified = false;

  function active() { return activated; }
  function getContext() { return context; }
  function isOfflineMode() {
    if (activated) return true;
    const conn = window.AttendigoConnectivity?.getState?.();
    if (conn) return !conn.online;
    return navigator.onLine === false;
  }

  function isDeviceDisconnected() {
    if (activated) return true;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
    const conn = window.AttendigoConnectivity?.getState?.();
    if (conn && !conn.online) return true;
    return false;
  }

  function normalizeUserIdentity(user) {
    if (!user || !user.role || !user.schoolId) return null;
    const accountId = user.role === 'STUDENT'
      ? (user.studentAccountId || user.accountId || user.userId)
      : (user.userId || user.accountId);
    if (!accountId) return null;
    const identity = {
      role: String(user.role),
      schoolId: String(user.schoolId),
      accountId: String(accountId)
    };
    if (Object.hasOwn(user, 'departmentId')) {
      identity.departmentId = user.departmentId == null ? null : String(user.departmentId);
    }
    return identity;
  }

  function claimsMatchIdentity(claims, identity) {
    if (!claims || !identity) return true;
    if (claims.role !== identity.role) return false;
    if (String(claims.schoolId) !== String(identity.schoolId)) return false;
    if (String(claims.accountId) !== String(identity.accountId)) return false;
    if (Object.hasOwn(identity, 'departmentId') && Object.hasOwn(claims, 'departmentId')) {
      const claimDept = claims.departmentId == null ? null : String(claims.departmentId);
      const expectedDept = identity.departmentId == null ? null : String(identity.departmentId);
      if (claimDept !== expectedDept) return false;
    }
    return true;
  }

  function getCurrentExpectedIdentity(explicitUser = null) {
    const fromExplicit = normalizeUserIdentity(explicitUser);
    if (fromExplicit) return fromExplicit;
    const fromVerified = normalizeUserIdentity(window.__attendigoVerifiedSession?.user);
    if (fromVerified) {
      if (!Object.hasOwn(fromVerified, 'departmentId') && trackedIdentity &&
          trackedIdentity.role === fromVerified.role &&
          trackedIdentity.schoolId === fromVerified.schoolId &&
          trackedIdentity.accountId === fromVerified.accountId &&
          Object.hasOwn(trackedIdentity, 'departmentId')) {
        return { ...fromVerified, departmentId: trackedIdentity.departmentId };
      }
      return fromVerified;
    }
    if (trackedIdentity) return trackedIdentity;
    if (context?.claims) {
      return {
        role: String(context.claims.role),
        schoolId: String(context.claims.schoolId),
        accountId: String(context.claims.accountId),
        departmentId: context.claims.departmentId == null ? null : String(context.claims.departmentId)
      };
    }
    try {
      const stored = JSON.parse(sessionStorage.getItem('schoolAttendance.user') || 'null');
      const fromStorage = normalizeUserIdentity(stored);
      if (fromStorage) return fromStorage;
    } catch {}
    return null;
  }

  function stopLeaseEnforcement() {
    if (leaseExpiryTimer !== null) {
      clearTimeout(leaseExpiryTimer);
      leaseExpiryTimer = null;
    }
  }

  function applyOfflineThemeAndPalette(claims, snapshot) {
    try {
      const root = document.documentElement;
      const uiPrefs = snapshot?.data?.uiPreferences || {};
      const brandColor = uiPrefs.brandColor || snapshot?.data?.school?.brandColor || null;
      if (brandColor && window.AttendigoPalette?.apply) {
        window.AttendigoPalette.apply(brandColor);
      } else if (brandColor && /^#[0-9a-f]{6}$/i.test(brandColor)) {
        root.style.setProperty('--brand', brandColor);
      }
      let pref = uiPrefs.themePreference || 'light';
      try {
        const accountKey = 'attendance-dashboard-appearance:' + String(claims.schoolId || 'platform') + ':' + String(claims.accountId || 'guest');
        const stored = localStorage.getItem(accountKey);
        if (stored === 'light' || stored === 'dark' || stored === 'system') pref = stored;
        else if (claims.role === 'PRINCIPAL') {
          const pStored = localStorage.getItem('attendigo.principal.theme');
          if (pStored === 'light' || pStored === 'dark' || pStored === 'system') pref = pStored;
        }
      } catch {}
      const resolved = pref === 'dark' ? 'dark'
        : pref === 'system' ? (window.matchMedia?.('(prefers-color-scheme: dark)')?.matches ? 'dark' : 'light')
        : 'light';
      root.dataset.uiTheme = resolved;
      root.dataset.theme = pref === 'system' ? resolved : pref;
      root.style.colorScheme = resolved;
      if (document.body) document.body.classList.toggle('dark-mode', resolved === 'dark');
    } catch {}
  }

  function buildVerifiedUser(claims, snapshot) {
    const data = snapshot?.data || {};
    const school = data.school || {};
    const roleData = claims.role === 'TEACHER' ? data.teacher
      : claims.role === 'STUDENT' ? data.student?.profile
      : claims.role === 'PARENT' ? data.parent
      : claims.role === 'DEPARTMENT_HEAD' ? data.departmentHead
      : claims.role === 'SCHOOL_ADMIN' ? data.schoolAdmin
      : claims.role === 'PRINCIPAL' ? data.principal
      : null;
    const displayName = roleData?.displayName || roleData?.fullName || claims.role.replaceAll('_', ' ');
    return {
      role: claims.role,
      schoolId: claims.schoolId,
      schoolName: school.schoolName || 'Attendigo School',
      schoolCode: school.schoolCode || '',
      brandColor: school.brandColor || null,
      userId: claims.role === 'STUDENT' ? null : claims.accountId,
      studentAccountId: claims.role === 'STUDENT' ? claims.accountId : null,
      studentId: claims.role === 'STUDENT' ? (data.student?.profile?.studentId || null) : null,
      departmentId: claims.departmentId ?? null,
      departmentName: data.departmentHead?.department?.departmentName || null,
      displayName,
      username: displayName,
      mustChangePassword: false,
      teacherDesignations: claims.role === 'TEACHER'
        ? (Array.isArray(data.teacher?.teacherDesignations) && data.teacher.teacherDesignations.length
            ? data.teacher.teacherDesignations
            : ['SUBJECT_TEACHER', ...(data.teacher?.adviserAssignments?.length ? ['CLASS_ADVISER'] : [])])
        : [],
      offlineVerified: true
    };
  }

  function showLockNotice(titleText, bodyText, reason = 'UNAUTHORIZED') {
    stopLeaseEnforcement();
    activated = false;
    locked = true;
    context = null;
    window.__attendigoOfflineContext = null;
    window.__attendigoVerifiedSession = null;

    // Close any top-layer modal dialogs so sensitive records cannot sit above the lock notice.
    try {
      if (typeof document.querySelectorAll === 'function') {
        for (const dlg of document.querySelectorAll('dialog[open]')) {
          try { dlg.close?.(); } catch {}
        }
      }
    } catch {}

    const existing = document.getElementById('attendigoOfflineLockNotice');
    if (existing) existing.remove();
    const overlay = document.createElement('div');
    overlay.id = 'attendigoOfflineLockNotice';
    overlay.setAttribute('role', 'alert');
    overlay.dataset.lockReason = reason;
    overlay.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:var(--ui-bg,#f4f6fc);color:var(--ui-text,#172338);display:grid;place-items:center;padding:24px;font:16px/1.5 system-ui,sans-serif;';
    const card = document.createElement('section');
    card.style.cssText = 'width:min(100%,440px);background:var(--ui-panel,#fff);border:1px solid var(--ui-line,#dce5ef);border-radius:18px;padding:28px;box-shadow:0 16px 48px rgba(15,23,42,.12);text-align:left;';
    const heading = document.createElement('h1');
    heading.style.cssText = 'font-size:22px;margin:0 0 10px;';
    heading.textContent = titleText;
    const copy = document.createElement('p');
    copy.style.cssText = 'margin:0 0 20px;color:var(--ui-muted,#475569);';
    copy.textContent = bodyText;
    const actions = document.createElement('div');
    actions.style.cssText = 'display:flex;gap:10px;flex-wrap:wrap;';
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.textContent = 'Retry connection';
    retry.style.cssText = 'padding:10px 18px;border-radius:10px;border:0;background:#1d4ed8;color:#fff;font-weight:700;cursor:pointer;min-height:44px;';
    retry.addEventListener('click', async () => {
      retry.disabled = true;
      const health = await window.AttendigoOfflineLifecycle?.checkReachability?.();
      if (health?.ok && health?.dbAvailable) {
        window.location.reload();
        return;
      }
      copy.textContent = 'Still unable to reach Attendigo. Reconnect and sign in; any saved attendance remains safely on this device.';
      retry.disabled = false;
    });
    const signIn = document.createElement('a');
    signIn.href = '/portal-login.html';
    signIn.textContent = 'Sign in';
    signIn.style.cssText = 'display:inline-flex;align-items:center;padding:10px 18px;border-radius:10px;border:1px solid #cbd5e1;color:inherit;text-decoration:none;font-weight:700;min-height:44px;';
    actions.append(retry, signIn);
    card.append(heading, copy, actions);
    overlay.append(card);
    document.body.append(overlay);
    document.documentElement.style.visibility = '';
    for (const child of document.body.children) {
      if (child !== overlay && child.tagName !== 'SCRIPT' && child.tagName !== 'STYLE' && child.tagName !== 'LINK') {
        child.style.visibility = 'hidden';
        try { child.setAttribute?.('aria-hidden', 'true'); } catch {}
      }
    }
    try {
      window.dispatchEvent(new CustomEvent('attendigo:offline-authorization-expired', {
        detail: { reason }
      }));
    } catch {}
  }

  function restoreHiddenChildren() {
    if (!document.body) return;
    for (const child of document.body.children) {
      if (child.id !== 'attendigoOfflineLockNotice' && child.tagName !== 'SCRIPT' && child.tagName !== 'STYLE' && child.tagName !== 'LINK') {
        child.style.visibility = '';
        try { child.removeAttribute?.('aria-hidden'); } catch {}
      }
    }
  }

  function scheduleLeaseExpiry(claims) {
    stopLeaseEnforcement();
    if (!claims || document.hidden || locked) return;
    const remainingMs = Number(claims.expiresAt) - Date.now();
    if (!Number.isFinite(remainingMs)) return;
    if (remainingMs <= 0) {
      void revalidateAuthorization({ trigger: 'lease-expiry', forceLockIfUnauthorized: true });
      return;
    }
    // Chained timeout capped at MAX_OFFLINE_RECHECK_MS handles both exact expiry
    // and extended offline operation / clock-offset / standby timer drift without setInterval.
    const nextCheckMs = Math.min(Math.max(remainingMs + 250, 250), MAX_OFFLINE_RECHECK_MS);
    leaseExpiryTimer = setTimeout(() => {
      leaseExpiryTimer = null;
      if (document.hidden || locked) return;
      if (!isDeviceDisconnected()) return; // Valid online session is managed by server verification.
      void revalidateAuthorization({ trigger: 'lease-expiry', forceLockIfUnauthorized: true });
    }, nextCheckMs);
    leaseExpiryTimer?.unref?.();
  }

  async function verifyRouteLease(expectedIdentity = null) {
    const policy = window.AttendigoOfflineDashboardPolicy;
    const store = window.AttendigoOfflineAuthorizationStore;
    if (!policy || !store?.authorize) return null;
    const workspace = policy.workspaceForPath(location.pathname);
    if (!workspace) return null;
    if (expectedIdentity?.role) {
      if (!policy.matchesRoute(location.pathname, expectedIdentity.role)) return null;
      const claims = await store.authorize(expectedIdentity.role);
      if (claims && claims.role === expectedIdentity.role && claimsMatchIdentity(claims, expectedIdentity)) {
        return { workspace, claims };
      }
      return null;
    }
    for (const role of workspace.roles) {
      if (!policy.matchesRoute(location.pathname, role)) continue;
      const claims = await store.authorize(role);
      if (claims && claims.role === role) return { workspace, claims };
    }
    return null;
  }

  async function revalidateAuthorization({ trigger = 'manual', expectedUser = null, forceLockIfUnauthorized = false } = {}) {
    if (locked) return { authorized: false, locked: true, reason: 'ALREADY_LOCKED' };
    if (!window.AttendigoOfflineDashboardPolicy || !window.AttendigoOfflineAuthorizationStore?.authorize) {
      return { authorized: true, skipped: true, reason: 'NO_STORE' };
    }
    const disconnected = isDeviceDisconnected();
    const sessionExpired = Boolean(trackedSessionExpiresAt && Date.now() >= trackedSessionExpiresAt);
    if (!disconnected && !forceLockIfUnauthorized && !sessionExpired) {
      return { authorized: true, online: true, reason: 'ONLINE' };
    }
    if (revalidating) return revalidating;
    revalidating = (async () => {
      try {
        const expectedIdentity = getCurrentExpectedIdentity(expectedUser);
        const auth = await verifyRouteLease(expectedIdentity);
        if (auth?.claims) {
          leaseEverVerified = true;
          trackedIdentity = {
            role: String(auth.claims.role),
            schoolId: String(auth.claims.schoolId),
            accountId: String(auth.claims.accountId),
            departmentId: auth.claims.departmentId == null ? null : String(auth.claims.departmentId)
          };
          if (context) {
            context = { ...context, claims: auth.claims };
            window.__attendigoOfflineContext = context;
          }
          // Preserve exact native dashboard layout and scroll position while lease remains valid.
          scheduleLeaseExpiry(auth.claims);
          return { authorized: true, claims: auth.claims, trigger };
        }

        const readinessStatus = window.AttendigoOfflineLifecycle?.getReadiness?.()?.status || null;
        const stillDisconnected = isDeviceDisconnected();
        const shouldLock = Boolean(
          activated ||
          forceLockIfUnauthorized ||
          leaseEverVerified ||
          sessionExpired ||
          readinessStatus === 'READY' ||
          readinessStatus === 'LOCKED' ||
          readinessStatus === 'ACCOUNT_CHANGED' ||
          stillDisconnected
        );
        if (!shouldLock) {
          return { authorized: false, locked: false, reason: 'DEFERRED_ONLINE', trigger };
        }
        const expiredFlow = Boolean(leaseEverVerified || sessionExpired || readinessStatus === 'READY');
        showLockNotice(
          expiredFlow ? 'Offline authorization expired' : 'Offline access requires sign-in',
          expiredFlow
            ? 'Your device’s offline authorization window has ended. Reconnect and sign in to continue. Any saved attendance remains safely encrypted on this device.'
            : 'Your device does not have an active offline authorization for this portal. Connect to the internet and sign in to continue. Any previously saved attendance remains safely on this device.',
          expiredFlow ? 'LEASE_EXPIRED' : 'UNAUTHORIZED'
        );
        return {
          authorized: false,
          locked: true,
          reason: expiredFlow ? 'LEASE_EXPIRED' : 'UNAUTHORIZED',
          trigger
        };
      } catch {
        if (activated || forceLockIfUnauthorized || isDeviceDisconnected()) {
          showLockNotice(
            'Offline workspace unavailable',
            'Could not verify this device’s offline authorization. Reconnect and sign in. Existing saved attendance has not been deleted.',
            'VERIFICATION_ERROR'
          );
          return { authorized: false, locked: true, reason: 'VERIFICATION_ERROR', trigger };
        }
        return { authorized: false, locked: false, reason: 'VERIFICATION_ERROR', trigger };
      } finally {
        revalidating = null;
      }
    })();
    return revalidating;
  }

  async function hydrateNative() {
    if (activated && context) {
      const check = await revalidateAuthorization({ trigger: 'hydrate-recheck', forceLockIfUnauthorized: true });
      if (check?.authorized && context) return context;
      return null;
    }
    if (hydrating) return hydrating;
    hydrating = (async () => {
      try {
        const expectedIdentity = getCurrentExpectedIdentity();
        const auth = await verifyRouteLease(expectedIdentity);
        if (!auth) {
          showLockNotice(
            'Offline access requires sign-in',
            'Your device does not have an active offline authorization for this portal. Connect to the internet and sign in to continue. Any previously saved attendance remains safely on this device.',
            'UNAUTHORIZED'
          );
          return null;
        }
        const { claims } = auth;
        leaseEverVerified = true;
        locked = false;
        trackedIdentity = {
          role: String(claims.role),
          schoolId: String(claims.schoolId),
          accountId: String(claims.accountId),
          departmentId: claims.departmentId == null ? null : String(claims.departmentId)
        };
        const snapshot = window.AttendigoOfflineSnapshots
          ? await window.AttendigoOfflineSnapshots.read(claims)
          : null;
        const completeness = window.AttendigoOfflineLifecycle?.validateSnapshotCompleteness
          ? window.AttendigoOfflineLifecycle.validateSnapshotCompleteness(claims.role, snapshot)
          : { complete: Boolean(snapshot?.data), fresh: true };
        const user = buildVerifiedUser(claims, snapshot);
        context = { claims, snapshot, user, completeness };
        activated = true;
        window.__attendigoOfflineContext = context;
        document.documentElement.dataset.attendigoOfflineMode = 'true';
        applyOfflineThemeAndPalette(claims, snapshot);
        scheduleLeaseExpiry(claims);

        const existingLock = document.getElementById('attendigoOfflineLockNotice');
        if (existingLock) existingLock.remove();
        const existingErr = document.getElementById('sessionGuardError');
        if (existingErr) existingErr.remove();
        restoreHiddenChildren();

        try {
          window.dispatchEvent(new CustomEvent('attendigo:native-offline-ready', { detail: context }));
        } catch {}
        return context;
      } catch {
        showLockNotice(
          'Offline workspace unavailable',
          'Could not verify this device’s offline authorization. Reconnect and sign in. Existing saved attendance has not been deleted.',
          'VERIFICATION_ERROR'
        );
        return null;
      } finally {
        hydrating = null;
      }
    })();
    return hydrating;
  }

  function clearOfflineMode() {
    activated = false;
    locked = false;
    context = null;
    window.__attendigoOfflineContext = null;
    stopLeaseEnforcement();
    delete document.documentElement.dataset.attendigoOfflineMode;
    const existingLock = document.getElementById('attendigoOfflineLockNotice');
    if (existingLock) existingLock.remove();
    restoreHiddenChildren();
  }

  window.addEventListener('attendigo:session-verified', event => {
    const user = event?.detail?.user;
    const identity = normalizeUserIdentity(user);
    if (identity) trackedIdentity = identity;
    const parsedExp = Date.parse(event?.detail?.expiresAt || '');
    trackedSessionExpiresAt = Number.isFinite(parsedExp) ? parsedExp : null;
    locked = false;
    stopLeaseEnforcement();
  });

  window.addEventListener('attendigo:offline-readiness', event => {
    const detail = event?.detail;
    if (detail?.status === 'READY' && detail?.expiresAt) {
      leaseEverVerified = true;
      if (isDeviceDisconnected() && !document.hidden) {
        void revalidateAuthorization({ trigger: 'readiness-while-offline', forceLockIfUnauthorized: true });
      }
    }
  });

  window.addEventListener('attendigo:connectivity-change', event => {
    const state = event?.detail?.state || (navigator.onLine === false ? 'OFFLINE' : 'ONLINE');
    document.documentElement.dataset.attendigoConnectivity = state;
    if (state === 'ONLINE') {
      stopLeaseEnforcement();
    } else if (state === 'OFFLINE' || state === 'SERVER_UNAVAILABLE') {
      if (!document.hidden) {
        void revalidateAuthorization({
          trigger: 'connectivity-' + state.toLowerCase(),
          forceLockIfUnauthorized: true
        });
      }
    }
  });

  window.addEventListener('offline', () => {
    document.documentElement.dataset.attendigoConnectivity = 'OFFLINE';
    if (!document.hidden) {
      void revalidateAuthorization({ trigger: 'browser-offline', forceLockIfUnauthorized: true });
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      stopLeaseEnforcement();
      return;
    }
    if (isDeviceDisconnected() || (trackedSessionExpiresAt && Date.now() >= trackedSessionExpiresAt)) {
      void revalidateAuthorization({ trigger: 'standby-resume', forceLockIfUnauthorized: true });
    }
  });

  document.addEventListener('resume', () => {
    if (!document.hidden && isDeviceDisconnected()) {
      void revalidateAuthorization({ trigger: 'device-resume', forceLockIfUnauthorized: true });
    }
  });

  window.addEventListener('focus', () => {
    if (!document.hidden && isDeviceDisconnected()) {
      void revalidateAuthorization({ trigger: 'window-focus', forceLockIfUnauthorized: true });
    }
  });

  window.addEventListener('pageshow', event => {
    if (!document.hidden && isDeviceDisconnected()) {
      void revalidateAuthorization({
        trigger: event?.persisted ? 'bfcache-pageshow' : 'pageshow',
        forceLockIfUnauthorized: true
      });
    }
  });

  window.AttendigoInlineOffline = Object.freeze({
    enter: hydrateNative,
    hydrateNative,
    revalidateAuthorization,
    active,
    getContext,
    isOfflineMode,
    clearOfflineMode
  });
})();
