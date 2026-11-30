/* Prepared-device offline Lunch QR presenter for the verified Teacher workspace.
 * No network calls: pre-issued signed grants, device signing key, locally cached
 * renderer and fresh browser GPS are required. Never creates official DTR. */
(() => {
  'use strict';
  const SLOTS = ['AM_OUT', 'PM_IN'];
  const LABELS = { AM_OUT: 'AM Out', PM_IN: 'PM In' };

  function node(tag, attrs = {}, text = '') {
    const element = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs)) {
      if (key === 'className') element.className = value;
      else if (key === 'hidden' || key === 'disabled') element[key] = Boolean(value);
      else if (value != null) element.setAttribute(key, String(value));
    }
    if (text) element.textContent = text;
    return element;
  }

  function manilaDate(ms) {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit'
    }).formatToParts(new Date(ms));
    return ['year', 'month', 'day'].map(type => parts.find(p => p.type === type).value).join('-');
  }

  function manilaHHMM(ms) {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Manila', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
    }).formatToParts(new Date(ms));
    return parts.find(p => p.type === 'hour').value + ':' + parts.find(p => p.type === 'minute').value;
  }

  function render({ claims, lunchData }) {
    if (claims?.role !== 'TEACHER' || !lunchData) return null;
    const assignedSlots = SLOTS.filter(slot => lunchData.presenterAssignments?.[slot] === true);
    if (!assignedSlots.length) return null;

    const card = node('section', { className: 'ow-card', id: 'offlineLunchPresenterCard' });
    const heading = node('h2', {}, 'My Offline Lunch QR');
    const guide = node('p', { className: 'ow-note' },
      'Show this rotating QR on your screen. Other teachers open My Attendance / DTR and use Scan Lunch QR on their own phone. This QR does not record your own DTR.');
    const slotLabel = node('label', { for: 'offlineLunchPresenterSlot' }, 'Lunch transaction');
    const slotSelect = node('select', { id: 'offlineLunchPresenterSlot', className: 'ow-select' });
    for (const slot of assignedSlots) {
      const option = node('option', { value: slot }, LABELS[slot]);
      slotSelect.append(option);
    }
    slotLabel.append(slotSelect);

    const launch = node('button', { id: 'offlineLunchPresenterLaunch', type: 'button', className: 'ow-btn' },
      'Launch offline Lunch QR');
    const stop = node('button', { id: 'offlineLunchPresenterStop', type: 'button',
      className: 'ow-btn-secondary', hidden: true }, 'Stop showing QR');
    const status = node('p', { id: 'offlineLunchPresenterStatus', className: 'ow-feedback',
      role: 'status', 'aria-live': 'polite' });
    const image = node('img', { id: 'offlineLunchPresenterImage',
      alt: 'Signed rotating offline Lunch QR for staff to scan',
      width: 360, height: 360, hidden: true,
      style: 'max-width:100%;height:auto;margin:12px auto;border-radius:12px' });
    const codeLabel = node('label', { for: 'offlineLunchPresenterCode', hidden: true },
      'Signed QR code — paste fallback if another device camera is unavailable');
    const code = node('textarea', { id: 'offlineLunchPresenterCode', readonly: 'readonly',
      className: 'ow-qr-text', rows: 2, hidden: true, 'aria-label': 'Offline Lunch QR signed code' });

    const actions = node('div', { className: 'ow-row' });
    actions.append(launch, stop);
    card.append(heading, guide, slotLabel, actions, status, image, codeLabel, code);

    let busy = false, active = false, rotations = 0, rotateAt = 0, expiresAt = 0, generation = 0;
    const setStatus = (message, isError = false) => {
      status.textContent = message;
      status.dataset.tone = isError ? 'warning' : 'info';
    };
    const clearQr = () => {
      image.hidden = true;
      image.removeAttribute('src');
      code.value = '';
      code.hidden = true;
      codeLabel.hidden = true;
      stop.hidden = true;
      rotateAt = 0;
      expiresAt = 0;
    };
    const stopShowing = () => {
      generation += 1;
      active = false;
      clearQr();
    };

    function readiness(slot, nowMs) {
      if (lunchData.enabled === false) return { ok: false, reason: 'Department Lunch QR is disabled.' };
      if (lunchData.presenterAssignments?.[slot] !== true) {
        return { ok: false, reason: 'Not assigned to present this Lunch QR slot.' };
      }
      const grant = lunchData.offlineGrants?.[slot];
      const reason = lunchData.offlineGrantStatus?.[slot]?.message;
      if (!grant?.payload || !grant?.signature) {
        return { ok: false, reason: reason || 'Offline Lunch QR grant not prepared. Reconnect while signed in.' };
      }
      if (grant.schoolDate !== manilaDate(nowMs)) {
        return { ok: false, reason: 'Offline QR authorization is for a different school date. Reconnect before lunch.' };
      }
      const grantEnd = Date.parse(grant.expiresAt);
      if (!Number.isFinite(grantEnd) || nowMs >= grantEnd) {
        return { ok: false, reason: 'Offline Lunch QR presenter authorization expired. Reconnect to renew.' };
      }
      const windowPolicy = (grant.windows || lunchData.windows)?.[slot];
      const hhmm = manilaHHMM(nowMs);
      if (windowPolicy && (!windowPolicy.start || !windowPolicy.end ||
          hhmm < windowPolicy.start || hhmm > windowPolicy.end)) {
        return { ok: false, reason: 'This Lunch QR slot is outside its approved department operating hours.' };
      }
      if (!grant.departmentPoint && !lunchData.locationPolicy) {
        return { ok: false, reason: 'Approved department location is not cached. Reconnect to prepare offline Lunch QR.' };
      }
      return { ok: true, grant };
    }

    function showReadiness() {
      const eligible = readiness(slotSelect.value, Date.now());
      launch.disabled = busy || !eligible.ok;
      if (!active && !busy) {
        setStatus(eligible.ok
          ? 'Ready without internet. Requires a fresh, precise device location before showing the QR.'
          : eligible.reason, !eligible.ok);
      }
    }

    async function issueQr(rotating = false) {
      if (busy) return;
      busy = true;
      launch.disabled = true;
      if (!rotating) stopShowing();
      const requestGeneration = generation;
      const requestedSlot = slotSelect.value;
      setStatus(rotating ? 'Refreshing verified QR and GPS location…' : 'Checking cached authorization and current GPS…');
      try {
        const store = window.AttendigoOfflineAuthorizationStore;
        const qr = window.AttendigoOfflineQrClient;
        const renderer = window.AttendigoQRCode;
        const gps = window.attendigoPreciseLocation;
        if (!store?.authorize || !store?.signWithDeviceKey || !qr?.signOfflineLunchQrToken ||
            !qr?.assessLunchLocationLocally || !renderer?.toDataURL) {
          throw Error('Offline QR security or image renderer was not cached. Reconnect and prepare this device.');
        }
        const live = await store.authorize('TEACHER');
        if (!live || live.role !== 'TEACHER' ||
            String(live.schoolId) !== String(claims.schoolId) ||
            String(live.accountId) !== String(claims.accountId) ||
            (live.expiresAt && Number(live.expiresAt) <= Date.now())) {
          throw Error('Offline staff authorization has expired. Reconnect and sign in.');
        }
        const offset = store.getClockOffsetMs ? await store.getClockOffsetMs('TEACHER') : 0;
        const now = Date.now() + (Number.isFinite(Number(offset)) ? Number(offset) : 0);
        const checked = readiness(requestedSlot, now);
        if (!checked.ok) throw Error(checked.reason);
        if (!gps?.collectPreciseLocation) {
          throw Error('Device location module is not cached; reconnect to prepare offline Lunch QR.');
        }
        const location = await gps.collectPreciseLocation({
          onProgress: reading => setStatus('Checking location: ' + reading.accuracyMeters +
            ' m accuracy (' + reading.sampleCount + ' readings)…')
        });
        const presence = qr.assessLunchLocationLocally(
          checked.grant.departmentPoint || lunchData.locationPolicy,
          location, Date.now(), { maxAgeMs: 30000 }
        );
        if (!presence.verified) {
          throw Error('Department GPS could not be verified (' + presence.reason +
            '). Enable precise location or use supervised Gatekeeper attendance.');
        }
        rotations += 1;
        const signed = await qr.signOfflineLunchQrToken({
          grantPayload: checked.grant.payload,
          grantSignature: checked.grant.signature,
          signBytes: bytes => store.signWithDeviceKey('TEACHER', bytes),
          slot: requestedSlot,
          schoolDate: checked.grant.schoolDate,
          presenterLocation: location,
          rotationIndex: rotations,
          ttlMs: 60000,
          now
        });
        const imageUrl = await renderer.toDataURL(signed.raw,
          { width: 360, margin: 2, errorCorrectionLevel: 'L' });
        if (typeof imageUrl !== 'string' || !imageUrl.startsWith('data:image/png;base64,')) {
          throw Error('Offline QR renderer did not produce an image.');
        }
        if (requestGeneration !== generation || requestedSlot !== slotSelect.value || document.hidden) {
          throw Error('QR presentation was cancelled before completion.');
        }
        image.src = imageUrl;
        image.hidden = false;
        code.value = signed.raw;
        code.hidden = false;
        codeLabel.hidden = false;
        stop.hidden = false;
        active = true;
        rotateAt = performance.now() + 30000;
        expiresAt = performance.now() + 60000;
        setStatus('Offline Lunch QR active — ' + LABELS[requestedSlot] +
          '. Rotates every 30 seconds; valid for 60 seconds. Ask colleagues to scan inside AttendiGo.');
      } catch (error) {
        stopShowing(); // Never leave an expired or unverified QR visible.
        setStatus((error?.message || 'Unable to generate signed offline QR.') +
          ' Reconnect to refresh authorization if needed; otherwise use supervised Gatekeeper scanning.', true);
      } finally {
        busy = false;
        launch.disabled = !readiness(slotSelect.value, Date.now()).ok;
      }
    }

    launch.addEventListener('click', () => { void issueQr(); });
    stop.addEventListener('click', () => { stopShowing(); showReadiness(); });
    slotSelect.addEventListener('change', () => { stopShowing(); showReadiness(); });

    const timer = window.setInterval(() => {
      if (!active || busy) return;
      if (document.hidden || !card.isConnected) { stopShowing(); return; }
      const now = performance.now();
      if (now >= expiresAt) {
        stopShowing();
        setStatus('This Lunch QR has expired. Launch a fresh signed QR.', true);
      } else if (now >= rotateAt) {
        void issueQr(true);
      }
    }, 1000);
    window.addEventListener('pagehide', () => {
      window.clearInterval(timer);
      stopShowing();
    }, { once: true });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) stopShowing();
    });
    showReadiness();
    return card;
  }

  window.AttendigoOfflineLunchPresenter = Object.freeze({ render });
})();