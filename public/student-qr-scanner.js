(() => {
  'use strict';
  const $ = id => document.getElementById(id),
    open = $('studentScanQr'),
    card = $('studentQrScannerCard'),
    feedback = $('studentQrFeedback'),
    confirm = $('studentQrConfirm'),
    actions = $('studentQrActions');
  let scanner = null, starting = false, active = false, closing = false, library = null,
    selection = null, verifying = false, submitting = false, generation = 0, pendingCapture = false, activeUser = null;
  const seenOfflineNonces = new Set();
  const visible = (e, v, display = '') => { e.hidden = !v; e.style.display = v ? display : 'none'; };

  function isSignedOfflineQr(raw) {
    const prefix = window.AttendigoOfflineQrClient?.PREFIX || 'ATTENDIGO-OFFLINE-QR:v1:';
    return typeof raw === 'string' && raw.trim().startsWith(prefix);
  }

  function parseQr(raw) {
    if (isSignedOfflineQr(raw)) return { offlineSignedRaw: raw.trim() };
    try {
      const u = new URL(raw), origins = new Set(['https://attendigo.tech', 'https://www.attendigo.tech', 'https://student-attendance-tracker-jmp4.onrender.com']);
      if (u.origin !== location.origin && !(origins.has(u.origin) && origins.has(location.origin))) return null;
      if (u.pathname !== '/class-qr-checkin.html' || u.username || u.password) return null;
      const sessionId = u.searchParams.get('sessionId'), token = u.searchParams.get('token');
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(sessionId || '') || !/^[0-9a-f]{64}$/i.test(token || '')) return null;
      return { sessionId, token };
    } catch { return null; }
  }

  function load() {
    if (window.Html5Qrcode) return Promise.resolve();
    if (!library) library = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = '/vendor/html5-qrcode.min.js';
      script.onload = () => window.Html5Qrcode ? resolve() : reject(Error('Scanner unavailable'));
      script.onerror = () => reject(Error('Scanner unavailable'));
      document.head.append(script);
    }).catch(e => { library = null; throw e; });
    return library;
  }

  async function stop() {
    if (active && scanner) { active = false; try { await scanner.stop(); } catch {} }
    if (scanner && !starting) { try { scanner.clear(); } catch {} scanner = null; }
  }
  function message(text) { feedback.textContent = text; }
  function clearSelection() { selection = null; pendingCapture = false; confirm.textContent = 'Confirm attendance'; confirm.disabled = true; visible(actions, false); }

  const temporaryFailure = response => response.status === 408 || response.status === 425 || response.status === 429 || response.status >= 500;
  async function request(url, options) {
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 12000) : null;
    try { return await fetch(url, { ...options, ...(controller ? { signal: controller.signal } : {}) }); }
    finally { if (timer !== null) clearTimeout(timer); }
  }

  async function resolveVerifiedStudentOfflineContext() {
    const store = window.AttendigoOfflineAuthorizationStore;
    const snaps = window.AttendigoOfflineSnapshots;
    if (!store?.authorize || !snaps?.read) return null;
    const claims = await store.authorize('STUDENT');
    if (!claims || claims.role !== 'STUDENT') return null;
    const snapshot = await snaps.read(claims);
    if (!snapshot?.data?.student) return null;
    return { claims, snapshot };
  }

  async function verifySignedOfflineSelection(raw, seq) {
    const ctx = await resolveVerifiedStudentOfflineContext();
    if (seq !== generation || closing) return;
    if (!ctx?.claims || !ctx?.snapshot?.data?.student?.offlineQrIssuerPublicKey) {
      message('Offline QR verification key is not cached yet. Reconnect while signed in once to finish offline setup.');
      return;
    }
    const capturedAt = await window.AttendigoOfflineAuthorizationStore?.captureTimestamp?.('STUDENT');
    const captureTime = Date.parse(capturedAt || '');
    if (!Number.isFinite(captureTime)) {
      message('Offline authorization or capture time could not be verified. Reconnect to your Student Portal before scanning.');
      return;
    }
    const student = ctx.snapshot.data.student;
    const profile = student.profile || {};
    const check = await window.AttendigoOfflineQrClient.verifyOfflineClassQr({
      raw,
      trustedIssuer: student.offlineQrIssuerPublicKey,
      expectedSchoolId: ctx.claims.schoolId,
      expectedGradeLevel: profile.gradeLevel,
      expectedSection: profile.section,
      seenNonces: seenOfflineNonces,
      now: captureTime
    });
    if (seq !== generation || closing) return;
    if (!check.valid) {
      message('Rejected locally: ' + check.reason);
      return;
    }
    selection = { offlineVerified: check, claims: ctx.claims, offlineSignedRaw: raw };
    message(`${check.grant.subjectName || 'Class'} — Signed offline class QR verified. Tap Save pending scan.`);
    confirm.textContent = 'Save pending scan';
    confirm.disabled = false;
  }

  async function readQr(raw) {
    if (closing || selection || verifying || submitting) return;
    const next = parseQr(raw);
    if (!next) { message('Scan a valid Attendigo class QR for this school environment.'); return; }
    if (activeUser?.role === 'STUDENT' && activeUser.schoolId && activeUser.studentAccountId) {
      next.expectedStudentAccountId = String(activeUser.studentAccountId);
      next.expectedSchoolId = String(activeUser.schoolId);
    }
    selection = next; verifying = true; const seq = generation;
    message('Checking class attendance in your signed-in portal…'); visible(actions, true, 'flex'); confirm.disabled = true;
    await stop();
    try {
      if (next.offlineSignedRaw) {
        await verifySignedOfflineSelection(next.offlineSignedRaw, seq);
        return;
      }
      const online = window.AttendigoConnectivity ? window.AttendigoConnectivity.isOnline() : navigator.onLine !== false;
      if (!online) throw Error('Offline');
      const expected = next.expectedStudentAccountId ? '&expectedStudentAccountId=' + encodeURIComponent(next.expectedStudentAccountId) + '&expectedSchoolId=' + encodeURIComponent(next.expectedSchoolId) : '';
      const r = await request('/api/class-qr/check-in/status?sessionId=' + encodeURIComponent(next.sessionId) + expected, { credentials: 'same-origin', cache: 'no-store' });
      const data = await r.json().catch(() => ({}));
      if (seq !== generation || closing) return;
      if (r.status === 401) { message('Your student session has expired in this browser. Sign in again before scanning.'); return; }
      if (r.status === 428) { message('Update your initial password in the Student Portal before recording attendance.'); return; }
      if (temporaryFailure(r)) throw Error('School server temporarily unavailable');
      if (!r.ok) { message(data.error || 'Unable to verify this class QR. Scan again or ask your teacher.'); return; }
      if (data.recorded) { message('Attendance already recorded for this class' + (data.status ? ': ' + data.status : '') + '.'); return; }
      const details = [data.class?.subject_name, data.class?.section].filter(Boolean).join(' · ');
      message((details ? details + ' — ' : '') + 'QR read successfully. Tap Confirm attendance.'); confirm.disabled = false;
    } catch {
      if (seq === generation && !closing) {
        if (!next.offlineSignedRaw && window.StudentQrOffline?.ready()) {
          pendingCapture = true;
          message('Offline or server unavailable. Tap Save pending scan. This is NOT confirmed attendance.');
          confirm.textContent = 'Save pending scan';
          confirm.disabled = false;
        } else {
          message(next.offlineSignedRaw ? 'Unable to verify this offline class QR. Reopen your Student Portal and scan the current teacher QR.' : 'Connection unavailable. Scan a signed offline teacher class QR, or ask your teacher to record attendance.');
        }
      }
    } finally { if (seq === generation) verifying = false; }
  }

  async function start() {
    if (starting || active || verifying || submitting) return;
    // Stay inside the native Student Portal scanner whether online or offline.
    clearSelection(); closing = false; generation++; starting = true; open.disabled = true; visible(card, true); message('Opening camera…');
    try {
      await load(); if (closing) return;
      scanner = new window.Html5Qrcode('studentQrReader');
      await scanner.start({ facingMode: 'environment' }, { fps: 10, qrbox: widthBox }, raw => { void readQr(raw); }, () => {});
      active = true;
      if (!closing && !selection) message('Point your camera at the teacher QR.');
    } catch { if (!closing && !selection) message('Camera unavailable. Allow camera access or paste the class QR code below.'); }
    finally { starting = false; if (closing || selection || !active) await stop(); open.disabled = active; }
  }
  function widthBox(w, h) { const size = Math.max(80, Math.floor(Math.min(w, h, 240) * 0.8)); return { width: size, height: size }; }

  function emitRecorded(detail) {
    try {
      const evt = typeof CustomEvent === 'function'
        ? new CustomEvent('student-class-attendance-recorded', { detail })
        : new Event('student-class-attendance-recorded');
      window.dispatchEvent(evt);
    } catch {
      try { window.dispatchEvent(new Event('student-class-attendance-recorded')); } catch {}
    }
  }

  confirm.addEventListener('click', async () => {
    if (!selection || verifying || submitting || confirm.disabled) return;
    submitting = true; confirm.disabled = true; $('studentQrRescan').disabled = true; $('studentQrStop').disabled = true;
    message('Recording your class attendance…'); const qr = selection;
    try {
      if (qr.offlineVerified && qr.claims) {
        // Recheck the signed authorization and rotating token when the learner
        // confirms, including account switches or expiry while the camera was open.
        const ctx = await resolveVerifiedStudentOfflineContext();
        const claims = ctx?.claims;
        if (!claims || claims.schoolId !== qr.claims.schoolId || claims.accountId !== qr.claims.accountId || claims.epoch !== qr.claims.epoch) {
          throw Object.assign(Error('Student authorization changed or expired. Reopen your Student Portal and scan again.'), { code: 'SCAN_REVALIDATION_REQUIRED' });
        }
        const student = ctx.snapshot.data.student;
        const capturedAtDevice = await window.AttendigoOfflineAuthorizationStore?.captureTimestamp?.('STUDENT');
        const captureTime = Date.parse(capturedAtDevice || '');
        if (!Number.isFinite(captureTime)) {
          throw Object.assign(Error('Offline authorization or capture time could not be verified. Reopen your Student Portal and scan again.'), { code: 'SCAN_REVALIDATION_REQUIRED' });
        }
        const check = await window.AttendigoOfflineQrClient.verifyOfflineClassQr({
          raw: qr.offlineSignedRaw,
          trustedIssuer: student.offlineQrIssuerPublicKey,
          expectedSchoolId: claims.schoolId,
          expectedGradeLevel: student.profile?.gradeLevel,
          expectedSection: student.profile?.section,
          seenNonces: seenOfflineNonces,
          now: captureTime
        });
        if (!check.valid) throw Object.assign(Error(check.reason || 'The class QR expired. Scan the current code.'), { code: 'SCAN_REVALIDATION_REQUIRED' });
        const operationId = crypto.randomUUID();
        const queued = await window.AttendigoOffline.enqueueForVerifiedClaims(claims, {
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
        if (!queued?.committed || !['PENDING', 'REVIEW'].includes(queued.status)) {
          throw Error('The saved scan status could not be verified. Check pending attendance before scanning again.');
        }
        seenOfflineNonces.add(check.replayKey);
        selection = null;
        const needsReview = queued.status === 'REVIEW';
        const msg = needsReview
          ? 'This scan is already saved and needs teacher review. Open the pending attendance details; scanning again will not replace it.'
          : queued.deduplicated
            ? 'This scan is already saved on this device — pending verification. It will sync automatically when reconnected.'
            : `Saved on this device for ${check.grant.subjectName || 'class'} — pending verification. Will sync automatically when reconnected.`;
        message(msg);
        emitRecorded({ pending: true, needsReview, message: msg });
        if (!needsReview && window.AttendigoConnectivity?.isOnline?.() && window.AttendigoOffline?.sync) {
          void window.AttendigoOffline.sync();
        }
        return;
      }
      const online = window.AttendigoConnectivity ? window.AttendigoConnectivity.isOnline() : navigator.onLine !== false;
      if (!online || pendingCapture) throw Error('Queue pending');
      const r = await request('/api/class-qr/check-in', { method: 'POST', credentials: 'same-origin', cache: 'no-store', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(qr) });
      const data = (await r.json().catch(() => null)) || {};
      const alreadyRecorded = r.status === 409 && data.alreadyRecorded === true;
      const accepted = r.ok && data.ok === true && ['PRESENT', 'LATE'].includes(data.status);
      if (accepted || alreadyRecorded) {
        const msg = alreadyRecorded ? 'Attendance already recorded for this class.' : 'Attendance confirmed: ' + data.status + '.';
        message(msg);
        selection = null;
        emitRecorded({ alreadyRecorded, status: data.status || '', message: msg });
        return;
      }
      // A truncated or unexpected success response does not establish attendance.
      // Retain this same class QR in the existing encrypted pending queue; its
      // reconciliation checks the server before attempting another write.
      if (r.ok) throw Error('School server acknowledgement is incomplete');
      if (r.status === 401) { message('Your student session has expired. Sign in again before scanning.'); return; }
      if (r.status === 428) { message('Update your initial password in the Student Portal before recording attendance.'); return; }
      if (r.status === 410) { message(data.error || 'QR expired or the class session ended. Scan the current teacher QR.'); return; }
      if (temporaryFailure(r)) throw Error('School server temporarily unavailable');
      if (r.status === 403 || r.status === 409) { message(data.error || 'This attendance entry needs your teacher to check it.'); return; }
      message(data.error || 'Attendance not confirmed. Please retry.'); confirm.disabled = false;
    } catch (err) {
      if (qr.offlineVerified) {
        message(err.message || 'Unable to save offline scan. Ask your teacher to record attendance.');
        confirm.disabled = err.code === 'SCAN_REVALIDATION_REQUIRED';
      } else {
        try {
          if (!window.StudentQrOffline?.ready()) throw Error('Offline capture not prepared');
          await window.StudentQrOffline.enqueue(qr);
          selection = null;
          const msg = 'Saved on this device — pending verification. Reconnect soon; an expired QR will need teacher review.';
          message(msg);
          emitRecorded({ pending: true, message: msg });
          void window.StudentQrOffline.sync();
        } catch (saveError) {
          if (saveError.code === 'ALREADY_SAVED') { message(saveError.message); selection = null; return; }
          message('Unable to save offline scan. ' + (saveError.message === 'Offline capture not prepared' ? 'Reconnect to check the server result, or ask your teacher to record attendance.' : (saveError.message || 'Ask your teacher to record attendance.')));
          confirm.disabled = false;
        }
      }
    } finally { submitting = false; $('studentQrRescan').disabled = false; $('studentQrStop').disabled = false; }
  });

  open.addEventListener('click', start);
  $('studentQrRescan').addEventListener('click', async () => { if (submitting) return; generation++; verifying = false; await stop(); clearSelection(); await start(); });
  $('studentQrPasteForm').addEventListener('submit', async e => {
    e.preventDefault();
    if (submitting || verifying) return;
    const raw = $('studentQrLink').value.trim();
    $('studentQrLink').value = '';
    if (!parseQr(raw)) { message('Paste a valid Attendigo classroom QR link or signed offline QR.'); return; }
    clearSelection();
    await readQr(raw);
  });
  $('studentQrStop').addEventListener('click', async () => { if (submitting) return; closing = true; generation++; verifying = false; clearSelection(); visible(card, false); await stop(); if (!starting) open.disabled = false; });
  window.addEventListener('pagehide', () => { closing = true; generation++; void stop(); });
  window.StudentClassQrScanner = {
    resume: async raw => {
      if (!parseQr(raw) || starting || verifying || submitting) return false;
      await stop();
      clearSelection(); closing = false; generation++; visible(card, true);
      await readQr(raw);
      return true;
    },
    enable: user => {
      if (user) activeUser = user;
      open.disabled = starting || active;
      visible(open, true, 'inline-flex');
      $('studentQrReady').textContent = 'Scan your teacher’s QR code to record your attendance.';
      if (user) void window.StudentQrOffline?.enable(user);
    }
  };
})();
