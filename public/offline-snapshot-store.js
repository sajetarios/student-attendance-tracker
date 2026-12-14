/* Encrypted, role- and account-scoped offline snapshot store plus read-only
 * legacy store inventory. Snapshots are strictly read-only cached projections
 * and are wiped on sign-out or account switch; attendance outboxes are never
 * modified or deleted here. */
(() => {
  'use strict';
  const DB = 'attendigo-offline-snapshots-v1';
  const SNAPSHOTS = 'snapshots';
  const KEYS = 'keys';
  const ROLES = new Set(['SCHOOL_ADMIN', 'DEPARTMENT_HEAD', 'PRINCIPAL', 'TEACHER', 'GATE_KEEPER', 'PARENT', 'STUDENT']);
  const encoder = new TextEncoder(), decoder = new TextDecoder('utf-8', { fatal: true });

  const aad = claims => encoder.encode(
    `${claims.role}:${claims.schoolId}:${claims.accountId}:${claims.departmentId ?? ''}:${claims.epoch}`
  );

  function validClaims(claims) {
    return !!claims && ROLES.has(claims.role) && typeof claims.schoolId === 'string' && !!claims.schoolId &&
      typeof claims.accountId === 'string' && !!claims.accountId &&
      typeof claims.epoch === 'string' && !!claims.epoch;
  }

  const diag = { retryRecoveries: 0, lastErrorName: null, lastErrorMessage: null, lastErrorAt: null };
  const pause = ms => typeof setTimeout === 'function' ? new Promise(r => setTimeout(r, ms)) : Promise.resolve();
  const isTransient = err => {
    const name = String(err?.name || '');
    if (name === 'ConstraintError' || name === 'QuotaExceededError' || name === 'VersionError') return false;
    return name === 'AbortError' || name === 'InvalidStateError' || name === 'UnknownError' ||
      /connection.*lost|database.*closing|transaction.*aborted|indexed database server/i.test(String(err?.message || ''));
  };

  function open() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(SNAPSHOTS)) db.createObjectStore(SNAPSHOTS, { keyPath: 'role' });
        if (!db.objectStoreNames.contains(KEYS)) db.createObjectStore(KEYS, { keyPath: 'role' });
      };
      req.onblocked = () => reject(Object.assign(Error('Snapshot storage busy in another tab'), { name: 'AbortError' }));
      req.onsuccess = () => {
        const db = req.result;
        try { db.onversionchange = () => { try { db.close(); } catch {} }; } catch {}
        resolve(db);
      };
      req.onerror = () => reject(req.error || Error('Snapshot storage unavailable'));
    });
  }

  async function transact(stores, mode, action) {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const db = await open();
        try {
          const out = await new Promise((resolve, reject) => {
            const tx = db.transaction(stores, mode);
            let value, failure;
            tx.oncomplete = () => resolve(value);
            tx.onerror = () => reject(failure || tx.error || Error('Snapshot storage failed'));
            tx.onabort = () => reject(failure || tx.error || Object.assign(Error('Snapshot storage aborted'), { name: 'AbortError' }));
            try { action(tx, result => { value = result; }); }
            catch (err) { failure = err; try { tx.abort(); } catch {} }
          });
          if (attempt > 0) diag.retryRecoveries += 1;
          return out;
        } finally { try { db.close(); } catch {} }
      } catch (err) {
        if (!isTransient(err) || attempt === 2) {
          diag.lastErrorName = String(err?.name || 'Error');
          diag.lastErrorMessage = String(err?.message || 'Snapshot error').slice(0, 160);
          diag.lastErrorAt = new Date().toISOString();
          throw err;
        }
        await pause(60 * (attempt + 1));
      }
    }
  }

  async function getOrCreateKey(role) {
    const existing = await transact([KEYS], 'readonly', (tx, done) => {
      const req = tx.objectStore(KEYS).get(role);
      req.onsuccess = () => done(req.result?.key || null);
    });
    if (existing) return existing;
    const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    try {
      await transact([KEYS], 'readwrite', tx => { tx.objectStore(KEYS).add({ role, key }); });
      return key;
    } catch {
      const winner = await transact([KEYS], 'readonly', (tx, done) => {
        const req = tx.objectStore(KEYS).get(role);
        req.onsuccess = () => done(req.result?.key || null);
      });
      if (winner) return winner;
      throw Error('Snapshot encryption key unavailable');
    }
  }

  // A separate row and authenticated namespace prevent a presenter pass
  // from replacing or being substituted for the teacher dashboard.
  const lunchRole = 'TEACHER:LUNCH';
  function lunchScope(claims) {
    if (!validClaims(claims) || claims.role !== 'TEACHER' || !claims.departmentId)
      throw Error('Verified teacher access required.');
    return { ...claims, role: lunchRole };
  }
  const saveLunch = (claims, data) => writeRow(lunchScope(claims), { data });
  const readLunch = async claims => (await readRow(lunchScope(claims)))?.data ?? null;
  const clearLunch = () => transact([SNAPSHOTS], 'readwrite', tx => {
    tx.objectStore(SNAPSHOTS).delete(lunchRole);
  });

  async function save(claims, snapshot) {
    if (!validClaims(claims) || !snapshot || typeof snapshot !== 'object') {
      throw Error('Verified offline claims and snapshot payload are required.');
    }
    return writeRow(claims, snapshot);
  }

  async function writeRow(claims, snapshot) {
    const key = await getOrCreateKey(claims.role);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const plaintext = encoder.encode(JSON.stringify(snapshot.data ?? snapshot));
    const cipher = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: aad(claims) }, key, plaintext
    );
    const row = {
      role: claims.role,
      schoolId: claims.schoolId,
      accountId: claims.accountId,
      departmentId: claims.departmentId ?? null,
      epoch: claims.epoch,
      etag: typeof snapshot.etag === 'string' ? snapshot.etag : null,
      generatedAt: snapshot.generatedAt || new Date().toISOString(),
      serverDate: snapshot.serverDate || null,
      syncedAt: new Date().toISOString(),
      iv: Array.from(iv),
      ciphertext: Array.from(new Uint8Array(cipher))
    };
    await transact([SNAPSHOTS], 'readwrite', tx => { tx.objectStore(SNAPSHOTS).put(row); });
    return { syncedAt: row.syncedAt, generatedAt: row.generatedAt, etag: row.etag };
  }

  async function read(claims) {
    if (!validClaims(claims)) return null;
    return readRow(claims);
  }

  async function readRow(claims) {
    try {
      const bundle = await transact([SNAPSHOTS, KEYS], 'readonly', (tx, done) => {
        let row = null, keyRow = null, pending = 2;
        const finish = () => { if (--pending === 0) done({ row, key: keyRow?.key || null }); };
        const r1 = tx.objectStore(SNAPSHOTS).get(claims.role);
        r1.onsuccess = () => { row = r1.result || null; finish(); };
        const r2 = tx.objectStore(KEYS).get(claims.role);
        r2.onsuccess = () => { keyRow = r2.result || null; finish(); };
      });
      if (!bundle?.row || !bundle.key) return null;
      const row = bundle.row;
      if (row.schoolId !== claims.schoolId || row.accountId !== claims.accountId ||
          (row.departmentId ?? null) !== (claims.departmentId ?? null) ||
          row.epoch !== claims.epoch) {
        return null;
      }
      const plaintext = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: new Uint8Array(row.iv), additionalData: aad(claims) },
        bundle.key,
        new Uint8Array(row.ciphertext)
      );
      return {
        role: row.role,
        schoolId: row.schoolId,
        accountId: row.accountId,
        etag: row.etag,
        generatedAt: row.generatedAt,
        serverDate: row.serverDate,
        syncedAt: row.syncedAt,
        data: JSON.parse(decoder.decode(plaintext))
      };
    } catch {
      return null;
    }
  }

  async function getEtag(claims) {
    if (!validClaims(claims)) return null;
    try {
      const row = await transact([SNAPSHOTS], 'readonly', (tx, done) => {
        const req = tx.objectStore(SNAPSHOTS).get(claims.role);
        req.onsuccess = () => done(req.result || null);
      });
      if (!row || row.schoolId !== claims.schoolId || row.accountId !== claims.accountId ||
          (row.departmentId ?? null) !== (claims.departmentId ?? null) || row.epoch !== claims.epoch) {
        return null;
      }
      return row.etag || null;
    } catch {
      return null;
    }
  }

  async function clearAll() {
    try {
      await transact([SNAPSHOTS, KEYS], 'readwrite', tx => {
        tx.objectStore(SNAPSHOTS).clear();
        tx.objectStore(KEYS).clear();
      });
      return true;
    } catch {
      return false;
    }
  }

  // Non-destructive read-only inventory of legacy offline IndexedDB stores so
  // Sync Center can surface legacy pending stores without double-counting or
  // mutating/deleting encrypted legacy records.
  async function readLegacyInventory(ownerScope) {
    const result = { gateLegacyProfilePresent: false, studentLegacyScans: 0, offlineSheetCount: 0, unreadable: false };
    if (typeof indexedDB === 'undefined') return result;
    const ownerPrefix = ownerScope?.schoolId && ownerScope?.accountId
      ? `${ownerScope.schoolId}:${ownerScope.accountId}` : null;
    let existingNames = null;
    if (typeof indexedDB.databases === 'function') {
      try {
        existingNames = new Set((await indexedDB.databases()).map(d => d.name));
      } catch { existingNames = null; }
    }
    const inspectStore = (dbName, storeName, reader) => new Promise(resolve => {
      if (existingNames && !existingNames.has(dbName)) { resolve(); return; }
      try {
        const req = indexedDB.open(dbName);
        req.onupgradeneeded = () => {
          // Never create or alter a legacy database schema from inventory inspection.
          req.transaction?.abort?.();
        };
        req.onerror = () => resolve();
        req.onsuccess = () => {
          const db = req.result;
          try {
            if (!db.objectStoreNames.contains(storeName)) { db.close(); resolve(); return; }
            const tx = db.transaction(storeName, 'readonly');
            const store = tx.objectStore(storeName);
            const all = store.getAll();
            all.onsuccess = () => { try { reader(all.result || []); } catch {} };
            tx.oncomplete = () => { db.close(); resolve(); };
            tx.onerror = () => { db.close(); resolve(); };
            tx.onabort = () => { db.close(); resolve(); };
          } catch { db.close(); resolve(); }
        };
      } catch { resolve(); }
    });
    try {
      await inspectStore('attendigo-gatekeeper-capture-v1', 'prepared', rows => {
        const match = rows.find(r => r && (!ownerScope || (
          String(r.owner?.schoolId || '') === String(ownerScope.schoolId) &&
          String(r.owner?.userId || '') === String(ownerScope.accountId)
        )));
        if (match) result.gateLegacyProfilePresent = true;
      });
      await inspectStore('attendigo-student-class-outbox-v1', 'scans', rows => {
        const owned = ownerPrefix ? rows.filter(r => r?.owner === ownerPrefix) : rows;
        result.studentLegacyScans = owned.length;
      });
      await inspectStore('attendigo-encrypted-offline-sheets-v1', 'sheets', rows => {
        const owned = ownerPrefix ? rows.filter(r => typeof r?.id === 'string' && r.id.startsWith(ownerPrefix + ':')) : rows;
        result.offlineSheetCount = owned.length;
      });
    } catch {
      result.unreadable = true;
    }
    return result;
  }

  function getDiagnostics() { return { ...diag }; }

  window.AttendigoOfflineSnapshots = Object.freeze({ saveLunch, readLunch, clearLunch, save, read, getEtag, clearAll, readLegacyInventory, getDiagnostics });
})();
