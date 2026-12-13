/* Fail-closed native offline dashboard runtime for all seven school roles (v486).
 * Private workspace UI, user appearance preferences, school adaptive palette,
 * preventive schedule/completeness validation, and decrypted snapshots are
 * mounted ONLY after cryptographic ECDSA P-256 lease verification +
 * non-extractable device key proof-of-possession + canonical route match. */
(() => {
  'use strict';
  const QR_BADGE = /^(JHS|TCH):([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i;
  const DEFAULT_BRAND = '#4f2dcc';
  const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const VALID_STATUSES = new Set(['PRESENT', 'LATE', 'ABSENT', 'EXCUSED']);
  const ROLE_LABELS = {
    SCHOOL_ADMIN: 'School Administrator',
    DEPARTMENT_HEAD: 'Department Head',
    PRINCIPAL: 'Principal',
    TEACHER: 'Teacher',
    GATE_KEEPER: 'Gatekeeper',
    PARENT: 'Parent / Guardian',
    STUDENT: 'Student'
  };

  function el(tag, attrs = {}, ...children) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'className') node.className = v;
      else if (k === 'textContent') node.textContent = String(v);
      else if (k === 'hidden') node.hidden = Boolean(v);
      else if (k === 'disabled') node.disabled = Boolean(v);
      else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
      else if (v != null) node.setAttribute(k, String(v));
    }
    for (const child of children) {
      if (child != null) node.append(typeof child === 'string' ? document.createTextNode(child) : child);
    }
    return node;
  }

  function clearAttr(node, name) {
    if (typeof node.removeAttribute === 'function') node.removeAttribute(name);
    else if (node.attributes) delete node.attributes[name];
  }

  // Prevent duplicated labels such as "Grade Grade 7 B" when grade_level already contains "Grade".
  function formatGradeLabel(gradeLevel) {
    const raw = String(gradeLevel ?? '').trim();
    if (!raw) return '';
    return /^grade\b/i.test(raw) ? raw : 'Grade ' + raw;
  }

  function formatGradeSection(gradeLevel, section) {
    const parts = [formatGradeLabel(gradeLevel), String(section ?? '').trim()].filter(Boolean);
    return parts.join(' ');
  }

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

  function weekdayFromIsoDate(isoDate) {
    return new Date(String(isoDate).slice(0, 10) + 'T00:00:00Z').getUTCDay();
  }

  function hhmm(val) {
    return val ? String(val).slice(0, 5) : null;
  }

  // The lease store establishes this offset from the school server when the
  // device is authorized. It is still device-observed time, never a server punch.
  async function verifiedCaptureTime(claims) {
    const capturedAtDevice = await window.AttendigoOfflineAuthorizationStore?.captureTimestamp?.(claims.role);
    const now = Date.parse(capturedAtDevice);
    if (!Number.isSafeInteger(now) || now < Number(claims.issuedAt) || now >= Number(claims.expiresAt)) {
      throw Error('Offline authorization is unavailable or expired. Reconnect to refresh this device before recording new scans.');
    }
    return { capturedAtDevice, now };
  }

  async function watchLeaseExpiry(claims, mount, lockedPanel) {
    let timer = null;
    let checking = null;
    const lock = () => {
      clearTimeout(timer);
      mount.hidden = true;
      mount.replaceChildren();
      if (lockedPanel) {
        lockedPanel.hidden = false;
        const statusNode = lockedPanel.querySelector('[role="status"]');
        if (statusNode) statusNode.textContent = 'Offline authorization is unavailable or expired. Reconnect to continue. Saved attendance remains safely stored on this device.';
      }
    };
    const revalidate = () => {
      if (checking) return checking;
      clearTimeout(timer);
      checking = (async () => {
        const live = await window.AttendigoOfflineAuthorizationStore?.authorize?.(claims.role);
        const scopeFields = ['role', 'schoolId', 'accountId', 'departmentId', 'device', 'epoch'];
        if (!live || scopeFields.some(field => (live[field] ?? null) !== (claims[field] ?? null))) {
          throw Error('Offline authorization changed.');
        }
        const { now } = await verifiedCaptureTime(claims);
        // Bound the existing view by its original signed expiry; a renewed
        // lease must not silently extend this view's claims or cached snapshot.
        const remainingMs = Number(claims.expiresAt) - now;
        if (!Number.isFinite(remainingMs) || remainingMs <= 0) throw Error('Offline authorization expired.');
        timer = setTimeout(revalidate, Math.min(remainingMs + 1, 24 * 60 * 60 * 1000));
        timer?.unref?.();
      })().catch(lock).finally(() => { checking = null; });
      return checking;
    };
    await revalidate();
    window.addEventListener('pagehide', () => clearTimeout(timer));
    window.addEventListener('pageshow', revalidate);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) return revalidate(); });
  }

  // Preventive client-side schedule validation mirroring attendance-schedule-policy.js,
  // plus stale-schedule and expired-authorization checks.
  function evaluatePeriodPolicy(period, snapshotData, finalizedSet, claims, nowMs = Date.now()) {
    const serverDate = snapshotData?.serverDate ? String(snapshotData.serverDate).slice(0, 10) : null;
    if (claims?.expiresAt && Number.isFinite(Number(claims.expiresAt)) && nowMs >= Number(claims.expiresAt)) {
      return {
        eligible: false,
        code: 'EXPIRED_AUTHORIZATION',
        statusLabel: 'Authorization expired',
        reason: 'Your offline authorization has expired. Reconnect to refresh your schedule before recording attendance.',
        shortened: false,
        specialClass: false
      };
    }
    const todayManila = todayManilaIso(nowMs);
    if (serverDate && serverDate !== todayManila) {
      return {
        eligible: false,
        code: 'STALE_SCHEDULE',
        statusLabel: 'Stale schedule',
        reason: `This cached schedule is from ${serverDate}. Reconnect to load today’s schedule (${todayManila}) and calendar exceptions before recording attendance.`,
        shortened: false,
        specialClass: false
      };
    }
    if (finalizedSet?.has(String(period.periodId))) {
      return {
        eligible: false,
        code: 'FINALIZED_REGISTER',
        statusLabel: 'Finalized',
        reason: 'Attendance for this class is already finalized. Reopen it online before making changes.',
        shortened: false,
        specialClass: false
      };
    }
    if (period?.schedulePolicy && typeof period.schedulePolicy.eligible === 'boolean') {
      return period.schedulePolicy;
    }

    const date = serverDate || todayManila;
    const weekday = weekdayFromIsoDate(date);
    const dayName = DAY_NAMES[weekday] || 'this day';
    const start = hhmm(period?.startTime);
    const end = hhmm(period?.endTime);
    const exc = snapshotData?.calendarException || null;
    const excType = exc?.type ? String(exc.type).toUpperCase() : null;
    const excTitle = exc?.title ? String(exc.title).trim() : '';

    if (String(period?.adjustmentType || '').toUpperCase() === 'CANCEL') {
      return {
        eligible: false, code: 'CANCELLED_CLASS', statusLabel: 'Cancelled',
        reason: 'This class was cancelled for this date by an authorized schedule adjustment.',
        shortened: false, specialClass: false
      };
    }
    if (period?.effectiveFrom && date < String(period.effectiveFrom).slice(0, 10)) {
      return {
        eligible: false, code: 'OUTSIDE_EFFECTIVE_DATES', statusLabel: 'Not yet active',
        reason: 'This class schedule is not yet active on this date.',
        shortened: false, specialClass: false
      };
    }
    if (period?.effectiveTo && date > String(period.effectiveTo).slice(0, 10)) {
      return {
        eligible: false, code: 'OUTSIDE_EFFECTIVE_DATES', statusLabel: 'Schedule ended',
        reason: 'This class schedule has ended before this date.',
        shortened: false, specialClass: false
      };
    }
    if (excType === 'CLOSED') {
      const label = excTitle ? `${excTitle} (School Closed / Holiday)` : 'School Holiday / Closure';
      return {
        eligible: false, code: 'SCHOOL_CLOSED', statusLabel: 'Holiday / Closed',
        reason: `No classes on this date: ${label}. Attendance cannot be recorded or finalized.`,
        shortened: false, specialClass: false
      };
    }
    if (excType === 'CLASS_SUSPENSION') {
      const suspTime = hhmm(exc.suspensionTime);
      if ((!exc.resumptionTime||!start||start<exc.resumptionTime)&&(!suspTime || !end || end > suspTime)) {
        const when = suspTime ? ` starting at ${suspTime}` : '';
        return {
          eligible: false, code: 'CLASS_SUSPENDED', statusLabel: 'Suspended',
          reason: `This class is suspended (${excTitle || 'Class suspension'}${when}). Earlier verified attendance is preserved; do not record new absences.`,
          shortened: false, specialClass: false
        };
      }
    }
    if (excType === 'SHORTENED_DAY') {
      const dismiss = hhmm(exc.dismissalTime);
      if (dismiss && end && end > dismiss) {
        return {
          eligible: false, code: 'AFTER_SHORTENED_DISMISSAL', statusLabel: 'Dismissed early',
          reason: `Shortened school day${excTitle ? ` (${excTitle})` : ''}: this class ends after the ${dismiss} dismissal time.`,
          shortened: true, specialClass: false
        };
      }
    }
    if (excType === 'OPEN' || excType === 'SPECIAL_CLASS') {
      const allowedIds = new Set((exc.periodIds || []).map(String));
      if (allowedIds.has(String(period.periodId)) || period.hasScheduleAdjustment) {
        return {
          eligible: true, code: 'AUTHORIZED_SPECIAL_CLASS',
          statusLabel: excType === 'SPECIAL_CLASS' ? 'Special class' : 'Special operating day',
          reason: `Authorized ${excTitle || (excType === 'SPECIAL_CLASS' ? 'special class' : 'operating day')} (${start || ''}${start && end ? '–' + end : ''}).`,
          shortened: false, specialClass: true
        };
      }
      return {
        eligible: false, code: 'NOT_SELECTED_SPECIAL_CLASS', statusLabel: 'Not in special schedule',
        reason: `This class is not included in the authorized ${excTitle || 'special class'} schedule for ${date}.`,
        shortened: false, specialClass: false
      };
    }
    if (period?.hasScheduleAdjustment && String(period?.adjustmentType || '').toUpperCase() !== 'CANCEL') {
      const isShortened = excType === 'SHORTENED_DAY' || String(period.adjustmentType || '').toUpperCase() === 'SHORTENED';
      return {
        eligible: true,
        code: isShortened ? 'SHORTENED_SCHEDULE' : 'AUTHORIZED_ADJUSTMENT',
        statusLabel: isShortened ? 'Shortened schedule' : 'Adjusted schedule',
        reason: isShortened
          ? `Shortened schedule active (${start || ''}${start && end ? '–' + end : ''}).`
          : `Authorized schedule adjustment active (${start || ''}${start && end ? '–' + end : ''}).`,
        shortened: isShortened, specialClass: false
      };
    }
    const opDays = Array.isArray(snapshotData?.operatingDays) ? snapshotData.operatingDays : [];
    if (opDays.length) {
      const match = opDays.find(d => Number(d.weekday) === weekday);
      if (match && match.isOperatingDay === false) {
        return {
          eligible: false, code: 'NON_OPERATING_DAY',
          statusLabel: weekday === 0 || weekday === 6 ? 'Weekend' : 'Non-operating day',
          reason: `${dayName} is not a configured school operating day. Attendance requires an authorized special class or operating-day exception.`,
          shortened: false, specialClass: false
        };
      }
    } else if ((weekday === 0 || weekday === 6) && period?.scheduledToday !== true) {
      return {
        eligible: false, code: 'WEEKEND_UNSCHEDULED', statusLabel: 'Weekend',
        reason: `No regular class is scheduled on ${dayName}. Attendance requires an authorized special class schedule.`,
        shortened: false, specialClass: false
      };
    }
    if (period?.scheduledToday === false) {
      const daysText = Array.isArray(period.scheduledWeekdays) && period.scheduledWeekdays.length
        ? ' Scheduled days: ' + period.scheduledWeekdays.map(d => (DAY_NAMES[Number(d)] || '').slice(0, 3)).filter(Boolean).join(', ') + '.'
        : '';
      return {
        eligible: false, code: 'NOT_SCHEDULED_TODAY', statusLabel: 'Not scheduled today',
        reason: `This class is not scheduled on ${dayName}.${daysText}`,
        shortened: false, specialClass: false
      };
    }
    const isShortened = excType === 'SHORTENED_DAY';
    return {
      eligible: true,
      code: isShortened ? 'SHORTENED_SCHEDULE' : 'SCHEDULED',
      statusLabel: isShortened ? 'Shortened schedule' : 'Scheduled today',
      reason: isShortened
        ? `Shortened school day${excTitle ? ` (${excTitle})` : ''} — class operates ${start || ''}${start && end ? '–' + end : ''}.`
        : `Scheduled class (${start || ''}${start && end ? '–' + end : ''}).`,
      shortened: isShortened, specialClass: false
    };
  }

  // Preventive completeness evaluation: NEVER treats unmarked learners as ABSENT.
  function evaluateCompleteness({ learners = [], selections = new Map(), confirmedMarks = new Map(), qrMarks = new Map(), pendingMarks = {} }) {
    const total = learners.length;
    let markedCount = 0;
    let qrCount = 0;
    let savedOrConfirmedCount = 0;
    let unsavedSelectionCount = 0;
    const unmarkedLearners = [];
    const qrConflicts = [];

    for (const learner of learners) {
      const sid = learner.studentId;
      const sel = selections.get(sid) || '';
      const confirmed = confirmedMarks.get(sid) || null;
      const pending = pendingMarks[sid] || null;
      const qrMark = qrMarks.get(sid) || null;
      const hasQr = Boolean(qrMark);
      const qrStatus = hasQr ? (qrMark.status === 'LATE' || qrMark.late ? 'LATE' : 'PRESENT') : '';
      if (hasQr) qrCount += 1;

      const effectiveStatus = VALID_STATUSES.has(sel) ? sel
        : VALID_STATUSES.has(pending?.status) ? pending.status
        : VALID_STATUSES.has(confirmed?.status) ? confirmed.status
        : qrStatus;

      if (effectiveStatus) {
        markedCount += 1;
        if (pending || confirmed || hasQr) savedOrConfirmedCount += 1;
        if (VALID_STATUSES.has(sel) && sel !== (pending?.status || confirmed?.status || qrStatus)) {
          unsavedSelectionCount += 1;
        }
        if (hasQr && (effectiveStatus === 'ABSENT' || effectiveStatus === 'EXCUSED')) {
          qrConflicts.push(learner.fullName || sid);
        }
      } else {
        unmarkedLearners.push(learner.fullName || sid);
      }
    }

    return {
      total,
      markedCount,
      unmarkedCount: unmarkedLearners.length,
      unmarkedLearners,
      qrCount,
      savedOrConfirmedCount,
      unsavedSelectionCount,
      qrConflicts,
      complete: total > 0 && unmarkedLearners.length === 0 && qrConflicts.length === 0
    };
  }

  // Deterministic Attendigo school-harmonized palette (matches public/attendigo-adaptive-palette.js).
  const validHex = s => typeof s === 'string' && /^#[0-9a-f]{6}$/i.test(s);
  const rgb = s => s.slice(1).match(/../g).map(x => parseInt(x, 16) / 255);
  const hex = a => '#' + a.map(v => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, '0')).join('');
  function hsl(s) {
    const [r, g, b] = rgb(s), max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min, l = (max + min) / 2;
    let h = 0;
    if (d) h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return [(h * 60 + 360) % 360, d ? d / (1 - Math.abs(2 * l - 1)) : 0, l];
  }
  function hslColor(h, s, l) {
    h = ((h % 360) + 360) % 360;
    const c = (1 - Math.abs(2 * l - 1)) * s, x = c * (1 - Math.abs((h / 60) % 2 - 1)), m = l - c / 2;
    const a = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
    return hex(a.map(v => v + m));
  }
  function lum(s) { return rgb(s).map(x => x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4).reduce((a, v, i) => a + v * [0.2126, 0.7152, 0.0722][i], 0); }
  function contrast(a, b) { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); }
  function ink(bg) { return contrast(bg, '#ffffff') >= contrast(bg, '#101827') && contrast(bg, '#ffffff') >= 4.5 ? '#ffffff' : contrast(bg, '#101827') >= 4.5 ? '#101827' : '#000000'; }
  function buildPalette(input) {
    const nav = validHex(input) ? input.toLowerCase() : DEFAULT_BRAND;
    const [h, s] = hsl(nav), hue = s < 0.12 ? hsl(DEFAULT_BRAND)[0] : h;
    const isDefault = nav === DEFAULT_BRAND || s < 0.12;
    const cards = isDefault
      ? ['#b3a4ed', '#83cbb5', '#91bde8', '#c0d99a']
      : [hslColor(hue, 0.46, 0.76), hslColor(hue + 65, 0.48, 0.73), hslColor(hue + 245, 0.54, 0.77), hslColor(hue + 180, 0.43, 0.79)];
    const primary = hslColor(hue, 0.52, 0.30);
    return { nav, navInk: ink(nav), primary, primaryInk: ink(primary), cards, cardInk: cards.map(ink), tint: hslColor(hue, 0.52, 0.96), darkTint: hslColor(hue, 0.25, 0.14) };
  }

  function applyThemeAndPalette(claims, snapshot) {
    const root = document.documentElement;
    const uiPrefs = snapshot?.data?.uiPreferences || {};
    const brandInput = uiPrefs.brandColor || snapshot?.data?.school?.brandColor || DEFAULT_BRAND;
    const p = buildPalette(brandInput);
    const vars = {
      '--ap-nav': p.nav, '--ap-nav-ink': p.navInk,
      '--ap-primary': p.primary, '--ap-primary-ink': p.primaryInk,
      '--ap-tint': p.tint, '--ap-dark-tint': p.darkTint
    };
    p.cards.forEach((c, i) => { vars['--ap-card-' + (i + 1)] = c; vars['--ap-ink-' + (i + 1)] = p.cardInk[i]; });
    for (const [k, v] of Object.entries(vars)) root?.style?.setProperty?.(k, v);

    let pref = uiPrefs.themePreference || 'light';
    try {
      const storageKey = 'attendance-dashboard-appearance:' + String(claims.schoolId || 'platform') + ':' + String(claims.accountId || 'guest');
      const localPref = typeof localStorage !== 'undefined' ? localStorage.getItem(storageKey) : null;
      if (localPref === 'light' || localPref === 'dark' || localPref === 'system') pref = localPref;
    } catch {}
    const resolved = pref === 'dark' ? 'dark'
      : pref === 'system' ? (window.matchMedia?.('(prefers-color-scheme: dark)')?.matches ? 'dark' : 'light')
      : 'light';
    if (root?.dataset) root.dataset.uiTheme = resolved;
    if (root?.style) root.style.colorScheme = resolved;
    return { themePreference: pref, resolvedTheme: resolved, brandColor: p.nav };
  }

  function updateHeaderBranding(schoolName, roleLabel, root = document) {
    const header = root.querySelector('.workspace-header');
    const brand = header?.querySelector('.brand');
    if (!brand) return;
    brand.replaceChildren(
      el('img', { src: '/assets/attendigo-symbol-transparent.svg?v=5', alt: '', className: 'brand-emblem', width: '28', height: '28' }),
      el('span', { className: 'brand-text-wrap' },
        el('span', { textContent: 'Attendigo' }),
        schoolName ? el('span', { className: 'brand-school', textContent: `${schoolName} · ${roleLabel}` }) : null
      )
    );
  }

  function formatManila(iso) {
    if (!iso || !Number.isFinite(Date.parse(iso))) return 'Not confirmed yet';
    return new Intl.DateTimeFormat('en-PH', {
      timeZone: 'Asia/Manila', dateStyle: 'medium', timeStyle: 'short'
    }).format(new Date(iso));
  }

  function formatManilaTime(ms) {
    if (!Number.isFinite(ms)) return '';
    return new Intl.DateTimeFormat('en-PH', {
      timeZone: 'Asia/Manila', timeStyle: 'short'
    }).format(new Date(ms));
  }

  function reliableAmPmHint(date = new Date()) {
    const hour = Number(new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Manila', hour: '2-digit', hour12: false
    }).format(date));
    if (hour >= 5 && hour < 12) return 'Morning observation (AM) — verify at reconciliation';
    if (hour >= 12 && hour <= 18) return 'Afternoon observation (PM) — verify at reconciliation';
    return 'Off-hours observation — requires authorized DTR reconciliation';
  }

  async function detectSwRelease() {
    try {
      const worker = navigator.serviceWorker?.controller;
      if (!worker || typeof MessageChannel !== 'function') return 'Not controlling';
      return await new Promise(resolve => {
        const ch = new MessageChannel();
        const timer = setTimeout(() => { try { ch.port1.close(); } catch {} resolve('Timed out'); }, 1200);
        ch.port1.onmessage = ev => { clearTimeout(timer); try { ch.port1.close(); } catch {} resolve(ev.data?.offlineRelease || 'Unknown'); };
        worker.postMessage({ type: 'ATTENDIGO_OFFLINE_RELEASE' }, [ch.port2]);
      });
    } catch { return 'Unavailable'; }
  }

  async function probeReachability() {
    if (navigator.onLine === false) return { reachable: false, state: 'offline', label: 'Offline' };
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 3500) : null;
    try {
      const res = await fetch('/api/offline/reachability', {
        credentials: 'same-origin', cache: 'no-store',
        ...(controller ? { signal: controller.signal } : {})
      });
      const json = await res.json().catch(() => ({}));
      if (res.ok && json.ok && json.dbAvailable) {
        return {
          reachable: true,
          state: 'online',
          label: 'Online',
          offlineSigningConfigured: Boolean(json.offlineSigningConfigured)
        };
      }
      return { reachable: false, state: 'offline', label: 'Offline · server unavailable' };
    } catch {
      return { reachable: false, state: 'offline', label: 'Offline · server unreachable' };
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
  }

  async function verifyRouteAuthorization(pathname) {
    const policy = window.AttendigoOfflineDashboardPolicy;
    const store = window.AttendigoOfflineAuthorizationStore;
    if (!policy || !store) return null;
    // Launch paths have no role identity of their own. Discover exactly one
    // cryptographically verified device lease; ambiguity must fail closed.
    if (['/', '/index.html', '/portal-login.html', '/offline-dashboard.html'].includes(pathname)) {
      const matches = [];
      for (const role of Object.keys(ROLE_LABELS)) {
        const claims = await store.authorize(role);
        const route = policy.routeForRole(role);
        if (claims && claims.role === role && route) matches.push({ workspace: policy.workspaceForPath(route), claims, route });
      }
      return matches.length === 1 ? matches[0] : null;
    }
    const workspace = policy.workspaceForPath(pathname);
    if (!workspace) return null;
    for (const role of workspace.roles) {
      if (!policy.matchesRoute(pathname, role)) continue;
      const claims = await store.authorize(role);
      if (claims && claims.role === role) return { workspace, claims };
    }
    return null;
  }

  function friendlyItemType(type) {
    if (type === 'MANUAL_MARKS') return 'Attendance Marks';
    if (type === 'REGISTER_SIGNOFF') return 'Finalize Attendance';
    if (type === 'GATE_OBSERVATION') return 'Gate Observation';
    if (type === 'STUDENT_OFFLINE_QR') return 'Class QR Check-in';
    if (type === 'LUNCH_OFFLINE_QR') return 'Lunch scan for review';
    return 'QR Scan';
  }

  function renderPendingPanel({ summary, items = [], storageErr, legacy, periodLabelById, onReconnect, onCancelItem, compact = false }) {
    const wrap = el('section', { className: 'ow-card', 'aria-label': 'Pending Attendance summary' });
    const hasActionRequired = Boolean(summary && summary.needsReview > 0);
    const pill = !summary
      ? el('span', { className: 'ow-pill ow-pill-danger', textContent: 'Storage check required' })
      : hasActionRequired
        ? el('span', { className: 'ow-pill ow-pill-danger', textContent: `Action Required (${summary.needsReview})` })
        : summary.waiting > 0
          ? el('span', { className: 'ow-pill ow-pill-warn', textContent: `Pending Attendance (${summary.waiting})` })
          : el('span', { className: 'ow-pill ow-pill-ok', textContent: 'Encrypted storage ready' });

    const pendingText = summary
      ? `${summary.waiting} pending · ${summary.needsReview} Action Required · ${summary.confirmedCount || 0} Synced Records`
      : 'Device storage could not be verified — do not clear browser data.' + (storageErr ? ` (${storageErr})` : '');

    const legacyNotes = [];
    if (legacy?.gateLegacyProfilePresent) legacyNotes.push('Legacy Gatekeeper encrypted profile present');
    if (legacy?.studentLegacyScans > 0) legacyNotes.push(`${legacy.studentLegacyScans} legacy student scan(s)`);
    if (legacy?.offlineSheetCount > 0) legacyNotes.push(`${legacy.offlineSheetCount} legacy offline class sheet(s)`);

    const topStrip = el('div', { className: 'ow-sync-strip', style: 'padding:0' },
      el('div', { className: 'ow-sync-meta' },
        pill,
        el('strong', { textContent: 'Pending Attendance' }),
        el('span', { textContent: pendingText }),
        summary?.lastConfirmedAt ? el('small', { textContent: 'Last Synced Record: ' + formatManila(summary.lastConfirmedAt) }) : null,
        summary?.pausedCount ? el('small', { textContent: `${summary.pausedCount} item(s) paused after temporary network errors — tap Reconnect & Sync when back online.` }) : null,
        legacyNotes.length ? el('small', { textContent: 'Separate legacy stores: ' + legacyNotes.join(' · ') }) : null
      ),
      el('button', { type: 'button', className: 'ow-btn ow-btn-sm', textContent: 'Reconnect & Sync', onClick: onReconnect })
    );
    wrap.append(topStrip);

    if (items.length && !compact) {
      const list = el('div', { className: 'ow-pending-list', 'aria-label': 'Saved pending attendance items' });
      for (const item of items.slice(0, 25)) {
        const classTitle = item.periodId && periodLabelById?.get(String(item.periodId))
          ? ' · ' + periodLabelById.get(String(item.periodId))
          : '';
        const countInfo = item.type === 'MANUAL_MARKS' && item.marksCount
          ? ` (${item.marksCount} learner${item.marksCount === 1 ? '' : 's'})`
          : '';
        const statePill = item.status === 'REVIEW'
          ? el('span', { className: 'ow-pill ow-pill-danger', textContent: 'Action Required' })
          : item.paused
            ? el('span', { className: 'ow-pill ow-pill-warn', textContent: 'Paused · Temporary issue' })
            : el('span', { className: 'ow-pill ow-pill-info', textContent: 'Saved for Later' });
        const detailText = item.reason
          ? item.reason
          : item.status === 'PENDING'
            ? 'Encrypted on this device. Will sync automatically when reconnected.'
            : 'Requires review before syncing.';
        const cancelBtn = el('button', {
          type: 'button',
          className: 'ow-btn-danger',
          textContent: 'Cancel',
          'aria-label': `Cancel unsent ${friendlyItemType(item.type)}`,
          onClick: async () => {
            cancelBtn.disabled = true;
            await onCancelItem(item);
          }
        });
        list.append(el('div', { className: 'ow-pending-item', 'data-op-id': item.id, 'data-op-status': item.status },
          el('div', { className: 'ow-pending-copy' },
            statePill,
            el('strong', { textContent: `${friendlyItemType(item.type)}${classTitle}${countInfo}` }),
            el('small', { textContent: detailText })
          ),
          el('div', { className: 'ow-pending-actions' }, cancelBtn)
        ));
      }
      wrap.append(list);
      wrap.append(el('p', {
        className: 'ow-note',
        textContent: 'Cancelling removes only an unsent or rejected request from this device. Confirmed school records are never deleted.'
      }));
    } else if (!compact && summary && !items.length) {
      wrap.append(el('p', {
        className: 'ow-note',
        textContent: 'No unsent attendance items on this device.'
      }));
    }
    return wrap;
  }

  function renderDiagnosticsCard({ claims, snapshot, summary, storageErr, legacy, swRelease, themeInfo, onRefresh }) {
    const outboxDiag = window.AttendigoOffline?.getDiagnostics?.() || {};
    const snapDiag = window.AttendigoOfflineSnapshots?.getDiagnostics?.() || {};
    const card = el('section', { className: 'ow-card', 'aria-label': 'Offline provisioning and storage diagnostics' });
    card.append(
      el('h2', { textContent: 'Storage & Diagnostics' }),
      el('p', { className: 'ow-note', textContent: 'Non-sensitive device status for verifying offline authorization, encrypted storage health, and sync readiness.' })
    );
    const persistText = outboxDiag.persistentStorage
      ? (outboxDiag.persistentStorage.persisted ? 'Granted (persistent)' : outboxDiag.persistentStorage.supported ? 'Best-effort (OS managed)' : 'Browser default')
      : 'Checked on online login';
    const items = [
      ['Service Worker release', swRelease || 'Active'],
      ['Offline authorization', `${ROLE_LABELS[claims.role] || claims.role} · valid until ${formatManila(new Date(claims.expiresAt).toISOString())}`],
      ['Cached schedule snapshot', snapshot?.syncedAt ? `Synced ${formatManila(snapshot.syncedAt)} (Date ${snapshot.serverDate || snapshot.data?.serverDate || '—'})` : 'Not cached yet'],
      ['Pending Attendance DB', summary ? `Healthy · ${summary.waiting} pending, ${summary.needsReview} Action Required, ${summary.confirmedCount || 0} Synced Records` : `Unavailable (${storageErr || outboxDiag.lastErrorName || 'check browser storage'})`],
      ['Storage resilience', `Persistent: ${persistText} · IDB retries recovered: ${(outboxDiag.retryRecoveries || 0) + (snapDiag.retryRecoveries || 0)}`],
      ['Appearance & palette', `${themeInfo.resolvedTheme} (${themeInfo.themePreference}) · Brand ${themeInfo.brandColor}`]
    ];
    if (outboxDiag.lastErrorName) {
      items.push(['Last storage error', `${outboxDiag.lastErrorStage || 'storage'}: ${outboxDiag.lastErrorName} — ${outboxDiag.lastErrorMessage || ''}`]);
    }
    if (legacy && (legacy.gateLegacyProfilePresent || legacy.studentLegacyScans > 0 || legacy.offlineSheetCount > 0)) {
      items.push(['Legacy offline stores', `Gate profile: ${legacy.gateLegacyProfilePresent ? 'Yes' : 'No'} · Student scans: ${legacy.studentLegacyScans} · Sheets: ${legacy.offlineSheetCount}`]);
    }
    const grid = el('div', { className: 'ow-diag-grid' });
    for (const [label, value] of items) {
      grid.append(el('div', { className: 'ow-diag-item' }, el('span', { textContent: label }), el('strong', { textContent: value })));
    }
    card.append(
      grid,
      el('div', { className: 'ow-row' },
        el('button', { type: 'button', className: 'ow-btn-secondary ow-btn-sm', textContent: 'Re-verify device storage', onClick: onRefresh })
      )
    );
    if (legacy && (legacy.gateLegacyProfilePresent || legacy.studentLegacyScans > 0 || legacy.offlineSheetCount > 0 || legacy.unreadable)) {
      const recoveryPath = claims.role === 'GATE_KEEPER' ? '/gate-offline.html' :
        claims.role === 'TEACHER' ? '/offline-sheet.html' :
        claims.role === 'STUDENT' ? '/student-qr-offline.html' : null;
      if (recoveryPath) card.append(el('details', {}, el('summary', { textContent: 'Recover older attendance records' }),
        el('p', { textContent: 'Only for records saved with the previous version. The native workspace is used for new attendance.' }),
        el('a', { href: recoveryPath, textContent: 'Open protected legacy record recovery' })));
    }
    return card;
  }

  // Reuse the bundled, precached camera library inside the verified workspace.
  // A decoded QR only fills the existing validated input: saving remains explicit.
  let nativeCameraLibrary = null;
  function nativeCamera(input, feedback, claims, onDecoded) {
    const reader = el('div', { id: 'native-offline-camera-' + claims.role, hidden: true });
    let scanner = null, opening = false, active = false, cancelled = false;
    const open = el('button', { type: 'button', className: 'ow-btn', textContent: 'Open camera' });
    const stop = el('button', { type: 'button', className: 'ow-btn', textContent: 'Close camera', hidden: true });
    async function close() {
      cancelled = true;
      if (opening) return;
      const current = scanner;
      scanner = null;
      if (current && active) { try { await current.stop(); } catch {} }
      active = false;
      if (current) { try { current.clear(); } catch {} }
      reader.hidden = true; stop.hidden = true; open.disabled = false;
    }
    stop.addEventListener('click', () => void close());
    open.addEventListener('click', async () => {
      if (opening || active) return;
      opening = true; cancelled = false; open.disabled = true; stop.hidden = false; reader.hidden = false;
      try {
        const verified = await window.AttendigoOfflineAuthorizationStore.authorize(claims.role);
        if (!verified || verified.accountId !== claims.accountId || verified.schoolId !== claims.schoolId)
          throw Error('Offline authorization unavailable. Reconnect to sign in.');
        if (!window.Html5Qrcode) {
          if (!nativeCameraLibrary) nativeCameraLibrary = new Promise((resolve, reject) => {
            const script = document.createElement('script');
            script.src = '/vendor/html5-qrcode.min.js';
            script.onload = () => window.Html5Qrcode ? resolve() : reject(Error('Camera library unavailable'));
            script.onerror = () => reject(Error('Camera library unavailable'));
            document.head.append(script);
          }).catch(err => { nativeCameraLibrary = null; throw err; });
          await nativeCameraLibrary;
        }
        if (cancelled) return;
        scanner = new window.Html5Qrcode(reader.id);
        await scanner.start({ facingMode: 'environment' }, { fps: 10 }, raw => {
          if (cancelled) return;
          input.value = raw;
          if (onDecoded) onDecoded();
          feedback.textContent = 'QR read. Verify the details and use the record button.';
          void close();
        }, () => {});
        active = true;
      } catch (error) {
        feedback.textContent = error.message || 'Camera unavailable. Enter the QR code manually.';
        cancelled = true;
      } finally {
        opening = false;
        if (cancelled || !active) await close();
      }
    });
    window.addEventListener('pagehide', () => void close());
    document.addEventListener('visibilitychange', () => { if (document.hidden) void close(); });
    return el('div', {}, el('div', { className: 'ow-row' }, open, stop), reader);
  }

  function renderGatekeeperWorkspace(container, claims, snapshot, refreshQueue) {
    const dir = snapshot?.data?.directory || { learners: [], staff: [] };
    const allEntries = [...(dir.learners || []), ...(dir.staff || [])];
    const byBadge = new Map(allEntries.map(item => [String(item.badge).toLowerCase(), item]));
    const todayIso = todayManilaIso();
    const isToday = (dir.schoolDate || snapshot?.serverDate || snapshot?.data?.serverDate) === todayIso;
    const obCached = isToday && dir.authorizationCoverage?.obIncluded === true;
    const roleLabels = { TEACHER: 'Teacher', DEPARTMENT_HEAD: 'Department Head', SCHOOL_ADMIN: 'School Admin', PRINCIPAL: 'Principal' };
    const formatStaffMeta = item => [roleLabels[item.role] || item.role || 'Staff', item.department].filter(Boolean).join(' · ');
    const feedback = el('p', { className: 'ow-feedback', role: 'status', 'aria-live': 'polite' });
    const input = el('input', {
      type: 'text', className: 'ow-input', autocomplete: 'off',
      placeholder: 'Scan or enter badge ID (JHS:... or TCH:...)',
      'aria-label': 'Badge QR code'
    });
    const lookupPreview = el('div', { className: 'ow-preview' });
    const updatePreview = () => {
      const match = byBadge.get(input.value.trim().toLowerCase());
      lookupPreview.replaceChildren();
      if (!input.value.trim()) return;
      if (match) {
        lookupPreview.append(
          el('strong', { textContent: match.name }),
          el('span', {
            textContent: (match.kind === 'STUDENT' ? formatGradeSection(match.gradeLevel, match.section) : formatStaffMeta(match)) +
              (match.hasPhoto ? ' · Registered photo on file' : ' · Photo unavailable — verify ID manually')
          })
        );
        if (match.kind === 'STAFF') {
          if (isToday && match.leaveStatus && ['ACTIVE', 'ON_LEAVE_REVIEW'].includes(match.leaveStatus.status)) {
            lookupPreview.append(el('span', {
              textContent: match.leaveStatus.status === 'ACTIVE'
                ? `Approved leave (${match.leaveStatus.startDate} – ${match.leaveStatus.endDate}) · Cached offline`
                : 'Leave status on record — HR review · Cached offline'
            }));
          }
          if (obCached) {
            const approvedOb = Array.isArray(match.obAuthorizations)
              ? match.obAuthorizations.filter(o => o?.status === 'APPROVED')
              : [];
            if (approvedOb.length) {
              const first = approvedOb[0];
              const detail = [first.purpose, first.destination].filter(Boolean).join(' · ');
              lookupPreview.append(el('span', {
                textContent: `Approved OB/OOO (${approvedOb.length}): ${formatManila(first.startsAt)} – ${formatManila(first.endsAt)}${detail ? ` · ${detail}` : ''} (cached)`
              }));
            } else {
              lookupPreview.append(el('span', { textContent: 'No approved OB/OOO on file in today\u2019s cached snapshot.' }));
            }
          } else {
            lookupPreview.append(el('span', { textContent: 'OB/OOO status not cached for today — verify pass with authorized personnel.' }));
          }
        }
      } else {
        lookupPreview.append(el('span', { textContent: 'Badge not found in cached directory. Recording as observation for server review.' }));
      }
    };
    input.addEventListener('input', updatePreview);

    const recordBtn = el('button', {
      type: 'button', className: 'ow-btn', textContent: 'Record gate observation',
      onClick: async () => {
        const raw = input.value.trim();
        if (!QR_BADGE.test(raw)) {
          feedback.textContent = 'Enter a valid JHS:<uuid> or TCH:<uuid> Attendigo badge. Nothing saved.';
          return;
        }
        recordBtn.disabled = true;
        try {
          const eventId = crypto.randomUUID();
          const { capturedAtDevice } = await verifiedCaptureTime(claims);
          await window.AttendigoOffline.enqueueForVerifiedClaims(claims, {
            type: 'GATE_OBSERVATION',
            operationId: eventId,
            payload: { eventId, qr: raw, capturedAtDevice }
          });
          input.value = '';
          lookupPreview.replaceChildren();
          feedback.textContent = `Observation saved for later (${formatManila(capturedAtDevice)}). ${reliableAmPmHint()}. Pending authorized review — not an official DTR punch.`;
          await refreshQueue();
        } catch (err) {
          feedback.textContent = err.message || 'Could not save gate observation.';
        } finally {
          recordBtn.disabled = false;
        }
      }
    });

    container.append(
      el('div', { className: 'ow-kpi-grid' },
        el('div', { className: 'ow-kpi ow-kpi-1' }, el('span', { textContent: 'Cached learners' }), el('strong', { textContent: String(dir.learners.length) })),
        el('div', { className: 'ow-kpi ow-kpi-2' }, el('span', { textContent: 'Cached staff' }), el('strong', { textContent: String(dir.staff.length) }))
      ),
      el('section', { className: 'ow-card' },
        el('h2', { textContent: 'Gatekeeper offline capture' }),
        el('p', { textContent: `Cached directory: ${dir.learners.length} learners · ${dir.staff.length} staff${obCached ? ' · Same-day OB/OOO cached' : ''}. Offline gate scans are stored as observations for authorized reconciliation — never automatic official DTR punches.` }),
        el('div', { className: 'ow-row' }, input, recordBtn),
        lookupPreview,
        feedback,
        nativeCamera(input, feedback, claims, updatePreview)
      )
    );
  }

  function renderTeacherWorkspace(container, claims, snapshot, refreshQueue, getPendingState, clockOffsetMs) {
    const snapshotData = snapshot?.data || {};
    const teacher = snapshotData.teacher;
    const policyNow = () => Date.now() + clockOffsetMs;
    const serverDate = snapshotData.serverDate || todayManilaIso(policyNow());
    if (!teacher || !teacher.periods?.length) {
      container.append(el('section', { className: 'ow-card' },
        el('h2', { textContent: 'Class Attendance' }),
        el('p', { textContent: 'No cached assigned classes found in this snapshot. Reconnect once to load your schedule and rosters.' }),
        el('p', { className: 'ow-note', textContent: 'New class attendance requires a valid cached schedule.' })
      ));
      return { refreshClassView() {} };
    }

    const finalizedSet = new Set((teacher.finalizations || []).filter(f => f.finalized).map(f => String(f.periodId)));
    const confirmedMarksByKey = new Map((teacher.todayMarks || []).map(m => [`${m.periodId}:${m.studentId}`, m]));
    const qrMarksByKey = new Map((teacher.todayQrMarks || []).map(q => [`${q.periodId}:${q.studentId}`, q]));

    const evaluatedPeriods = teacher.periods.map(p => ({
      period: p,
      policy: evaluatePeriodPolicy(p, snapshotData, finalizedSet, claims, policyNow())
    }));
    const scheduledTodayCount = evaluatedPeriods.filter(x => x.policy.eligible).length;
    const grantCount = Object.keys(teacher.offlineQrGrants || {}).length;

    const select = el('select', { className: 'ow-select', 'aria-label': 'Select assigned class' });
    let firstEligibleId = null;
    for (const { period: p, policy } of evaluatedPeriods) {
      if (!firstEligibleId && policy.eligible) firstEligibleId = p.periodId;
      const classLabel = formatGradeSection(p.gradeLevel, p.section);
      const timeRange = `${String(p.startTime || '').slice(0, 5)}–${String(p.endTime || '').slice(0, 5)}`;
      const tag = policy.eligible
        ? (policy.specialClass ? ` · ${policy.statusLabel}` : policy.shortened ? ` · ${policy.statusLabel}` : '')
        : ` · ${policy.statusLabel}`;
      const opt = el('option', {
        value: p.periodId,
        textContent: `${classLabel} · ${p.subjectName} (${timeRange})${tag}`
      });
      select.append(opt);
    }
    if (firstEligibleId) select.value = firstEligibleId;

    const policyBanner = el('div');
    const progressBar = el('div', { className: 'ow-progress-bar' });
    const rosterBox = el('div', { className: 'ow-roster' });
    const actionHint = el('p', { className: 'ow-note' });
    const feedback = el('p', { className: 'ow-feedback', role: 'status', 'aria-live': 'polite' });
    const qrBox = el('div', { className: 'ow-qr-box' });
    const markControls = new Map();

    let currentPeriod = null;
    let currentPolicy = null;
    let currentLearners = [];

    const saveMarksBtn = el('button', { type: 'button', className: 'ow-btn', textContent: 'Save for Later' });
    const finalizeBtn = el('button', { type: 'button', className: 'ow-btn-secondary', textContent: 'Finalize Attendance' });

    function getSelectionMap() {
      const map = new Map();
      for (const [sid, ctrl] of markControls.entries()) map.set(sid, ctrl.statusSel.value);
      return map;
    }

    function getPendingMarksForPeriod(periodId) {
      const pendingState = getPendingState?.() || {};
      return pendingState.marksByPeriod?.[`${periodId}|${serverDate}`] || {};
    }

    function updateCompletenessAndActions() {
      if (!currentPeriod || !currentPolicy) return;
      const pendingMarks = getPendingMarksForPeriod(currentPeriod.periodId);
      const confirmedForPeriod = new Map();
      const qrForPeriod = new Map();
      for (const l of currentLearners) {
        const cm = confirmedMarksByKey.get(`${currentPeriod.periodId}:${l.studentId}`);
        if (cm) confirmedForPeriod.set(l.studentId, cm);
        const qm = qrMarksByKey.get(`${currentPeriod.periodId}:${l.studentId}`);
        if (qm) qrForPeriod.set(l.studentId, qm);
      }
      const stats = evaluateCompleteness({
        learners: currentLearners,
        selections: getSelectionMap(),
        confirmedMarks: confirmedForPeriod,
        qrMarks: qrForPeriod,
        pendingMarks
      });

      const hasSelectedMarks = Array.from(markControls.values()).some(c => VALID_STATUSES.has(c.statusSel.value));
      progressBar.replaceChildren(
        el('strong', {
          textContent: `Attendance progress: ${stats.markedCount} / ${stats.total} learners marked` +
            (stats.qrCount ? ` (${stats.qrCount} QR verified)` : '')
        }),
        el('span', {
          className: stats.complete ? 'ow-pill ow-pill-ok' : 'ow-pill ow-pill-warn',
          textContent: stats.complete
            ? 'Ready to finalize'
            : stats.qrConflicts.length
              ? `${stats.qrConflicts.length} QR conflict`
              : `${stats.unmarkedCount} unmarked`
        })
      );

      if (!currentPolicy.eligible) {
        saveMarksBtn.disabled = true;
        finalizeBtn.disabled = true;
        actionHint.textContent = currentPolicy.reason;
        return;
      }

      saveMarksBtn.disabled = !hasSelectedMarks;
      if (!currentLearners.length) {
        saveMarksBtn.disabled = true;
        finalizeBtn.disabled = true;
        actionHint.textContent = currentRosterMeta?.genuinelyEmpty
          ? 'This class currently has no enrolled learners.'
          : 'Class roster snapshot is incomplete or outdated. Reconnect to refresh the class roster.';
        return;
      }
      if (stats.qrConflicts.length) {
        finalizeBtn.disabled = true;
        actionHint.textContent = `Cannot finalize: ${stats.qrConflicts.join(', ')} already has a verified QR attendance scan and cannot be marked ABSENT.`;
      } else if (!stats.complete) {
        finalizeBtn.disabled = true;
        actionHint.textContent = `Mark all ${stats.unmarkedCount} remaining learner(s) before tapping Finalize Attendance. Unmarked learners are never counted as absent.`;
      } else if (stats.unsavedSelectionCount > 0) {
        finalizeBtn.disabled = false;
        actionHint.textContent = 'All learners are marked. Tap Save for Later to store marks, or Finalize Attendance to save any new marks and submit finalization together.';
      } else {
        finalizeBtn.disabled = false;
        actionHint.textContent = 'All learners are accounted for. Tap Finalize Attendance to queue finalization for server verification.';
      }
    }

    let currentRosterMeta = null;

    function resolveRoster(period) {
      if (window.AttendigoOfflineLifecycle?.findRosterEntry) {
        const res = window.AttendigoOfflineLifecycle.findRosterEntry(teacher, period.gradeLevel, period.section);
        return { learners: res.learners || [], meta: res.meta || null };
      }
      const exactKey = `${period.gradeLevel || ''}||${period.section || ''}`;
      if (Array.isArray(teacher.rosters?.[exactKey])) {
        return { learners: teacher.rosters[exactKey], meta: teacher.rosterMeta?.[exactKey] || null };
      }
      const normG = v => String(v || '').trim().toLowerCase().replace(/^grade\s*/i, '').replace(/\s+/g, ' ');
      const normS = v => String(v || '').trim().toLowerCase().replace(/\s+/g, ' ');
      const targetG = normG(period.gradeLevel), targetS = normS(period.section);
      for (const [k, list] of Object.entries(teacher.rosters || {})) {
        const [g = '', s = ''] = k.split('||');
        if (normG(g) === targetG && (!targetS || normS(s) === targetS)) {
          return { learners: Array.isArray(list) ? list : [], meta: teacher.rosterMeta?.[k] || null };
        }
      }
      return { learners: [], meta: null };
    }

    function renderSelectedClass() {
      const period = teacher.periods.find(p => p.periodId === select.value) || teacher.periods[0];
      if (!period) return;
      currentPeriod = period;
      currentPolicy = evaluatePeriodPolicy(period, snapshotData, finalizedSet, claims, policyNow());
      const pendingMarks = getPendingMarksForPeriod(period.periodId);

      const bannerClass = !currentPolicy.eligible
        ? (currentPolicy.code === 'FINALIZED_REGISTER' ? 'ow-alert ow-alert-info' : 'ow-alert ow-alert-danger')
        : (currentPolicy.shortened || currentPolicy.specialClass ? 'ow-alert ow-alert-warn' : 'ow-alert ow-alert-ok');
      policyBanner.replaceChildren(
        el('div', { className: bannerClass, role: 'status', 'data-schedule-code': currentPolicy.code },
          el('strong', { textContent: currentPolicy.statusLabel + ': ' }),
          el('span', { textContent: currentPolicy.reason })
        )
      );

      rosterBox.replaceChildren();
      markControls.clear();
      const resolved = resolveRoster(period);
      const learners = resolved.learners;
      currentRosterMeta = resolved.meta;
      currentLearners = learners;

      if (!learners.length) {
        rosterBox.append(el('p', {
          className: 'ow-note',
          textContent: currentRosterMeta?.genuinelyEmpty
            ? 'No learners are currently enrolled in this class.'
            : 'Class roster was not cached in the offline snapshot. Reconnect to refresh this class roster.'
        }));
      } else {
        for (const learner of learners) {
          const confirmed = confirmedMarksByKey.get(`${period.periodId}:${learner.studentId}`) || null;
          const pending = pendingMarks[learner.studentId] || null;
          const qrMark = qrMarksByKey.get(`${period.periodId}:${learner.studentId}`) || null;

          // NEVER default unmarked learners to PRESENT or ABSENT!
          const qrIsLate = Boolean(qrMark && (qrMark.status === 'LATE' || qrMark.late));
          const initialStatus = pending?.status || confirmed?.status || (qrMark ? (qrIsLate ? 'LATE' : 'PRESENT') : '');
          const initialNote = pending?.note ?? confirmed?.note ?? '';
          const metaParts = [];
          if (qrMark) metaParts.push(qrIsLate ? 'QR Verified (Late)' : 'QR Verified');
          if (pending) metaParts.push('Saved on device');
          else if (confirmed) metaParts.push('Synced');
          else if (!qrMark) metaParts.push('Not marked yet');

          const statusSel = el('select', {
            className: 'ow-select-sm',
            disabled: !currentPolicy.eligible,
            'aria-label': 'Attendance status for ' + learner.fullName
          });
          const blankOpt = el('option', { value: '', textContent: '— Not marked —' });
          if (!initialStatus) blankOpt.selected = true;
          statusSel.append(blankOpt);
          for (const st of ['PRESENT', 'LATE', 'ABSENT', 'EXCUSED']) {
            const opt = el('option', { value: st, textContent: st });
            if (initialStatus === st) opt.selected = true;
            statusSel.append(opt);
          }
          const noteInput = el('input', {
            type: 'text', className: 'ow-input-sm', value: initialNote,
            disabled: !currentPolicy.eligible,
            placeholder: 'Optional note', 'aria-label': 'Note for ' + learner.fullName
          });
          statusSel.addEventListener('change', updateCompletenessAndActions);
          const pendingEdits = Number(pending?.pendingEditCount) || (pending ? 1 : 0);
          markControls.set(learner.studentId, {
            statusSel, noteInput,
            expectedRevision: (confirmed ? Number(confirmed.revision) : 0) + pendingEdits,
            initialStatus, initialNote,
            hasConfirmedOrPending: Boolean(confirmed || pending),
            hasQr: Boolean(qrMark)
          });
          rosterBox.append(el('div', { className: 'ow-learner-row' },
            el('div', { className: 'ow-learner-name' },
              el('strong', { textContent: learner.fullName }),
              el('span', { className: 'ow-learner-meta', textContent: metaParts.join(' · ') })
            ),
            statusSel,
            noteInput
          ));
        }
      }
      updateCompletenessAndActions();

      // Signed offline Class QR grant section aligned with school attendance policy
      qrBox.replaceChildren();
      const grant = teacher.offlineQrGrants?.[period.periodId];
      const grantStatus = teacher.offlineQrGrantStatus?.[period.periodId];
      if (currentPolicy.eligible && grant?.payload && grant?.signature && window.AttendigoOfflineQrClient) {
        const startsAtMs = grant.startsAt ? Date.parse(grant.startsAt) : null;
        const closesAtMs = grant.closesAt ? Date.parse(grant.closesAt) : null;
        const qrGraphic = el('div', { className: 'ow-qr-graphic' });
        qrGraphic.style.cssText = 'margin:10px 0;display:flex;justify-content:center';
        const tokenDisplay = el('textarea', { className: 'ow-qr-text', readonly: 'true', rows: '2', 'aria-label': 'Signed offline class QR payload' });
        const windowNote = startsAtMs && closesAtMs
          ? `Active during scheduled class window (${formatManilaTime(startsAtMs)} – ${formatManilaTime(closesAtMs)}, closes 5 min early).`
          : 'Preauthorized offline class QR grant ready for this period.';
        const issueBtn = el('button', {
          type: 'button', className: 'ow-btn-secondary ow-btn-sm', textContent: 'Generate signed offline class QR',
          onClick: async () => {
            if (issueBtn.disabled) return;
            issueBtn.disabled = true;
            tokenDisplay.value = '';
            qrGraphic.replaceChildren();
            try {
              const { now } = await verifiedCaptureTime(claims);
              clockOffsetMs = now - Date.now();
              const livePolicy = evaluatePeriodPolicy(period, snapshotData, finalizedSet, claims, now);
              if (!livePolicy.eligible) {
                feedback.textContent = livePolicy.reason;
                return;
              }
              if (Number.isFinite(startsAtMs) && now < startsAtMs) {
                feedback.textContent = `Class QR opens at ${formatManilaTime(startsAtMs)} according to today’s schedule.`;
                return;
              }
              if (Number.isFinite(closesAtMs) && now >= closesAtMs) {
                feedback.textContent = `The scheduled class QR window ended at ${formatManilaTime(closesAtMs)} (5 minutes before class end).`;
                return;
              }
              const signed = await window.AttendigoOfflineQrClient.signOfflineClassQrToken({
                grantPayload: grant.payload,
                grantSignature: grant.signature,
                now,
                signBytes: bytes => window.AttendigoOfflineAuthorizationStore.signWithDeviceKey('TEACHER', bytes, claims)
              });
              tokenDisplay.value = signed.raw;
              try { window.AttendigoOfflineQrRender?.renderToContainer(qrGraphic, signed.raw, { size: 264, label: 'Signed offline class QR code' }); } catch {}
              feedback.textContent = `Signed offline class QR generated (valid until ${formatManila(new Date(signed.claims.expiresAt).toISOString())}).`;
            } catch (err) {
              feedback.textContent = err.message || 'Unable to sign offline class QR.';
            } finally {
              issueBtn.disabled = false;
            }
          }
        });
        qrBox.append(
          el('h3', { textContent: 'Offline Class QR' }),
          el('p', { className: 'ow-note', textContent: windowNote }),
          el('div', { className: 'ow-row' }, issueBtn),
          qrGraphic,
          tokenDisplay
        );
      } else {
        let reason = !currentPolicy.eligible ? currentPolicy.reason : grantStatus?.message;
        if (!reason) {
          if (period.isAssignedTeacher === false) reason = 'Only the assigned subject teacher may issue class QR for this period.';
          else reason = 'No active offline QR grant for this class today. Reconnect while online before or during the scheduled class window (closes 5 minutes before end time).';
        }
        qrBox.append(
          el('h3', { textContent: 'Offline Class QR' }),
          el('p', { className: 'ow-note', textContent: reason })
        );
      }
    }

    async function collectAndSaveSelectedMarks(periodId) {
      if (window.AttendigoOfflineAuthorizationStore?.authorize) {
        const liveClaims = await window.AttendigoOfflineAuthorizationStore.authorize(claims.role);
        if (!liveClaims || liveClaims.accountId !== claims.accountId || liveClaims.schoolId !== claims.schoolId) {
          throw Error('Offline session authorization has expired. Reconnect and sign in to continue.');
        }
      }
      const marks = [];
      for (const [studentId, ctrl] of markControls.entries()) {
        const status = ctrl.statusSel.value;
        // NEVER include unmarked learners or interpret them as ABSENT.
        if (!VALID_STATUSES.has(status)) continue;
        const trimmedNote = ctrl.noteInput.value.trim();
        const unchanged = status === ctrl.initialStatus && trimmedNote === String(ctrl.initialNote || '').trim();
        // Skip rows already confirmed/queued with identical status and note, or unchanged QR-verified rows.
        if (unchanged && (ctrl.hasConfirmedOrPending || ctrl.hasQr)) continue;
        marks.push({
          studentId,
          status,
          note: trimmedNote,
          expectedRevision: ctrl.expectedRevision
        });
      }
      if (!marks.length) return 0;
      const opId = crypto.randomUUID();
      await window.AttendigoOffline.enqueueForVerifiedClaims(claims, {
        type: 'MANUAL_MARKS',
        operationId: opId,
        payload: { periodId, date: serverDate, marks }
      });
      return marks.length;
    }

    saveMarksBtn.addEventListener('click', async () => {
      if (!currentPeriod) return;
      const livePolicy = evaluatePeriodPolicy(currentPeriod, snapshotData, finalizedSet, claims, policyNow());
      if (!livePolicy.eligible) {
        feedback.textContent = livePolicy.reason;
        renderSelectedClass();
        return;
      }
      saveMarksBtn.disabled = true;
      try {
        const count = await collectAndSaveSelectedMarks(currentPeriod.periodId);
        if (!count) {
          feedback.textContent = 'Select attendance for at least one learner before saving. Unmarked learners are never counted as absent.';
          return;
        }
        feedback.textContent = `Saved ${count} learner mark(s) for later in encrypted device storage. They will sync automatically when reconnected.`;
        await refreshQueue();
        renderSelectedClass();
      } catch (err) {
        feedback.textContent = err.message || 'Could not save attendance marks.';
      } finally {
        updateCompletenessAndActions();
      }
    });

    finalizeBtn.addEventListener('click', async () => {
      if (!currentPeriod) return;
      const livePolicy = evaluatePeriodPolicy(currentPeriod, snapshotData, finalizedSet, claims, policyNow());
      if (!livePolicy.eligible) {
        feedback.textContent = livePolicy.reason;
        renderSelectedClass();
        return;
      }
      const pendingMarks = getPendingMarksForPeriod(currentPeriod.periodId);
      const confirmedForPeriod = new Map();
      const qrForPeriod = new Map();
      for (const l of currentLearners) {
        const cm = confirmedMarksByKey.get(`${currentPeriod.periodId}:${l.studentId}`);
        if (cm) confirmedForPeriod.set(l.studentId, cm);
        const qm = qrMarksByKey.get(`${currentPeriod.periodId}:${l.studentId}`);
        if (qm) qrForPeriod.set(l.studentId, qm);
      }
      const stats = evaluateCompleteness({
        learners: currentLearners,
        selections: getSelectionMap(),
        confirmedMarks: confirmedForPeriod,
        qrMarks: qrForPeriod,
        pendingMarks
      });
      if (!stats.complete) {
        feedback.textContent = stats.qrConflicts.length
          ? `Cannot finalize: ${stats.qrConflicts.join(', ')} already has a verified QR attendance scan.`
          : `Complete attendance for all ${stats.unmarkedCount} unmarked learner(s) before finalizing. Unmarked learners are never counted as absent.`;
        updateCompletenessAndActions();
        return;
      }
      finalizeBtn.disabled = true;
      try {
        // If there are unsaved selections in the UI, save them FIRST so marks always sync before finalization.
        let autoSavedCount = 0;
        if (stats.unsavedSelectionCount > 0) {
          autoSavedCount = await collectAndSaveSelectedMarks(currentPeriod.periodId);
        }
        const opId = crypto.randomUUID();
        await window.AttendigoOffline.enqueueForVerifiedClaims(claims, {
          type: 'REGISTER_SIGNOFF',
          operationId: opId,
          payload: { periodId: currentPeriod.periodId, date: serverDate, action: 'FINALIZE' }
        });
        feedback.textContent = autoSavedCount > 0
          ? `Saved ${autoSavedCount} mark(s) and queued Finalize Attendance. Marks will sync first, then the school server will verify finalization.`
          : 'Finalize Attendance saved in Pending Attendance. The school server will verify completeness before sending notifications.';
        await refreshQueue();
        renderSelectedClass();
      } catch (err) {
        feedback.textContent = err.message || 'Could not queue Finalize Attendance.';
      } finally {
        updateCompletenessAndActions();
      }
    });

    select.addEventListener('change', () => {
      feedback.textContent = '';
      renderSelectedClass();
    });

    container.append(
      el('div', { className: 'ow-kpi-grid' },
        el('div', { className: 'ow-kpi ow-kpi-1' }, el('span', { textContent: 'Assigned classes' }), el('strong', { textContent: String(teacher.periods.length) })),
        el('div', { className: 'ow-kpi ow-kpi-2' }, el('span', { textContent: 'Scheduled today' }), el('strong', { textContent: String(scheduledTodayCount) })),
        el('div', { className: 'ow-kpi ow-kpi-3' }, el('span', { textContent: 'Offline QR ready' }), el('strong', { textContent: String(grantCount) }))
      ),
      el('section', { className: 'ow-card' },
        el('h2', { textContent: 'Class Attendance' }),
        el('p', { className: 'ow-note', textContent: `School date: ${serverDate}. Only scheduled classes can be recorded; unmarked learners are never counted as absent.` }),
        select,
        policyBanner,
        progressBar,
        rosterBox,
        actionHint,
        el('div', { className: 'ow-row' }, saveMarksBtn, finalizeBtn),
        feedback,
        qrBox
      )
    );
    renderSelectedClass();
    return { refreshClassView: renderSelectedClass };
  }

  function renderStudentWorkspace(container, claims, snapshot, refreshQueue) {
    const student = snapshot?.data?.student || {};
    const profile = student.profile || {};
    const history = student.recentAttendance || [];
    const seenNonces = new Set();
    const feedback = el('p', { className: 'ow-feedback', role: 'status', 'aria-live': 'polite' });
    const qrInput = el('input', {
      type: 'text', className: 'ow-input', autocomplete: 'off',
      placeholder: 'Paste or scan signed teacher offline class QR',
      'aria-label': 'Signed offline class QR code'
    });
    const scanBtn = el('button', {
      type: 'button', className: 'ow-btn', textContent: 'Verify & Save for Later',
      onClick: async () => {
        if (scanBtn.disabled) return;
        const raw = qrInput.value.trim();
        if (!student.offlineQrIssuerPublicKey) {
          feedback.textContent = 'Offline QR verification key is not present in this snapshot. Reconnect to refresh the verified snapshot.';
          return;
        }
        scanBtn.disabled = true;
        try {
          const { capturedAtDevice, now } = await verifiedCaptureTime(claims);
          const check = await window.AttendigoOfflineQrClient.verifyOfflineClassQr({
            raw,
            trustedIssuer: student.offlineQrIssuerPublicKey,
            expectedSchoolId: claims.schoolId,
            expectedGradeLevel: profile.gradeLevel,
            expectedSection: profile.section,
            seenNonces,
            now
          });
          if (!check.valid) {
            feedback.textContent = 'Rejected locally: ' + check.reason;
            return;
          }
          const operationId = crypto.randomUUID();
          await window.AttendigoOffline.enqueueForVerifiedClaims(claims, {
            type: 'STUDENT_OFFLINE_QR',
            operationId,
            payload: {
              grantPayload: check.grantPayload,
              grantSignature: check.grantSignature,
              tokenPayload: check.tokenPayload,
              tokenSignature: check.tokenSignature,
              capturedAtDevice,
              expectedStudentAccountId: claims.accountId,
              expectedSchoolId: claims.schoolId
            }
          });
          seenNonces.add(check.replayKey);
          qrInput.value = '';
          feedback.textContent = `Check-in saved for ${check.grant.subjectName}. Final attendance is confirmed once synced with the school server.`;
          await refreshQueue();
        } catch (err) {
          feedback.textContent = err.message || 'Unable to save offline check-in.';
        } finally {
          scanBtn.disabled = false;
        }
      }
    });

    const historyList = el('ul', { className: 'ow-list' });
    if (!history.length) {
      historyList.append(el('li', { textContent: 'No recent verified attendance records in snapshot.' }));
    } else {
      for (const item of history.slice(0, 15)) {
        historyList.append(el('li', {
          textContent: `${item.schoolDate || ''} · ${item.subjectName || item.scope} · ${item.late ? 'LATE' : item.eventType}`
        }));
      }
    }
    const gradeSection = formatGradeSection(profile.gradeLevel, profile.section) || 'Learner profile';
    container.append(
      el('section', { className: 'ow-card' },
        el('h2', { textContent: 'Class QR & Attendance' }),
        el('p', { textContent: `${profile.fullName || 'Learner'} · ${gradeSection}` }),
        el('div', { className: 'ow-row' }, qrInput, scanBtn),
        feedback,
        el('h3', { textContent: 'Recent Synced Records (read-only cache)' }),
        historyList,
        nativeCamera(qrInput, feedback, claims)
      )
    );
  }

  function renderReadOnlyWorkspace(container, claims, snapshot) {
    const data = snapshot?.data || {};
    const kpiGrid = el('div', { className: 'ow-kpi-grid' });
    const card = el('section', { className: 'ow-card' });
    card.append(
      el('h2', { textContent: `${ROLE_LABELS[claims.role] || claims.role} Overview (Read-Only)` }),
      el('p', { className: 'ow-note', textContent: 'Online-only approvals, edits, and administrative actions unlock automatically once reconnected. Showing your last encrypted school snapshot.' })
    );
    if (claims.role === 'PARENT' && data.parent) {
      kpiGrid.append(
        el('div', { className: 'ow-kpi ow-kpi-1' }, el('span', { textContent: 'Linked children' }), el('strong', { textContent: String((data.parent.children || []).length) })),
        el('div', { className: 'ow-kpi ow-kpi-2' }, el('span', { textContent: 'Cached events' }), el('strong', { textContent: String((data.parent.recentEvents || []).length) }))
      );
      const list = el('ul', { className: 'ow-list' });
      for (const c of data.parent.children || []) {
        list.append(el('li', { textContent: `${c.fullName} · ${formatGradeSection(c.gradeLevel, c.section)}` }));
      }
      card.append(el('h3', { textContent: 'Linked children' }), list);
      const evList = el('ul', { className: 'ow-list' });
      for (const e of (data.parent.recentEvents || []).slice(0, 15)) {
        evList.append(el('li', { textContent: `${e.schoolDate} · ${e.subjectName || e.scope} · ${e.late ? 'LATE' : e.eventType}` }));
      }
      card.append(el('h3', { textContent: 'Recent verified attendance' }), evList);
    } else if (claims.role === 'DEPARTMENT_HEAD' && data.departmentHead) {
      const dh = data.departmentHead;
      kpiGrid.append(
        el('div', { className: 'ow-kpi ow-kpi-1' }, el('span', { textContent: 'Department staff' }), el('strong', { textContent: String(dh.staffCount ?? 0) })),
        el('div', { className: 'ow-kpi ow-kpi-2' }, el('span', { textContent: 'Verified today' }), el('strong', { textContent: String(dh.verifiedStaffToday ?? 0) }))
      );
      card.append(el('p', {
        textContent: `Department: ${dh.department?.departmentName || 'Assigned department'} · Staff: ${dh.staffCount ?? 0} · Verified today: ${dh.verifiedStaffToday ?? 0}`
      }));
    } else if (claims.role === 'SCHOOL_ADMIN' && data.schoolAdmin) {
      const sa = data.schoolAdmin;
      kpiGrid.append(
        el('div', { className: 'ow-kpi ow-kpi-1' }, el('span', { textContent: 'Active students' }), el('strong', { textContent: String(sa.activeStudents ?? 0) })),
        el('div', { className: 'ow-kpi ow-kpi-2' }, el('span', { textContent: 'Active staff' }), el('strong', { textContent: String(sa.activeStaff ?? 0) })),
        el('div', { className: 'ow-kpi ow-kpi-3' }, el('span', { textContent: 'Learners seen today' }), el('strong', { textContent: String(sa.learnersSeenToday ?? 0) })),
        el('div', { className: 'ow-kpi ow-kpi-4' }, el('span', { textContent: 'Pending gate reviews' }), el('strong', { textContent: String(sa.pendingGateReviews ?? 0) }))
      );
      card.append(el('p', {
        textContent: `Active students: ${sa.activeStudents ?? 0} · Active staff: ${sa.activeStaff ?? 0} · Learners seen today: ${sa.learnersSeenToday ?? 0} · Pending gate reviews: ${sa.pendingGateReviews ?? 0}`
      }));
    } else if (claims.role === 'PRINCIPAL' && data.principal) {
      const pr = data.principal;
      kpiGrid.append(
        el('div', { className: 'ow-kpi ow-kpi-1' }, el('span', { textContent: 'Active students' }), el('strong', { textContent: String(pr.activeStudents ?? 0) })),
        el('div', { className: 'ow-kpi ow-kpi-2' }, el('span', { textContent: 'Active staff' }), el('strong', { textContent: String(pr.activeStaff ?? 0) })),
        el('div', { className: 'ow-kpi ow-kpi-3' }, el('span', { textContent: 'Learners seen today' }), el('strong', { textContent: String(pr.learnersSeenToday ?? 0) })),
        el('div', { className: 'ow-kpi ow-kpi-4' }, el('span', { textContent: 'Departments' }), el('strong', { textContent: String(pr.activeDepartments ?? 0) }))
      );
      card.append(el('p', {
        textContent: `Active students: ${pr.activeStudents ?? 0} · Active staff: ${pr.activeStaff ?? 0} · Learners seen today: ${pr.learnersSeenToday ?? 0} · Departments: ${pr.activeDepartments ?? 0}`
      }));
      if (pr.departments?.length) {
        const list = el('ul', { className: 'ow-list' });
        for (const d of pr.departments) {
          list.append(el('li', { textContent: `${d.departmentName}: ${d.staffCount} active staff` }));
        }
        card.append(el('h3', { textContent: 'Department staffing overview' }), list);
      }
    } else {
      card.append(el('p', { textContent: 'No cached snapshot data is stored yet. Reconnect once while signed in to populate your read-only offline view.' }));
    }
    if (kpiGrid.children.length) container.append(kpiGrid);
    container.append(card);
  }

  async function boot({ root = document, embedded = false, initialReachStatus = null } = {}) {
    const connBadge = root.querySelector('.connection');
    const lockedPanel = root.querySelector('.workspace-status');
    const mount = root === document ? document.getElementById('offline-authorized-workspace') : root.querySelector('#offline-authorized-workspace');
    if (!mount) return;

    let reachStatus = initialReachStatus || await probeReachability();
    const updateStatusBadge = (summary = null, syncingNow = false) => {
      if (!connBadge) return;
      if (syncingNow) {
        connBadge.textContent = 'Syncing…';
        connBadge.setAttribute('data-state', 'syncing');
      } else if (summary && summary.needsReview > 0) {
        connBadge.textContent = `Action Required (${summary.needsReview})`;
        connBadge.setAttribute('data-state', 'action-required');
      } else if (reachStatus.reachable) {
        connBadge.textContent = 'Online';
        connBadge.setAttribute('data-state', 'online');
      } else {
        connBadge.textContent = reachStatus.label || 'Offline';
        connBadge.setAttribute('data-state', 'offline');
      }
    };
    updateStatusBadge(null, false);

    const auth = await verifyRouteAuthorization(window.location.pathname);
    if (!auth) {
      mount.hidden = true;
      mount.replaceChildren();
      if (connBadge) {
        connBadge.textContent = reachStatus.reachable ? 'Reconnect required' : (reachStatus.label || 'Offline');
        connBadge.setAttribute('data-state', 'locked');
      }
      return;
    }

    const { claims } = auth;
    let clockOffsetMs;
    try {
      const capture = await verifiedCaptureTime(claims);
      clockOffsetMs = capture.now - Date.now();
    } catch {
      mount.hidden = true;
      mount.replaceChildren();
      if (lockedPanel) lockedPanel.hidden = false;
      return;
    }
    if (auth.route && window.location.pathname !== auth.route) {
      // Stay in the already-loaded public shell. Do not issue another navigation
      // or carry query parameters from the login URL into the role dashboard.
      window.history.replaceState(null, '', auth.route);
    }
    const snapshot = window.AttendigoOfflineSnapshots
      ? await window.AttendigoOfflineSnapshots.read(claims)
      : null;

    const schoolName = snapshot?.data?.school?.schoolName || 'Attendigo School';
    const roleLabel = ROLE_LABELS[claims.role] || claims.role;
    const themeInfo = applyThemeAndPalette(claims, snapshot);
    updateHeaderBranding(schoolName, roleLabel, root);
    const swRelease = await detectSwRelease();

    const periodLabelById = new Map();
    for (const p of (snapshot?.data?.teacher?.periods || [])) {
      periodLabelById.set(String(p.periodId), `${formatGradeSection(p.gradeLevel, p.section)} · ${p.subjectName}`);
    }

    let pendingState = { items: [], marksByPeriod: {} };
    let teacherApi = null;

    const reconnect = async () => {
      updateStatusBadge(null, true);
      reachStatus = await probeReachability();
      if (reachStatus.reachable) {
        window.location.reload();
        return;
      }
      await refreshQueue();
    };

    const queueSummarySlot = el('div');
    const mainWorkspacePanel = el('div');
    const workspaceContent = el('div', {}, mainWorkspacePanel, queueSummarySlot);
    const pendingViewPanel = el('div', { hidden: true });
    // The signed role, not local preferences or a URL, determines visibility.
    const canViewDiagnostics = claims.role === 'SCHOOL_ADMIN';
    const diagnosticsContent = canViewDiagnostics ? el('div') : null;
    const diagnosticsPanel = canViewDiagnostics ? el('div', { hidden: true },
      el('section', { className: 'ow-card' },
        el('h2', { textContent: 'Settings' }),
        el('p', { className: 'ow-note', textContent: 'Use Sync Center to check saved records.' })),
      el('details', { className: 'ow-card', 'aria-label': 'Advanced Settings' },
        el('summary', { textContent: 'Advanced Settings', style: 'cursor:pointer;font-weight:700;padding:8px 0' }),
        el('p', { className: 'ow-note', textContent: 'Technical information for school support.' }),
        diagnosticsContent)) : null;

    const navButtons = [];
    const pendingBadges = [];
    const setView = viewName => {
      if (viewName === 'diagnostics' && !canViewDiagnostics) viewName = 'workspace';
      workspaceContent.hidden = viewName !== 'workspace';
      pendingViewPanel.hidden = viewName !== 'pending';
      if (diagnosticsPanel) diagnosticsPanel.hidden = viewName !== 'diagnostics';
      for (const b of navButtons) {
        if (b.dataset.view === viewName) b.setAttribute('aria-current', 'page');
        else clearAttr(b, 'aria-current');
      }
    };

    const handleCancelItem = async item => {
      try {
        await window.AttendigoOffline.cancelForVerifiedClaims(claims, item.id);
        await refreshQueue();
        teacherApi?.refreshClassView?.();
      } catch {
        await refreshQueue();
      }
    };

    const refreshQueue = async () => {
      let summary = null, storageErr = null, legacy = null;
      try { summary = await window.AttendigoOffline.snapshotForVerifiedClaims(claims); }
      catch (err) { summary = null; storageErr = err?.name ? `${err.name}: ${err.message}` : String(err?.message || 'Storage error'); }
      try {
        pendingState = window.AttendigoOffline.listForVerifiedClaims
          ? await window.AttendigoOffline.listForVerifiedClaims(claims)
          : { items: [], marksByPeriod: {} };
      } catch { pendingState = { items: [], marksByPeriod: {} }; }
      try { legacy = await window.AttendigoOfflineSnapshots?.readLegacyInventory?.(claims); } catch { legacy = null; }

      updateStatusBadge(summary, false);
      const pendingCount = summary ? (summary.pending || 0) : 0;
      for (const badge of pendingBadges) {
        badge.hidden = !pendingCount;
        badge.textContent = pendingCount > 99 ? '99+' : String(pendingCount);
      }

      // Show compact Pending Attendance bar in workspace view, and full interactive list in Pending view
      // (and also show items inline in workspace when any pending/action-required item exists so teachers can act immediately).
      queueSummarySlot.replaceChildren(renderPendingPanel({
        summary, items: pendingState.items, storageErr: canViewDiagnostics ? storageErr : null, legacy: canViewDiagnostics ? legacy : null, periodLabelById,
        onReconnect: reconnect, onCancelItem: handleCancelItem, compact: false
      }));
      pendingViewPanel.replaceChildren(renderPendingPanel({
        summary, items: pendingState.items, storageErr: canViewDiagnostics ? storageErr : null, legacy: canViewDiagnostics ? legacy : null, periodLabelById,
        onReconnect: reconnect, onCancelItem: handleCancelItem, compact: false
      }));
      // Keep the owner-specific recovery path for existing encrypted records;
      // it is never a normal attendance navigation item.
      if (!canViewDiagnostics && legacy) {
        const recoveryPath = claims.role === 'GATE_KEEPER' && legacy.gateLegacyProfilePresent ? '/gate-offline.html' :
          claims.role === 'TEACHER' && legacy.offlineSheetCount > 0 ? '/offline-sheet.html' :
          claims.role === 'STUDENT' && legacy.studentLegacyScans > 0 ? '/student-qr-offline.html' : null;
        if (recoveryPath) pendingViewPanel.append(el('section', { className: 'ow-card' },
          el('p', { textContent: 'Older saved attendance may need recovery. Contact school support before clearing browser data.' }),
          el('a', { href: recoveryPath, textContent: 'Recover previously saved attendance' })));
        else if (legacy.unreadable) pendingViewPanel.append(el('p', { className: 'ow-note', textContent: 'Some saved records could not be checked. Contact school support; do not clear browser data.' }));
      }
      if (diagnosticsContent) diagnosticsContent.replaceChildren(renderDiagnosticsCard({
        claims, snapshot, summary, storageErr, legacy, swRelease, themeInfo, onRefresh: refreshQueue
      }));
    };

    const primaryNavLabel = claims.role === 'TEACHER' ? 'Class Attendance'
      : claims.role === 'GATE_KEEPER' ? 'Gate Capture'
      : claims.role === 'STUDENT' ? 'Class QR'
      : 'Overview';

    const sideBadge = el('span', { className: 'ow-nav-badge', hidden: true, textContent: '0' });
    const mobileBadge = el('span', { className: 'ow-bottom-dot', hidden: true, textContent: '0' });
    pendingBadges.push(sideBadge, mobileBadge);

    const sideWorkspaceBtn = el('button', {
      type: 'button', className: 'ow-nav-btn', 'data-view': 'workspace', 'aria-current': 'page',
      textContent: primaryNavLabel, onClick: () => setView('workspace')
    });
    const sidePendingBtn = el('button', {
      type: 'button', className: 'ow-nav-btn', 'data-view': 'pending',
      onClick: () => setView('pending')
    }, el('span', { textContent: 'Sync Center' }), sideBadge);
    const sideDiagBtn = canViewDiagnostics ? el('button', {
      type: 'button', className: 'ow-nav-btn', 'data-view': 'diagnostics',
      textContent: 'Settings', onClick: () => setView('diagnostics')
    }) : null;

    const botWorkspaceBtn = el('button', {
      type: 'button', className: 'ow-bottom-btn', 'data-view': 'workspace', 'aria-current': 'page',
      onClick: () => setView('workspace')
    }, el('span', { className: 'ow-bottom-icon', 'aria-hidden': 'true', textContent: '☰' }), el('span', { textContent: primaryNavLabel }));
    const botPendingBtn = el('button', {
      type: 'button', className: 'ow-bottom-btn', 'data-view': 'pending',
      onClick: () => setView('pending')
    }, el('span', { className: 'ow-bottom-icon', 'aria-hidden': 'true', textContent: '↻' }), el('span', { textContent: 'Sync Center' }), mobileBadge);
    const botDiagBtn = canViewDiagnostics ? el('button', {
      type: 'button', className: 'ow-bottom-btn', 'data-view': 'diagnostics',
      onClick: () => setView('diagnostics')
    }, el('span', { className: 'ow-bottom-icon', 'aria-hidden': 'true', textContent: '⚙' }), el('span', { textContent: 'Settings' })) : null;

    navButtons.push(...[sideWorkspaceBtn, sidePendingBtn, sideDiagBtn, botWorkspaceBtn, botPendingBtn, botDiagBtn].filter(Boolean));

    // Desktop left sidebar (no duplicated school/brand header — header already displays Attendigo + school + role)
    const sidebar = el('aside', { className: 'ow-sidebar', 'aria-label': 'Portal navigation' },
      el('div', { className: 'ow-sidebar-label', textContent: roleLabel }),
      el('nav', { className: 'ow-nav-list' }, sideWorkspaceBtn, sidePendingBtn, sideDiagBtn),
      el('div', {
        className: 'ow-sidebar-foot',
        textContent: snapshot?.syncedAt
          ? `Synced ${formatManila(snapshot.syncedAt)}. Online tools unlock automatically when reconnected.`
          : 'Reconnect once online to populate cached school records.'
      })
    );

    const bottomNav = el('nav', { className: 'ow-bottom-nav', 'aria-label': 'Mobile portal navigation' },
      botWorkspaceBtn, botPendingBtn, botDiagBtn
    );

    // Compact single-line workspace meta bar (replaces oversized hero card & removes duplicated headers)
    const metaBar = el('div', { className: 'ow-meta-bar' },
      el('div', { className: 'ow-meta-title' },
        el('h1', { textContent: 'Verified offline workspace' }),
        el('span', {
          className: 'ow-meta-sub',
          textContent: snapshot?.syncedAt
            ? `Synced ${formatManila(snapshot.syncedAt)} · Valid until ${formatManila(new Date(claims.expiresAt).toISOString())}`
            : `Authorized until ${formatManila(new Date(claims.expiresAt).toISOString())} · Reconnect to sync schedule`
        })
      )
    );

    // Load pending marks BEFORE rendering Teacher workspace so saved marks restore after browser reopen
    await refreshQueue();

    if (claims.role === 'GATE_KEEPER') renderGatekeeperWorkspace(mainWorkspacePanel, claims, snapshot, refreshQueue);
    else if (claims.role === 'TEACHER') teacherApi = renderTeacherWorkspace(mainWorkspacePanel, claims, snapshot, refreshQueue, () => pendingState, clockOffsetMs);
    else if (claims.role === 'STUDENT') renderStudentWorkspace(mainWorkspacePanel, claims, snapshot, refreshQueue);
    else renderReadOnlyWorkspace(mainWorkspacePanel, claims, snapshot);

    const mainCol = el('div', { className: 'ow-main' }, metaBar, workspaceContent, pendingViewPanel, diagnosticsPanel);
    const shell = el('div', { className: 'ow-portal-shell' }, sidebar, mainCol);
    mount.replaceChildren(shell, bottomNav);
    mount.hidden = false;
    if (lockedPanel) lockedPanel.hidden = true;
    const mainEl = root.querySelector('main.workspace');
    if (mainEl?.classList) mainEl.classList.add('has-bottom-nav');

    await watchLeaseExpiry(claims, mount, lockedPanel);

    let reconnectInFlight = false;
    let reconnectFailures = 0;
    let recoveryTimer = null;
    const scheduleReconnect = () => {
      clearTimeout(recoveryTimer);
      const delay = Math.min(30000, 5000 * (2 ** Math.min(reconnectFailures, 3)));
      recoveryTimer = setTimeout(() => { void checkReconnect(); }, delay);
      recoveryTimer?.unref?.();
    };
    const checkReconnect = async () => {
      if (document.hidden || reconnectInFlight || navigator.onLine === false) {
        scheduleReconnect();
        return;
      }
      reconnectInFlight = true;
      try {
        reachStatus = await probeReachability();
        updateStatusBadge(null, reachStatus.reachable);
        if (reachStatus.reachable) {
          reconnectFailures = 0;
          if (root.dataset?.unsavedOfflineDrafts !== 'true') {
            window.location.reload();
            return;
          }
        } else {
          reconnectFailures = Math.min(reconnectFailures + 1, 3);
        }
      } finally {
        reconnectInFlight = false;
        scheduleReconnect();
      }
    };
    // A reachable server may recover without a browser online event; back off
    // progressively from 5s up to 30s to avoid storming the reachability probe.
    scheduleReconnect();
    window.addEventListener('pagehide', () => clearTimeout(recoveryTimer), {once:true});
    window.addEventListener('online', () => { reconnectFailures = 0; void checkReconnect(); });
    window.addEventListener('offline', () => {
      reachStatus = { reachable: false, state: 'offline', label: 'Offline' };
      void refreshQueue();
    });
  }

  const runtimeApi = Object.freeze({
    boot,
    todayManilaIso,
    evaluatePeriodPolicy,
    evaluateCompleteness,
    formatGradeLabel,
    formatGradeSection,
    buildPalette
  });
  window.AttendigoOfflineDashboardRuntime = runtimeApi;
  window.AttendigoOfflineValidation = runtimeApi;

  // Portal documents explicitly mount the runtime only on transport failure.
  // The public cold-start shell can boot itself.
  const autoBoot = () => { if (document.getElementById('offline-authorized-workspace') && !window.AttendigoInlineOffline?.active()) void boot(); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', autoBoot);
  else autoBoot();
})();
