/* Attendigo typed device outbox: QR scans, manual corrections, and register sign-offs.
 * Legacy scanner records are retained. New payloads are AES-GCM encrypted at rest
 * with a per-account, non-extractable device key. Do not store bearer tokens here. */
(() => {
  'use strict';
  const DB = 'attendigo-device-attendance-v1';
  const STORE = 'events', KEYS = 'keys';
  const userKey = 'schoolAttendance.user';
  const TYPES = new Set(['QR_SCAN', 'MANUAL_MARKS', 'REGISTER_SIGNOFF']);
  const encoder = new TextEncoder(), decoder = new TextDecoder();
  const owner = () => {
    try {
      const u = JSON.parse(sessionStorage.getItem(userKey) || '{}');
      return u.schoolId && u.userId ? String(u.schoolId) + ':' + String(u.userId) : null;
    } catch { return null; }
  };
  const open = () => new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 2);
    req.onupgradeneeded = () => {
      const db = req.result;
      const store = db.objectStoreNames.contains(STORE) ? req.transaction.objectStore(STORE)
        : db.createObjectStore(STORE, { keyPath: 'id' });
      if (!store.indexNames.contains('owner')) store.createIndex('owner', 'owner', { unique: false });
      if (!db.objectStoreNames.contains(KEYS)) db.createObjectStore(KEYS, { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  async function transaction(storeName, mode, action) {
    const db = await open();
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(storeName, mode), store = tx.objectStore(storeName);
        let value;
        tx.oncomplete = () => resolve(value);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || Error('Offline storage aborted'));
        try { action(store, result => { value = result; }); }
        catch (e) { tx.abort(); reject(e); }
      });
    } finally { db.close(); }
  }
  const put = record => transaction(STORE, 'readwrite', store => store.put(record));
  const add = record => transaction(STORE, 'readwrite', store => store.add(record));
  const remove = id => transaction(STORE, 'readwrite', store => store.delete(id));
  const byId = id => transaction(STORE, 'readonly', (store, done) => {
    const req = store.get(id);
    req.onsuccess = () => done(req.result || null);
  });
  async function rows(id = owner()) {
    if (!id || owner() !== id) throw Error('Sign in to the correct school account to check device attendance.');
    const result = await transaction(STORE, 'readonly', (store, done) => {
      const req = store.index('owner').getAll(id);
      req.onsuccess = () => done(req.result || []);
    });
    if (owner() !== id) throw Error('Offline account changed while reading device attendance.');
    return result;
  }
  const getStoredKey = id => transaction(KEYS, 'readonly', (store, done) => {
    const req = store.get(id);
    req.onsuccess = () => done(req.result?.key || null);
  });
  const keyCreations = new Map();
  async function deviceKey(id) {
    const saved = await getStoredKey(id);
    if (saved) return saved;
    // Concurrency across tabs is resolved by add()'s unique key constraint.
    if (!keyCreations.has(id)) keyCreations.set(id, (async () => {
      const candidate = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt','decrypt']);
      try { await transaction(KEYS, 'readwrite', store => store.add({ id, key: candidate })); return candidate; }
      catch (error) {
        const winner = await getStoredKey(id);
        if (winner) return winner;
        throw error;
      }
    })().finally(() => { keyCreations.delete(id); }));
    return keyCreations.get(id);
  }
  async function encrypt(id, payload) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ciphertext = await crypto.subtle.encrypt({
      name: 'AES-GCM', iv, additionalData: encoder.encode(id)
    }, await deviceKey(id), encoder.encode(JSON.stringify(payload)));
    return { iv: Array.from(iv), ciphertext: Array.from(new Uint8Array(ciphertext)) };
  }
  async function decrypt(record) {
    if (record.event && !record.encrypted) return record.event; // Existing scanner queue.
    if (!record.encrypted) throw Error('Missing encrypted attendance payload.');
    const id = record.owner, key = await getStoredKey(id);
    if (!key) throw Error('Device encryption key is unavailable; preserve this record for recovery.');
    const plaintext = await crypto.subtle.decrypt({
      name: 'AES-GCM', iv: new Uint8Array(record.encrypted.iv), additionalData: encoder.encode(id)
    }, key, new Uint8Array(record.encrypted.ciphertext));
    return JSON.parse(decoder.decode(plaintext));
  }
  let lastConfirmedAt = null, syncMessage = '';
  async function verifiedOwner(id){
    const response=await fetch('/api/auth/me',{credentials:'same-origin',cache:'no-store'});
    if(!response.ok)throw Error('Sign in to the same school account to synchronize.');
    const u=(await response.json()).user;
    if(!u||u.mustChangePassword||String(u.schoolId)+':'+String(u.userId)!==id||u.role==='STUDENT'||u.role==='PARENT')throw Error('The active school account does not own these device records.');
  }
  async function snapshot() {
    const pending = await rows();
    const counts = { QR_SCAN: 0, MANUAL_MARKS: 0, REGISTER_SIGNOFF: 0 };
    for (const row of pending) {
      const type = row.type || 'QR_SCAN';
      if (Object.hasOwn(counts, type)) counts[type] += 1;
    }
    return {
      pending: pending.length,
      needsReview: pending.filter(row => row.status === 'REVIEW').length,
      waiting: pending.filter(row => row.status === 'PENDING').length,
      byType: counts,
      lastConfirmedAt,
      syncMessage,
      syncing,
      online: navigator.onLine
    };
  }
  async function emit() {
    let pending;
    try { pending = await rows(); }
    catch (error) {
      const el = document.getElementById('attendigoOfflineStatus');
      if (el) {
        el.hidden = false;
        el.style.display = '';
        el.textContent = 'Device storage unavailable';
        el.title = 'Attendance counts cannot be verified. Do not clear browser data.';
      }
      window.dispatchEvent(new CustomEvent('attendigo-offline-status', {
        detail: { pending: null, waiting: null, needsReview: null, byType: null,
          storageUnavailable: true, syncing, online: navigator.onLine,
          lastConfirmedAt: null, syncMessage: 'Device storage unavailable. Attendance counts cannot be verified. Do not clear browser data.' }
      }));
      return;
    }
    const review = pending.filter(record => record.status === 'REVIEW').length;
    const el = document.getElementById('attendigoOfflineStatus');
    if (el) {
      el.hidden = pending.length === 0;
      el.style.display = pending.length ? '' : 'none';
      el.textContent = pending.length
        ? pending.length + ' on device' + (review ? ' · ' + review + ' need review' : ' · waiting to sync')
        : 'Device queue clear';
      el.title = pending.length ? 'Device attendance is not fully synchronized. Open to review details.'
        : 'No pending device attendance for this signed-in account.';
    }
    window.dispatchEvent(new CustomEvent('attendigo-offline-status', {
      detail: {
        pending: pending.length, needsReview: review,
        waiting: pending.filter(row => row.status === 'PENDING').length,
        byType: {
          QR_SCAN: pending.filter(row => !row.type || row.type === 'QR_SCAN').length,
          MANUAL_MARKS: pending.filter(row => row.type === 'MANUAL_MARKS').length,
          REGISTER_SIGNOFF: pending.filter(row => row.type === 'REGISTER_SIGNOFF').length
        },
        lastConfirmedAt, syncMessage, syncing, online: navigator.onLine
      }
    }));
  }
  async function enqueueOperation({ type, operationId, payload }) {
    const id = owner();
    if (!id) throw Error('Sign in as the correct school user before queuing attendance.');
    if (!TYPES.has(type) || typeof operationId !== 'string' || !operationId || !payload || typeof payload !== 'object') {
      throw Error('Invalid attendance synchronization operation.');
    }
    const current = await rows(id);
    if (owner() !== id) throw Error('Offline account changed before queuing attendance.');
    // UUIDs are globally keyed in the legacy database. Never allow an event
    // from another logged-in school/account to be overwritten by a collision.
    const stored = await byId(operationId);
    if (stored && stored.owner !== id) throw Error('Operation ID belongs to another account.');
    const found = stored;
    if (found) {
      const existing = await decrypt(found);
      if ((found.type || 'QR_SCAN') !== type || JSON.stringify(existing) !== JSON.stringify(payload)) {
        throw Error('Operation ID was reused for different attendance data.');
      }
      if (owner() !== id) throw Error('Offline account changed before queuing attendance.');
      return { operationId, status: found.status };
    }
    // Avoid duplicate sign-off or manual batch operations when the user taps
    // Sync repeatedly during a connection outage. A changed payload gets a
    // new UUID and is never substituted into an already-sent request.
    for (const queued of current) {
      if (queued.type !== type || queued.status !== 'PENDING') continue;
      try {
        if (JSON.stringify(await decrypt(queued)) === JSON.stringify(payload)) {
          if (owner() !== id) throw Error('Offline account changed before queuing attendance.');
          return { operationId: queued.id, status: queued.status };
        }
      } catch {} // Unreadable records remain on device for review.
    }
    const encrypted = await encrypt(id, payload);
    const createdAt = Math.max(Date.now(), ...current.map(r => Number(r.createdAt) || 0), 0) + 1;
    if (owner() !== id) throw Error('Offline account changed before queuing attendance.');
    // IndexedDB's unique primary key is the final cross-tab collision guard.
    // A put() here would overwrite a competing capture between the read and write.
    try {
      await add({ id: operationId, owner: id, type, encrypted, status: 'PENDING',
        attempts: 0, createdAt });
    } catch (error) {
      const winner = await byId(operationId);
      if (!winner) throw error;
      if (winner.owner !== id) throw Error('Operation ID belongs to another account.');
      if ((winner.type || 'QR_SCAN') !== type || JSON.stringify(await decrypt(winner)) !== JSON.stringify(payload)) {
        throw Error('Operation ID was reused for different attendance data.');
      }
      if (owner() !== id) throw Error('Offline account changed before queuing attendance.');
      return { operationId, status: winner.status };
    }
    if (owner() !== id) throw Error('Attendance retained for its original account. Sign in to that account to synchronize.');
    await emit();
    return { operationId, status: 'PENDING' };
  }
  let syncing = false;
  // A transient response is not an attendance conflict. Back off per account
  // for this window, without touching the original immutable queued payload.
  const retryWindows = new Map();
  const transientStatus = status => status === 408 || status === 425 || status === 429 || status >= 500;
  function deferUpload(id, response) {
    const attempt = Math.min((retryWindows.get(id)?.attempt || 0) + 1, 8);
    const base = Math.min(300000, 15000 * 2 ** (attempt - 1));
    const raw = response?.headers?.get('Retry-After');
    const seconds = raw != null && /^\d+$/.test(raw) ? Number(raw) * 1000 : NaN;
    const date = raw ? Date.parse(raw) - Date.now() : NaN;
    const requested = Number.isFinite(seconds) ? seconds : Number.isFinite(date) ? date : 0;
    // Honor reasonable server-directed delays; cap malformed/extreme values.
    const delay = Math.max(base + Math.floor(Math.random() * base / 4), Math.min(3600000, Math.max(0, requested)));
    retryWindows.set(id, { attempt, until: Date.now() + delay });
    syncMessage = 'School server temporarily unavailable or busy. Queued records retained for automatic retry.';
  }
  // Web Locks coordinate all same-origin tabs/PWA windows where supported.
  // Older browsers retain the existing per-window guard and server revalidation;
  // this is not a substitute for authoritative server idempotency.
  async function sync() {
    const id = owner();
    if (!id || !navigator.onLine || syncing) return { confirmations: {} };
    if ((retryWindows.get(id)?.until || 0) > Date.now()) return { confirmations: {}, message: 'Waiting for safe automatic retry. Queued records retained.' };
    if (typeof navigator.locks?.request !== 'function') return syncOwned(id);
    try {
      return await navigator.locks.request('attendigo-device-attendance-sync:' + id,
        { mode: 'exclusive', ifAvailable: true }, lock => {
          if (!lock || owner() !== id) return { confirmations: {} };
          return syncOwned(id);
        });
    } catch {
      // Never bypass a failed cross-window lock with an uncoordinated upload.
      return { confirmations: {}, message: 'Device sync coordination unavailable. Queued records retained.' };
    }
  }
  async function syncOwned(id) {
    const confirmations = {};
    if (syncing || !navigator.onLine || !id || owner() !== id) return { confirmations };
    const ownerHeaders={'X-Attendigo-Queue-Owner':id};
    syncing = true;
    syncMessage='Checking school server…';
    try {
      await emit();
      if(!(await rows(id)).length){syncMessage='No queued operations for this account.';return {confirmations};}
      if (owner() !== id) return { confirmations };
      await verifiedOwner(id);
      if (owner() !== id) return { confirmations };
      const records = (await rows(id))
        .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0)).slice(0, 50);
      for (const record of records) {
        // A conflict is a barrier: never sign off while an earlier correction
        // or QR scan remains unresolved on this device.
        if (record.status === 'REVIEW') break;
        if (record.status !== 'PENDING') continue;
        if (record.owner !== owner() || owner() !== id) break;
        let payload;
        try { payload = await decrypt(record); }
        catch (error) {
          await put({ ...record, status: 'REVIEW', reason: String(error.message).slice(0, 250) });
          break; // A damaged earlier event blocks later sign-offs until reviewed.
        }
        if(owner()!==id)break;
        const type = record.type || 'QR_SCAN';
        const endpoint = type === 'QR_SCAN' ? '/api/sync/events'
          : type === 'MANUAL_MARKS' ? '/api/manual-attendance/sync'
          : '/api/manual-attendance/finalization';
        const body = type === 'QR_SCAN' ? { events: [payload] }
          : type === 'REGISTER_SIGNOFF' ? { ...payload, operationId: record.id } : payload;
        try {
          const response = await fetch(endpoint, {
            method: 'POST', credentials:'same-origin', cache: 'no-store',
            headers: { ...ownerHeaders, 'Content-Type': 'application/json' },
            body: JSON.stringify(body)
          });
          if (response.status === 401 || response.status === 403 || response.status===428){syncMessage='School session or permissions need verification. Queued records retained.';break;}
          if (transientStatus(response.status)) { deferUpload(id, response); break; }
          const data = await response.json().catch(() => ({}));
          const item = type === 'QR_SCAN' ? data.results?.[0] : null;
          let acknowledged = response.ok && (
            type === 'QR_SCAN' ? ['ACCEPTED', 'ALREADY_SYNCED', 'DUPLICATE'].includes(item?.status) :
            type === 'MANUAL_MARKS' ? data.saved === payload.marks?.length :
            data.finalized === (payload.action === 'FINALIZE')
          );
          if (acknowledged && type === 'MANUAL_MARKS') {
            // Ack only when the authoritative register confirms all statuses AND notes.
            const query = new URLSearchParams({periodId: payload.periodId, date: payload.date});
            const verified = await fetch('/api/manual-attendance?' + query, {
              credentials:'same-origin', cache: 'no-store', headers: ownerHeaders
            });
            if (verified.status === 401 || verified.status === 403) break;
            if (transientStatus(verified.status)) { deferUpload(id, verified); break; }
            if (!verified.ok) break;
            const remote = await verified.json();
            const marks = new Map((remote.marks || []).map(m => [m.studentId, m]));
            acknowledged = payload.marks.every(m => marks.get(m.studentId)?.status === m.status &&
              (marks.get(m.studentId)?.note || '') === (m.note || ''));
          }
          if (owner()!==id)break;
          if (acknowledged) {
            await remove(record.id);
            retryWindows.delete(id);
            lastConfirmedAt = new Date().toISOString();
            syncMessage='School server confirmed attendance.';
            confirmations[record.id] = { status: type === 'QR_SCAN' ? item.status : 'ACCEPTED',
              result: type === 'QR_SCAN' ? data : data };
          } else if (response.ok && type === 'QR_SCAN' && item?.status === 'REJECTED') {
            await put({ ...record, status: 'REVIEW', reason: String(item.reason || 'Scan rejected by server').slice(0, 250) });
            break;
          } else if (response.status === 409 || (response.status >= 400 && response.status < 500)) {
            await put({ ...record, status: 'REVIEW', reason: String(data.error || item?.reason || 'Server requires review').slice(0, 250) });
            break;
          } else if (!response.ok) {
            break; // Keep queued for retry after temporary server failure.
          } else {
            break; // Incomplete or unverifiable acknowledgment: never discard.
          }
        } catch { deferUpload(id); break; } // Network/storage failure: preserve the queued payload.
      }
      if(syncMessage==='Checking school server…')syncMessage='Records awaiting school confirmation or review remain on this device.';
    } catch(error){syncMessage=error.message||'School server unavailable. Queued records retained.';}
    finally { syncing = false; await emit(); }
    return { confirmations, message:syncMessage };
  }
  async function record(event, _api) {
    if (!event || !event.eventId) throw Error('Invalid attendance event.');
    await enqueueOperation({type: 'QR_SCAN', operationId: event.eventId, payload: event});
    const result = await sync();
    const confirmation = result.confirmations[event.eventId];
    if (confirmation) return {status:'SYNCED',result:confirmation.result};
    const record = (await rows()).find(r => r.id === event.eventId);
    if (record?.status === 'REVIEW') throw Error(record.reason || 'Attendance needs review; record retained on device.');
    return {status:'PENDING'};
  }
  // Inspect only the currently authenticated account's encrypted device record.
  // The Sync Center never writes learner data or forces a conflicting revision.
  async function inspect(operationId) {
    const currentOwner = owner();
    if (!currentOwner) throw Error('Sign in to the correct school account to review this record.');
    const record = await byId(operationId);
    if (!record || record.owner !== currentOwner) throw Error('This record is not available to your signed-in account.');
    const payload = await decrypt(record);
    if (owner() !== currentOwner) throw Error('Offline account changed while reviewing device attendance.');
    return {
      id: record.id, type: record.type || 'QR_SCAN',
      status: record.status, reason: record.reason || '',
      createdAt: record.createdAt, payload
    };
  }
  async function retryReviewed(operationId) {
    const currentOwner = owner();
    if (!currentOwner) throw Error('Sign in to the correct school account.');
    const record = await byId(operationId);
    if (!record || record.owner !== currentOwner || record.status !== 'REVIEW')
      throw Error('Only a reviewed record belonging to your account can be retried.');
    if (owner() !== currentOwner) throw Error('Offline account changed before retrying attendance.');
    await put({ ...record, status: 'PENDING', reason: null });
    await emit();
    return sync(); // Server still checks revisions, enrollment, and finalized registers.
  }
  function describe(record) {
    const type = record.type || 'QR_SCAN';
    return (type === 'QR_SCAN' ? 'QR scan' : type === 'MANUAL_MARKS' ? 'Manual attendance' : 'Register sign-off') +
      ': ' + (record.status === 'REVIEW' ? 'Needs review' : 'Waiting to sync');
  }
  async function showQueue() {
    await sync();
    let list;
    try { list = (await rows()).sort((a,b) => (a.createdAt||0)-(b.createdAt||0)); }
    catch {
      const message = 'Device queue could not be verified. Sign in to the correct account or retry without clearing browser data.';
      if (window.AppDialog?.alert) await window.AppDialog.alert(message, {title:'Device attendance queue'});
      else window.alert(message);
      return;
    }
    if (!list.length) {
      const message = 'No records in this account’s device outbox. Other offline tools may still have unsent attendance.';
      if (window.AppDialog?.alert) await window.AppDialog.alert(message, {title:'Device attendance queue'});
      else window.alert(message);
      return;
    }
    const dialog = document.createElement('dialog');
    dialog.setAttribute('aria-label', 'Attendance synchronization queue');
    dialog.style.cssText = 'border:1px solid #8193aa;border-radius:16px;padding:22px;max-width:min(94vw,520px);max-height:85vh;overflow:auto;background:Canvas;color:CanvasText;box-shadow:0 12px 40px #0005';
    const title = document.createElement('h2');
    title.textContent = 'Device attendance queue'; title.style.margin = '0 0 6px';
    const hint = document.createElement('p');
    hint.textContent = 'Records stay on this device until the school server confirms them. Resolve earlier conflicts before sending later records.';
    const entries = document.createElement('div');
    for (const record of list.slice(0, 30)) {
      const line = document.createElement('section');
      line.style.cssText = 'padding:12px 0;border-bottom:1px solid #8193aa55';
      const label = document.createElement('strong');
      label.textContent = describe(record);
      const reason = document.createElement('p');
      reason.textContent = record.reason || 'Stored securely on this device.';
      reason.style.margin = '6px 0'; line.append(label, reason);
      if (record.status === 'REVIEW') {
        const retry = document.createElement('button');
        retry.type = 'button'; retry.textContent = 'Retry after review';
        retry.style.cssText = 'border:1px solid currentColor;border-radius:9px;padding:9px 12px;background:Canvas;color:CanvasText;cursor:pointer';
        retry.addEventListener('click', async () => {
          const msg = 'Only retry after reviewing the original record and resolving any finalized-register or attendance conflicts. Keep the device record if unsure.';
          const accept = window.AppDialog?.confirm
            ? await window.AppDialog.confirm(msg, {title:'Retry attendance sync',confirmText:'Retry'})
            : window.confirm(msg);
          if (!accept) return;
          retry.disabled = true;
          dialog.close(); dialog.remove();
          try { await retryReviewed(record.id); await showQueue(); }
          catch (error) {
            if (window.AppDialog?.alert) await window.AppDialog.alert(error.message, {title:'Device attendance queue'});
            else window.alert(error.message);
          }
        });
        line.append(retry);
      }
      entries.append(line);
    }
    const close = document.createElement('button');
    close.type='button'; close.textContent='Close';
    close.style.cssText='margin-top:16px;border:1px solid currentColor;border-radius:9px;padding:9px 16px;background:Canvas;color:CanvasText;cursor:pointer';
    close.addEventListener('click', () => dialog.close());
    dialog.append(title, hint, entries, close);
    dialog.addEventListener('close', () => dialog.remove(), {once:true});
    document.body.append(dialog);
    if (dialog.showModal) dialog.showModal(); else dialog.setAttribute('open','');
  }
  function init() {
    if (!document.body) return;
    // Keep the legacy queue button only on pages that do not load the new
    // accessible, responsive Attendance Sync Center.
    if (!document.querySelector('script[src*="attendance-sync-center.js"]') &&
        !document.getElementById('attendigoOfflineStatus')) {
      const status = document.createElement('button');
      status.id = 'attendigoOfflineStatus';
      status.type = 'button';
      status.style.cssText = 'position:fixed;bottom:12px;right:12px;z-index:9000;border:1px solid currentColor;border-radius:18px;padding:8px 12px;background:Canvas;color:CanvasText;font:600 12px system-ui;box-shadow:0 3px 14px #0002;max-width:70vw';
      status.addEventListener('click', showQueue);
      document.body.append(status);
    }
    emit();
    window.addEventListener('online', sync);
    window.addEventListener('pageshow', sync);
    document.addEventListener('attendigo:portal-ready', sync);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) sync(); });
    setInterval(sync, 30000);
    sync();
  }
  window.AttendigoOffline = { record, enqueueOperation, sync, pending: rows, snapshot, inspect, retryReviewed, showQueue };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
