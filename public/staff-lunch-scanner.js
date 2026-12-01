'use strict';
/* Native Attendigo Teacher/Staff Lunch QR Scanner (online + offline).
 * Supports Android, iPhone, iPad, installed PWAs, Chromium, and WebKit.
 * Verifies signed offline Lunch QR tokens locally, captures GPS evidence,
 * requires explicit self-confirmation (no Attendance PIN), persists durably
 * into the encrypted account-isolated AttendigoOffline outbox, and syncs
 * automatically when connectivity returns. */
(() => {
  const $ = id => document.getElementById(id);
  const ELIGIBLE_ROLES = new Set(['TEACHER', 'DEPARTMENT_HEAD', 'SCHOOL_ADMIN']);
  const seenNonces = new Set();
  const slotLabel = slot => slot === 'AM_OUT' ? 'AM Out' : slot === 'PM_IN' ? 'PM In' : 'Lunch DTR';
  const formatManilaDateTime = isoOrMs => {
    const dt = new Date(isoOrMs);
    if (!Number.isFinite(dt.getTime())) return '—';
    return new Intl.DateTimeFormat('en-PH', {
      timeZone: 'Asia/Manila', dateStyle: 'medium', timeStyle: 'short'
    }).format(dt);
  };
  const isNetworkOnline = () => {
    if (navigator.onLine === false) return false;
    if (window.AttendigoConnectivity?.isOnline) return Boolean(window.AttendigoConnectivity.isOnline());
    return true;
  };
  function reportTelemetry(metric) {
    if (!isNetworkOnline() || typeof fetch !== 'function') return;
    void fetch('/api/staff-attendance/lunch/telemetry', {
      method: 'POST', credentials: 'same-origin', cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ metric })
    }).catch(() => {});
  }

  function describeLocationStatus(assessment, gpsError) {
    if (assessment?.verified) {
      return {
        tone: 'verified',
        label: `Department proximity verified (${assessment.distanceMeters} m, ±${assessment.accuracyMeters} m)`
      };
    }
    const reason = assessment?.reason || (gpsError ? 'LOCATION_NOT_AVAILABLE' : 'LOCATION_NOT_AVAILABLE');
    const labels = {
      LOCATION_NOT_AVAILABLE: gpsError || 'Location unavailable — will require authorized review',
      DEPARTMENT_LOCATION_NOT_CONFIGURED: 'Department location not configured — will require review',
      OUTSIDE_DEPARTMENT_AREA: `Outside department area (${assessment?.distanceMeters ?? '?'} m) — will require review`,
      DEPARTMENT_BOUNDARY_UNCERTAIN: `GPS overlaps boundary (±${assessment?.accuracyMeters ?? '?'} m) — will require review`,
      LOCATION_ACCURACY_LOW: `Weak GPS accuracy (±${assessment?.accuracyMeters ?? '?'} m) — will require review`,
      LOCATION_CONFIDENCE_LOW: `Single moderate GPS reading (±${assessment?.accuracyMeters ?? '?'} m) — will require review`,
      LOCATION_SAMPLE_STALE: 'Stale GPS reading — will require review',
      LOCATION_SAMPLES_CONFLICT: 'Inconsistent GPS readings — will require review'
    };
    return {
      tone: 'review',
      label: labels[reason] || 'Uncertain location evidence — will require authorized review'
    };
  }

  async function resolveStaffOfflineContext(role) {
    try {
      const inlineCtx = window.AttendigoInlineOffline?.getContext?.();
      const store = window.AttendigoOfflineAuthorizationStore;
      const snaps = window.AttendigoOfflineSnapshots;
      let claims = inlineCtx?.claims && ELIGIBLE_ROLES.has(inlineCtx.claims.role) ? inlineCtx.claims : null;
      if (store?.authorize && role && ELIGIBLE_ROLES.has(role)) {
        const verified = await store.authorize(role);
        if (verified && verified.role === role) claims = verified;
        else if (!verified) claims = null;
      }
      if (!claims) return null;
      let snapshot = inlineCtx?.snapshot?.data?.lunchQr ? inlineCtx.snapshot : null;
      if (!snapshot && snaps?.read) snapshot = await snaps.read(claims);
      const clockOffsetMs = store?.getClockOffsetMs ? await store.getClockOffsetMs(claims.role) : 0;
      return { claims, snapshot, lunchQr: snapshot?.data?.lunchQr || null, clockOffsetMs };
    } catch { return null; }
  }

  let initialized = false;
  let activeUser = null;

  function init(user) {
    if (!user || !ELIGIBLE_ROLES.has(user.role)) return;
    activeUser = user;
    if (initialized) {
      void refreshQueueStatus();
      return;
    }
    const card = $('staffLunchScannerCard');
    if (!card) return;
    initialized = true;
    card.hidden = false;

    const openBtn = $('staffLunchScanOpen');
    const stopBtn = $('staffLunchScanStop');
    const rescanBtn = $('staffLunchScanRescan');
    const syncNowBtn = $('staffLunchScanSyncNow');
    const openSyncCenterBtn = $('staffLunchOpenSyncCenter');
    const modePill = $('staffLunchScannerModePill');
    const stage = $('staffLunchScannerStage');
    const readerId = 'staffLunchQrReader';
    const pasteForm = $('staffLunchPasteForm');
    const pasteInput = $('staffLunchPasteInput');
    const feedback = $('staffLunchScannerFeedback');
    const confirmCard = $('staffLunchConfirmCard');
    const confirmFields = {
      teacher: $('staffLunchConfTeacher'),
      department: $('staffLunchConfDepartment'),
      slot: $('staffLunchConfSlot'),
      capturedAt: $('staffLunchConfTime'),
      qrStatus: $('staffLunchConfQrStatus'),
      locationStatus: $('staffLunchConfLocationStatus'),
      syncStatus: $('staffLunchConfSyncStatus')
    };
    const confirmBtn = $('staffLunchConfirmBtn');
    const cancelConfirmBtn = $('staffLunchCancelConfirmBtn');
    const queueList = $('staffLunchQueueList');

    let scanner = null, starting = false, active = false, closing = false, verifying = false, submitting = false;
    let generation = 0, currentSelection = null;

    function setFeedback(text, tone = 'info') {
      if (!feedback) return;
      feedback.textContent = text;
      feedback.dataset.tone = tone;
    }

    function updateModePill() {
      if (!modePill) return;
      const online = isNetworkOnline();
      modePill.textContent = online ? 'Online' : 'Offline mode';
      modePill.dataset.tone = online ? 'online' : 'offline';
    }

    function clearSelection() {
      currentSelection = null;
      if (confirmCard) confirmCard.hidden = true;
      if (confirmBtn) {
        confirmBtn.disabled = true;
        confirmBtn.textContent = 'Confirm lunch attendance';
      }
    }

    async function loadHtml5Qrcode() {
      if (window.Html5Qrcode) return;
      await new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = '/vendor/html5-qrcode.min.js';
        script.onload = () => window.Html5Qrcode ? resolve() : reject(Error('QR scanner library unavailable.'));
        script.onerror = () => reject(Error('QR scanner library could not be loaded.'));
        document.head.append(script);
      });
    }

    function patchWebKitVideoAttributes() {
      const container = $(readerId);
      if (!container) return;
      for (const video of container.querySelectorAll('video')) {
        video.setAttribute('playsinline', '');
        video.setAttribute('webkit-playsinline', '');
        video.muted = true;
      }
    }

    async function stopCamera() {
      if (active && scanner) {
        active = false;
        try { await scanner.stop(); } catch {}
      }
      if (scanner && !starting) {
        try { scanner.clear(); } catch {}
        scanner = null;
      }
      if (openBtn) openBtn.disabled = false;
      if (stopBtn) stopBtn.hidden = true;
    }

    function qrBoxSize(w, h) {
      const size = Math.max(120, Math.floor(Math.min(w, h, 260) * 0.78));
      return { width: size, height: size };
    }

    async function startCamera() {
      if (starting || active || verifying || submitting) return;
      clearSelection();
      closing = false;
      generation += 1;
      starting = true;
      if (openBtn) openBtn.disabled = true;
      if (stage) stage.hidden = false;
      if (stopBtn) stopBtn.hidden = false;
      setFeedback('Opening camera… point at the authorized department Lunch QR.');
      try {
        await loadHtml5Qrcode();
        if (closing) return;
        scanner = new window.Html5Qrcode(readerId);
        const config = { fps: 10, qrbox: qrBoxSize, aspectRatio: 1.0 };
        const onDecode = raw => { void handleDecodedQr(raw); };
        try {
          await scanner.start({ facingMode: 'environment' }, config, onDecode, () => {});
        } catch {
          // WebKit / desktop / multi-lens fallback: enumerate cameras explicitly.
          const cams = await window.Html5Qrcode.getCameras().catch(() => []);
          if (!cams.length) throw Error('Camera permission denied or no camera available.');
          const preferred = cams.find(c => /back|rear|environment/i.test(c.label || '')) || cams[0];
          await scanner.start(preferred.id, config, onDecode, () => {});
        }
        active = true;
        patchWebKitVideoAttributes();
        if (!closing && !currentSelection) {
          setFeedback('Point your camera at the authorized department Lunch QR.');
        }
      } catch (err) {
        reportTelemetry('DEVICE_COMPAT_FAILED');
        if (!closing && !currentSelection) {
          setFeedback((err?.message || 'Camera unavailable.') + ' Allow camera access or paste the Lunch QR code below.', 'warning');
        }
      } finally {
        starting = false;
        if (closing || currentSelection || !active) await stopCamera();
        if (openBtn) openBtn.disabled = active;
      }
    }

    async function collectClaimantLocation(departmentPoint) {
      let position = null, gpsError = '';
      if (!window.attendigoPreciseLocation) {
        gpsError = 'Location service unavailable — will require authorized review';
      } else {
        try {
          setFeedback('Collecting GPS evidence near your department…');
          position = await window.attendigoPreciseLocation.collectPreciseLocation({
            onProgress: q => setFeedback(`Checking department GPS (±${q.accuracyMeters} m, ${q.sampleCount} reading${q.sampleCount === 1 ? '' : 's'})…`)
          });
        } catch (err) {
          gpsError = err?.code === 1
            ? 'Location permission denied — will require authorized review'
            : 'GPS unavailable — will require authorized review';
        }
      }
      const qrClient = window.AttendigoOfflineQrClient;
      const assessment = departmentPoint && qrClient?.assessLunchLocationLocally
        ? qrClient.assessLunchLocationLocally(departmentPoint, position, Date.now())
        : (position ? { verified: false, reason: 'DEPARTMENT_LOCATION_NOT_CONFIGURED' } : { verified: false, reason: 'LOCATION_NOT_AVAILABLE' });
      return { position, assessment, summary: describeLocationStatus(assessment, gpsError) };
    }

    async function handleDecodedQr(raw) {
      if (closing || currentSelection || verifying || submitting) return;
      const qrClient = window.AttendigoOfflineQrClient;
      const parsed = qrClient?.parseLunchQrRaw ? qrClient.parseLunchQrRaw(raw) : null;
      if (!parsed) {
        setFeedback('Scan a valid Attendigo department Lunch QR.', 'error');
        return;
      }
      verifying = true;
      const seq = generation;
      await stopCamera();
      const online = isNetworkOnline();
      const offlineCtx = await resolveStaffOfflineContext(activeUser?.role);
      const lunchSnap = offlineCtx?.lunchQr || null;

      let verifiedOffline = null;
      if (parsed.offlineSignedRaw && qrClient?.verifyOfflineLunchQr) {
        if (!lunchSnap?.offlineQrIssuerPublicKey) {
          if (!online) {
            verifying = false;
            setFeedback('Offline Lunch QR verification key is not cached yet. Reconnect while signed in once, or use Gatekeeper scanning.', 'error');
            return;
          }
        } else {
          const check = await qrClient.verifyOfflineLunchQr({
            raw: parsed.offlineSignedRaw,
            trustedIssuer: lunchSnap.offlineQrIssuerPublicKey,
            expectedSchoolId: offlineCtx?.claims?.schoolId || activeUser?.schoolId,
            expectedDepartmentId: lunchSnap.departmentId || activeUser?.departmentId || null,
            seenNonces,
            clockOffsetMs: offlineCtx?.clockOffsetMs || 0
          });
          if (seq !== generation || closing) { verifying = false; return; }
          if (!check.valid) {
            verifying = false;
            reportTelemetry('QR_VALIDATION_FAILED');
            setFeedback('Lunch QR rejected: ' + check.reason, 'error');
            return;
          }
          verifiedOffline = check;
        }
      }

      if (!online && !verifiedOffline) {
        verifying = false;
        setFeedback('You are offline and this QR does not contain an offline signed proof. Ask your presenter to refresh the QR or use Gatekeeper scanning.', 'error');
        return;
      }

      const locResult = await collectClaimantLocation(lunchSnap?.locationPolicy?.configured ? lunchSnap.locationPolicy : null);
      if (seq !== generation || closing) { verifying = false; return; }

      const capturedIso = new Date().toISOString();
      const slot = verifiedOffline?.grant?.slot || null;
      const deptName = verifiedOffline?.grant?.departmentName || lunchSnap?.departmentName || activeUser?.departmentName || 'Assigned department';
      const teacherName = activeUser?.displayName || lunchSnap?.staffDisplayName || activeUser?.username || 'Staff';

      currentSelection = {
        parsed,
        verifiedOffline,
        offlineCtx,
        capturedAtDevice: capturedIso,
        location: locResult.position,
        locationSummary: locResult.summary.label,
        slot,
        departmentName: deptName
      };

      if (confirmFields.teacher) confirmFields.teacher.textContent = teacherName;
      if (confirmFields.department) confirmFields.department.textContent = deptName;
      if (confirmFields.slot) confirmFields.slot.textContent = slot ? slotLabel(slot) : 'AM Out / PM In (verified on server)';
      if (confirmFields.capturedAt) confirmFields.capturedAt.textContent = formatManilaDateTime(capturedIso);
      if (confirmFields.qrStatus) {
        confirmFields.qrStatus.textContent = verifiedOffline
          ? (online ? 'Cryptographically verified · Ready for online sync' : 'Cryptographically verified offline')
          : 'Online rotating QR ready for server verification';
      }
      if (confirmFields.locationStatus) {
        confirmFields.locationStatus.textContent = locResult.summary.label;
        confirmFields.locationStatus.dataset.tone = locResult.summary.tone;
      }
      if (confirmFields.syncStatus) {
        confirmFields.syncStatus.textContent = online
          ? 'Online — will verify and record immediately'
          : 'Offline — will save encrypted on device & sync automatically when online';
      }
      if (confirmBtn) {
        confirmBtn.textContent = slot === 'AM_OUT' ? 'Confirm AM Out'
          : slot === 'PM_IN' ? 'Confirm PM In'
          : 'Confirm lunch attendance';
        confirmBtn.disabled = false;
      }
      if (confirmCard) confirmCard.hidden = false;
      setFeedback('Review your attendance details below and tap Confirm to record.', 'info');
      verifying = false;
    }

    async function persistOfflineLunchTransaction(sel) {
      const check = sel.verifiedOffline;
      const ctx = await resolveStaffOfflineContext(activeUser?.role);
      const claims = ctx?.claims || sel.offlineCtx?.claims;
      if (!check || !claims) {
        reportTelemetry('AUTH_EXPIRED');
        throw Error('Offline authorization expired or unavailable. Reconnect and sign in to continue.');
      }
      if (claims.expiresAt && Date.now() >= Number(claims.expiresAt)) {
        reportTelemetry('AUTH_EXPIRED');
        throw Error('Your offline authorization window has expired. Reconnect and sign in.');
      }
      const operationId = crypto.randomUUID();
      const claimantProof = window.AttendigoOfflineAuthorizationStore?.signLunchClaim
        ? await window.AttendigoOfflineAuthorizationStore.signLunchClaim(claims.role, {
            operationId,
            grantPayload: check.grantPayload,
            tokenPayload: check.tokenPayload,
            capturedAtDevice: sel.capturedAtDevice
          })
        : null;
      const payload = {
        grantPayload: check.grantPayload,
        grantSignature: check.grantSignature,
        tokenPayload: check.tokenPayload,
        tokenSignature: check.tokenSignature,
        capturedAtDevice: sel.capturedAtDevice,
        location: sel.location,
        locationSummary: sel.locationSummary,
        slot: check.grant.slot,
        schoolDate: check.grant.schoolDate,
        departmentName: sel.departmentName,
        claimantProof,
        expectedStaffUserId: claims.accountId,
        expectedSchoolId: claims.schoolId
      };
      let committed;
      try {
        committed = await window.AttendigoOffline.enqueueForVerifiedClaims(claims, {
          type: 'LUNCH_OFFLINE_QR',
          operationId,
          payload
        });
      } catch (storageErr) {
        reportTelemetry('STORAGE_FAILED');
        throw Error('Could not commit attendance to encrypted device storage: ' + (storageErr?.message || 'Storage unavailable'));
      }
      if (!committed?.committed) {
        reportTelemetry('STORAGE_FAILED');
        throw Error('Device storage did not confirm durability. Attendance was NOT saved.');
      }
      seenNonces.add(check.replayKey);
      return { operationId, payload, committed };
    }

    if (confirmBtn) {
      confirmBtn.addEventListener('click', async () => {
        if (!currentSelection || submitting || verifying) return;
        submitting = true;
        confirmBtn.disabled = true;
        const sel = currentSelection;
        const online = isNetworkOnline();
        setFeedback(online ? 'Submitting lunch attendance to school server…' : 'Saving encrypted offline lunch attendance…');
        try {
          // Path 1: Online with online challenge URL -> direct /redeem, falling back to offline queue if transport fails & olq is present.
          if (online && sel.parsed.challengeId && sel.parsed.token) {
            try {
              const res = await fetch('/api/staff-attendance/lunch/redeem', {
                method: 'POST', credentials: 'same-origin', cache: 'no-store',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  challengeId: sel.parsed.challengeId,
                  token: sel.parsed.token,
                  location: sel.location
                })
              });
              const body = await res.json().catch(() => ({}));
              if (res.ok) {
                clearSelection();
                setFeedback(
                  body.status === 'VERIFIED'
                    ? `${slotLabel(body.slot)} verified and recorded in your official DTR.`
                    : 'Scan received and routed for authorized review (not yet an official DTR entry).',
                  body.status === 'VERIFIED' ? 'success' : 'warning'
                );
                window.dispatchEvent(new CustomEvent('attendigo:lunch-sync-updated', { detail: { status: body.status, result: body } }));
                void refreshQueueStatus();
                return;
              }
              if (res.status >= 500 && sel.verifiedOffline) {
                throw new TypeError('Temporary server outage (' + res.status + ')');
              }
              setFeedback(body.error || ('Unable to verify lunch attendance (' + res.status + ').'), 'error');
              clearSelection();
              return;
            } catch (netErr) {
              if (!(netErr instanceof TypeError) || !sel.verifiedOffline) {
                throw netErr;
              }
              // Connectivity dropped mid-confirmation: fall through to durable offline commit!
            }
          }

          // Path 2: Online with offline-signed QR (Scenario 3: presenter offline, scanner online).
          if (online && sel.verifiedOffline) {
            const saved = await persistOfflineLunchTransaction(sel);
            clearSelection();
            setFeedback(`Saved encrypted ${slotLabel(sel.slot)} — synchronizing with school server…`, 'info');
            await refreshQueueStatus();
            if (window.AttendigoOffline?.sync) {
              const syncResult = await window.AttendigoOffline.sync({ manual: true });
              const conf = syncResult?.confirmations?.[saved.operationId];
              if (conf) {
                const st = conf.status;
                setFeedback(
                  st === 'VERIFIED' ? `${slotLabel(sel.slot)} verified and recorded in your official DTR.`
                    : st === 'DUPLICATE' ? `Duplicate — ${slotLabel(sel.slot)} was already recorded.`
                    : `${slotLabel(sel.slot)} synchronized — requires authorized Department Head review.`,
                  st === 'VERIFIED' ? 'success' : 'warning'
                );
              } else {
                setFeedback(`Saved offline (${slotLabel(sel.slot)}). Will synchronize automatically when the school server responds.`, 'warning');
              }
            }
            await refreshQueueStatus();
            return;
          }

          // Path 3: Offline with verified signed QR (Scenarios 2 & 4).
          await persistOfflineLunchTransaction(sel);
          clearSelection();
          setFeedback(`Saved offline (${slotLabel(sel.slot)}) in encrypted device storage — pending synchronization when connectivity returns.`, 'success');
          await refreshQueueStatus();
        } catch (err) {
          setFeedback(err?.message || 'Unable to save lunch attendance. Try again or use Gatekeeper scanning.', 'error');
          if (currentSelection && confirmBtn) confirmBtn.disabled = false;
        } finally {
          submitting = false;
        }
      });
    }

    if (cancelConfirmBtn) {
      cancelConfirmBtn.addEventListener('click', () => {
        clearSelection();
        setFeedback('Scan cancelled. No attendance was recorded.', 'info');
      });
    }

    async function refreshQueueStatus() {
      updateModePill();
      if (!queueList) return;
      const ctx = await resolveStaffOfflineContext(activeUser?.role);
      const claims = ctx?.claims || (activeUser?.schoolId && activeUser?.userId ? {
        schoolId: String(activeUser.schoolId),
        accountId: String(activeUser.userId),
        role: activeUser.role
      } : null);
      if (!claims || !window.AttendigoOffline?.listForVerifiedClaims) {
        queueList.textContent = 'No pending offline Lunch QR transactions on this device.';
        return;
      }
      let pendingLunch = [];
      let receiptsLunch = [];
      try {
        const listed = await window.AttendigoOffline.listForVerifiedClaims(claims);
        pendingLunch = (listed.items || []).filter(item => item.type === 'LUNCH_OFFLINE_QR');
        const allReceipts = window.AttendigoOffline.listReceipts ? await window.AttendigoOffline.listReceipts(claims) : [];
        receiptsLunch = allReceipts.filter(r => r.type === 'LUNCH_OFFLINE_QR').slice(0, 6);
      } catch {
        queueList.textContent = 'Device offline storage unavailable. Do not clear browser data.';
        return;
      }

      if (syncNowBtn) {
        syncNowBtn.hidden = pendingLunch.length === 0;
        syncNowBtn.disabled = !isNetworkOnline() || pendingLunch.every(x => x.status !== 'PENDING');
      }

      queueList.replaceChildren();
      if (!pendingLunch.length && !receiptsLunch.length) {
        const empty = document.createElement('p');
        empty.className = 'staff-lunch-queue-empty';
        empty.textContent = 'No pending or recent offline Lunch QR transactions on this device.';
        queueList.append(empty);
        return;
      }

      for (const item of pendingLunch) {
        const row = document.createElement('div');
        row.className = 'staff-lunch-queue-row';
        const info = document.createElement('div');
        const title = document.createElement('strong');
        title.textContent = `${slotLabel(item.slot)} · ${item.date || 'Today'}`;
        const meta = document.createElement('small');
        meta.textContent = (item.capturedAtDevice ? 'Captured ' + formatManilaDateTime(item.capturedAtDevice) : '') +
          (item.locationSummary ? ' · ' + item.locationSummary : '');
        info.append(title, meta);
        if (item.reason) {
          const note = document.createElement('small');
          note.className = 'staff-lunch-queue-reason';
          note.textContent = item.reason;
          info.append(note);
        }
        const badge = document.createElement('span');
        badge.className = 'staff-lunch-state-badge';
        if (item.status === 'REVIEW') {
          badge.dataset.tone = 'rejected';
          badge.textContent = 'Rejected — action required';
        } else if (item.attempts > 0 || item.failureCategory === 'TEMPORARY') {
          badge.dataset.tone = 'retry';
          badge.textContent = item.paused ? 'Sync paused — tap Sync now' : 'Recoverable sync retry';
        } else {
          badge.dataset.tone = 'pending';
          badge.textContent = isNetworkOnline() ? 'Pending synchronization' : 'Saved offline';
        }
        row.append(info, badge);
        queueList.append(row);
      }

      for (const rec of receiptsLunch) {
        const row = document.createElement('div');
        row.className = 'staff-lunch-queue-row';
        const info = document.createElement('div');
        const title = document.createElement('strong');
        title.textContent = `${slotLabel(rec.slot)} · ${rec.schoolDate || 'Recent'}`;
        const meta = document.createElement('small');
        meta.textContent = (rec.confirmedAt ? 'Synced ' + formatManilaDateTime(rec.confirmedAt) : '') +
          (rec.message ? ' · ' + rec.message : '');
        info.append(title, meta);
        const badge = document.createElement('span');
        badge.className = 'staff-lunch-state-badge';
        if (rec.status === 'VERIFIED' || rec.status === 'ACCEPTED') {
          badge.dataset.tone = 'verified';
          badge.textContent = 'Verified and recorded';
        } else if (rec.status === 'DUPLICATE') {
          badge.dataset.tone = 'neutral';
          badge.textContent = 'Duplicate — already recorded';
        } else {
          badge.dataset.tone = 'review';
          badge.textContent = 'Requires authorized review';
        }
        row.append(info, badge);
        queueList.append(row);
      }
    }

    openBtn?.addEventListener('click', () => { void startCamera(); });
    stopBtn?.addEventListener('click', async () => {
      if (submitting) return;
      closing = true;
      generation += 1;
      verifying = false;
      clearSelection();
      if (stage) stage.hidden = true;
      await stopCamera();
    });
    rescanBtn?.addEventListener('click', async () => {
      if (submitting) return;
      generation += 1;
      verifying = false;
      await stopCamera();
      clearSelection();
      await startCamera();
    });
    pasteForm?.addEventListener('submit', async ev => {
      ev.preventDefault();
      if (submitting || verifying) return;
      const raw = String(pasteInput?.value || '').trim();
      if (pasteInput) pasteInput.value = '';
      if (!raw) return;
      clearSelection();
      await handleDecodedQr(raw);
    });
    syncNowBtn?.addEventListener('click', async () => {
      if (!isNetworkOnline() || !window.AttendigoOffline?.sync) return;
      syncNowBtn.disabled = true;
      setFeedback('Synchronizing saved lunch attendance…', 'info');
      try {
        const res = await window.AttendigoOffline.sync({ manual: true });
        setFeedback(res?.message || 'Synchronization attempt completed.', 'info');
      } catch (err) {
        setFeedback(err?.message || 'Unable to synchronize right now.', 'error');
      } finally {
        await refreshQueueStatus();
      }
    });
    openSyncCenterBtn?.addEventListener('click', () => {
      window.AttendigoSyncCenter?.open?.();
    });

    window.addEventListener('pagehide', () => { closing = true; generation += 1; void stopCamera(); });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden && active) { closing = true; generation += 1; void stopCamera(); }
    });
    window.addEventListener('attendigo-offline-status', () => { void refreshQueueStatus(); });
    window.addEventListener('attendigo:lunch-sync-updated', () => { void refreshQueueStatus(); });
    window.addEventListener('attendigo:connectivity-change', () => { void refreshQueueStatus(); });
    window.addEventListener('online', () => { void refreshQueueStatus(); });
    window.addEventListener('offline', () => { void refreshQueueStatus(); });

    void refreshQueueStatus();
  }

  window.AttendigoLunchQrScanner = { init };
  window.attendigoStaffIdentity?.then(init).catch(() => {});
  window.addEventListener('attendigo:native-offline-ready', ev => {
    if (ev?.detail?.user) init(ev.detail.user);
  });
})();
