/* Portal lifecycle & resilient connectivity coordinator for Attendigo:
 * - Non-blocking background offline authorization & encrypted snapshot provisioning
 * - Snapshot completeness & freshness verification (distinguishing genuinely empty
 *   classes from incomplete/failed/stale provisioning)
 * - Resilient multi-signal connectivity detection (debouncing, wake/standby grace,
 *   exponential backoff, Render cold-start/503 detection, zero aggressive polling)
 * - Native portal shell warming via Service Worker for persistent offline access
 * - Atomic browser-wide revocation on sign-out or session invalidation
 * Never persists bearer tokens and never deletes queued attendance records. */
(() => {
  'use strict';
  const ROLES = new Set(['SCHOOL_ADMIN', 'DEPARTMENT_HEAD', 'PRINCIPAL', 'TEACHER', 'GATE_KEEPER', 'PARENT', 'STUDENT']);
  const PORTAL_ROUTES = new Set(['/portal.html', '/principal.html', '/student-portal.html', '/parent-portal.html']);
  let lastUser = null;
  let snapshotInFlight = null;
  let persistenceRequested = false;
  let provisioningFlight = null;
  let provisioningIdentity = null;
  let retryTimer = null;
  let retryAttempts = 0;
  let readinessState = { status: 'NOT_STARTED', complete: false, syncedAt: null, summary: null };

  const lifecycleDiag = {
    lastProvisionStatus: null,
    lastProvisionAt: null,
    lastSnapshotStatus: null,
    lastSnapshotAt: null,
    lastCompleteness: null,
    qrGrantsFetched: 0,
    qrGrantsSkipped: 0,
    shellWarmRequested: false,
    shellWarmConfirmed: false,
    shellWarmAt: null,
    shellWarmReason: null,
    shellWarmCachedCount: 0,
    shellWarmTotal: 0,
    shellWarmFailed: [],
    shellWarmMissing: []
  };

  function todayManilaIso(nowMs = Date.now()) {
    try {
      const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit'
      }).formatToParts(new Date(nowMs));
      const y = parts.find(p => p.type === 'year')?.value;
      const m = parts.find(p => p.type === 'month')?.value;
      const d = parts.find(p => p.type === 'day')?.value;
      if (y && m && d) return `${y}-${m}-${d}`;
    } catch {}
    return new Date(nowMs + 8 * 3600000).toISOString().slice(0, 10);
  }

  function normalizeGrade(value) {
    return String(value ?? '').trim().toLowerCase().replace(/^grade\s*/i, '');
  }
  function normalizeSection(value) {
    return String(value ?? '').trim().toLowerCase().replace(/[\s._-]+/g, '');
  }

  function findRosterEntry(teacher, gradeLevel, section) {
    const rosters = teacher?.rosters;
    if (!rosters || typeof rosters !== 'object') return { found: false, learners: [], meta: null, key: null };
    const metaMap = teacher?.rosterMeta || {};
    const exactKey = `${gradeLevel ?? ''}||${section ?? ''}`;
    if (Object.hasOwn(rosters, exactKey) && Array.isArray(rosters[exactKey])) {
      return { found: true, learners: rosters[exactKey], meta: metaMap[exactKey] || null, key: exactKey };
    }
    const targetGrade = normalizeGrade(gradeLevel);
    const targetSec = normalizeSection(section);
    for (const [k, list] of Object.entries(rosters)) {
      if (!Array.isArray(list)) continue;
      const [g, s = ''] = k.split('||');
      if (normalizeGrade(g) === targetGrade && normalizeSection(s) === targetSec) {
        return { found: true, learners: list, meta: metaMap[k] || null, key: k };
      }
    }
    return { found: false, learners: [], meta: null, key: null };
  }

  function validateSnapshotCompleteness(role, snapshot, nowMs = Date.now()) {
    if (!snapshot || !snapshot.data || typeof snapshot.data !== 'object') {
      return { complete: false, reason: 'NO_SNAPSHOT', fresh: false };
    }
    const data = snapshot.data;
    const serverDate = snapshot.serverDate || data.serverDate || null;
    const today = todayManilaIso(nowMs);
    const fresh = Boolean(!serverDate || String(serverDate).slice(0, 10) === today);
    if (!data.school || !data.school.schoolName) {
      return { complete: false, reason: 'MISSING_SCHOOL_IDENTITY', fresh };
    }
    if (role === 'TEACHER') {
      const t = data.teacher;
      if (!t || !Array.isArray(t.periods) || !t.rosters || typeof t.rosters !== 'object') {
        return { complete: false, reason: 'MISSING_TEACHER_DATA', fresh };
      }
      const requiredSections = [];
      for (const p of t.periods) {
        if (p?.schedulePolicy?.code === 'OUTSIDE_EFFECTIVE_DATES' || p?.authorizedToday === false) continue;
        if (p?.gradeLevel != null && String(p.gradeLevel).trim()) {
          requiredSections.push({ gradeLevel: p.gradeLevel, section: p.section ?? '' });
        }
      }
      for (const adv of (t.adviserAssignments || [])) {
        if (adv?.gradeLevel != null && String(adv.gradeLevel).trim()) {
          requiredSections.push({ gradeLevel: adv.gradeLevel, section: adv.section ?? '' });
        }
      }
      let missingRosters = 0;
      let totalLearners = 0;
      const seenIds = new Set();
      for (const sec of requiredSections) {
        const entry = findRosterEntry(t, sec.gradeLevel, sec.section);
        const metaInvalid = Boolean(t.rosterMeta && (!entry.meta || entry.meta.provisioned !== true));
        if (!entry.found || metaInvalid) {
          missingRosters += 1;
        } else {
          for (const l of entry.learners) if (l?.studentId) seenIds.add(l.studentId);
        }
      }
      totalLearners = seenIds.size;
      if (missingRosters > 0) {
        return {
          complete: false,
          reason: 'MISSING_TEACHER_ROSTERS',
          fresh,
          missingRosters,
          totalPeriods: t.periods.length,
          totalLearners
        };
      }
      if (t.periods.length > 0 && !t.rosterMeta) {
        // Upgrade older v1 cached snapshots that lacked rosterMeta completeness tracking
        return {
          complete: false,
          reason: 'UPGRADE_SNAPSHOT_SCHEMA',
          fresh,
          totalPeriods: t.periods.length,
          totalLearners
        };
      }
      return {
        complete: true,
        reason: fresh ? 'OK' : 'STALE_DATE',
        fresh,
        totalPeriods: t.periods.length,
        totalLearners,
        syncedAt: snapshot.syncedAt || null,
        serverDate
      };
    }
    if (role === 'GATE_KEEPER') {
      const dir = data.directory;
      if (!dir || !Array.isArray(dir.learners) || !Array.isArray(dir.staff)) {
        return { complete: false, reason: 'MISSING_GATE_DIRECTORY', fresh };
      }
      return {
        complete: true,
        reason: fresh ? 'OK' : 'STALE_DATE',
        fresh,
        learnersCount: dir.learners.length,
        staffCount: dir.staff.length,
        syncedAt: snapshot.syncedAt || null,
        serverDate
      };
    }
    if (role === 'STUDENT') {
      const st = data.student;
      if (!st || !st.profile || !Array.isArray(st.recentAttendance)) {
        return { complete: false, reason: 'MISSING_STUDENT_DATA', fresh };
      }
      return { complete: true, reason: fresh ? 'OK' : 'STALE_DATE', fresh, syncedAt: snapshot.syncedAt || null, serverDate };
    }
    if (role === 'PARENT') {
      const pa = data.parent;
      if (!pa || !Array.isArray(pa.children)) {
        return { complete: false, reason: 'MISSING_PARENT_DATA', fresh };
      }
      return { complete: true, reason: fresh ? 'OK' : 'STALE_DATE', fresh, childrenCount: pa.children.length, syncedAt: snapshot.syncedAt || null, serverDate };
    }
    if (role === 'SCHOOL_ADMIN' && !data.schoolAdmin) return { complete: false, reason: 'MISSING_ADMIN_DATA', fresh };
    if (role === 'DEPARTMENT_HEAD' && !data.departmentHead) return { complete: false, reason: 'MISSING_DEPT_DATA', fresh };
    if (role === 'PRINCIPAL' && !data.principal) return { complete: false, reason: 'MISSING_PRINCIPAL_DATA', fresh };
    return { complete: true, reason: fresh ? 'OK' : 'STALE_DATE', fresh, syncedAt: snapshot.syncedAt || null, serverDate };
  }

  const reportedReadiness = new Map();
  function reportOperationalReadiness(status) {
    if (!['READY','INCOMPLETE','ASSETS_INCOMPLETE','SNAPSHOT_UNAVAILABLE','AUTHORIZATION_UNAVAILABLE'].includes(status)) return;
    if (navigator.onLine === false || typeof fetch !== 'function' || !lastUser || !ROLES.has(lastUser.role)) return;
    const key = String(lastUser.schoolId || '') + ':' + String(lastUser.studentAccountId || lastUser.userId || '') + ':' + status;
    const stamp = Date.now();
    if (stamp - (reportedReadiness.get(key) || 0) < 600000) return;
    reportedReadiness.set(key, stamp);
    if (reportedReadiness.size > 50) reportedReadiness.delete(reportedReadiness.keys().next().value);
    // Only the enumerated status is transmitted. No identity, snapshot, asset list,
    // queue contents or attendance records are included. Never block provisioning.
    void fetch('/api/offline/readiness-diagnostic', {
      method: 'POST', credentials: 'same-origin', cache: 'no-store',
      headers: {'Content-Type':'application/json'}, body: JSON.stringify({status})
    }).then(response => {
      if (!response.ok && reportedReadiness.get(key) === stamp) reportedReadiness.delete(key);
    }).catch(() => {
      if (reportedReadiness.get(key) === stamp) reportedReadiness.delete(key);
    });
  }

  // Refresh diagnostic evidence only while an authenticated school portal is visible.
  // READY is revalidated from the signed lease, complete snapshot and SW-confirmed shell.
  // This does not request a new lease or mutate attendance/portal state.
  let readinessDiagnosticTimer = null;
  let readinessDiagnosticInFlight = false;
  async function refreshOperationalReadiness() {
    if (readinessDiagnosticInFlight || !lastUser || document.hidden || navigator.onLine === false ||
        provisioningFlight || ['LOCKED','ACCOUNT_CHANGED'].includes(readinessState.status) || !ROLES.has(lastUser.role) || lastUser.mustChangePassword) return;
    const user = lastUser;
    readinessDiagnosticInFlight = true;
    try {
      const claims = await window.AttendigoOfflineAuthorizationStore?.authorize?.(user.role);
      if (lastUser !== user) return;
      if (!claims) { reportOperationalReadiness('AUTHORIZATION_UNAVAILABLE'); return; }
      const snapshot = await window.AttendigoOfflineSnapshots?.read?.(claims);
      if (lastUser !== user) return;
      if (!snapshot) { reportOperationalReadiness('SNAPSHOT_UNAVAILABLE'); return; }
      const complete = validateSnapshotCompleteness(claims.role, snapshot);
      const tools = verifyRoleAttendanceTools(claims.role, snapshot);
      if (!complete.complete || !tools.ready) { reportOperationalReadiness('INCOMPLETE'); return; }
      const warm = await warmNativePortalShell(claims.role);
      if (lastUser !== user || document.hidden || navigator.onLine === false) return;
      if (!warm.ok) { reportOperationalReadiness('ASSETS_INCOMPLETE'); return; }
      const verified = await window.AttendigoOfflineAuthorizationStore?.authorize?.(user.role);
      if (lastUser === user && !document.hidden && navigator.onLine !== false)
        reportOperationalReadiness(verified ? 'READY' : 'AUTHORIZATION_UNAVAILABLE');
    } catch {} finally { readinessDiagnosticInFlight = false; }
  }
  function scheduleOperationalReadiness() {
    if (readinessDiagnosticTimer !== null) clearTimeout(readinessDiagnosticTimer);
    readinessDiagnosticTimer = null;
    if (!lastUser || document.hidden || navigator.onLine === false || ['LOCKED','ACCOUNT_CHANGED'].includes(readinessState.status)) return;
    // Stagger checks across clients. Revalidate no more often than 20–25 minutes.
    readinessDiagnosticTimer = setTimeout(async () => {
      readinessDiagnosticTimer = null;
      await refreshOperationalReadiness();
      scheduleOperationalReadiness();
    }, 1200000 + Math.floor(Math.random() * 300000));
    readinessDiagnosticTimer?.unref?.();
  }
  function publishReadiness(status, detail = {}) {
    readinessState = { status, ...detail };
    try { reportOperationalReadiness(status); } catch {}
    if (['READY','INCOMPLETE','ASSETS_INCOMPLETE','SNAPSHOT_UNAVAILABLE','AUTHORIZATION_UNAVAILABLE','LOCKED','ACCOUNT_CHANGED'].includes(status)) scheduleOperationalReadiness();
    // Keep the legacy page-top paragraph hidden so the Attendance Sync Center
    // serves as the single primary status indicator without redundant banners.
    const indicator = document.getElementById?.('offlineDeviceReadiness');
    if (indicator) {
      indicator.hidden = true;
      indicator.dataset.ready = status === 'READY' ? 'true' : 'false';
      indicator.dataset.status = status;
    }
    try { window.dispatchEvent(new CustomEvent('attendigo:offline-readiness', { detail: readinessState })); } catch {}
  }

  function retryPreparation(user) {
    if (retryTimer !== null) clearTimeout(retryTimer);
    retryAttempts = Math.min(retryAttempts + 1, 5);
    const delays = [5000, 12000, 25000, 45000, 60000];
    const delay = delays[retryAttempts - 1] || 60000;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      if (lastUser === user && navigator.onLine !== false && !document.hidden) {
        void provisionAndSnapshot(user);
      }
    }, delay);
    retryTimer?.unref?.();
  }

  function captureUiPreferences(claims, schoolBrandColor) {
    let preference = 'light';
    let resolved = 'light';
    try {
      const accountKey = 'attendance-dashboard-appearance:' + String(claims.schoolId || 'platform') + ':' + String(claims.accountId || 'guest');
      let stored = typeof localStorage !== 'undefined' ? localStorage.getItem(accountKey) : null;
      if (!stored && claims.role === 'PRINCIPAL' && typeof localStorage !== 'undefined') {
        const principalStored = localStorage.getItem('attendigo.principal.theme');
        if (principalStored === 'light' || principalStored === 'dark' || principalStored === 'system') stored = principalStored;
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
    const entitlementFeatures = window.__attendigoSchoolEntitlements?.features && typeof window.__attendigoSchoolEntitlements.features === 'object'
      ? { ...window.__attendigoSchoolEntitlements.features }
      : null;
    const entitlementConfigured = typeof window.__attendigoSchoolEntitlements?.configured === 'boolean'
      ? window.__attendigoSchoolEntitlements.configured
      : null;
    return {
      themePreference: preference,
      resolvedTheme: resolved,
      brandColor,
      ...(entitlementFeatures ? { entitlementFeatures } : {}),
      ...(entitlementConfigured !== null ? { entitlementConfigured } : {})
    };
  }

  async function checkReachability(timeoutMs = 4000) {
    if (navigator.onLine === false) return { ok: false, dbAvailable: false, offline: true, reason: 'BROWSER_OFFLINE' };
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
    try {
      const res = await fetch('/api/offline/reachability', {
        credentials: 'same-origin',
        cache: 'no-store',
        ...(controller ? { signal: controller.signal } : {})
      });
      const data = await res.json().catch(() => ({}));
      const serverStarting = res.status === 502 || res.status === 503 || res.status === 504;
      return {
        ok: Boolean(res.ok && data.ok && data.dbAvailable !== false),
        dbAvailable: Boolean(data.dbAvailable),
        offlineSigningConfigured: Boolean(data.offlineSigningConfigured),
        status: res.status,
        serverUnavailable: serverStarting || (res.ok && data.dbAvailable === false),
        reason: serverStarting ? 'SERVER_STARTUP_OR_OUTAGE' : (res.ok && data.dbAvailable === false ? 'DB_UNAVAILABLE' : (res.ok ? 'OK' : 'HTTP_' + res.status)),
        serverTime: data.serverTime || null
      };
    } catch (err) {
      const timedOut = err?.name === 'AbortError';
      return {
        ok: false,
        dbAvailable: false,
        unreachable: true,
        timedOut,
        reason: timedOut ? 'PROBE_TIMEOUT' : 'NETWORK_UNREACHABLE'
      };
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
  }

  // ---- Resilient Connectivity Manager (shared across all 7 portals) ----
  const connectivity = {
    state: navigator.onLine === false ? 'OFFLINE' : 'ONLINE',
    online: navigator.onLine !== false,
    serverReachable: navigator.onLine !== false,
    dbAvailable: navigator.onLine !== false,
    reason: navigator.onLine === false ? 'BROWSER_OFFLINE' : 'INITIAL',
    lastCheckedAt: null,
    lastOnlineAt: navigator.onLine !== false ? new Date().toISOString() : null,
    consecutiveFailures: 0,
    transitionTimestamps: [],
    lastHiddenAt: null,
    standbyGraceUntil: 0,
    probeInFlight: null,
    offlineDebounceTimer: null,
    wakeSettleTimer: null,
    backoffTimer: null,
    heartbeatTimer: null
  };

  function getConnectivityState() {
    return {
      state: connectivity.state,
      online: connectivity.state === 'ONLINE',
      browserOnline: navigator.onLine !== false,
      serverReachable: connectivity.serverReachable,
      dbAvailable: connectivity.dbAvailable,
      reason: connectivity.reason,
      lastCheckedAt: connectivity.lastCheckedAt,
      lastOnlineAt: connectivity.lastOnlineAt,
      consecutiveFailures: connectivity.consecutiveFailures
    };
  }

  function recordTransition(nextState, detail = {}) {
    const prevState = connectivity.state;
    const now = Date.now();
    connectivity.transitionTimestamps = connectivity.transitionTimestamps.filter(t => now - t < 30000);
    if (prevState !== nextState) {
      connectivity.transitionTimestamps.push(now);
    }
    let resolvedState = nextState;
    if (nextState !== 'ONLINE' && nextState !== 'OFFLINE' && connectivity.transitionTimestamps.length >= 4) {
      resolvedState = 'INTERMITTENT';
    }
    connectivity.state = resolvedState;
    connectivity.online = resolvedState === 'ONLINE';
    if (detail.serverReachable !== undefined) connectivity.serverReachable = detail.serverReachable;
    if (detail.dbAvailable !== undefined) connectivity.dbAvailable = detail.dbAvailable;
    if (detail.reason) connectivity.reason = detail.reason;
    connectivity.lastCheckedAt = new Date().toISOString();
    if (resolvedState === 'ONLINE') {
      connectivity.lastOnlineAt = connectivity.lastCheckedAt;
      connectivity.consecutiveFailures = 0;
    }
    const snapshot = getConnectivityState();
    try {
      window.dispatchEvent(new CustomEvent('attendigo:connectivity-change', {
        detail: { ...snapshot, previousState: prevState }
      }));
    } catch {}

    if (prevState !== 'ONLINE' && resolvedState === 'ONLINE') {
      try {
        window.dispatchEvent(new CustomEvent('attendigo:connectivity-restored', { detail: snapshot }));
      } catch {}
      if (lastUser) void provisionAndSnapshot(lastUser);
      if (window.AttendigoOffline?.sync) void window.AttendigoOffline.sync({ manual: true });
    }
    scheduleConnectivityNextCheck();
  }

  function scheduleConnectivityNextCheck() {
    if (connectivity.backoffTimer !== null) { clearTimeout(connectivity.backoffTimer); connectivity.backoffTimer = null; }
    if (connectivity.heartbeatTimer !== null) { clearTimeout(connectivity.heartbeatTimer); connectivity.heartbeatTimer = null; }
    if (document.hidden) return;
    if (connectivity.state === 'ONLINE') {
      // Gentle heartbeat only while visible & healthy (60s, never aggressive polling).
      connectivity.heartbeatTimer = setTimeout(() => {
        connectivity.heartbeatTimer = null;
        if (!document.hidden && connectivity.state === 'ONLINE' && navigator.onLine !== false) {
          void probeConnectivity({ trigger: 'heartbeat' });
        }
      }, 60000);
      connectivity.heartbeatTimer?.unref?.();
      return;
    }
    if (navigator.onLine === false) return; // Wait for browser 'online' event in airplane mode.
    const step = Math.min(connectivity.consecutiveFailures, 4);
    const baseMs = [5000, 10000, 20000, 30000, 30000][step] || 30000;
    const jitter = Math.floor(Math.random() * 1500);
    connectivity.backoffTimer = setTimeout(() => {
      connectivity.backoffTimer = null;
      if (!document.hidden && navigator.onLine !== false) {
        void probeConnectivity({ trigger: 'backoff' });
      }
    }, baseMs + jitter);
    connectivity.backoffTimer?.unref?.();
  }

  async function probeConnectivity({ trigger = 'manual', forceImmediate = false } = {}) {
    if (navigator.onLine === false) {
      connectivity.consecutiveFailures += 1;
      recordTransition('OFFLINE', { serverReachable: false, dbAvailable: false, reason: 'BROWSER_OFFLINE' });
      return getConnectivityState();
    }
    if (connectivity.probeInFlight) return connectivity.probeInFlight;
    const run = (async () => {
      try {
        const health = await checkReachability(4000);
        if (health.ok && health.dbAvailable) {
          recordTransition('ONLINE', { serverReachable: true, dbAvailable: true, reason: 'OK' });
          return getConnectivityState();
        }
        connectivity.consecutiveFailures += 1;
        const inStandbyGrace = Date.now() < connectivity.standbyGraceUntil;
        // Require 2 consecutive failures while browser reports online (or during wake grace)
        // to avoid flickering into offline mode on transient radio/standby hiccups.
        if (!forceImmediate && connectivity.state === 'ONLINE' && (inStandbyGrace || connectivity.consecutiveFailures < 2)) {
          const retryMs = inStandbyGrace ? 1500 : 1200;
          if (connectivity.backoffTimer !== null) clearTimeout(connectivity.backoffTimer);
          connectivity.backoffTimer = setTimeout(() => {
            connectivity.backoffTimer = null;
            if (!document.hidden) void probeConnectivity({ trigger: 'confirm-failure' });
          }, retryMs);
          connectivity.backoffTimer?.unref?.();
          return getConnectivityState();
        }
        const nextState = health.offline ? 'OFFLINE'
          : health.serverUnavailable ? 'SERVER_UNAVAILABLE'
          : 'SERVER_UNAVAILABLE';
        recordTransition(nextState, {
          serverReachable: false,
          dbAvailable: Boolean(health.dbAvailable),
          reason: health.reason || 'SERVER_UNREACHABLE'
        });
        return getConnectivityState();
      } finally {
        if (connectivity.probeInFlight === run) connectivity.probeInFlight = null;
      }
    })();
    connectivity.probeInFlight = run;
    return run;
  }

  function reportTransportFailure(reason = 'API_TRANSPORT_ERROR') {
    if (navigator.onLine === false) {
      recordTransition('OFFLINE', { serverReachable: false, dbAvailable: false, reason: 'BROWSER_OFFLINE' });
      return;
    }
    if (connectivity.state === 'ONLINE') {
      void probeConnectivity({ trigger: reason });
    }
  }

  function reportOnlineSuccess() {
    if (connectivity.state !== 'ONLINE') {
      recordTransition('ONLINE', { serverReachable: true, dbAvailable: true, reason: 'API_SUCCESS' });
    } else {
      connectivity.consecutiveFailures = 0;
      connectivity.lastOnlineAt = new Date().toISOString();
    }
  }

  function handleWakeOrResume(source) {
    if (document.hidden) return;
    const hiddenDuration = connectivity.lastHiddenAt ? Date.now() - connectivity.lastHiddenAt : 0;
    connectivity.lastHiddenAt = null;
    if (hiddenDuration >= 5000 || source === 'resume' || source === 'pageshow') {
      // Allow mobile Wi-Fi/cellular radio a short settle window after standby/screen unlock.
      connectivity.standbyGraceUntil = Date.now() + 4500;
      if (connectivity.wakeSettleTimer !== null) clearTimeout(connectivity.wakeSettleTimer);
      connectivity.wakeSettleTimer = setTimeout(() => {
        connectivity.wakeSettleTimer = null;
        if (!document.hidden) {
          void probeConnectivity({ trigger: source });
        }
      }, 650);
      connectivity.wakeSettleTimer?.unref?.();
    } else {
      scheduleConnectivityNextCheck();
    }
  }

  function collectRequiredPortalAssets(route, role) {
    const assets = new Set([
      route,
      '/portal-login.html',
      '/login-routing.js',
      '/portal-login.js?v=19',
      '/offline-dashboard-policy.js?v=1',
      '/offline-lease-crypto.js?v=1',
      '/offline-authorization-store.js?v=1',
      '/offline-snapshot-store.js?v=1',
      '/offline-attendance.js?v=6',
      '/offline-inline.js?v=4',
      '/offline-lifecycle.js?v=6',
      '/session-guard.js?v=10',
      '/attendance-sync-center.js?v=5',
      '/attendance-sync-center.css?v=5'
    ]);
    if (role === 'TEACHER') {
      for (const a of ['/manual-folio.js?v=22', '/manual-folio.css?v=13', '/offline-qr-client.js?v=1', '/offline-sheet.html', '/offline-sheet.js?v=8', '/vendor/html5-qrcode.min.js', '/vendor/qrcode-browser.js', '/staff-precise-location.js?v=1', '/staff-lunch-ui.js?v=11', '/staff-lunch-scanner.js?v=1', '/staff-lunch.css?v=9']) {
        assets.add(a);
      }
    } else if (role === 'DEPARTMENT_HEAD' || role === 'SCHOOL_ADMIN') {
      for (const a of ['/offline-qr-client.js?v=1', '/vendor/html5-qrcode.min.js', '/vendor/qrcode-browser.js', '/staff-precise-location.js?v=1', '/staff-lunch-ui.js?v=11', '/staff-lunch-scanner.js?v=1', '/staff-lunch.css?v=9']) {
        assets.add(a);
      }
    } else if (role === 'GATE_KEEPER') {
      for (const a of ['/vendor/html5-qrcode.min.js', '/gate-offline.html', '/gate-offline.js?v=10']) {
        assets.add(a);
      }
    } else if (role === 'STUDENT') {
      for (const a of ['/student-qr-scanner.js?v=7', '/vendor/html5-qrcode.min.js', '/offline-qr-client.js?v=1', '/student-qr-offline.html', '/student-qr-offline.js?v=4', '/student-qr-offline-page.js?v=5']) {
        assets.add(a);
      }
    }
    if (typeof document.querySelectorAll === 'function') {
      for (const link of document.querySelectorAll('link[rel="stylesheet"][href], link[rel="preload"][href], link[rel="icon"][href], link[rel="apple-touch-icon"][href], link[rel="manifest"][href]')) {
        const href = link.getAttribute?.('href');
        if (href && href.startsWith('/') && !href.startsWith('//') && !href.startsWith('/api/')) assets.add(href);
      }
      for (const script of document.querySelectorAll('script[src]')) {
        const src = script.getAttribute?.('src');
        if (src && src.startsWith('/') && !src.startsWith('//') && !src.startsWith('/api/')) assets.add(src);
      }
    }
    return [...assets];
  }

  async function resolveControllingServiceWorker(timeoutMs = 5000) {
    const sw = typeof navigator !== 'undefined' ? navigator.serviceWorker : null;
    if (!sw) return null;
    if (sw.controller && typeof sw.controller.postMessage === 'function') return sw.controller;
    if (!sw.ready && typeof sw.addEventListener !== 'function') return null;
    return await new Promise(resolve => {
      let settled = false;
      const done = worker => {
        if (settled) return;
        settled = true;
        if (timer !== null) clearTimeout(timer);
        try { sw.removeEventListener?.('controllerchange', onController); } catch {}
        resolve(worker && typeof worker.postMessage === 'function' ? worker : null);
      };
      const onController = () => {
        if (sw.controller) done(sw.controller);
      };
      const timer = setTimeout(() => done(sw.controller || null), timeoutMs);
      timer?.unref?.();
      try { sw.addEventListener?.('controllerchange', onController); } catch {}
      if (sw.ready && typeof sw.ready.then === 'function') {
        sw.ready.then(() => {
          if (sw.controller) done(sw.controller);
        }).catch(() => {});
      }
    });
  }

  function verifyRoleAttendanceTools(role, snapshot) {
    if (!snapshot?.data) return { ready: false, reason: 'NO_SNAPSHOT' };
    if (role === 'TEACHER') {
      const t = snapshot.data.teacher;
      if (!t || !Array.isArray(t.periods) || !t.rosters || typeof t.rosters !== 'object') {
        return { ready: false, reason: 'MISSING_TEACHER_TOOLS' };
      }
      const statuses = t.offlineQrGrantStatus || null;
      if (statuses && typeof statuses === 'object') {
        for (const p of t.periods) {
          if (p?.schedulePolicy?.eligible === false || p?.scheduledToday === false || p?.isAssignedTeacher === false) continue;
          if (statuses[p.periodId]?.status === 'UNAVAILABLE') {
            return { ready: false, reason: 'TEACHER_QR_GRANTS_PENDING' };
          }
        }
      }
      return { ready: true, reason: 'OK' };
    }
    if (role === 'GATE_KEEPER') {
      const dir = snapshot.data.directory;
      if (!dir || !Array.isArray(dir.learners) || !Array.isArray(dir.staff)) {
        return { ready: false, reason: 'MISSING_GATE_DIRECTORY' };
      }
      return { ready: true, reason: 'OK' };
    }
    if (role === 'STUDENT') {
      const st = snapshot.data.student;
      if (!st || !st.profile || !Array.isArray(st.recentAttendance)) {
        return { ready: false, reason: 'MISSING_STUDENT_TOOLS' };
      }
      if (!st.offlineQrIssuerPublicKey) {
        return { ready: false, reason: 'MISSING_STUDENT_QR_KEY' };
      }
      return { ready: true, reason: 'OK' };
    }
    return { ready: true, reason: 'OK' };
  }

  async function warmNativePortalShell(role = lastUser?.role || null) {
    const route = window.location?.pathname || '';
    if (!PORTAL_ROUTES.has(route)) {
      return { ok: false, reason: 'NON_PORTAL_ROUTE', route, cachedCount: 0, totalRequested: 0, failedAssets: [], missingAssets: [] };
    }
    const assets = collectRequiredPortalAssets(route, role);
    const worker = await resolveControllingServiceWorker(5000);
    if (!worker || typeof worker.postMessage !== 'function') {
      lifecycleDiag.shellWarmConfirmed = false;
      lifecycleDiag.shellWarmReason = 'SERVICE_WORKER_NOT_CONTROLLING';
      lifecycleDiag.shellWarmMissing = [route];
      return {
        ok: false,
        reason: 'SERVICE_WORKER_NOT_CONTROLLING',
        route,
        cachedCount: 0,
        totalRequested: assets.length,
        failedAssets: [],
        missingAssets: [route]
      };
    }
    if (typeof MessageChannel !== 'function') {
      lifecycleDiag.shellWarmConfirmed = false;
      lifecycleDiag.shellWarmReason = 'MESSAGE_CHANNEL_UNAVAILABLE';
      return {
        ok: false,
        reason: 'MESSAGE_CHANNEL_UNAVAILABLE',
        route,
        cachedCount: 0,
        totalRequested: assets.length,
        failedAssets: [],
        missingAssets: [route]
      };
    }
    lifecycleDiag.shellWarmRequested = true;
    const reply = await new Promise(resolve => {
      let settled = false;
      const channel = new MessageChannel();
      const finish = data => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try { channel.port1.close?.(); } catch {}
        resolve(data);
      };
      const timer = setTimeout(() => finish({
        ok: false,
        reason: 'SW_CONFIRM_TIMEOUT',
        route,
        totalRequested: assets.length,
        cachedCount: 0,
        failedAssets: [],
        missingAssets: [route]
      }), 20000);
      timer?.unref?.();
      channel.port1.onmessage = ev => finish(ev?.data || null);
      try {
        worker.postMessage({ type: 'ATTENDIGO_WARM_PORTAL_SHELL', route, assets }, [channel.port2]);
      } catch {
        finish({
          ok: false,
          reason: 'SW_POST_MESSAGE_FAILED',
          route,
          totalRequested: assets.length,
          cachedCount: 0,
          failedAssets: [],
          missingAssets: [route]
        });
      }
    });

    let ok = Boolean(
      reply &&
      reply.ok === true &&
      reply.route === route &&
      (!Array.isArray(reply.failedAssets) || reply.failedAssets.length === 0) &&
      (!Array.isArray(reply.missingAssets) || reply.missingAssets.length === 0)
    );
    let reason = ok ? 'OK' : (reply?.reason || 'ASSET_CACHE_INCOMPLETE');
    const failedAssets = Array.isArray(reply?.failedAssets) ? reply.failedAssets : [];
    const missingAssets = Array.isArray(reply?.missingAssets) ? [...reply.missingAssets] : [];

    // Belt-and-suspenders verification via Cache Storage directly when available.
    if (ok && typeof caches !== 'undefined' && typeof caches.match === 'function') {
      try {
        const [shellHit, loginHit] = await Promise.all([
          caches.match(route),
          caches.match('/portal-login.html')
        ]);
        if (!shellHit || !shellHit.ok) {
          ok = false;
          reason = 'SHELL_CACHE_MISSING';
          if (!missingAssets.includes(route)) missingAssets.push(route);
        }
        if (!loginHit || !loginHit.ok) {
          ok = false;
          reason = 'LOGIN_SHELL_CACHE_MISSING';
          if (!missingAssets.includes('/portal-login.html')) missingAssets.push('/portal-login.html');
        }
      } catch {}
    }

    lifecycleDiag.shellWarmConfirmed = ok;
    lifecycleDiag.shellWarmAt = new Date().toISOString();
    lifecycleDiag.shellWarmReason = reason;
    lifecycleDiag.shellWarmCachedCount = Number(reply?.cachedCount || 0);
    lifecycleDiag.shellWarmTotal = Number(reply?.totalRequested || assets.length);
    lifecycleDiag.shellWarmFailed = failedAssets;
    lifecycleDiag.shellWarmMissing = missingAssets;

    return {
      ok,
      reason,
      cacheName: reply?.cacheName || null,
      route,
      cachedCount: Number(reply?.cachedCount || 0),
      totalRequested: Number(reply?.totalRequested || assets.length),
      failedAssets,
      missingAssets
    };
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

  async function refreshTeacherLunchQrGrants(claims, snapshotData) {
    if (claims.role !== 'TEACHER' || !snapshotData?.lunchQr) return snapshotData;
    const lunch = snapshotData.lunchQr;
    const assignments = lunch.presenterAssignments || {};
    const assignedSlots = ['AM_OUT', 'PM_IN'].filter(slot => assignments[slot] === true);
    const offlineGrants = {};
    const offlineGrantStatus = {};
    if (!assignedSlots.length) {
      return {
        ...snapshotData,
        lunchQr: { ...lunch, offlineGrants, offlineGrantStatus }
      };
    }
    const store = window.AttendigoOfflineAuthorizationStore;
    const devicePublicKey = store?.getDevicePublicKey ? await store.getDevicePublicKey('TEACHER') : null;
    for (const slot of assignedSlots) {
      if (lunch.enabled === false) {
        offlineGrantStatus[slot] = { status: 'LUNCH_QR_DISABLED', message: 'Lunch QR is disabled in your department.' };
        continue;
      }
      if (!lunch.locationPolicy?.configured) {
        offlineGrantStatus[slot] = { status: 'DEPARTMENT_LOCATION_NOT_CONFIGURED', message: 'Department attendance location is not active.' };
        continue;
      }
      if (!devicePublicKey) {
        offlineGrantStatus[slot] = { status: 'UNAVAILABLE', message: 'Device offline signing key is still initializing.' };
        continue;
      }
      try {
        const res = await fetch('/api/staff-attendance/lunch/offline-grant', {
          method: 'POST',
          credentials: 'same-origin',
          cache: 'no-store',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            slot,
            schoolDate: snapshotData.serverDate || lunch.schoolDate,
            devicePublicKey
          })
        });
        const body = await res.json().catch(() => ({}));
        if (res.ok && body?.payload && body?.signature) {
          offlineGrants[slot] = body;
          offlineGrantStatus[slot] = {
            status: 'READY',
            grantId: body.grantId || null,
            expiresAt: body.expiresAt || null,
            message: 'Offline Lunch QR presenter authorization ready.'
          };
        } else {
          offlineGrantStatus[slot] = {
            status: body.code || (res.status === 403 ? 'NOT_ASSIGNED_PRESENTER' : 'UNAVAILABLE'),
            message: body.error || 'Offline Lunch QR presenter grant is not available.'
          };
        }
      } catch {
        offlineGrantStatus[slot] = { status: 'UNAVAILABLE', message: 'Unable to reach school server for offline Lunch QR grant.' };
      }
    }
    return {
      ...snapshotData,
      lunchQr: { ...lunch, offlineGrants, offlineGrantStatus }
    };
  }

  function teacherNeedsLunchGrantRefresh(cached) {
    const lunch = cached?.data?.lunchQr;
    if (!lunch || lunch.enabled === false || !lunch.locationPolicy?.configured) return false;
    const assignments = lunch.presenterAssignments || {};
    const grants = lunch.offlineGrants || {};
    const statuses = lunch.offlineGrantStatus || {};
    const now = Date.now();
    for (const slot of ['AM_OUT', 'PM_IN']) {
      if (assignments[slot] !== true) continue;
      const g = grants[slot];
      if (g?.payload && g?.signature && g?.expiresAt && Date.parse(g.expiresAt) > now + 5 * 60 * 1000) continue;
      const st = statuses[slot]?.status;
      if (['NOT_ASSIGNED_PRESENTER', 'LUNCH_QR_DISABLED', 'DEPARTMENT_LOCATION_NOT_CONFIGURED'].includes(st)) continue;
      return true;
    }
    return false;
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

  async function refreshSnapshot(claims, { forceFull = false } = {}) {
    if (!claims || !window.AttendigoOfflineSnapshots) return { status: 'SKIPPED' };
    if (snapshotInFlight) return snapshotInFlight;
    snapshotInFlight = (async () => {
      try {
        let etag = forceFull ? null : await window.AttendigoOfflineSnapshots.getEtag(claims);
        // If local cached snapshot is missing or a v2 snapshot is incomplete, bypass ETag to download full snapshot.
        if (etag) {
          const existing = await window.AttendigoOfflineSnapshots.read(claims);
          if (!existing?.data) {
            etag = null;
          } else if (existing.data.teacher?.rosterMeta || (existing.snapshotVersion && existing.snapshotVersion >= 2)) {
            const check = validateSnapshotCompleteness(claims.role, existing);
            if (!check.complete) etag = null;
          }
        }
        const headers = etag ? { 'If-None-Match': etag } : {};
        const controller = typeof AbortController === 'function' ? new AbortController() : null;
        const timer = controller ? setTimeout(() => controller.abort(), 12000) : null;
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
          try {
            const cached = await window.AttendigoOfflineSnapshots.read(claims);
            if (!cached?.data || ((cached.data.teacher?.rosterMeta || (cached.snapshotVersion && cached.snapshotVersion >= 2)) && !validateSnapshotCompleteness(claims.role, cached).complete)) {
              // Local copy is missing or v2-incomplete despite 304; re-fetch without ETag.
              snapshotInFlight = null;
              return await refreshSnapshot(claims, { forceFull: true });
            }
            if (cached?.data) {
              const latestUi = captureUiPreferences(claims, cached.data.school?.brandColor);
              const uiChanged = JSON.stringify(cached.data.uiPreferences || null) !== JSON.stringify(latestUi);
              const needQr = claims.role === 'TEACHER' && teacherNeedsGrantRefresh(cached);
              const needLunchQr = claims.role === 'TEACHER' && teacherNeedsLunchGrantRefresh(cached);
              if (uiChanged || needQr || needLunchQr) {
                let updatedData = { ...cached.data, uiPreferences: latestUi };
                if (needQr) updatedData = await refreshTeacherQrGrants(claims, updatedData);
                if (needLunchQr) updatedData = await refreshTeacherLunchQrGrants(claims, updatedData);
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
        if (claims.role === 'TEACHER') {
          const previous = await window.AttendigoOfflineSnapshots.read(claims);
          if (!previous || previous.serverDate !== payload.serverDate) {
            await window.AttendigoOfflineSnapshots.save(claims, { ...payload, data: enrichedData });
            publishReadiness('SNAPSHOT_READY', { role: claims.role, complete: false });
          }
        }
        enrichedData = await refreshTeacherQrGrants(claims, enrichedData);
        enrichedData = await refreshTeacherLunchQrGrants(claims, enrichedData);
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
    const identity = JSON.stringify([user?.role, user?.schoolId, user?.studentAccountId || user?.userId, user?.departmentId ?? null]);
    if (provisioningFlight) {
      if (provisioningIdentity === identity) return provisioningFlight;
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
    publishReadiness('PREPARING', { role: user.role, complete: false });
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
      publishReadiness('UNAVAILABLE', { reason: 'PROVISIONING_MODULE', complete: false });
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
        const completeness = validateSnapshotCompleteness(claims.role, snapshot);
        const toolsCheck = verifyRoleAttendanceTools(claims.role, snapshot);
        lifecycleDiag.lastCompleteness = completeness;
        if (snapshot && ['SAVED', 'UNCHANGED'].includes(refreshed?.status) && completeness.complete && toolsCheck.ready) {
          publishReadiness('CACHING_ASSETS', {
            role: claims.role,
            complete: false,
            shellCached: false,
            syncedAt: snapshot.syncedAt || null,
            serverDate: snapshot.serverDate || null,
            summary: completeness
          });
          const shellWarm = await warmNativePortalShell(claims.role);
          if (shellWarm.ok) {
            const freshClaims = await window.AttendigoOfflineAuthorizationStore.authorize(user.role);
            if (freshClaims) {
              retryAttempts = 0;
              publishReadiness('READY', {
                role: freshClaims.role,
                expiresAt: freshClaims.expiresAt,
                syncedAt: snapshot.syncedAt || null,
                serverDate: snapshot.serverDate || null,
                complete: true,
                shellCached: true,
                assetSummary: {
                  cachedCount: shellWarm.cachedCount,
                  totalRequested: shellWarm.totalRequested,
                  cacheName: shellWarm.cacheName
                },
                summary: completeness
              });
              if (retryTimer !== null) { clearTimeout(retryTimer); retryTimer = null; }
            } else {
              publishReadiness('AUTHORIZATION_UNAVAILABLE', { complete: false, shellCached: false });
              retryPreparation(user);
            }
          } else {
            publishReadiness('ASSETS_INCOMPLETE', {
              role: claims.role,
              reason: shellWarm.reason,
              complete: false,
              shellCached: false,
              failedAssets: shellWarm.failedAssets,
              missingAssets: shellWarm.missingAssets,
              summary: completeness
            });
            retryPreparation(user);
          }
        } else if (snapshot && (!completeness.complete || !toolsCheck.ready)) {
          publishReadiness('INCOMPLETE', {
            role: claims.role,
            reason: !completeness.complete ? completeness.reason : toolsCheck.reason,
            complete: false,
            shellCached: false,
            summary: completeness
          });
          retryPreparation(user);
        } else {
          publishReadiness('SNAPSHOT_UNAVAILABLE', { role: claims.role, complete: false, shellCached: false });
          retryPreparation(user);
        }
      } else {
        publishReadiness('AUTHORIZATION_UNAVAILABLE', { complete: false, shellCached: false });
        retryPreparation(user);
      }
    } else if (result?.status === 'LOCKED' || result?.status === 'ACCOUNT_CHANGED') {
      publishReadiness(result.status, { reason: result.reason, httpStatus: result.httpStatus, complete: false, shellCached: false });
      await window.AttendigoOfflineSnapshots?.clearAll?.();
    } else {
      publishReadiness(result?.status || 'UNAVAILABLE', { reason: result?.reason, httpStatus: result?.httpStatus, complete: false, shellCached: false });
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
    scheduleOperationalReadiness();
    retryAttempts = 0;
    if (retryTimer !== null) { clearTimeout(retryTimer); retryTimer = null; }
    publishReadiness('LOCKED', { complete: false, shellCached: false });
    try { window.__attendigoVerifiedSession = null; } catch {}
    try { window.__attendigoOfflineContext = null; } catch {}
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

  // ---- Lifecycle event bindings (single consolidated set) ----
  window.addEventListener('attendigo:session-verified', event => {
    const user = event?.detail?.user;
    reportOnlineSuccess();
    if (user) void provisionAndSnapshot(user);
  });

  try {
    navigator.serviceWorker?.addEventListener?.('controllerchange', () => {
      if (lastUser && readinessState.status !== 'READY' && navigator.onLine !== false) {
        retryAttempts = 0;
        void provisionAndSnapshot(lastUser);
      }
    });
  } catch {}

  window.addEventListener('offline', () => {
    scheduleOperationalReadiness();
    if (connectivity.offlineDebounceTimer !== null) clearTimeout(connectivity.offlineDebounceTimer);
    connectivity.offlineDebounceTimer = setTimeout(() => {
      connectivity.offlineDebounceTimer = null;
      if (navigator.onLine === false) {
        recordTransition('OFFLINE', { serverReachable: false, dbAvailable: false, reason: 'BROWSER_OFFLINE' });
      }
    }, 300);
    connectivity.offlineDebounceTimer?.unref?.();
  });

  window.addEventListener('online', () => {
    scheduleOperationalReadiness();
    if (connectivity.offlineDebounceTimer !== null) { clearTimeout(connectivity.offlineDebounceTimer); connectivity.offlineDebounceTimer = null; }
    retryAttempts = 0;
    if (connectivity.state !== 'ONLINE') {
      recordTransition('RECONNECTING', { serverReachable: false, reason: 'BROWSER_ONLINE' });
    }
    void probeConnectivity({ trigger: 'online-event' });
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
    scheduleOperationalReadiness();
    if (document.hidden) {
      connectivity.lastHiddenAt = Date.now();
      if (connectivity.backoffTimer !== null) { clearTimeout(connectivity.backoffTimer); connectivity.backoffTimer = null; }
      if (connectivity.heartbeatTimer !== null) { clearTimeout(connectivity.heartbeatTimer); connectivity.heartbeatTimer = null; }
      return;
    }
    handleWakeOrResume('visibilitychange');
    if (navigator.onLine !== false && lastUser) {
      // Gently refresh in background if readiness was not yet complete.
      if (readinessState.status !== 'READY') void provisionAndSnapshot(lastUser);
    }
  });

  window.addEventListener('pageshow', event => {
    if (event?.persisted) handleWakeOrResume('pageshow');
  });
  window.addEventListener('focus', () => {
    if (!document.hidden && connectivity.state !== 'ONLINE' && navigator.onLine !== false) {
      handleWakeOrResume('focus');
    }
  });
  document.addEventListener('resume', () => handleWakeOrResume('resume'));
  document.addEventListener('freeze', () => { connectivity.lastHiddenAt = Date.now(); });

  window.AttendigoConnectivity = Object.freeze({
    getState: getConnectivityState,
    isOnline: () => connectivity.state === 'ONLINE',
    probe: probeConnectivity,
    reportTransportFailure,
    reportOnlineSuccess
  });

  window.AttendigoOfflineLifecycle = Object.freeze({
    checkReachability,
    provisionAndSnapshot,
    refreshSnapshot,
    validateSnapshotCompleteness,
    verifyRoleAttendanceTools,
    collectRequiredPortalAssets,
    findRosterEntry,
    warmNativePortalShell,
    revokeAll,
    signOut,
    getConnectivity: getConnectivityState,
    getDiagnostics: () => ({ ...lifecycleDiag, connectivity: getConnectivityState() }),
    getReadiness: () => ({ ...readinessState })
  });

  if (window.__attendigoVerifiedSession?.user) {
    void provisionAndSnapshot(window.__attendigoVerifiedSession.user);
  }
  scheduleConnectivityNextCheck();
})();
