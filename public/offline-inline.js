/* Seamless native offline coordinator for Attendigo's seven portals.
 * Never replaces the native dashboard DOM, never hides native navigation,
 * never polls on an aggressive timer, and never reloads on reconnect.
 * Cold offline access unlocks ONLY after cryptographic ECDSA P-256 lease
 * verification + non-extractable device key proof-of-possession + canonical
 * route match. */
(() => {
  'use strict';
  const ROUTES = new Set(['/portal.html', '/principal.html', '/student-portal.html', '/parent-portal.html']);
  if (!ROUTES.has(location.pathname)) return;

  let hydrating = null;
  let activated = false;
  let context = null;
  let leaseExpiryTimer = null;

  function active() { return activated; }
  function getContext() { return context; }
  function isOfflineMode() {
    if (activated) return true;
    const conn = window.AttendigoConnectivity?.getState?.();
    if (conn) return !conn.online;
    return navigator.onLine === false;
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

  function showLockNotice(titleText, bodyText) {
    const existing = document.getElementById('attendigoOfflineLockNotice');
    if (existing) existing.remove();
    const overlay = document.createElement('div');
    overlay.id = 'attendigoOfflineLockNotice';
    overlay.setAttribute('role', 'alert');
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
      }
    }
  }

  function scheduleLeaseExpiry(claims) {
    if (leaseExpiryTimer !== null) { clearTimeout(leaseExpiryTimer); leaseExpiryTimer = null; }
    const remainingMs = Number(claims?.expiresAt) - Date.now();
    if (!Number.isFinite(remainingMs) || remainingMs <= 0 || remainingMs > 24 * 60 * 60 * 1000) return;
    leaseExpiryTimer = setTimeout(() => {
      leaseExpiryTimer = null;
      if (!activated) return; // Already upgraded back to live online session.
      activated = false;
      context = null;
      window.__attendigoOfflineContext = null;
      showLockNotice(
        'Offline authorization expired',
        'Your device’s offline authorization window has ended. Reconnect and sign in to continue. Any saved attendance remains safely encrypted on this device.'
      );
    }, remainingMs + 1000);
    leaseExpiryTimer?.unref?.();
  }

  async function verifyRouteLease() {
    const policy = window.AttendigoOfflineDashboardPolicy;
    const store = window.AttendigoOfflineAuthorizationStore;
    if (!policy || !store?.authorize) return null;
    const workspace = policy.workspaceForPath(location.pathname);
    if (!workspace) return null;
    for (const role of workspace.roles) {
      if (!policy.matchesRoute(location.pathname, role)) continue;
      const claims = await store.authorize(role);
      if (claims && claims.role === role) return { workspace, claims };
    }
    return null;
  }

  async function hydrateNative() {
    if (activated && context) {
      // Re-verify lease hasn't expired
      if (context.claims?.expiresAt && Date.now() >= Number(context.claims.expiresAt)) {
        activated = false;
        context = null;
        window.__attendigoOfflineContext = null;
      } else {
        return context;
      }
    }
    if (hydrating) return hydrating;
    hydrating = (async () => {
      try {
        const auth = await verifyRouteLease();
        if (!auth) {
          activated = false;
          context = null;
          window.__attendigoOfflineContext = null;
          showLockNotice(
            'Offline access requires sign-in',
            'Your device does not have an active offline authorization for this portal. Connect to the internet and sign in to continue. Any previously saved attendance remains safely on this device.'
          );
          return null;
        }
        const { claims } = auth;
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

        try {
          window.dispatchEvent(new CustomEvent('attendigo:native-offline-ready', { detail: context }));
        } catch {}
        return context;
      } catch {
        activated = false;
        context = null;
        showLockNotice(
          'Offline workspace unavailable',
          'Could not verify this device’s offline authorization. Reconnect and sign in. Existing saved attendance has not been deleted.'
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
    context = null;
    window.__attendigoOfflineContext = null;
    if (leaseExpiryTimer !== null) { clearTimeout(leaseExpiryTimer); leaseExpiryTimer = null; }
    delete document.documentElement.dataset.attendigoOfflineMode;
    const existingLock = document.getElementById('attendigoOfflineLockNotice');
    if (existingLock) existingLock.remove();
  }

  window.addEventListener('attendigo:connectivity-change', event => {
    const state = event?.detail?.state || (navigator.onLine === false ? 'OFFLINE' : 'ONLINE');
    document.documentElement.dataset.attendigoConnectivity = state;
  });

  window.AttendigoInlineOffline = Object.freeze({
    enter: hydrateNative,
    hydrateNative,
    active,
    getContext,
    isOfflineMode,
    clearOfflineMode
  });
})();
