/* Attendigo typed device outbox: QR scans, manual corrections, and register sign-offs.
 * Legacy scanner records are retained. New payloads are AES-GCM encrypted at rest
 * with a per-account, non-extractable device key. Do not store bearer tokens here. */
(() => {
  'use strict';
  const DB = 'attendigo-device-attendance-v1', RECEIPTS_DB = 'attendigo-sync-receipts-v1';
  const STORE = 'events', KEYS = 'keys', RECEIPTS = 'receipts';
  const userKey = 'schoolAttendance.user';
  const TYPES = new Set(['QR_SCAN', 'MANUAL_MARKS', 'REGISTER_SIGNOFF', 'GATE_OBSERVATION', 'STUDENT_OFFLINE_QR', 'LUNCH_OFFLINE_QR', 'JHS_ECR_ACTIVITY']);
  const encoder = new TextEncoder(), decoder = new TextDecoder();
  const owner = () => {
    try {
      const u = JSON.parse(sessionStorage.getItem(userKey) || '{}');
      if (u.role === 'STUDENT' && u.schoolId && u.studentAccountId) return String(u.schoolId) + ':' + String(u.studentAccountId);
      if (u.schoolId && u.userId) return String(u.schoolId) + ':' + String(u.userId);
    } catch {}
    try {
      const claims = window.AttendigoInlineOffline?.getContext?.()?.claims;
      // This selects a queue owner, not permission to capture or upload. The
      // offline runtime verifies its context with server-adjusted time; a raw
      // device-clock comparison here can hide a still-authorized device queue.
      // New captures reauthorize below, and uploads verify the live session.
      if (claims?.schoolId && claims?.accountId) {
        return String(claims.schoolId) + ':' + String(claims.accountId);
      }
    } catch {}
    return null;
  };
  const diagnostics = {
    outboxReady: null,
    receiptsReady: null,
    retryRecoveries: 0,
    lastErrorStage: null,
    lastErrorName: null,
    lastErrorMessage: null,
    lastErrorAt: null,
    persistentStorage: null,
    cancelledCount: 0
  };
  const pause = ms => typeof setTimeout === 'function' ? new Promise(r => setTimeout(r, ms)) : Promise.resolve();
  function isTransientIdbError(error) {
    if (!error) return false;
    const name = String(error.name || '');
    if (name === 'ConstraintError' || name === 'QuotaExceededError' || name === 'VersionError') return false;
    const msg = String(error.message || '');
    return name === 'AbortError' || name === 'InvalidStateError' || name === 'UnknownError' ||
      /connection.*lost|database.*closing|transaction.*aborted|indexed database server/i.test(msg);
  }
  function recordDiagError(stage, error) {
    diagnostics.lastErrorStage = stage;
    diagnostics.lastErrorName = String(error?.name || 'Error');
    diagnostics.lastErrorMessage = String(error?.message || 'Storage error').slice(0, 180);
    diagnostics.lastErrorAt = new Date().toISOString();
  }
  async function withIdbRetry(stage, work) {
    let lastError;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const result = await work();
        if (attempt > 0) diagnostics.retryRecoveries += 1;
        return result;
      } catch (error) {
        lastError = error;
        if (!isTransientIdbError(error) || attempt === 2) {
          recordDiagError(stage, error);
          throw error;
        }
        await pause(60 * (attempt + 1));
      }
    }
    throw lastError;
  }
  const open = () => new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 2);
    req.onupgradeneeded = () => {
      const db = req.result;
      const store = db.objectStoreNames.contains(STORE) ? req.transaction.objectStore(STORE)
        : db.createObjectStore(STORE, { keyPath: 'id' });
      if (!store.indexNames.contains('owner')) store.createIndex('owner', 'owner', { unique: false });
      if (!db.objectStoreNames.contains(KEYS)) db.createObjectStore(KEYS, { keyPath: 'id' });
    };
    req.onblocked = () => reject(Object.assign(Error('Device storage is busy in another tab.'), { name: 'AbortError' }));
    req.onsuccess = () => {
      const db = req.result;
      try { db.onversionchange = () => { try { db.close(); } catch {} }; } catch {}
      diagnostics.outboxReady = true;
      resolve(db);
    };
    req.onerror = () => {
      diagnostics.outboxReady = false;
      reject(req.error || Error('Device storage unavailable'));
    };
  });
  const openReceiptsDb = () => new Promise((resolve, reject) => {
    const req = indexedDB.open(RECEIPTS_DB, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(RECEIPTS)) {
        const rStore = db.createObjectStore(RECEIPTS, { keyPath: 'id' });
        rStore.createIndex('owner', 'owner', { unique: false });
      }
    };
    req.onblocked = () => reject(Object.assign(Error('Receipts storage is busy in another tab.'), { name: 'AbortError' }));
    req.onsuccess = () => {
      const db = req.result;
      try { db.onversionchange = () => { try { db.close(); } catch {} }; } catch {}
      diagnostics.receiptsReady = true;
      resolve(db);
    };
    req.onerror = () => {
      diagnostics.receiptsReady = false;
      reject(req.error || Error('Receipts storage unavailable'));
    };
  });
  async function transaction(storeName, mode, action) {
    return withIdbRetry('outbox:' + storeName + ':' + mode, async () => {
      const db = await open();
      try {
        return await new Promise((resolve, reject) => {
          const tx = db.transaction(storeName, mode), store = tx.objectStore(storeName);
          let value, innerError;
          tx.oncomplete = () => resolve(value);
          tx.onerror = () => reject(innerError || tx.error || Error('Offline storage failed'));
          tx.onabort = () => reject(innerError || tx.error || Object.assign(Error('Offline storage aborted'), { name: 'AbortError' }));
          try { action(store, result => { value = result; }); }
          catch (e) { innerError = e; try { tx.abort(); } catch {} reject(e); }
        });
      } finally { try { db.close(); } catch {} }
    });
  }
  const put = record => transaction(STORE, 'readwrite', store => store.put(record));
  const add = record => transaction(STORE, 'readwrite', store => store.add(record));
  const remove = id => transaction(STORE, 'readwrite', store => store.delete(id));
  const byId = id => transaction(STORE, 'readonly', (store, done) => {
    const req = store.get(id);
    req.onsuccess = () => done(req.result || null);
  });
  async function saveReceipt(entry, required = false) {
    try {
      const db = await openReceiptsDb();
      try {
        if (db.objectStoreNames && !db.objectStoreNames.contains(RECEIPTS)) throw Error('Receipts storage unavailable.');
        await new Promise((resolve, reject) => {
          const tx = db.transaction(RECEIPTS, 'readwrite');
          tx.oncomplete = resolve;
          tx.onerror = () => reject(tx.error);
          tx.onabort = () => reject(tx.error || Error('Receipt write aborted'));
          tx.objectStore(RECEIPTS).put(entry);
        });
      } finally { db.close(); }
    } catch (error) {
      recordDiagError('receipts:write', error);
      if (required) throw error;
    }
  }
  async function readReceipts(id) {
    if (!id) return [];
    try {
      const db = await openReceiptsDb();
      try {
        if (db.objectStoreNames && !db.objectStoreNames.contains(RECEIPTS)) return [];
        return await new Promise((resolve, reject) => {
          const tx = db.transaction(RECEIPTS, 'readonly');
          let rowsOut = [];
          tx.oncomplete = () => resolve(rowsOut);
          tx.onerror = () => reject(tx.error);
          tx.onabort = () => resolve([]);
          const req = tx.objectStore(RECEIPTS).index('owner').getAll(id);
          req.onsuccess = () => { rowsOut = req.result || []; };
        });
      } finally { db.close(); }
    } catch { return []; }
  }
  async function rows(id = owner()) {
    if (!id || owner() !== id) throw Error('Sign in to the correct school account to check device attendance.');
    const result = await transaction(STORE, 'readonly', (store, done) => {
      const req = store.index('owner').getAll(id);
      req.onsuccess = () => done(req.result || []);
    });
    if (owner() !== id) throw Error('Offline account changed while reading device attendance.');
    return result;
  }
  async function rowsForVerifiedOwner(id) {
    if (!id) throw Error('Verified offline account identity is required.');
    return transaction(STORE, 'readonly', (store, done) => {
      const req = store.index('owner').getAll(id);
      req.onsuccess = () => done(req.result || []);
    });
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
  let lastConfirmedAt = null, syncMessage = '', syncOwner = null;
  // Only operation counts and times. A missing journal never invalidates a queue or a receipt.
  const attempts = new Map();
  function history(id) {
    if (!id) return [];
    try {
      const entries=JSON.parse(localStorage.getItem('attendigo.sync.times.v1.'+id)||'[]');
      if(Array.isArray(entries)&&entries.length) return entries.slice(0,10);
    } catch {}
    return attempts.get(id)||[];
  }
  function saveHistory(id, entries) {
    attempts.set(id,entries);
    try { localStorage.setItem('attendigo.sync.times.v1.'+id,JSON.stringify(entries)); } catch {}
  }
  let progress=null;
  function details(id){
    const log=history(id);
    return {attemptLog:log,lastAttemptAt:log[0]?.at||null,retryAfter:retryWindows.get(id)?.until||null,
      progress:id===syncOwner && syncing ? progress : null,renew:log[0]?.status==='Sign in again'};
  }
  function acknowledgedOne() {
    if(progress){progress.confirmed++;
      if(progress.confirmed%10===0)void emit().catch(()=>{});
    }
  }
  async function verifiedOwner(id){
    // WebKit can briefly report online while the school transport is still
    // recovering. Retry only the read-only identity check, never an auth denial.
    let response;
    for (let attempt = 0; attempt < 3; attempt++) {
      if (owner() !== id) throw Error('The active school account does not own these device records.');
      try {
        response = await fetch('/api/auth/me',{credentials:'same-origin',cache:'no-store',signal:globalThis.AbortSignal?.timeout?.(15000)});
      } catch (error) {
        if (attempt === 2) {
          deferUpload(id);
          throw Error(syncMessage);
        }
        await pause(350 * (attempt + 1));
        continue;
      }
      if (transientStatus(response.status)) {
        if (attempt === 2 || response.status === 429 || response.headers?.get('Retry-After')) {
          deferUpload(id, response);
          throw Error(syncMessage);
        }
        await pause(350 * (attempt + 1));
        continue;
      }
      break;
    }
    if(!response?.ok){throw Object.assign(Error('Sign in to the same school account to synchronize.'),{renew:true});}
    const u=(await response.json()).user;
    const accountId = u?.role === 'STUDENT' ? (u.studentAccountId || u.userId) : u?.userId;
    if(!u||u.mustChangePassword||String(u.schoolId)+':'+String(accountId)!==id||u.role==='PARENT')throw Error('The active school account does not own these device records.');
    return u;
  }
  async function snapshot() {
    const id = owner();
    const pending = await rows(id);
    const receipts = await readReceipts(id);
    const persistedConfirmedAt = receipts.reduce((latest, r) => (
      r?.confirmedAt && (!latest || r.confirmedAt > latest) ? r.confirmedAt : latest
    ), id===syncOwner?lastConfirmedAt:null);
    if(owner()!==id)throw Error('Account changed. Reopen synchronization for the current account.');
    const counts = Object.fromEntries([...TYPES].map(type => [type, 0]));
    for (const row of pending) {
      const type = row.type || 'QR_SCAN';
      if (Object.hasOwn(counts, type)) counts[type] += 1;
    }
    return {
      pending: pending.length,
      needsReview: pending.filter(row => row.status === 'REVIEW').length,
      waiting: pending.filter(row => row.status === 'PENDING').length,
      confirmedCount: receipts.length,
      byType: counts,
      lastConfirmedAt: persistedConfirmedAt,
      ...details(id),
      recent:receipts.sort((a,b)=>String(b.confirmedAt).localeCompare(String(a.confirmedAt))).slice(0,20)
        .map(({type,status,confirmedAt})=>({type,status,confirmedAt})),
      syncMessage:id===syncOwner?syncMessage:'',
      syncing:id===syncOwner&&syncing,
      online: navigator.onLine
    };
  }
  async function emit() {
    const id = owner();
    if (!id) {
      const el = document.getElementById('attendigoOfflineStatus');
      if (el) { el.hidden = true; el.style.display = 'none'; }
      window.dispatchEvent(new CustomEvent('attendigo-offline-status', {
        detail: {
          pending: 0, waiting: 0, needsReview: 0,
          byType: Object.fromEntries([...TYPES].map(type => [type, 0])),
          awaitingSession: true, storageUnavailable: false,
          lastConfirmedAt:null, syncMessage: '', syncing:false, online: navigator.onLine
        }
      }));
      return;
    }
    let pending;
    try { pending = await rows(id); }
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
          storageError: String(error?.name || 'Error') + ': ' + String(error?.message || 'Storage error').slice(0, 120),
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
        ? pending.length + ' saved on this device' + (review ? ' · ' + review + ' need authorized review' : ' · waiting to synchronize')
        : 'Device queue clear';
      el.title = pending.length ? 'Device records are not fully synchronized. Open to review details.'
        : 'No pending device records for this signed-in account.';
    }
    window.dispatchEvent(new CustomEvent('attendigo-offline-status', {
      detail: {
        pending: pending.length, needsReview: review,
        waiting: pending.filter(row => row.status === 'PENDING').length,
        byType: Object.fromEntries([...TYPES].map(type => [type,
          pending.filter(row => (row.type || 'QR_SCAN') === type).length])),
        ...details(id),lastConfirmedAt:id===syncOwner?lastConfirmedAt:null, syncMessage:id===syncOwner?syncMessage:'', syncing:id===syncOwner&&syncing, online: navigator.onLine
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
  const MAX_AUTO_RETRIES = 6;
  const transientStatus = status => status === 408 || status === 425 || status === 429 || status >= 500;
  function classifyFailure(status, code) {
    if (status === 401 || status === 403 || status === 428) return 'AUTH_REQUIRED';
    if (transientStatus(status)) return 'TEMPORARY';
    if (code === 'STALE_MANUAL_MARK' || code === 'OPERATION_ID_CONFLICT' || code === 'REVISION_CONFLICT') return 'REVISION_CONFLICT';
    if (code === 'INCOMPLETE_ATTENDANCE') return 'INCOMPLETE_ATTENDANCE';
    return 'POLICY_CONFLICT';
  }
  function deferUpload(id, response) {
    const attempt = Math.min((retryWindows.get(id)?.attempt || 0) + 1, 8);
    const paused = attempt >= MAX_AUTO_RETRIES;
    const base = Math.min(300000, 15000 * 2 ** (attempt - 1));
    const raw = response?.headers?.get('Retry-After');
    const seconds = raw != null && /^\d+$/.test(raw) ? Number(raw) * 1000 : NaN;
    const date = raw ? Date.parse(raw) - Date.now() : NaN;
    const requested = Number.isFinite(seconds) ? seconds : Number.isFinite(date) ? date : 0;
    // Honor reasonable server-directed delays; cap malformed/extreme values.
    const delay = paused
      ? 3600000
      : Math.max(base + Math.floor(Math.random() * base / 4), Math.min(3600000, Math.max(0, requested)));
    retryWindows.set(id, { attempt, paused, until: Date.now() + delay });
    syncMessage = paused
      ? 'School server remained temporarily unavailable after multiple attempts. Automatic retry paused — tap Reconnect & Sync when ready.'
      : 'School server temporarily unavailable or busy. Queued records retained for automatic retry.';
  }
  // Web Locks coordinate all same-origin tabs/PWA windows where supported.
  // Older browsers retain the existing per-window guard and server revalidation;
  // this is not a substitute for authoritative server idempotency.
  async function sync(options = {}) {
    const id = owner();
    if (!id || !navigator.onLine || syncing) return { confirmations: {} };
    if (options && options.manual === true) retryWindows.delete(id);
    const win = retryWindows.get(id);
    if ((win?.until || 0) > Date.now()) {
      return {
        confirmations: {},
        paused: Boolean(win?.paused),
        message: win?.paused
          ? 'Automatic retry paused after repeated temporary server errors. Tap Reconnect & Sync to retry.'
          : 'Waiting for safe automatic retry. Queued records retained.'
      };
    }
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
  // Ensure attendance marks and scans always sync before dependent register finalization,
  // while preserving FIFO createdAt ordering within each dependency tier.
  function orderForSync(list) {
    const rank = r => (r.type || 'QR_SCAN') === 'REGISTER_SIGNOFF' ? 2 : 1;
    return [...list].sort((a, b) => {
      const dr = rank(a) - rank(b);
      return dr !== 0 ? dr : (a.createdAt || 0) - (b.createdAt || 0);
    });
  }
  async function receiptPayloadHash(type, body) {
    const { grantPayload, grantSignature, tokenPayload, tokenSignature } = body;
    const payload = type === 'STUDENT_OFFLINE_QR'
      ? { grantPayload, grantSignature, tokenPayload, tokenSignature }
      : type === 'LUNCH_OFFLINE_QR'
      ? [body.operationId, body.challengeId, body.token, body.capturedAtDevice, body.location ?? null,
        body.expectedSchoolId, body.expectedStaffUserId, body.proof]
      : [body.year, body.grade, body.section, body.subject, body.dept, body.subjectId ?? null,
        Number(body.term), body.policyVersion ?? null, body.revision, body.activity];
    const bytes = await crypto.subtle.digest('SHA-256', encoder.encode(JSON.stringify(payload)));
    return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
  }
  function matchesReceipt(receipt, record, type, expectedHash) {
    return typeof receipt?.receiptId === 'string' && receipt.receiptId.length > 0 &&
      receipt.operationId === record.id && receipt.operationType === type &&
      String(receipt.schoolId) + ':' + String(receipt.accountId) === record.owner &&
      receipt.payloadSha256 === expectedHash &&
      (type === 'LUNCH_OFFLINE_QR'
        ? ['REVIEW_REQUIRED', 'DUPLICATE'].includes(receipt.outcome)
        : receipt.outcome === 'ACCEPTED' || (type === 'STUDENT_OFFLINE_QR' && receipt.outcome === 'DUPLICATE'));
  }
  async function recordReceiptAttempt(record) {
    // Another tab may have confirmed and deleted this record while a request failed.
    await transaction(STORE, 'readwrite', store => {
      const req = store.get(record.id);
      req.onsuccess = () => {
        const current = req.result;
        if (current?.owner === record.owner && current.status === 'PENDING') {
          store.put({ ...current, attempts: (Number(current.attempts) || 0) + 1 });
        }
      };
    });
  }
  async function syncOwned(id) {
    const confirmations = {};
    if (syncing || !navigator.onLine || !id || owner() !== id) return { confirmations };
    const ownerHeaders={'X-Attendigo-Queue-Owner':id};
    if(syncOwner!==id)lastConfirmedAt=null;
    syncOwner=id;
    progress=null;
    syncing = true;
    syncMessage='Checking school server…';
    try {
      const initial=await rows(id);
      if(!initial.length){syncMessage='No queued operations for this account.';return {confirmations};}
      progress={at:new Date().toISOString(),total:initial.length,confirmed:0,status:'Confirmation pending'};
      saveHistory(id,[progress,...history(id).slice(0,9)]);
      await emit();
      if (owner() !== id) return { confirmations };
      const authUser = await verifiedOwner(id);
      if (owner() !== id) return { confirmations };
      let hasMore = true;
      let batchLoops = 0;
      const blockedClassKeys = new Set();
      const skippedReviewIds = new Set();
      const syncedClassKeys = new Set();
      while (hasMore && batchLoops < 20) {
        batchLoops += 1;
        if (owner() !== id) break;
        const allOwned = orderForSync(await rows(id));
        const records = allOwned.filter(r => !skippedReviewIds.has(r.id)).slice(0, 50);
        hasMore = false;
        let madeProgress = false, examined = 0;
        for (const rawRecord of records) {
          examined++;
          let record = rawRecord;
          const type = record.type || 'QR_SCAN';
          if (record.owner !== owner() || owner() !== id) break;
          if (authUser?.role === 'STUDENT' && type !== 'STUDENT_OFFLINE_QR') continue;
          if (authUser?.role !== 'STUDENT' && type === 'STUDENT_OFFLINE_QR') continue;
          if (type === 'LUNCH_OFFLINE_QR' && !['TEACHER', 'DEPARTMENT_HEAD', 'SCHOOL_ADMIN'].includes(authUser?.role)) continue;

          let payload;
          const classKeyOf = p => {
            if (p && p.periodId && (p.date || p.schoolDate)) return `${p.periodId}|${p.date || p.schoolDate}`;
            if (p && p.year && p.grade && p.section && p.dept && p.term != null) {
              return `ecr|${p.year}|${p.grade}|${p.section}|${p.dept}|${p.subjectId || p.subject || ''}|${p.term}`;
            }
            return null;
          };
          // Re-evaluate a dependent REGISTER_SIGNOFF that was previously paused only
          // for incomplete attendance once its class marks have just synchronized.
          if (record.status === 'REVIEW') {
            const isDependentIncomplete = type === 'REGISTER_SIGNOFF' && (
              record.errorCode === 'INCOMPLETE_ATTENDANCE' ||
              record.failureCategory === 'INCOMPLETE_ATTENDANCE' ||
              /Finish syncing every learner|incomplete/i.test(String(record.reason || ''))
            );
            try {
              const candidatePayload = await decrypt(record);
              const classKey = classKeyOf(candidatePayload);
              if (isDependentIncomplete && classKey && syncedClassKeys.has(classKey) && !blockedClassKeys.has(classKey)) {
                record = { ...record, status: 'PENDING', reason: null, errorCode: null, failureCategory: null };
                await put(record);
                payload = candidatePayload;
              } else {
                // Scope the barrier to this class register so unrelated classes or gate scans still sync.
                if (classKey) blockedClassKeys.add(classKey);
                skippedReviewIds.add(record.id);
                continue;
              }
            } catch {
              // Corrupt record cannot be mapped to a class key; preserve barrier for safety.
              madeProgress = false;
              break;
            }
          }
          if (record.status !== 'PENDING') continue;
          if (!payload) {
            try { payload = await decrypt(record); }
            catch (error) {
              await put({ ...record, status: 'REVIEW', failureCategory: 'STORAGE_CORRUPT', reason: String(error.message).slice(0, 250) });
              madeProgress = false;
              break; // A damaged earlier event blocks later sign-offs until reviewed.
            }
          }
          const recClassKey = classKeyOf(payload);
          if (recClassKey && blockedClassKeys.has(recClassKey)) {
            skippedReviewIds.add(record.id);
            continue;
          }
          if(owner()!==id)break;
          const endpoint = type === 'QR_SCAN' ? '/api/sync/events'
            : type === 'MANUAL_MARKS' ? '/api/manual-attendance/sync'
            : type === 'GATE_OBSERVATION' ? '/api/gate/offline/reconcile'
            : type === 'STUDENT_OFFLINE_QR' ? '/api/class-qr/offline-check-in'
            : type === 'LUNCH_OFFLINE_QR' ? '/api/staff-attendance/lunch/offline-redeem'
            : type === 'JHS_ECR_ACTIVITY' ? '/api/jhs-ecr/record'
            : '/api/manual-attendance/finalization';
          const body = type === 'QR_SCAN' ? { events: [payload] }
            : type === 'GATE_OBSERVATION' ? { events: [payload] }
            : type === 'STUDENT_OFFLINE_QR' ? { ...payload, operationId: record.id }
            : type === 'LUNCH_OFFLINE_QR' ? { ...payload, operationId: record.id }
            : type === 'JHS_ECR_ACTIVITY' ? { ...payload, submit: false, offlineDraft: true, operationId: record.id }
            : type === 'REGISTER_SIGNOFF' ? { ...payload, operationId: record.id } : payload;
          const requiresReceipt = type === 'STUDENT_OFFLINE_QR' || type === 'LUNCH_OFFLINE_QR' || type === 'JHS_ECR_ACTIVITY';
          try {
            const expectedHash = requiresReceipt ? await receiptPayloadHash(type, body) : null;
            if (owner() !== id) break;
            if (requiresReceipt && (Number(record.attempts) || 0) > 0) {
              const receiptRes = await fetch('/api/offline/receipts/' + encodeURIComponent(record.id), {
                credentials: 'same-origin', cache: 'no-store', headers: ownerHeaders,
                signal: globalThis.AbortSignal?.timeout?.(15000)
              });
              if ([401, 403, 428].includes(receiptRes.status)) {
                syncMessage = 'School session or permissions need verification. Queued records retained.';
                madeProgress = false;
                break;
              }
              if (transientStatus(receiptRes.status)) {
                deferUpload(id, receiptRes);
                madeProgress = false;
                break;
              }
              if (receiptRes.ok) {
                const receiptData = await receiptRes.json().catch(() => ({}));
                const receipt = receiptData.receipt;
                if (receiptData.confirmed === true && matchesReceipt(receipt, record, type, expectedHash) && owner() === id) {
                  const confirmedAt = new Date().toISOString();
                  await saveReceipt({
                    id: record.id, owner: id, type, status: receipt.outcome,
                    receiptId: receipt.receiptId, confirmedAt
                  }, true);
                  if (owner() !== id) break;
                  await remove(record.id);
                  lastConfirmedAt = confirmedAt; acknowledgedOne();
                  retryWindows.delete(id);
                  madeProgress = true;
                  syncMessage = type === 'JHS_ECR_ACTIVITY'
                    ? 'Confirmed by the server · Academic draft previously synchronized (not submitted).'
                    : type === 'LUNCH_OFFLINE_QR'
                    ? 'Lunch scan received by the school server. Check My Attendance for its review status.'
                    : 'Confirmed by the server · Attendance previously synchronized.';
                  confirmations[record.id] = { status: receipt.outcome, result: receiptData };
                  continue;
                }
              }
            }
            if (owner() !== id) break;
            const response = await fetch(endpoint, {
              method: 'POST', credentials:'same-origin', cache: 'no-store',
              signal: globalThis.AbortSignal?.timeout?.(15000),
              headers: { ...ownerHeaders, 'Content-Type': 'application/json' },
              body: JSON.stringify(body)
            });
            const data = await response.json().catch(() => ({}));
            const captureDenied = type === 'LUNCH_OFFLINE_QR' && response.status === 403 &&
              ['INVALID_CAPTURE_PROOF', 'CAPTURE_SESSION_REVOKED', 'DEPARTMENT_MISMATCH', 'INVALID_LUNCH_QR'].includes(data.code);
            if (response.status === 401 || (response.status === 403 && !captureDenied) || response.status===428){progress.renew=true;syncMessage='School session or permissions need verification. Queued records retained.';madeProgress=false;break;}
            if (transientStatus(response.status)) {
              if (requiresReceipt) await recordReceiptAttempt(record);
              deferUpload(id, response);
              madeProgress = false;
              break;
            }
            const item = (type === 'QR_SCAN' || type === 'GATE_OBSERVATION') ? data.results?.[0] : null;
            let acknowledged = response.ok && (
              type === 'QR_SCAN' ? (item?.eventId === record.id && ['ACCEPTED', 'ALREADY_SYNCED', 'DUPLICATE'].includes(item.status)) :
              type === 'GATE_OBSERVATION' ? (item?.eventId === record.id && ((item.officialAttendance === true && item.status === 'GATE_RECORDED') || (item.officialAttendance === false && ['REVIEW_REQUIRED', 'INVALID_BADGE', 'ALREADY_RECEIVED'].includes(item.status)))) :
              requiresReceipt ? matchesReceipt(data.receipt, record, type, expectedHash) :
              type === 'MANUAL_MARKS' ? data.saved === payload.marks?.length :
              data.finalized === (payload.action === 'FINALIZE')
            );
            if (acknowledged && type === 'MANUAL_MARKS') {
              // Ack only when the authoritative register confirms all statuses AND notes.
              const query = new URLSearchParams({periodId: payload.periodId, date: payload.date});
              const verified = await fetch('/api/manual-attendance?' + query, {
                credentials:'same-origin', cache: 'no-store', headers: ownerHeaders
              });
              if (verified.status === 401 || verified.status === 403) { progress.renew=true;madeProgress = false; break; }
              if (transientStatus(verified.status)) { deferUpload(id, verified); madeProgress = false; break; }
              if (!verified.ok) { madeProgress = false; break; }
              const remote = await verified.json();
              const marks = new Map((remote.marks || []).map(m => [m.studentId, m]));
              acknowledged = payload.marks.every(m => marks.get(m.studentId)?.status === m.status &&
                String(marks.get(m.studentId)?.note || '').trim() === String(m.note || '').trim());
            }
            if (owner()!==id) { madeProgress = false; break; }
            if (acknowledged) {
              const confirmedAt = new Date().toISOString();
              const statusValue = requiresReceipt ? data.receipt.outcome
                : (type === 'QR_SCAN' || type === 'GATE_OBSERVATION') ? item.status : (data.outcome || 'ACCEPTED');
              await saveReceipt({
                id: record.id, owner: id, type, status: statusValue,
                receiptId: requiresReceipt ? data.receipt.receiptId : (data.receiptId || null), confirmedAt
              }, requiresReceipt);
              if (owner() !== id) break;
              await remove(record.id);
              lastConfirmedAt = confirmedAt; acknowledgedOne();
              retryWindows.delete(id);
              madeProgress = true;
              if ((type === 'MANUAL_MARKS' || type === 'QR_SCAN') && recClassKey) {
                syncedClassKeys.add(recClassKey);
              }
              syncMessage = type === 'GATE_OBSERVATION'
                ? (item?.status === 'GATE_RECORDED' ? 'School server recorded verified gate attendance.' + (item.autoDtr?.status === 'AUTO_RECORDED' ? ' DTR slot recorded.' : item.autoDtr?.status === 'REVIEW_REQUIRED' ? ' DTR requires review.' : '') : 'School server received gate observation for authorized review; no attendance recorded.')
                : type === 'JHS_ECR_ACTIVITY'
                ? 'Confirmed by the server · Academic draft synchronized (not submitted).'
                : type === 'LUNCH_OFFLINE_QR'
                ? 'Lunch scan received by the school server. Check My Attendance for its review status.'
                : 'School server confirmed attendance.';
              confirmations[record.id] = { status: statusValue, result: data };
            } else if (response.ok && type === 'QR_SCAN' && item?.eventId === record.id && item.status === 'REJECTED') {
              await put({
                ...record, status: 'REVIEW', failureCategory: 'POLICY_CONFLICT', errorCode: item.code || null,
                reason: String(item.reason || 'Scan rejected by server').slice(0, 250)
              });
              if (recClassKey) blockedClassKeys.add(recClassKey);
              skippedReviewIds.add(record.id);
              continue;
            } else if (response.status === 409 || (response.status >= 400 && response.status < 500)) {
              await put({
                ...record, status: 'REVIEW',
                failureCategory: captureDenied ? 'POLICY_CONFLICT' : classifyFailure(response.status, data.code || null),
                errorCode: data.code || null,
                reason: String(data.error || item?.reason || 'Needs authorized review').slice(0, 250)
              });
              if (recClassKey) blockedClassKeys.add(recClassKey);
              skippedReviewIds.add(record.id);
              continue;
            } else if (!response.ok) {
              madeProgress = false;
              break; // Keep queued for retry after temporary server failure.
            } else {
              if (requiresReceipt) {
                await recordReceiptAttempt(record);
                deferUpload(id);
              }
              madeProgress = false;
              break; // Incomplete or unverifiable acknowledgment: never discard.
            }
          } catch {
            if (requiresReceipt) { try { await recordReceiptAttempt(record); } catch {} }
            deferUpload(id);
            madeProgress = false;
            break;
          } // Network/storage failure: preserve the queued payload.
        }
        // A full page of known review barriers must not starve unrelated
        // events behind it. Never cross a damaged record or a failed upload.
        if (records.length === 50 && examined === records.length &&
            (madeProgress || records.every(r=>skippedReviewIds.has(r.id)))) hasMore = true;
      }
      if(syncMessage==='Checking school server…')syncMessage='Records awaiting school confirmation or review remain on this device.';
    } catch(error){if(progress&&error.renew)progress.renew=true;syncMessage=error.message||'School server unavailable. Queued records retained.';}
    finally {
      if(progress){
        progress.status=progress.renew?'Sign in again':retryWindows.has(id)?'Retry needed':
          progress.confirmed===progress.total?'Received by server':'Check remaining records';
        saveHistory(id,[progress,...history(id).filter(row=>row.at!==progress.at).slice(0,9)]);
      }
      syncing = false; await emit();
    }
    return { confirmations, message:syncMessage };
  }
  // Enqueue directly from the verified offline dashboard shell when a
  // cryptographically verified ECDSA lease is active (even across cold restarts
  // where sessionStorage is empty). IndexedDB commit is awaited before returning.
  async function assertCurrentCaptureScope(claims) {
    const current = await window.AttendigoOfflineAuthorizationStore?.authorize?.(claims.role);
    const fields = ['schoolId', 'accountId', 'role', 'departmentId', 'epoch', 'device'];
    if (!current || fields.some(field => (current[field] ?? null) !== (claims[field] ?? null))) {
      throw Error('Offline authorization changed or expired. Reopen your account before saving a scan.');
    }
    const activeOwner = owner();
    if (activeOwner && activeOwner !== String(claims.schoolId) + ':' + String(claims.accountId)) {
      throw Error('The active account does not own this offline scan.');
    }
    return current;
  }
  function sameCapturePayload(type, first, second) {
    if (type !== 'STUDENT_OFFLINE_QR') return JSON.stringify(first) === JSON.stringify(second);
    return ['grantPayload', 'grantSignature', 'tokenPayload', 'tokenSignature',
      'expectedStudentAccountId', 'expectedSchoolId'].every(key => first?.[key] === second?.[key]);
  }
  async function studentCaptureId(id, payload) {
    const hash = await receiptPayloadHash('STUDENT_OFFLINE_QR', payload);
    const bytes = await crypto.subtle.digest('SHA-256', encoder.encode(JSON.stringify([id, hash])));
    return 'student-qr:' + Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
  }
  async function enqueueForVerifiedClaims(claims, { type, operationId, payload }) {
    if (!claims?.schoolId || !claims?.accountId || !claims?.role) {
      throw Error('Verified offline authorization is required.');
    }
    if (!TYPES.has(type) || typeof operationId !== 'string' || !operationId || !payload || typeof payload !== 'object') {
      throw Error('Invalid attendance synchronization operation.');
    }
    if (claims.role === 'STUDENT' && type !== 'STUDENT_OFFLINE_QR') throw Error('Operation not permitted for student role.');
    if (claims.role === 'GATE_KEEPER' && type !== 'GATE_OBSERVATION' && type !== 'QR_SCAN') throw Error('Operation not permitted for gatekeeper role.');
    if (type === 'LUNCH_OFFLINE_QR' && !['TEACHER', 'DEPARTMENT_HEAD', 'SCHOOL_ADMIN'].includes(claims.role)) {
      throw Error('Lunch scans are available only to authorized school staff.');
    }
    if (['PARENT', 'DEPARTMENT_HEAD', 'SCHOOL_ADMIN', 'PRINCIPAL'].includes(claims.role) && type !== 'LUNCH_OFFLINE_QR') {
      throw Error('Offline attendance mutations are not permitted for read-only roles.');
    }
    if (!['TEACHER', 'GATE_KEEPER', 'STUDENT', 'DEPARTMENT_HEAD', 'SCHOOL_ADMIN'].includes(claims.role)) {
      throw Error('Offline attendance mutations are not permitted for this role.');
    }
    await assertCurrentCaptureScope(claims);
    const id = String(claims.schoolId) + ':' + String(claims.accountId);
    if (type === 'STUDENT_OFFLINE_QR' && (payload.expectedSchoolId !== claims.schoolId || payload.expectedStudentAccountId !== claims.accountId)) {
      throw Error('The class QR scan belongs to another account.');
    }
    if (type === 'LUNCH_OFFLINE_QR' && (!payload.proof || payload.operationId !== operationId ||
        payload.expectedSchoolId !== claims.schoolId || payload.expectedStaffUserId !== claims.accountId)) {
      throw Error('A signed lunch capture for this staff account is required.');
    }
    const current = await rowsForVerifiedOwner(id);
    // Retain legacy IDs and the original time when a scan was already saved.
    // Same signed student token uses a stable scoped key for atomic cross-tab
    // deduplication, including after a cold browser restart.
    for (const existingRec of current) {
      if ((existingRec.type || 'QR_SCAN') !== type) continue;
      if (type !== 'STUDENT_OFFLINE_QR' && existingRec.status !== 'PENDING') continue;
      let existing;
      try { existing = await decrypt(existingRec); } catch { continue; }
      if (sameCapturePayload(type, existing, payload)) {
        await assertCurrentCaptureScope(claims);
        return { operationId: existingRec.id, status: existingRec.status, committed: true, deduplicated: true };
      }
    }
    if (type === 'STUDENT_OFFLINE_QR') operationId = await studentCaptureId(id, payload);
    const stored = await byId(operationId);
    if (stored && stored.owner !== id) throw Error('Operation ID belongs to another account.');
    if (stored) {
      if ((stored.type || 'QR_SCAN') !== type || !sameCapturePayload(type, await decrypt(stored), payload)) {
        throw Error('Operation ID was reused for different attendance data.');
      }
      await assertCurrentCaptureScope(claims);
      return { operationId, status: stored.status, committed: true, deduplicated: true };
    }
    const encrypted = await encrypt(id, payload);
    const createdAt = Math.max(Date.now(), ...current.map(r => Number(r.createdAt) || 0), 0) + 1;
    await assertCurrentCaptureScope(claims);
    try {
      await add({ id: operationId, owner: id, type, encrypted, status: 'PENDING', attempts: 0, createdAt });
    } catch (error) {
      const winner = await byId(operationId);
      if (!winner) throw error;
      if (winner.owner !== id) throw Error('Operation ID belongs to another account.');
      if ((winner.type || 'QR_SCAN') !== type || !sameCapturePayload(type, await decrypt(winner), payload)) {
        throw Error('Operation ID was reused for different attendance data.');
      }
      await assertCurrentCaptureScope(claims);
      return { operationId, status: winner.status, committed: true, deduplicated: true };
    }
    // A sign-out during the write leaves the original encrypted record intact
    // for its owner but must not display a success in a different account.
    const verified = await byId(operationId);
    if (!verified || verified.owner !== id) throw Error('Could not verify committed device storage.');
    await assertCurrentCaptureScope(claims);
    void registerBackgroundSync();
    if (owner() === id) void emit();
    return { operationId, status: 'PENDING', committed: true };
  }
  async function snapshotForVerifiedClaims(claims) {
    if (!claims?.schoolId || !claims?.accountId) throw Error('Verified offline authorization is required.');
    const id = String(claims.schoolId) + ':' + String(claims.accountId);
    const pending = await rowsForVerifiedOwner(id);
    const receipts = await readReceipts(id);
    const counts = Object.fromEntries([...TYPES].map(type => [type, 0]));
    for (const row of pending) {
      const type = row.type || 'QR_SCAN';
      if (Object.hasOwn(counts, type)) counts[type] += 1;
    }
    const persistedConfirmedAt = receipts.reduce((latest, r) => (
      r?.confirmedAt && (!latest || r.confirmedAt > latest) ? r.confirmedAt : latest
    ), null);
    const win = retryWindows.get(id);
    return {
      pending: pending.length,
      waiting: pending.filter(r => r.status === 'PENDING').length,
      needsReview: pending.filter(r => r.status === 'REVIEW').length,
      confirmedCount: receipts.length,
      lastConfirmedAt: persistedConfirmedAt,
      byType: counts,
      pausedCount: pending.filter(r => r.status === 'PENDING' && (r.paused || win?.paused)).length,
      backoffActive: Boolean((win?.until || 0) > Date.now()),
      retryAttempts: Number(win?.attempt || 0)
    };
  }
  async function listForVerifiedClaims(claims) {
    if (!claims?.schoolId || !claims?.accountId) throw Error('Verified offline authorization is required.');
    const id = String(claims.schoolId) + ':' + String(claims.accountId);
    const pending = (await rowsForVerifiedOwner(id)).sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
    const win = retryWindows.get(id);
    const items = [];
    const marksByPeriod = {};
    const ecrDrafts = [];
    for (const row of pending) {
      let payload = null;
      try { payload = await decrypt(row); } catch { payload = null; }
      const type = row.type || 'QR_SCAN';
      const isPending = (row.status || 'PENDING') === 'PENDING';
      const item = {
        id: row.id,
        type,
        status: row.status || 'PENDING',
        reason: row.reason || (isPending && win?.attempt ? syncMessage : ''),
        errorCode: row.errorCode || null,
        failureCategory: row.failureCategory || (isPending && win?.attempt ? 'TEMPORARY' : null),
        attempts: Math.max(Number(row.attempts) || 0, isPending ? Number(win?.attempt || 0) : 0),
        paused: Boolean(row.paused || (isPending && win?.paused)),
        createdAt: row.createdAt || null,
        periodId: payload?.periodId || null,
        date: payload?.date || null,
        action: payload?.action || null,
        marksCount: Array.isArray(payload?.marks) ? payload.marks.length : 0,
        ...(type === 'GATE_OBSERVATION' ? {
          gateBadge: payload?.qr || null,
          gateDirection: payload?.direction || null,
          capturedAtDevice: payload?.capturedAtDevice || null,
          photoVerified: Boolean(payload?.photoVerified)
        } : {})
      };
      items.push(item);
      if (type === 'MANUAL_MARKS' && payload?.periodId && payload?.date && Array.isArray(payload.marks)) {
        const key = `${payload.periodId}|${payload.date}`;
        if (!marksByPeriod[key]) marksByPeriod[key] = {};
        for (const m of payload.marks) {
          if (m?.studentId && m?.status) {
            marksByPeriod[key][m.studentId] = {
              status: m.status,
              note: m.note || '',
              expectedRevision: Number(m.expectedRevision) || 0,
              operationId: row.id,
              opStatus: row.status || 'PENDING'
            };
          }
        }
      } else if (type === 'JHS_ECR_ACTIVITY' && payload && typeof payload === 'object' && payload.activity) {
        ecrDrafts.push({
          id: row.id,
          status: row.status || 'PENDING',
          createdAt: row.createdAt || 0,
          payload
        });
      }
    }
    return { items, marksByPeriod, ecrDrafts };
  }
  async function listEcrDrafts() {
    const id = owner();
    if (!id) return [];
    const pending = (await rows(id)).sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
    const drafts = [];
    for (const row of pending) {
      if ((row.type || 'QR_SCAN') !== 'JHS_ECR_ACTIVITY') continue;
      let payload = null;
      try { payload = await decrypt(row); } catch { payload = null; }
      if (owner() !== id) return [];
      if (payload && typeof payload === 'object' && payload.activity) {
        drafts.push({
          id: row.id,
          status: row.status || 'PENDING',
          createdAt: row.createdAt || 0,
          payload
        });
      }
    }
    return drafts;
  }
  async function cancelForVerifiedClaims(claims, operationId) {
    if (!claims?.schoolId || !claims?.accountId) throw Error('Verified offline authorization is required.');
    if (typeof operationId !== 'string' || !operationId) throw Error('Invalid pending item identifier.');
    const id = String(claims.schoolId) + ':' + String(claims.accountId);
    const record = await byId(operationId);
    if (!record || record.owner !== id) {
      throw Error('This pending item is no longer on this device or belongs to another account.');
    }
    if (record.status !== 'PENDING' && record.status !== 'REVIEW') {
      throw Error('Only unsent or action-required local requests can be cancelled.');
    }
    await remove(operationId);
    diagnostics.cancelledCount += 1;
    if (owner() === id) await emit();
    return { cancelled: true, operationId, type: record.type || 'QR_SCAN' };
  }
  async function cancelPending(operationId) {
    const currentOwner = owner();
    if (!currentOwner) throw Error('Sign in to the correct school account to cancel an unsent request.');
    if (typeof operationId !== 'string' || !operationId) throw Error('Invalid pending item identifier.');
    const record = await byId(operationId);
    if (!record || record.owner !== currentOwner) {
      throw Error('This pending item is not available to your signed-in account.');
    }
    if (record.status !== 'PENDING' && record.status !== 'REVIEW') {
      throw Error('Only unsent or action-required local requests can be cancelled.');
    }
    if (owner() !== currentOwner) throw Error('Offline account changed before cancelling this request.');
    await remove(operationId);
    diagnostics.cancelledCount += 1;
    await emit();
    return { cancelled: true, operationId, type: record.type || 'QR_SCAN' };
  }
  async function requestPersistentStorage() {
    let result = { persisted: false, supported: false };
    try {
      if (navigator.storage?.persisted && await navigator.storage.persisted()) result = { persisted: true, supported: true };
      else if (navigator.storage?.persist) result = { persisted: Boolean(await navigator.storage.persist()), supported: true };
    } catch {}
    diagnostics.persistentStorage = result;
    return result;
  }
  function getDiagnostics() {
    return {
      ...diagnostics,
      ownerResolved: Boolean(owner()),
      online: navigator.onLine !== false
    };
  }
  async function registerBackgroundSync() {
    try {
      if ('serviceWorker' in navigator && 'SyncManager' in window) {
        const reg = await navigator.serviceWorker.ready;
        if (reg?.sync?.register) await reg.sync.register('attendigo-attendance-sync');
      }
    } catch {}
  }
  async function record(event, _api) {
    if (!event || !event.eventId) throw Error('Invalid attendance event.');
    await enqueueOperation({type: 'QR_SCAN', operationId: event.eventId, payload: event});
    void registerBackgroundSync();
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
      errorCode: record.errorCode || null,
      failureCategory: record.failureCategory || null,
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
    await put({ ...record, status: 'PENDING', reason: null, errorCode: null, failureCategory: null, paused: false, attempts: 0 });
    await emit();
    return sync(); // Server still checks revisions, enrollment, and finalized registers.
  }
  function describe(record) {
    const type = record.type || 'QR_SCAN';
    const label = type === 'QR_SCAN' ? 'QR scan'
      : type === 'MANUAL_MARKS' ? 'Attendance marks'
      : type === 'GATE_OBSERVATION' ? 'Gate observation'
      : type === 'STUDENT_OFFLINE_QR' ? 'Student class QR'
      : type === 'LUNCH_OFFLINE_QR' ? 'Lunch scan for review'
      : type === 'JHS_ECR_ACTIVITY' ? 'E-Class Record draft'
      : 'Finalize Attendance';
    return label + ': ' + (record.status === 'REVIEW' ? 'Action Required' : 'Pending Attendance');
  }
  async function notify(message) {
    if (window.AppDialog?.alert) await window.AppDialog.alert(message, { title: 'Pending Attendance' });
    else window.alert(message);
  }
  async function showQueue() {
    await sync({ manual: true });
    let list;
    try { list = (await rows()).sort((a,b) => (a.createdAt||0)-(b.createdAt||0)); }
    catch {
      await notify('Device queue could not be verified. Sign in to the correct account or retry without clearing browser data.');
      return;
    }
    if (!list.length) {
      await notify('No pending attendance items saved on this device for your account.');
      return;
    }
    const dialog = document.createElement('dialog');
    dialog.setAttribute('aria-label', 'Pending attendance synchronization');
    dialog.style.cssText = 'border:1px solid #8193aa;border-radius:16px;padding:22px;max-width:min(94vw,520px);max-height:85vh;overflow:auto;background:Canvas;color:CanvasText;box-shadow:0 12px 40px #0005';
    const title = document.createElement('h2');
    title.textContent = 'Pending Attendance'; title.style.margin = '0 0 6px';
    const hint = document.createElement('p');
    hint.textContent = 'Saved attendance stays encrypted on this device until the school server confirms it. Cancelling removes only an unsent or rejected local item and never deletes confirmed school records.';
    const entries = document.createElement('div');
    for (const record of list.slice(0, 30)) {
      const line = document.createElement('section');
      line.style.cssText = 'padding:12px 0;border-bottom:1px solid #8193aa55';
      const label = document.createElement('strong');
      label.textContent = describe(record);
      const reason = document.createElement('p');
      reason.textContent = record.reason || 'Saved securely on this device and waiting to sync.';
      reason.style.margin = '6px 0'; line.append(label, reason);
      const rowActions = document.createElement('div');
      rowActions.style.cssText = 'display:flex;gap:8px;flex-wrap:wrap';
      if (record.status === 'REVIEW') {
        const retry = document.createElement('button');
        retry.type = 'button'; retry.textContent = 'Retry after review';
        retry.style.cssText = 'border:1px solid currentColor;border-radius:9px;padding:9px 12px;background:Canvas;color:CanvasText;cursor:pointer';
        retry.addEventListener('click', async () => {
          const msg = 'Only retry after reviewing the original record and resolving any finalized-register or attendance conflicts. Save for Later if unsure.';
          const accept = window.AppDialog?.confirm
            ? await window.AppDialog.confirm(msg, {title:'Retry attendance sync',confirmText:'Retry'})
            : window.confirm(msg);
          if (!accept) return;
          retry.disabled = true;
          dialog.close(); dialog.remove();
          try { await retryReviewed(record.id); await showQueue(); }
          catch (error) { await notify(error.message); }
        });
        rowActions.append(retry);
      }
      if (record.status === 'PENDING' || record.status === 'REVIEW') {
        const cancelBtn = document.createElement('button');
        cancelBtn.type = 'button'; cancelBtn.textContent = 'Cancel unsent request';
        cancelBtn.style.cssText = 'border:1px solid currentColor;border-radius:9px;padding:9px 12px;background:Canvas;color:CanvasText;cursor:pointer';
        cancelBtn.addEventListener('click', async () => {
          const msg = 'Remove this unsent local request from this device? Confirmed school records will not be affected.';
          const accept = window.AppDialog?.confirm
            ? await window.AppDialog.confirm(msg, { title: 'Cancel unsent request', confirmText: 'Remove from device' })
            : true;
          if (!accept) return;
          cancelBtn.disabled = true;
          dialog.close(); dialog.remove();
          try { await cancelPending(record.id); await showQueue(); }
          catch (error) { await notify(error.message); }
        });
        rowActions.append(cancelBtn);
      }
      if (rowActions.children.length) line.append(rowActions);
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
    // accessible, responsive Attendance Sync Center or the native offline workspace shell.
    if (!document.querySelector('script[src*="attendance-sync-center.js"]') &&
        !document.querySelector('meta[name="attendigo-public-shell"]') &&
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
    window.addEventListener('attendigo:connectivity-restored', sync);
    window.addEventListener('attendigo:native-offline-ready', () => { void emit(); });
    window.addEventListener('pageshow', sync);
    document.addEventListener('attendigo:portal-ready', sync);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) sync(); });
    if (navigator.serviceWorker && typeof navigator.serviceWorker.addEventListener === 'function') {
      navigator.serviceWorker.addEventListener('message', event => {
        if (event?.data?.type === 'ATTENDIGO_BACKGROUND_SYNC') void sync();
      });
    }
    // Avoid fixed aggressive polling when offline or idle: only attempt periodic
    // catch-up when online, visible, and an owner has unpaused pending work.
    setInterval(async () => {
      if (document.hidden || !navigator.onLine || syncing || !owner()) return;
      try { if ((await rows()).some(r => r.status === 'PENDING' && !r.paused)) void sync(); } catch {}
    }, 60000);
    sync();
  }
  window.AttendigoOffline = {
    record, enqueueOperation, enqueueForVerifiedClaims, sync, pending: rows,
    snapshot, snapshotForVerifiedClaims, listForVerifiedClaims, listEcrDrafts,
    inspect, retryReviewed, cancelPending, cancelForVerifiedClaims, showQueue,
    requestPersistentStorage, registerBackgroundSync, getDiagnostics, refreshStatus: emit
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
