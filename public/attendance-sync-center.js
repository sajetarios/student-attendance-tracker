/* Attendigo Attendance Sync Center: a shared, read-only view of the
 * authenticated device queue and (School Admin only) school cloud outbox.
 * Revisions, sign-offs, and QR conflicts are ALWAYS resolved by the server. */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const userKey = 'schoolAttendance.user';
  const typeNames = {
    QR_SCAN: 'QR scan',
    MANUAL_MARKS: 'Manual correction',
    REGISTER_SIGNOFF: 'Register sign-off',
    GATE_OBSERVATION: 'Gate observation',
    STUDENT_OFFLINE_QR: 'Student class QR',
    LUNCH_OFFLINE_QR: 'Lunch scan for review',
    JHS_ECR_ACTIVITY: 'E-Class Record draft (not submitted)'
  };
  const statusNames = { PENDING: 'Waiting to synchronize', REVIEW: 'Needs authorized review' };
  const role = () => {
    try {
      const parsed = JSON.parse(sessionStorage.getItem(userKey) || '{}');
      if (parsed && (parsed.role || parsed.schoolId)) return parsed;
    } catch {}
    try {
      const ctx = window.AttendigoInlineOffline?.getContext?.();
      if (ctx?.user) return ctx.user;
      if (ctx?.claims) {
        return {
          role: ctx.claims.role,
          schoolId: ctx.claims.schoolId,
          userId: ctx.claims.role === 'STUDENT' ? null : ctx.claims.accountId,
          studentAccountId: ctx.claims.role === 'STUDENT' ? ctx.claims.accountId : null
        };
      }
    } catch {}
    return {};
  };
  const time = value => {
    if (!value || !Number.isFinite(new Date(value).getTime())) return 'Not yet confirmed';
    return new Intl.DateTimeFormat('en-PH', {
      timeZone: 'Asia/Manila', dateStyle: 'medium', timeStyle: 'short'
    }).format(new Date(value));
  };
  const api = async (path, options = {}) => {
    const u=role();
    if(!u.schoolId||!u.userId)throw Error('Sign in to check the school server.');
    const response = await fetch(path, {
      ...options, credentials:'same-origin', cache: 'no-store', headers: {
        'X-Attendigo-Queue-Owner':String(u.schoolId)+':'+String(u.userId),
        ...(options.body ? { 'Content-Type': 'application/json' } : {})
      }
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw Error(data.error || 'School server returned ' + response.status);
    return data;
  };
  const element = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = String(text);
    return node;
  };
  const button = (name, className, action) => {
    const node = element('button', className, name);
    node.type = 'button';
    if (action) node.addEventListener('click', action);
    return node;
  };

  let dialog, lastCloud = null, lastSummary = null, cloudError = null, refreshing = false;
  let manualSyncPending = false;
  let statusMessage = '';
  let lastReadiness = window.AttendigoOfflineLifecycle?.getReadiness?.() || { status: 'NOT_STARTED' };
  let lastConnectivity = window.AttendigoConnectivity?.getState?.() || null;
  const getQueue = () => window.AttendigoOffline;
  const connected = () => {
    if (lastConnectivity) return Boolean(lastConnectivity.online);
    if (window.AttendigoConnectivity?.isOnline) return Boolean(window.AttendigoConnectivity.isOnline());
    return Boolean(navigator.onLine);
  };
  const connectivityMode = () => {
    if (lastConnectivity?.state) return lastConnectivity.state;
    const live = window.AttendigoConnectivity?.getState?.();
    if (live?.state) return live.state;
    return navigator.onLine === false ? 'OFFLINE' : 'ONLINE';
  };
  const isAdmin = () => role().role === 'SCHOOL_ADMIN';

  function readinessLine(readiness) {
    const st = readiness?.status || 'NOT_STARTED';
    const sum = readiness?.summary || null;
    if (st === 'READY') {
      const parts = ['Offline ready on this device'];
      if (sum?.totalPeriods != null && sum?.totalLearners != null) {
        parts.push(`${sum.totalPeriods} class${sum.totalPeriods === 1 ? '' : 'es'}, ${sum.totalLearners} learner${sum.totalLearners === 1 ? '' : 's'} cached`);
      } else if (sum?.learnersCount != null) {
        parts.push(`${sum.learnersCount} learners, ${sum.staffCount || 0} staff cached`);
      }
      if (readiness.syncedAt) parts.push('updated ' + time(readiness.syncedAt));
      return parts.join(' · ');
    }
    if (st === 'PREPARING') return 'Preparing offline access in the background…';
    if (st === 'SNAPSHOT_READY') return 'Offline records saved · finishing class QR authorization…';
    if (st === 'CACHING_ASSETS') return 'Offline records saved · verifying cached dashboard & assets…';
    if (st === 'ASSETS_INCOMPLETE') return 'Offline dashboard assets not yet fully cached — retrying automatically while connected.';
    if (st === 'INCOMPLETE') return 'Offline snapshot incomplete — retrying automatically while connected.';
    if (st === 'LOCKED' || st === 'ACCOUNT_CHANGED') return 'Offline access locked · reconnect and sign in again.';
    if (st === 'UNAVAILABLE' || st === 'SNAPSHOT_UNAVAILABLE' || st === 'AUTHORIZATION_UNAVAILABLE') {
      return 'Offline preparation pending · will retry automatically when connected.';
    }
    const offlineCtx = window.AttendigoInlineOffline?.getContext?.();
    if (offlineCtx?.claims) {
      const snapAt = offlineCtx.snapshot?.syncedAt ? ' · snapshot from ' + time(offlineCtx.snapshot.syncedAt) : '';
      return offlineCtx.completeness?.complete !== false
        ? 'Offline access active on this device' + snapAt
        : 'Offline snapshot incomplete — reconnect to refresh cached rosters';
    }
    return 'Offline readiness will prepare automatically after sign-in.';
  }

  function setup() {
    if (dialog || !document.body || !getQueue()) return;
    // Reuse the existing cloud indicator in the portal header.
    // On the standalone prepared offline sheet there is no portal topbar, so
    // put a single equivalent control in its own header (never float it).
    let trigger = $('connectionStatus');
    if (!trigger && document.documentElement.dataset.offlineSheet === 'true') {
      const sheetHeader = document.querySelector('body > header');
      if (sheetHeader) {
        trigger = button('Attendance sync', 'asc-header-trigger');
        trigger.id = 'ascHeaderTrigger';
        trigger.innerHTML = '<span class="asc-header-cloud" aria-hidden="true">☁</span>' +
          '<span class="asc-header-label">Attendance sync</span>' +
          '<span class="asc-header-badge" hidden></span>';
        sheetHeader.append(trigger);
      }
    }
    if (!trigger) return;
    // Super Admin has no school-scoped queue or cloud destination to manage.
    if (role().role === 'SUPER_ADMIN') {
      trigger.hidden = true;
      return;
    }
    trigger.classList.add('asc-header-trigger');
    trigger.setAttribute('aria-haspopup', 'dialog');
    trigger.setAttribute('aria-controls', 'attendanceSyncDialog');
    trigger.setAttribute('aria-label', 'Open Attendance Sync Center');
    trigger.addEventListener('click', open);

    dialog = document.createElement('dialog');
    dialog.id = 'attendanceSyncDialog';
    dialog.className = 'asc-dialog';
    dialog.setAttribute('aria-labelledby', 'ascTitle');
    dialog.innerHTML =
      '<div class="asc-shell">' +
        '<header class="asc-header">' +
          '<div><p class="asc-eyebrow">ATTENDIGO · ATTENDANCE</p>' +
            '<h2 id="ascTitle">Attendance Sync Center</h2>' +
            '<p class="asc-lead">Connectivity, offline readiness, and encrypted device synchronization.</p></div>' +
          '<button class="asc-icon-button" type="button" id="ascClose" aria-label="Close Sync Center">×</button>' +
        '</header>' +
        '<div class="asc-banner" id="ascNetwork" role="status"></div>' +
        '<p class="asc-readiness-line" id="ascReadiness" role="status"></p>' +
        '<div class="asc-metrics" id="ascMetrics" aria-live="polite"></div>' +
        '<div class="asc-actions">' +
          '<button class="asc-primary" type="button" id="ascSyncNow">↻  Sync this device</button>' +
          '<button class="asc-secondary" type="button" id="ascRefresh">Refresh status</button>' +
        '</div>' +
        '<p class="asc-timestamp" id="ascLastConfirmed"></p>' +
        '<div class="asc-section-head"><div><h3>This device</h3>' +
          '<p>Unsent work belongs to the currently signed-in account only.</p></div>' +
          '<span class="asc-count" id="ascQueueCount">0 items</span></div>' +
        '<div id="ascQueueList" class="asc-queue" aria-live="polite"></div>' +
        '<section id="ascCloudSection" class="asc-cloud" hidden>' +
          '<div class="asc-section-head"><div><h3>School cloud replication</h3>' +
             '<p>School-wide view · School Administrator only</p></div>' +
             '<span class="asc-cloud-state" id="ascCloudState">Checking</span></div>' +
          '<div class="asc-cloud-metrics" id="ascCloudMetrics"></div>' +
          '<div id="ascCloudReview" class="asc-cloud-review"></div>' +
        '</section>' +
        '<p id="ascFeedback" class="asc-feedback" role="status" aria-live="polite"></p>' +
        '<footer class="asc-footer">Device sync confirms the school server accepted a record. ' +
        'It does not guarantee school-to-cloud delivery. Conflicts never overwrite automatically.</footer>' +
      '</div>';
    dialog.addEventListener('click', event => { if (event.target === dialog) dialog.close(); });
    dialog.addEventListener('close', () => { statusMessage = ''; });
    dialog.querySelector('#ascClose').addEventListener('click', () => dialog.close());
    dialog.querySelector('#ascSyncNow').addEventListener('click', async event => {
      if (manualSyncPending) return;
      manualSyncPending = true;
      event.currentTarget.disabled = true;
      statusMessage = 'Checking records with the school server…';
      $('ascFeedback').textContent = statusMessage;
      try {
        if (!connected()) throw Error('This device is offline. Its queued attendance has been preserved.');
        const result=await getQueue().sync({ manual: true });
        statusMessage = result?.message || 'Check the waiting and review counts below for records that still need attention.';
      } catch (error) { statusMessage = error.message; }
      finally { manualSyncPending = false; await refresh(true); }
    });
    dialog.querySelector('#ascRefresh').addEventListener('click', () => {
      void window.AttendigoConnectivity?.probe?.({ trigger: 'sync-center-refresh' });
      void refresh(true);
    });
    document.body.append(dialog);

    const folioButton = $('mfOpenSyncCenter');
    if (folioButton) folioButton.addEventListener('click', open);
    window.addEventListener('attendigo-offline-status', event => {
      updateSummary(event.detail);
      if (dialog?.open && !refreshing) void refresh(false);
    });
    window.addEventListener('attendigo:offline-readiness', event => {
      lastReadiness = event?.detail || { status: 'NOT_STARTED' };
      updateHeader();
      if (dialog?.open) {
        const readinessEl = $('ascReadiness');
        if (readinessEl) readinessEl.textContent = readinessLine(lastReadiness);
      }
    });
    window.addEventListener('attendigo:connectivity-change', event => {
      lastConnectivity = event?.detail || null;
      updateHeader();
      refreshIfOpen();
    });
    window.addEventListener('attendigo:native-offline-ready', () => {
      updateHeader();
      refreshIfOpen();
    });
    window.addEventListener('online', refreshIfOpen);
    window.addEventListener('offline', refreshIfOpen);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshIfOpen(); });
    updateHeader(); // Show the correct role-scoped label immediately, before the queue read completes.
    refresh(false);
  }

  function setCloudStatus(status, error = '') {
    // A teacher's device queue must not reveal school-wide cloud configuration.
    if (!isAdmin()) return;
    lastCloud = status || null;
    cloudError = error ? String(error) : null;
    updateHeader();
  }
  function updateHeader() {
    const trigger = $('connectionStatus') || $('ascHeaderTrigger');
    if (!trigger || trigger.hidden) return;
    const summary = lastSummary || { pending: 0, waiting: 0, needsReview: 0 };
    const review = Number(summary.needsReview || 0);
    const waiting = Number(summary.waiting || 0);
    const cloudReview = isAdmin() ? Number(lastCloud?.needsReviewCount || 0) : 0;
    const mode = connectivityMode();
    const readiness = lastReadiness?.status || 'NOT_STARTED';
    let label = 'Attendance sync', state = 'ready';
    if (summary.storageUnavailable) {
      label = 'Device storage unavailable';
      state = 'warning';
    } else if (summary.syncing) {
      label = summary.progress ? 'Syncing · '+summary.progress.confirmed+' / '+summary.progress.total : 'Syncing attendance';
      state = 'waiting';
    } else if (summary.renew && waiting) {
      label = 'Sign in again';
      state = 'warning';
    } else if (waiting && mode === 'OFFLINE') {
      label = 'Offline · '+waiting+' saved';
      state = 'waiting';
    } else if (waiting && mode === 'SERVER_UNAVAILABLE') {
      label = 'Server unavailable';
      state = 'warning';
    } else if (waiting && summary.retryAfter) {
      label = 'Sync failed · retry';
      state = 'warning';
    } else if (review) {
      label = review + (review === 1 ? ' record needs review' : ' records need review');
      state = 'review';
    } else if (cloudReview) {
      label = cloudReview + (cloudReview === 1 ? ' cloud conflict' : ' cloud conflicts');
      state = 'review';
    } else if (waiting) {
      label = waiting + ' waiting to sync';
      state = 'waiting';
    } else if (mode === 'OFFLINE') {
      label = 'Offline mode';
      state = 'warning';
    } else if (mode === 'SERVER_UNAVAILABLE') {
      label = 'Server offline';
      state = 'warning';
    } else if (mode === 'INTERMITTENT' || mode === 'RECONNECTING') {
      label = mode === 'RECONNECTING' ? 'Reconnecting…' : 'Unstable net';
      state = 'waiting';
    } else if (readiness === 'PREPARING' || readiness === 'SNAPSHOT_READY' || readiness === 'CACHING_ASSETS') {
      label = 'Preparing…';
      state = 'preparing';
    } else if (readiness === 'INCOMPLETE' || readiness === 'ASSETS_INCOMPLETE') {
      label = 'Refresh cache';
      state = 'warning';
    } else if (isAdmin() && (cloudError || (lastCloud && !lastCloud.enabled))) {
      // Optional school-to-cloud forwarding is NOT the device attendance
      // status. Keep the header label consistent across school roles.
      // The School Admin sees the accurate cloud state inside the dialog.
      state = 'idle';
    }
    if(state==='ready'&&lastSummary&&!summary.awaitingSession&&lastConnectivity?.state==='ONLINE'&&lastConnectivity.online&&
      lastConnectivity.lastCheckedAt&&lastConnectivity.serverReachable&&lastConnectivity.dbAvailable&&!countPendingCloud())
      label='In sync';
    function countPendingCloud(){return isAdmin()&&Number(lastCloud?.pendingCount)>0;}
    trigger.dataset.state = state;
    trigger.dataset.connectivity = mode;
    const offlineCtx = window.AttendigoInlineOffline?.getContext?.();
    const offlineActiveReady = Boolean(offlineCtx?.claims && offlineCtx?.completeness?.complete !== false);
    trigger.dataset.offlineReady = (readiness === 'READY' && lastReadiness?.complete !== false) || offlineActiveReady ? 'true' : 'false';
    const text = trigger.querySelector('.asc-header-label');
    if (text) text.textContent = label;
    const badge = trigger.querySelector('.asc-header-badge');
    const count = review + waiting + cloudReview;
    if (badge) {
      badge.hidden = !count;
      badge.textContent = count > 99 ? '99+' : String(count);
    }
    const readySuffix = trigger.dataset.offlineReady === 'true' ? ' · Offline ready' : '';
    trigger.setAttribute('aria-label', 'Open Attendance Sync Center. ' + label + readySuffix);
    trigger.title = 'Open Attendance Sync Center · ' + label + readySuffix +
      (count ? ' · ' + count + ' pending or reviewed operation(s)' : '');
  }
  function updateSummary(summary) {
    lastSummary = summary;
    updateHeader();
    // Rendering an open panel is serialized through refresh() to avoid racing
    // a device queue event with an administrator cloud-status fetch.
  }

  async function renderSummary(summary, reachability = null, legacy = null) {
    if (!dialog) return;
    const network = $('ascNetwork');
    const mode = connectivityMode();
    const onlineNow = connected();
    const serverReachable = reachability ? Boolean(reachability.ok) : (mode === 'ONLINE' ? null : false);
    network.dataset.state = (!onlineNow || mode === 'OFFLINE') ? 'offline'
      : (serverReachable === false || mode === 'SERVER_UNAVAILABLE' || mode === 'INTERMITTENT') ? 'warning'
      : 'online';
    network.textContent = mode === 'OFFLINE' || navigator.onLine === false
      ? '● Offline · Records stay encrypted on this device until connectivity returns'
      : mode === 'RECONNECTING'
        ? '● Reconnecting to Attendigo · Syncing will resume automatically once reachable'
        : mode === 'INTERMITTENT'
          ? '● Intermittent connection · Queued records stay safely encrypted on this device'
          : serverReachable === false || mode === 'SERVER_UNAVAILABLE'
            ? '● Network available · Attendigo server is temporarily unavailable or starting up. Queued records retained.'
            : serverReachable === true
              ? '● Online · School server reachable and ready to synchronize'
              : '● Online · Confirming records requires server acknowledgment';
    const readinessEl = $('ascReadiness');
    if (readinessEl) {
      readinessEl.textContent = readinessLine(lastReadiness);
      readinessEl.dataset.ready = lastReadiness?.status === 'READY' ? 'true' : 'false';
    }
    const metrics = $('ascMetrics');
    metrics.replaceChildren();
    if (summary.storageUnavailable) {
      $('ascQueueCount').textContent = 'Unavailable';
      $('ascLastConfirmed').textContent = 'Device attendance counts cannot be verified.';
      $('ascSyncNow').disabled = true;
      $('ascFeedback').textContent = 'Device storage unavailable. Do not clear browser data. Reopen Attendigo or reconnect and retry.';
      $('ascQueueList').replaceChildren(element('p', 'asc-empty', 'Unable to read stored attendance. No synchronization result is confirmed.'));
      return;
    }
    const items = [
      ['Saved on this device', summary.pending, 'local'],
      ['Waiting to sync', summary.waiting, 'waiting'],
      ['Needs review', summary.needsReview, 'review'],
      ['Last synced with school', summary.lastConfirmedAt ? time(summary.lastConfirmedAt) : '—', 'confirmed']
    ];
    for (const [label, value, style] of items) {
      const tile = element('div', 'asc-metric asc-metric-' + style);
      tile.append(element('span', 'asc-metric-label', label));
      tile.append(element('strong', 'asc-metric-value', value));
      metrics.append(tile);
    }
    $('ascQueueCount').textContent = summary.pending + (summary.pending === 1 ? ' item' : ' items');
    $('ascLastConfirmed').textContent = summary.lastConfirmedAt
      ? 'Most recent school-server acceptance on this device: ' + time(summary.lastConfirmedAt) +
        (summary.confirmedCount ? ' (' + summary.confirmedCount + ' confirmed receipt' + (summary.confirmedCount === 1 ? '' : 's') + ')' : '')
      : 'This device has no confirmed sync yet.';
    $('ascSyncNow').disabled = manualSyncPending || !onlineNow || serverReachable === false || !role().schoolId || !(role().userId || role().studentAccountId) || !summary.waiting || Boolean(summary.syncing);
    $('ascFeedback').textContent = statusMessage || summary.syncMessage || '';
    const list = $('ascQueueList');
    list.replaceChildren();
    if (legacy && (legacy.gateLegacyProfilePresent || legacy.studentLegacyScans > 0 || legacy.offlineSheetCount > 0)) {
      const notes = [];
      if (legacy.gateLegacyProfilePresent) notes.push('legacy Gatekeeper encrypted profile');
      if (legacy.studentLegacyScans > 0) notes.push(legacy.studentLegacyScans + ' legacy student scan(s)');
      if (legacy.offlineSheetCount > 0) notes.push(legacy.offlineSheetCount + ' legacy offline class sheet(s)');
      list.append(element('p', 'asc-empty', 'Separate legacy offline storage detected (not double-counted above): ' + notes.join(' · ') + '.'));
    }
    if(summary.progress)list.append(element('p','asc-empty',summary.progress.confirmed+' of '+summary.progress.total+' received this attempt.'));
    if(summary.renew&&summary.waiting)list.append(element('p','asc-empty','Sign in to the original school account and retry. Leave browser storage intact.'));
    if(summary.retryAfter&&summary.waiting)list.append(element('p','asc-empty','Automatic retry after '+time(summary.retryAfter)+'. You can also retry manually.'));
    if(summary.lastAttemptAt){
      const log=element('details','asc-history');
      log.append(element('summary',null,'Last attempt · '+time(summary.lastAttemptAt)));
      for(const entry of summary.attemptLog)log.append(element('p',null,time(entry.at)+' · '+entry.status+' · '+entry.confirmed+' / '+entry.total+' received'));
      list.append(log);
    }
    if(summary.recent?.length){
      const received=element('details','asc-history');
      received.append(element('summary',null,'Recent receipts on this device ('+summary.recent.length+')'));
      for(const row of summary.recent)received.append(element('p',null,(typeNames[row.type]||'Attendance')+' · '+time(row.confirmedAt)+' · '+String(row.status||'received').replaceAll('_',' ').toLowerCase()));
      received.append(element('small',null,'Receipt confirms delivery. Open attendance to check decisions on scans sent for review.'));
      list.append(received);
    }
    let records = [];
    try { records = await getQueue().pending(); }
    catch (error) { list.append(element('p', 'asc-empty', 'Device queue unavailable: ' + error.message)); return; }
    records.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
    if (!records.length) {
      list.append(element('p', 'asc-empty',
        'No queued operations for this account. Any unsent attendance draft remains in its original sheet until submitted.'));
    }
    for (const entry of records.slice(0, 60)) {
      const line = element('article', 'asc-operation');
      line.dataset.state = entry.status === 'REVIEW' ? 'review' : 'waiting';
      const copy = element('div', 'asc-operation-copy');
      copy.append(element('strong', null, typeNames[entry.type || 'QR_SCAN'] || 'Attendance operation'));
      copy.append(element('small', null, (statusNames[entry.status] || 'On device') +
        ' · ' + time(entry.createdAt)));
      if (entry.reason) copy.append(element('p', 'asc-operation-reason', entry.reason));
      line.append(copy);
      line.append(button(entry.status === 'REVIEW' ? 'Review conflict' : 'Details',
        'asc-secondary asc-review-button', () => inspectOperation(entry.id)));
      list.append(line);
    }
    if (records.length > 60) list.append(element('p', 'asc-empty',
      (records.length - 60) + ' more device operations are safely retained.'));
  }

  async function refresh(includeCloud = true) {
    if (refreshing || !dialog) return;
    refreshing = true;
    try {
      const currentRole = role();
      const hasOwner = Boolean(currentRole?.schoolId && (currentRole.userId || currentRole.studentAccountId));
      const summary = hasOwner
        ? await getQueue().snapshot()
        : { pending: 0, waiting: 0, needsReview: 0, confirmedCount: 0, lastConfirmedAt: null, awaitingSession: true };
      updateSummary(summary);
      if (dialog.open) {
        const u = role();
        const reachability = window.AttendigoOfflineLifecycle?.checkReachability
          ? await window.AttendigoOfflineLifecycle.checkReachability().catch(() => null)
          : null;
        const legacy = window.AttendigoOfflineSnapshots?.readLegacyInventory
          ? await window.AttendigoOfflineSnapshots.readLegacyInventory({
              schoolId: u.schoolId, accountId: u.role === 'STUDENT' ? (u.studentAccountId || u.userId) : u.userId
            }).catch(() => null)
          : null;
        await renderSummary(summary, reachability, legacy);
        $('ascCloudSection').hidden = !isAdmin();
        if (isAdmin() && includeCloud && connected()) await loadCloud();
      }
    } catch (error) {
      const msg = String(error?.message || '');
      if (/sign in to the correct school account/i.test(msg)) {
        updateSummary({ pending: 0, waiting: 0, needsReview: 0, awaitingSession: true });
      } else {
        const unavailable = { storageUnavailable: true, pending: null, waiting: null, needsReview: null };
        updateSummary(unavailable);
        if (dialog && dialog.open) await renderSummary(unavailable);
      }
    } finally { refreshing = false; }
  }
  function refreshIfOpen() { if (dialog && dialog.open) void refresh(true); else void refresh(false); }
  async function open() {
    if (!dialog) setup();
    if (!dialog) return;
    if (!dialog.open) dialog.showModal();
    await refresh(true);
  }

  async function loadCloud() {
    if (!isAdmin() || !dialog.open) return;
    const cloud = $('ascCloudSection');
    cloud.hidden = false;
    const metrics = $('ascCloudMetrics'), review = $('ascCloudReview'), state = $('ascCloudState');
    metrics.replaceChildren(); review.replaceChildren();
    try {
      lastCloud = await api('/api/cloud-sync/status');
      cloudError = null;
      updateHeader();
      state.textContent = !lastCloud.configured ? 'Cloud sync not configured' :
        !lastCloud.enabled ? 'Cloud forwarding disabled' :
        lastCloud.connectionStatus === 'CONNECTED' ? 'Last contact confirmed' : 'Connection not verified';
      state.dataset.state = lastCloud.enabled ? 'enabled' : 'disabled';
      for (const [label, value] of [
        ['Waiting for cloud', lastCloud.pendingCount || 0],
        ['Needs administrator review', lastCloud.needsReviewCount || 0],
        ['Last cloud success', lastCloud.lastSuccessAt ? time(lastCloud.lastSuccessAt) : 'Not confirmed']
      ]) {
        const stat = element('div', 'asc-cloud-stat');
        stat.append(element('small', null, label), element('strong', null, value));
        metrics.append(stat);
      }
      if (!lastCloud.enabled) {
        review.append(element('p', 'asc-empty', !lastCloud.configured
          ? 'Cloud sync is not configured for this school. Device-to-school attendance synchronization remains available; school-to-cloud forwarding is off.'
          : 'Cloud forwarding is disabled. Device attendance can still synchronize with the school server.'));
        return;
      }
      const data = await api('/api/cloud-sync/review');
      const records = (data.records || []).slice(0, 30);
      if (!records.length) {
        review.append(element('p', 'asc-empty', 'No cloud operations currently need review. Pending cloud delivery is not the same as a confirmed transfer.'));
      }
      for (const record of records) {
        const item = element('article', 'asc-operation asc-cloud-operation');
        const copy = element('div', 'asc-operation-copy');
        copy.append(element('strong', null, (typeNames[record.type] || 'Cloud record') + ' · Needs review'));
        copy.append(element('small', null, time(record.createdAt)));
        copy.append(element('p', 'asc-operation-reason', record.reason || 'Cloud record requires administrator review.'));
        item.append(copy, button('Review', 'asc-secondary asc-review-button',
          () => showCloudReview(record)));
        review.append(item);
      }
    } catch (error) {
      cloudError = error.message;
      updateHeader();
      state.textContent = 'Unable to verify';
      review.append(element('p', 'asc-empty', 'Cloud status could not be confirmed: ' + error.message));
    }
  }

  async function inspectOperation(operationId) {
    let record;
    try { record = await getQueue().inspect(operationId); }
    catch (error) { statusMessage = error.message; await refresh(false); return; }
    const detail = document.createElement('dialog');
    detail.className = 'asc-detail-dialog';
    detail.setAttribute('aria-label', 'Attendance conflict review');
    const head = element('header', 'asc-detail-header');
    head.append(element('div', null));
    head.firstChild.append(
      element('p', 'asc-eyebrow', 'DEVICE RECORD · ' + (statusNames[record.status] || 'Waiting')),
      element('h2', null, typeNames[record.type] || 'Attendance record')
    );
    head.append(button('×', 'asc-icon-button', () => detail.close()));
    const body = element('div', 'asc-detail-body');
    body.append(element('p', 'asc-advisory', record.reason ||
      'This record is preserved on the device. No school record is changed by opening this review.'));
    if (record.type === 'MANUAL_MARKS') await compareManual(record, body);
    else if (record.type === 'REGISTER_SIGNOFF') await compareSignoff(record, body);
    else {
      body.append(element('p', 'asc-support-note',
        'QR scan details are retained on this device. Confirm the learner, school date, and scanned class with an authorized teacher or School Administrator.'));
      body.append(element('p', 'asc-support-note', 'Event: ' + String(record.id).slice(0, 36)));
    }
    const actions = element('div', 'asc-detail-actions');
    actions.append(button('Keep on device', 'asc-secondary', () => detail.close()));
    if ((record.status === 'PENDING' || record.status === 'REVIEW') && typeof getQueue()?.cancelPending === 'function') {
      const cancelBtn = button('Cancel unsent request', 'asc-secondary', async () => {
        const prompt = 'Remove this unsent local request from this device? Confirmed school records will not be affected.';
        const approved = window.AppDialog?.confirm
          ? await window.AppDialog.confirm(prompt, { title: 'Cancel unsent request', confirmText: 'Remove from device' })
          : true;
        if (!approved) return;
        cancelBtn.disabled = true;
        try {
          await getQueue().cancelPending(record.id);
          statusMessage = 'Unsent local request removed from this device. Confirmed school records were not changed.';
        } catch (error) { statusMessage = error.message; }
        detail.close();
        await refresh(true);
      });
      actions.append(cancelBtn);
    }
    if (record.status === 'REVIEW') {
      const retry = button('Retry after resolving', 'asc-primary', async () => {
        const prompt = 'Retry this unchanged attendance operation? You must first resolve the school record conflict. The server will still enforce its current revisions, permissions, and register lock.';
        const approved = window.AppDialog?.confirm
          ? await window.AppDialog.confirm(prompt, { title: 'Retry without overwriting', confirmText: 'Retry' })
          : window.confirm(prompt);
        if (!approved) return;
        retry.disabled = true;
        try {
          await getQueue().retryReviewed(record.id);
          statusMessage = 'Retried safely; check whether the school server accepted it or still needs review.';
        } catch (error) { statusMessage = error.message; }
        detail.close();
        await refresh(true);
      });
      retry.disabled = !connected();
      actions.append(retry);
    }
    body.append(actions);
    detail.append(head, body);
    document.body.append(detail);
    detail.addEventListener('close', () => detail.remove(), { once: true });
    detail.showModal();
  }

  async function compareManual(record, body) {
    const payload = record.payload;
    body.append(element('p', 'asc-support-note',
      'Class date ' + (payload.date || 'Unknown') + ' · ' +
      (payload.marks?.length || 0) + ' proposed corrections. Changes are NOT applied by viewing this comparison.'));
    let server = null, failure = '';
    if (!connected()) failure = 'Offline: the school server cannot be compared yet.';
    else {
      try {
        server = await api('/api/manual-attendance?' +
          new URLSearchParams({ periodId: payload.periodId, date: payload.date }));
      } catch (error) { failure = 'School record unavailable: ' + error.message; }
    }
    if (failure) body.append(element('p', 'asc-advisory', failure));
    const remote = new Map((server?.marks || []).map(mark => [mark.studentId, mark]));
    const table = element('div', 'asc-compare');
    table.append(element('div', 'asc-compare-heading',
      'Saved on device                                  School record'));
    const marks = (payload.marks || []).slice(0, 30);
    for (const mark of marks) {
      const current = remote.get(mark.studentId);
      const line = element('div', 'asc-compare-row');
      line.dataset.diff = Boolean(current &&
        (mark.status !== current.status || (mark.note || '') !== (current.note || '')));
      const left = element('div', null);
      left.append(element('small', null, 'Learner ID: ' + mark.studentId),
        element('strong', null, mark.status || '—'),
        element('small', null, mark.note || 'No note'));
      const right = element('div', null);
      right.append(element('small', null, server ? 'School-confirmed' : 'Not available'),
        element('strong', null, server ? (current?.status || 'No manual mark') : 'Not checked'),
        element('small', null, server ? (current?.note || 'No note') : 'Reconnect to compare'));
      line.append(left, right);
      table.append(line);
    }
    body.append(table);
    if (payload.marks?.length > 30)
      body.append(element('p', 'asc-support-note', 'Showing 30 of ' + payload.marks.length + ' saved corrections.'));
    body.append(element('p', 'asc-support-note',
      'If these disagree, verify the original paper register and the school audit trail. Make authorized corrections in the attendance sheet before retrying; this dialog cannot force an overwrite.'));
  }

  async function compareSignoff(record, body) {
    const payload = record.payload;
    body.append(element('p', 'asc-support-note',
      'Requested action: ' + (payload.action || 'Unknown') + ' · Date: ' + (payload.date || 'Unknown')));
    if (!connected()) return body.append(element('p', 'asc-advisory', 'Offline: the register lock cannot be confirmed.'));
    try {
      const remote = await api('/api/manual-attendance?' +
        new URLSearchParams({ periodId: payload.periodId, date: payload.date }));
      body.append(element('p', 'asc-advisory',
        'School register currently: ' + (remote.finalization?.finalized ? 'Finalized' : 'Not finalized') +
        '. Review conflicting marks and pending scans before retrying.'));
    } catch (error) {
      body.append(element('p', 'asc-advisory', 'Register comparison unavailable: ' + error.message));
    }
  }

  async function showCloudReview(record) {
    const msg = (typeNames[record.type] || 'Cloud record') + ' needs review.\n\n' +
      (record.reason || 'Cloud server rejected this operation.') +
      '\n\nResolve the teacher, learner, class schedule, or attendance discrepancy first. ' +
      'Retrying only requeues the original record; it never forces a cloud overwrite.';
    const approved = window.AppDialog?.confirm
      ? await window.AppDialog.confirm(msg, {
        title: 'School cloud conflict', confirmText: 'Retry after resolution'
      }) : window.confirm(msg + '\n\nHave you resolved the conflict?');
    if (!approved) return;
    try {
      await api('/api/cloud-sync/retry', { method: 'POST', body: JSON.stringify({
        type: record.type, operationId: record.operationId
      }) });
      statusMessage = 'Cloud operation requeued; delivery is not yet confirmed.';
    } catch (error) { statusMessage = 'Cloud retry failed: ' + error.message; }
    await refresh(true);
  }

  window.AttendigoSyncCenter = { open, refresh, setCloudStatus };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', setup);
  else setup();
  document.addEventListener('attendigo:portal-ready', setup);
})();
