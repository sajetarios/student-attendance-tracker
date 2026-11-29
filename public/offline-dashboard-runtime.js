/* Fail-closed native offline dashboard runtime for all seven school roles.
 * Private workspace UI and decrypted snapshots are mounted ONLY after
 * cryptographic ECDSA P-256 lease verification + non-extractable device key
 * proof-of-possession + canonical route match. */
(() => {
  'use strict';
  const QR_BADGE = /^(JHS|TCH):([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i;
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

  function formatManila(iso) {
    if (!iso || !Number.isFinite(Date.parse(iso))) return 'Not confirmed yet';
    return new Intl.DateTimeFormat('en-PH', {
      timeZone: 'Asia/Manila', dateStyle: 'medium', timeStyle: 'short'
    }).format(new Date(iso));
  }

  function reliableAmPmHint(date = new Date()) {
    const hour = Number(new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Manila', hour: '2-digit', hour12: false
    }).format(date));
    if (hour >= 5 && hour < 12) return 'Morning observation (AM) — verify at reconciliation';
    if (hour >= 12 && hour <= 18) return 'Afternoon observation (PM) — verify at reconciliation';
    return 'Off-hours observation — requires authorized DTR reconciliation';
  }

  async function probeReachability() {
    if (navigator.onLine === false) return { reachable: false, label: 'Device offline' };
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 3500) : null;
    try {
      const res = await fetch('/api/offline/reachability', {
        credentials: 'same-origin', cache: 'no-store',
        ...(controller ? { signal: controller.signal } : {})
      });
      const json = await res.json().catch(() => ({}));
      if (res.ok && json.ok && json.dbAvailable) return { reachable: true, label: 'School server reachable' };
      return { reachable: false, label: 'Network available · school server unavailable' };
    } catch {
      return { reachable: false, label: 'Network available · school server unreachable' };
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

  function renderQueueStrip(summary, legacy, onReconnect) {
    const strip = el('section', { className: 'ow-card ow-sync-strip', 'aria-label': 'Device synchronization summary' });
    const pendingText = summary
      ? `${summary.waiting} waiting · ${summary.needsReview} need review · ${summary.confirmedCount || 0} confirmed receipts`
      : 'Device storage could not be verified — do not clear browser data.';
    const legacyNotes = [];
    if (legacy?.gateLegacyProfilePresent) legacyNotes.push('Legacy Gatekeeper encrypted profile present');
    if (legacy?.studentLegacyScans > 0) legacyNotes.push(`${legacy.studentLegacyScans} legacy student scan(s)`);
    if (legacy?.offlineSheetCount > 0) legacyNotes.push(`${legacy.offlineSheetCount} legacy offline class sheet(s)`);
    strip.append(
      el('div', { className: 'ow-sync-meta' },
        el('strong', { textContent: 'Device outbox' }),
        el('span', { textContent: pendingText }),
        summary?.lastConfirmedAt ? el('small', { textContent: 'Last server acceptance: ' + formatManila(summary.lastConfirmedAt) }) : null,
        legacyNotes.length ? el('small', { textContent: 'Separate legacy stores (not double-counted): ' + legacyNotes.join(' · ') }) : null
      ),
      el('button', { type: 'button', className: 'ow-btn', textContent: 'Reconnect & sync', onClick: onReconnect })
    );
    return strip;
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
            textContent: (match.kind === 'STUDENT' ? `Grade ${match.gradeLevel} ${match.section}` : (match.role || 'Staff')) +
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
    const select = el('select', { className: 'ow-select', 'aria-label': 'Select assigned class' });
    for (const p of teacher.periods) {
      select.append(el('option', {
        value: p.periodId,
        textContent: `Grade ${p.gradeLevel} ${p.section} · ${p.subjectName} (${String(p.startTime || '').slice(0, 5)}–${String(p.endTime || '').slice(0, 5)})`
      }));
    }
    const rosterBox = el('div', { className: 'ow-roster' });
    const feedback = el('p', { className: 'ow-feedback', role: 'status', 'aria-live': 'polite' });
    const qrBox = el('div', { className: 'ow-qr-box' });
    const markControls = new Map();
    const revisions = new Map((teacher.todayMarks || []).map(m => [`${m.periodId}:${m.studentId}`, m]));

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
      // Signed offline Class QR grant section
      qrBox.replaceChildren();
      const grant = teacher.offlineQrGrants?.[period.periodId];
      if (grant?.payload && grant?.signature && window.AttendigoOfflineQrClient) {
        const tokenDisplay = el('textarea', { className: 'ow-qr-text', readonly: 'true', rows: '3', 'aria-label': 'Signed offline class QR payload' });
        const issueBtn = el('button', {
          type: 'button', className: 'ow-btn-secondary', textContent: 'Generate signed offline class QR',
          onClick: async () => {
            try {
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
        qrBox.append(el('h3', { textContent: 'Offline Class QR Grant' }), issueBtn, tokenDisplay);
      } else {
        qrBox.append(el('p', { className: 'ow-note', textContent: 'No active preauthorized offline QR grant for this period today.' }));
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
    container.append(
      el('section', { className: 'ow-card' },
        el('h2', { textContent: 'Student offline workspace' }),
        el('p', { textContent: `${profile.fullName || 'Learner'} · Grade ${profile.gradeLevel || '—'} ${profile.section || ''}` }),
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
    const card = el('section', { className: 'ow-card' });
    card.append(
      el('h2', { textContent: `${ROLE_LABELS[claims.role] || claims.role} offline snapshot (read-only)` }),
      el('p', { className: 'ow-note', textContent: 'Online-only approvals, edits, and administrative actions are disabled while disconnected. Showing your last encrypted school snapshot.' })
    );
    if (claims.role === 'PARENT' && data.parent) {
      const list = el('ul', { className: 'ow-list' });
      for (const c of data.parent.children || []) {
        list.append(el('li', { textContent: `${c.fullName} · Grade ${c.gradeLevel} ${c.section}` }));
      }
      card.append(el('h3', { textContent: 'Linked children' }), list);
      const evList = el('ul', { className: 'ow-list' });
      for (const e of (data.parent.recentEvents || []).slice(0, 15)) {
        evList.append(el('li', { textContent: `${e.schoolDate} · ${e.subjectName || e.scope} · ${e.late ? 'LATE' : e.eventType}` }));
      }
      card.append(el('h3', { textContent: 'Recent verified attendance' }), evList);
    } else if (claims.role === 'DEPARTMENT_HEAD' && data.departmentHead) {
      const dh = data.departmentHead;
      card.append(el('p', {
        textContent: `Department: ${dh.department?.departmentName || 'Assigned department'} · Staff: ${dh.staffCount ?? 0} · Verified today: ${dh.verifiedStaffToday ?? 0}`
      }));
    } else if (claims.role === 'SCHOOL_ADMIN' && data.schoolAdmin) {
      const sa = data.schoolAdmin;
      card.append(el('p', {
        textContent: `Active students: ${sa.activeStudents ?? 0} · Active staff: ${sa.activeStaff ?? 0} · Learners seen today: ${sa.learnersSeenToday ?? 0} · Pending gate reviews: ${sa.pendingGateReviews ?? 0}`
      }));
    } else if (claims.role === 'PRINCIPAL' && data.principal) {
      const pr = data.principal;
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
    container.append(card);
  }

  async function boot() {
    const connBadge = document.querySelector('.connection');
    const lockedPanel = document.querySelector('.workspace-status');
    const mount = document.getElementById('offline-authorized-workspace');
    if (!mount) return;

    const status = await probeReachability();
    if (connBadge) connBadge.textContent = status.label;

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

    const reconnect = async () => {
      const check = await probeReachability();
      if (connBadge) connBadge.textContent = check.label;
      if (check.reachable) window.location.reload();
    };

    const queueContainer = el('div');
    const refreshQueue = async () => {
      let summary = null, legacy = null;
      try { summary = await window.AttendigoOffline.snapshotForVerifiedClaims(claims); } catch { summary = null; }
      try { legacy = await window.AttendigoOfflineSnapshots?.readLegacyInventory?.(claims); } catch { legacy = null; }
      queueContainer.replaceChildren(renderQueueStrip(summary, legacy, reconnect));
    };

    mount.replaceChildren(
      el('section', { className: 'ow-card ow-hero' },
        el('p', { className: 'eyebrow', textContent: `${snapshot?.data?.school?.schoolName || 'Attendigo School'} · ${ROLE_LABELS[claims.role] || claims.role}` }),
        el('h1', { textContent: 'Verified offline workspace' }),
        el('p', {
          textContent: snapshot?.syncedAt
            ? `Last synced: ${formatManila(snapshot.syncedAt)} · Authorization expires ${formatManila(new Date(claims.expiresAt).toISOString())}.`
            : `Offline authorization verified until ${formatManila(new Date(claims.expiresAt).toISOString())}. Connect once to populate cached snapshot.`
        })
      ),
      queueContainer
    );

    if (claims.role === 'GATE_KEEPER') renderGatekeeperWorkspace(mount, claims, snapshot, refreshQueue);
    else if (claims.role === 'TEACHER') renderTeacherWorkspace(mount, claims, snapshot, refreshQueue);
    else if (claims.role === 'STUDENT') renderStudentWorkspace(mount, claims, snapshot, refreshQueue);
    else renderReadOnlyWorkspace(mount, claims, snapshot);

    await refreshQueue();
    if (lockedPanel) lockedPanel.hidden = true;
    mount.hidden = false;

    window.addEventListener('online', () => { void reconnect(); });
  }

  window.AttendigoOfflineDashboardRuntime = Object.freeze({ boot, verifyRouteAuthorization, probeReachability });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => { void boot(); });
  else void boot();
})();
