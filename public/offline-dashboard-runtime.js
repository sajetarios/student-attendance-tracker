/* Fail-closed native offline dashboard runtime for all seven school roles.
 * Private workspace UI, user appearance preferences, school adaptive palette,
 * and decrypted snapshots are mounted ONLY after cryptographic ECDSA P-256
 * lease verification + non-extractable device key proof-of-possession +
 * canonical route match. */
(() => {
  'use strict';
  const QR_BADGE = /^(JHS|TCH):([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i;
  const DEFAULT_BRAND = '#4f2dcc';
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

  function updateHeaderBranding(schoolName, roleLabel) {
    const header = document.querySelector('.workspace-header');
    const brand = header?.querySelector('.brand');
    if (!brand) return;
    brand.replaceChildren(
      el('img', { src: '/assets/attendigo-symbol-transparent.svg?v=5', alt: '', className: 'brand-emblem', width: '30', height: '30' }),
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
    if (navigator.onLine === false) return { reachable: false, state: 'offline', label: 'Device offline' };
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
          label: 'School server reachable',
          offlineSigningConfigured: Boolean(json.offlineSigningConfigured)
        };
      }
      return { reachable: false, state: 'offline', label: 'Network available · school server unavailable' };
    } catch {
      return { reachable: false, state: 'offline', label: 'Network available · school server unreachable' };
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
  }

  async function verifyRouteAuthorization(pathname) {
    const policy = window.AttendigoOfflineDashboardPolicy;
    const store = window.AttendigoOfflineAuthorizationStore;
    if (!policy || !store) return null;
    const workspace = policy.workspaceForPath(pathname);
    if (!workspace) return null;
    for (const role of workspace.roles) {
      if (!policy.matchesRoute(pathname, role)) continue;
      const claims = await store.authorize(role);
      if (claims && claims.role === role) return { workspace, claims };
    }
    return null;
  }

  function renderQueueStrip(summary, storageErr, legacy, onReconnect) {
    const strip = el('section', { className: 'ow-card ow-sync-strip', 'aria-label': 'Device synchronization summary' });
    const pill = summary
      ? el('span', { className: 'ow-pill ow-pill-ok', textContent: 'Encrypted device storage verified' })
      : el('span', { className: 'ow-pill ow-pill-warn', textContent: 'Storage check required' });
    const pendingText = summary
      ? `${summary.waiting} waiting · ${summary.needsReview} need review · ${summary.confirmedCount || 0} confirmed receipts`
      : 'Device storage could not be verified — do not clear browser data.' + (storageErr ? ` (${storageErr})` : '');
    const legacyNotes = [];
    if (legacy?.gateLegacyProfilePresent) legacyNotes.push('Legacy Gatekeeper encrypted profile present');
    if (legacy?.studentLegacyScans > 0) legacyNotes.push(`${legacy.studentLegacyScans} legacy student scan(s)`);
    if (legacy?.offlineSheetCount > 0) legacyNotes.push(`${legacy.offlineSheetCount} legacy offline class sheet(s)`);
    strip.append(
      el('div', { className: 'ow-sync-meta' },
        pill,
        el('strong', { textContent: 'Device outbox' }),
        el('span', { textContent: pendingText }),
        summary?.lastConfirmedAt ? el('small', { textContent: 'Last server acceptance: ' + formatManila(summary.lastConfirmedAt) }) : null,
        legacyNotes.length ? el('small', { textContent: 'Separate legacy stores (not double-counted): ' + legacyNotes.join(' · ') }) : null
      ),
      el('button', { type: 'button', className: 'ow-btn', textContent: 'Reconnect & sync', onClick: onReconnect })
    );
    return strip;
  }

  function renderDiagnosticsCard({ claims, snapshot, summary, storageErr, legacy, swRelease, themeInfo, onRefresh }) {
    const outboxDiag = window.AttendigoOffline?.getDiagnostics?.() || {};
    const snapDiag = window.AttendigoOfflineSnapshots?.getDiagnostics?.() || {};
    const card = el('section', { className: 'ow-card', 'aria-label': 'Offline provisioning and storage diagnostics' });
    card.append(
      el('h2', { textContent: 'Provisioning & storage diagnostics' }),
      el('p', { className: 'ow-note', textContent: 'Non-sensitive device status for verifying offline authorization, encrypted IndexedDB health, and sync readiness.' })
    );
    const persistText = outboxDiag.persistentStorage
      ? (outboxDiag.persistentStorage.persisted ? 'Granted (persistent)' : outboxDiag.persistentStorage.supported ? 'Best-effort (OS managed)' : 'Browser default')
      : 'Checked on online login';
    const items = [
      ['Service Worker release', swRelease || 'Active'],
      ['Offline authorization', `${ROLE_LABELS[claims.role] || claims.role} · valid until ${formatManila(new Date(claims.expiresAt).toISOString())}`],
      ['Encrypted snapshot', snapshot?.syncedAt ? `Synced ${formatManila(snapshot.syncedAt)} (ETag ${snapshot.etag ? 'present' : 'none'})` : 'Not cached yet'],
      ['Encrypted outbox DB', summary ? `Healthy · ${summary.waiting} waiting, ${summary.needsReview} review, ${summary.confirmedCount || 0} receipts` : `Unavailable (${storageErr || outboxDiag.lastErrorName || 'check browser storage'})`],
      ['Storage resilience', `Persistent: ${persistText} · IDB retries recovered: ${(outboxDiag.retryRecoveries || 0) + (snapDiag.retryRecoveries || 0)}`],
      ['Theme & palette', `${themeInfo.resolvedTheme} (${themeInfo.themePreference}) · Brand ${themeInfo.brandColor}`]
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
        el('button', { type: 'button', className: 'ow-btn-secondary', textContent: 'Re-verify device storage', onClick: onRefresh })
      )
    );
    return card;
  }

  function renderGatekeeperWorkspace(container, claims, snapshot, refreshQueue) {
    const dir = snapshot?.data?.directory || { learners: [], staff: [] };
    const allEntries = [...(dir.learners || []), ...(dir.staff || [])];
    const byBadge = new Map(allEntries.map(item => [String(item.badge).toLowerCase(), item]));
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
            textContent: (match.kind === 'STUDENT' ? formatGradeSection(match.gradeLevel, match.section) : (match.role || 'Staff')) +
              (match.hasPhoto ? ' · Registered photo on file' : ' · Photo unavailable — verify ID manually')
          })
        );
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
          const capturedAtDevice = new Date().toISOString();
          await window.AttendigoOffline.enqueueForVerifiedClaims(claims, {
            type: 'GATE_OBSERVATION',
            operationId: eventId,
            payload: { eventId, qr: raw, capturedAtDevice }
          });
          input.value = '';
          lookupPreview.replaceChildren();
          feedback.textContent = `Observation committed to device storage (${formatManila(capturedAtDevice)}). ${reliableAmPmHint()}. Pending authorized review — not an official DTR punch.`;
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
        el('p', { textContent: `Cached directory: ${dir.learners.length} learners · ${dir.staff.length} staff. Offline gate scans are stored as observations for authorized reconciliation — never automatic official DTR punches.` }),
        el('div', { className: 'ow-row' }, input, recordBtn),
        lookupPreview,
        feedback,
        el('p', { className: 'ow-note' },
          'Need camera capture or existing passphrase-locked scans? ',
          el('a', { href: '/gate-offline.html', textContent: 'Open prepared Gatekeeper scanner' })
        )
      )
    );
  }

  function renderTeacherWorkspace(container, claims, snapshot, refreshQueue) {
    const teacher = snapshot?.data?.teacher;
    const serverDate = snapshot?.data?.serverDate || new Date().toISOString().slice(0, 10);
    if (!teacher || !teacher.periods?.length) {
      container.append(el('section', { className: 'ow-card' },
        el('h2', { textContent: 'Teacher offline workspace' }),
        el('p', { textContent: 'No cached assigned classes found in this snapshot. Reconnect once to sync your schedule and rosters.' }),
        el('a', { href: '/offline-sheet.html', textContent: 'Open prepared offline class sheets' })
      ));
      return;
    }
    const todayCount = teacher.periods.filter(p => p.scheduledToday !== false).length;
    const grantCount = Object.keys(teacher.offlineQrGrants || {}).length;
    const select = el('select', { className: 'ow-select', 'aria-label': 'Select assigned class' });
    for (const p of teacher.periods) {
      const classLabel = formatGradeSection(p.gradeLevel, p.section);
      const dayTag = p.scheduledToday === false ? ' · Not scheduled today' : '';
      select.append(el('option', {
        value: p.periodId,
        textContent: `${classLabel} · ${p.subjectName} (${String(p.startTime || '').slice(0, 5)}–${String(p.endTime || '').slice(0, 5)})${dayTag}`
      }));
    }
    const rosterBox = el('div', { className: 'ow-roster' });
    const feedback = el('p', { className: 'ow-feedback', role: 'status', 'aria-live': 'polite' });
    const qrBox = el('div', { className: 'ow-qr-box' });
    const markControls = new Map();
    const revisions = new Map((teacher.todayMarks || []).map(m => [`${m.periodId}:${m.studentId}`, m]));
    const finalizedSet = new Set((teacher.finalizations || []).filter(f => f.finalized).map(f => String(f.periodId)));

    function renderSelectedClass() {
      const period = teacher.periods.find(p => p.periodId === select.value) || teacher.periods[0];
      if (!period) return;
      rosterBox.replaceChildren();
      markControls.clear();
      const key = `${period.gradeLevel}||${period.section}`;
      const learners = teacher.rosters?.[key] || [];
      if (!learners.length) {
        rosterBox.append(el('p', { textContent: 'No cached learners for this section.' }));
      } else {
        for (const learner of learners) {
          const prior = revisions.get(`${period.periodId}:${learner.studentId}`);
          const statusSel = el('select', { className: 'ow-select-sm', 'aria-label': 'Attendance status for ' + learner.fullName },
            ...['PRESENT', 'LATE', 'ABSENT', 'EXCUSED'].map(st => {
              const opt = el('option', { value: st, textContent: st });
              if ((prior?.status || 'PRESENT') === st) opt.selected = true;
              return opt;
            })
          );
          const noteInput = el('input', {
            type: 'text', className: 'ow-input-sm', value: prior?.note || '',
            placeholder: 'Optional note', 'aria-label': 'Note for ' + learner.fullName
          });
          markControls.set(learner.studentId, { statusSel, noteInput, expectedRevision: prior ? Number(prior.revision) : 0 });
          rosterBox.append(el('div', { className: 'ow-learner-row' },
            el('strong', { textContent: learner.fullName }),
            statusSel,
            noteInput
          ));
        }
      }
      // Signed offline Class QR grant section aligned with school attendance policy
      qrBox.replaceChildren();
      const grant = teacher.offlineQrGrants?.[period.periodId];
      const grantStatus = teacher.offlineQrGrantStatus?.[period.periodId];
      if (grant?.payload && grant?.signature && window.AttendigoOfflineQrClient) {
        const startsAtMs = grant.startsAt ? Date.parse(grant.startsAt) : null;
        const closesAtMs = grant.closesAt ? Date.parse(grant.closesAt) : null;
        const tokenDisplay = el('textarea', { className: 'ow-qr-text', readonly: 'true', rows: '3', 'aria-label': 'Signed offline class QR payload' });
        const windowNote = startsAtMs && closesAtMs
          ? `Active during scheduled class window (${formatManilaTime(startsAtMs)} – ${formatManilaTime(closesAtMs)}, closes 5 min early).`
          : 'Preauthorized offline class QR grant ready for this period.';
        const issueBtn = el('button', {
          type: 'button', className: 'ow-btn-secondary', textContent: 'Generate signed offline class QR',
          onClick: async () => {
            try {
              const now = Date.now();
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
                signBytes: bytes => window.AttendigoOfflineAuthorizationStore.signWithDeviceKey('TEACHER', bytes)
              });
              tokenDisplay.value = signed.raw;
              feedback.textContent = `Signed offline class QR generated (valid until ${formatManila(new Date(signed.claims.expiresAt).toISOString())}).`;
            } catch (err) {
              feedback.textContent = err.message || 'Unable to sign offline class QR.';
            }
          }
        });
        qrBox.append(
          el('h3', { textContent: 'Offline Class QR Grant' }),
          el('p', { className: 'ow-note', textContent: windowNote }),
          el('div', { className: 'ow-row' }, issueBtn),
          tokenDisplay
        );
      } else {
        let reason = grantStatus?.message;
        if (!reason) {
          if (period.scheduledToday === false) reason = 'Not scheduled for today’s Manila school day.';
          else if (period.isAssignedTeacher === false) reason = 'Only the assigned subject teacher may issue class QR for this period.';
          else if (finalizedSet.has(String(period.periodId))) reason = 'Class register is already finalized for today.';
          else reason = 'No active preauthorized offline QR grant for this period today. Reconnect while online before or during the scheduled class window (closes 5 minutes before end time).';
        }
        qrBox.append(
          el('h3', { textContent: 'Offline Class QR Grant' }),
          el('p', { className: 'ow-note', textContent: reason })
        );
      }
    }

    select.addEventListener('change', renderSelectedClass);
    const saveMarksBtn = el('button', {
      type: 'button', className: 'ow-btn', textContent: 'Save marks to device queue',
      onClick: async () => {
        const periodId = select.value;
        const marks = [];
        for (const [studentId, ctrl] of markControls.entries()) {
          marks.push({
            studentId,
            status: ctrl.statusSel.value,
            note: ctrl.noteInput.value.trim(),
            expectedRevision: ctrl.expectedRevision
          });
        }
        if (!marks.length) return;
        saveMarksBtn.disabled = true;
        try {
          const opId = crypto.randomUUID();
          await window.AttendigoOffline.enqueueForVerifiedClaims(claims, {
            type: 'MANUAL_MARKS',
            operationId: opId,
            payload: { periodId, date: serverDate, marks }
          });
          feedback.textContent = `Saved ${marks.length} learner mark(s) to encrypted device queue. Will synchronize and revalidate revisions when online.`;
          await refreshQueue();
        } catch (err) {
          feedback.textContent = err.message || 'Could not queue manual marks.';
        } finally {
          saveMarksBtn.disabled = false;
        }
      }
    });
    const finalizeBtn = el('button', {
      type: 'button', className: 'ow-btn-secondary', textContent: 'Queue register finalization intent',
      onClick: async () => {
        const periodId = select.value;
        finalizeBtn.disabled = true;
        try {
          const opId = crypto.randomUUID();
          await window.AttendigoOffline.enqueueForVerifiedClaims(claims, {
            type: 'REGISTER_SIGNOFF',
            operationId: opId,
            payload: { periodId, date: serverDate, action: 'FINALIZE' }
          });
          feedback.textContent = 'Register finalization intent queued after pending marks. Server verification is required before parent notifications are sent.';
          await refreshQueue();
        } catch (err) {
          feedback.textContent = err.message || 'Could not queue register finalization.';
        } finally {
          finalizeBtn.disabled = false;
        }
      }
    });

    container.append(
      el('div', { className: 'ow-kpi-grid' },
        el('div', { className: 'ow-kpi ow-kpi-1' }, el('span', { textContent: 'Assigned classes' }), el('strong', { textContent: String(teacher.periods.length) })),
        el('div', { className: 'ow-kpi ow-kpi-2' }, el('span', { textContent: 'Scheduled today' }), el('strong', { textContent: String(todayCount) })),
        el('div', { className: 'ow-kpi ow-kpi-3' }, el('span', { textContent: 'Active offline QR grants' }), el('strong', { textContent: String(grantCount) }))
      ),
      el('section', { className: 'ow-card' },
        el('h2', { textContent: 'Teacher offline class register' }),
        el('p', { textContent: `School date: ${serverDate}. Marks and finalization intents stay encrypted on this device and obey server revision checks on sync.` }),
        select,
        rosterBox,
        el('div', { className: 'ow-row' }, saveMarksBtn, finalizeBtn),
        feedback,
        qrBox
      )
    );
    renderSelectedClass();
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
      type: 'button', className: 'ow-btn', textContent: 'Verify & queue pending check-in',
      onClick: async () => {
        const raw = qrInput.value.trim();
        if (!student.offlineQrIssuerPublicKey) {
          feedback.textContent = 'Offline QR verification key is not present in this snapshot. Reconnect once or use the prepared scanner.';
          return;
        }
        scanBtn.disabled = true;
        try {
          const check = await window.AttendigoOfflineQrClient.verifyOfflineClassQr({
            raw,
            trustedIssuer: student.offlineQrIssuerPublicKey,
            expectedSchoolId: claims.schoolId,
            expectedGradeLevel: profile.gradeLevel,
            expectedSection: profile.section,
            seenNonces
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
              capturedAtDevice: new Date().toISOString(),
              expectedStudentAccountId: claims.accountId,
              expectedSchoolId: claims.schoolId
            }
          });
          seenNonces.add(check.replayKey);
          qrInput.value = '';
          feedback.textContent = `Pending check-in queued for ${check.grant.subjectName}. Final attendance requires server verification when online.`;
          await refreshQueue();
        } catch (err) {
          feedback.textContent = err.message || 'Unable to queue offline check-in.';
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
        el('h2', { textContent: 'Student offline workspace' }),
        el('p', { textContent: `${profile.fullName || 'Learner'} · ${gradeSection}` }),
        el('div', { className: 'ow-row' }, qrInput, scanBtn),
        feedback,
        el('h3', { textContent: 'Recent verified attendance (read-only cache)' }),
        historyList,
        el('p', { className: 'ow-note' }, el('a', { href: '/student-qr-offline.html', textContent: 'Open standalone camera QR scanner' }))
      )
    );
  }

  function renderReadOnlyWorkspace(container, claims, snapshot) {
    const data = snapshot?.data || {};
    const kpiGrid = el('div', { className: 'ow-kpi-grid' });
    const card = el('section', { className: 'ow-card' });
    card.append(
      el('h2', { textContent: `${ROLE_LABELS[claims.role] || claims.role} offline snapshot (read-only)` }),
      el('p', { className: 'ow-note', textContent: 'Online-only approvals, edits, and administrative actions are disabled while disconnected. Showing your last encrypted school snapshot.' })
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

  async function boot() {
    const connBadge = document.querySelector('.connection');
    const lockedPanel = document.querySelector('.workspace-status');
    const mount = document.getElementById('offline-authorized-workspace');
    if (!mount) return;

    const status = await probeReachability();
    if (connBadge) {
      connBadge.textContent = status.label;
      connBadge.setAttribute('data-state', status.state || 'offline');
    }

    const auth = await verifyRouteAuthorization(window.location.pathname);
    if (!auth) {
      mount.hidden = true;
      mount.replaceChildren();
      return;
    }

    const { claims } = auth;
    const snapshot = window.AttendigoOfflineSnapshots
      ? await window.AttendigoOfflineSnapshots.read(claims)
      : null;

    const schoolName = snapshot?.data?.school?.schoolName || 'Attendigo School';
    const roleLabel = ROLE_LABELS[claims.role] || claims.role;
    const themeInfo = applyThemeAndPalette(claims, snapshot);
    updateHeaderBranding(schoolName, roleLabel);
    const swRelease = await detectSwRelease();

    const reconnect = async () => {
      const check = await probeReachability();
      if (connBadge) {
        connBadge.textContent = check.label;
        connBadge.setAttribute('data-state', check.state || 'offline');
      }
      if (check.reachable) window.location.reload();
    };

    const queueContainer = el('div');
    const mainWorkspacePanel = el('div');
    const diagnosticsPanel = el('div', { hidden: true });

    let activeView = 'workspace';
    const navButtons = [];
    const setView = viewName => {
      activeView = viewName;
      mainWorkspacePanel.hidden = viewName !== 'workspace';
      diagnosticsPanel.hidden = viewName !== 'diagnostics';
      for (const b of navButtons) {
        if (b.dataset.view === viewName) b.setAttribute('aria-current', 'page');
        else b.removeAttribute('aria-current');
      }
    };

    const refreshQueue = async () => {
      let summary = null, storageErr = null, legacy = null;
      try { summary = await window.AttendigoOffline.snapshotForVerifiedClaims(claims); }
      catch (err) { summary = null; storageErr = err?.name ? `${err.name}: ${err.message}` : String(err?.message || 'Storage error'); }
      try { legacy = await window.AttendigoOfflineSnapshots?.readLegacyInventory?.(claims); } catch { legacy = null; }
      queueContainer.replaceChildren(renderQueueStrip(summary, storageErr, legacy, reconnect));
      diagnosticsPanel.replaceChildren(renderDiagnosticsCard({
        claims, snapshot, summary, storageErr, legacy, swRelease, themeInfo, onRefresh: refreshQueue
      }));
    };

    const primaryNavLabel = claims.role === 'TEACHER' ? 'Class Register & QR'
      : claims.role === 'GATE_KEEPER' ? 'Gate Capture'
      : claims.role === 'STUDENT' ? 'Class QR & History'
      : 'Overview (Read-Only)';
    const workspaceBtn = el('button', {
      type: 'button', className: 'ow-nav-btn', 'data-view': 'workspace', 'aria-current': 'page',
      textContent: primaryNavLabel, onClick: () => setView('workspace')
    });
    const diagBtn = el('button', {
      type: 'button', className: 'ow-nav-btn', 'data-view': 'diagnostics',
      textContent: 'Storage & Diagnostics', onClick: () => setView('diagnostics')
    });
    navButtons.push(workspaceBtn, diagBtn);

    const sidebar = el('aside', { className: 'ow-sidebar', 'aria-label': 'Offline portal navigation' },
      el('div', { className: 'ow-sidebar-head' },
        el('img', { src: '/assets/attendigo-symbol-transparent.svg?v=5', alt: '', width: '32', height: '32' }),
        el('div', {},
          el('div', { className: 'ow-sidebar-role', textContent: roleLabel }),
          el('div', { className: 'ow-sidebar-school', textContent: schoolName })
        )
      ),
      el('nav', { className: 'ow-nav-list' }, workspaceBtn, diagBtn),
      el('div', {
        className: 'ow-sidebar-foot',
        textContent: snapshot?.syncedAt
          ? `Last synced ${formatManila(snapshot.syncedAt)}. Online-only actions unlock automatically when reconnected.`
          : 'Reconnect once online to populate cached school records.'
      })
    );

    const heroCard = el('section', { className: 'ow-card ow-hero' },
      el('div', { className: 'ow-hero-top' },
        el('div', {},
          el('p', { className: 'eyebrow', textContent: `${schoolName} · ${roleLabel}` }),
          el('h1', { textContent: 'Verified offline workspace' }),
          el('p', {
            textContent: snapshot?.syncedAt
              ? `Last synced: ${formatManila(snapshot.syncedAt)} · Authorization expires ${formatManila(new Date(claims.expiresAt).toISOString())}.`
              : `Offline authorization verified until ${formatManila(new Date(claims.expiresAt).toISOString())}. Connect once to populate cached snapshot.`
          })
        ),
        el('div', { className: 'ow-hero-actions' },
          el('button', {
            type: 'button', className: 'ow-hero-btn',
            textContent: activeView === 'diagnostics' ? 'Back to workspace' : 'Diagnostics',
            onClick: () => setView(activeView === 'diagnostics' ? 'workspace' : 'diagnostics')
          })
        )
      )
    );

    if (claims.role === 'GATE_KEEPER') renderGatekeeperWorkspace(mainWorkspacePanel, claims, snapshot, refreshQueue);
    else if (claims.role === 'TEACHER') renderTeacherWorkspace(mainWorkspacePanel, claims, snapshot, refreshQueue);
    else if (claims.role === 'STUDENT') renderStudentWorkspace(mainWorkspacePanel, claims, snapshot, refreshQueue);
    else renderReadOnlyWorkspace(mainWorkspacePanel, claims, snapshot);

    const mainCol = el('div', { className: 'ow-main' }, heroCard, queueContainer, mainWorkspacePanel, diagnosticsPanel);
    const shell = el('div', { className: 'ow-portal-shell' }, sidebar, mainCol);

    mount.replaceChildren(shell);
    await refreshQueue();
    if (lockedPanel) lockedPanel.hidden = true;
    mount.hidden = false;

    window.addEventListener('online', () => { void reconnect(); });
  }

  window.AttendigoOfflineDashboardRuntime = Object.freeze({
    boot, verifyRouteAuthorization, probeReachability, formatGradeLabel, formatGradeSection, buildPalette
  });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => { void boot(); });
  else void boot();
})();
