/* Durable attendance outbox. No account passwords or API responses are stored here. */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.AttendanceStore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const VERSION = 5;
  const TERMINAL = new Set(['ACCEPTED', 'ALREADY_SYNCED', 'DUPLICATE', 'REJECTED']);
  const fields = ['eventId', 'studentId', 'teacherUserId', 'deviceId', 'attendanceScope', 'periodId', 'eventType', 'occurredAt', 'schoolDate', 'photoVerified'];

  function attendanceKey(event) {
    return JSON.stringify([event.studentId || event.teacherUserId, event.schoolDate, event.attendanceScope, event.periodId || null, event.eventType]);
  }
  function sameEvent(a, b) {
    return fields.every(key => (a[key] ?? null) === (b[key] ?? null)) && JSON.stringify(a.metadata || {}) === JSON.stringify(b.metadata || {});
  }
  function schoolDate(date = new Date()) {
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(date);
    const value = type => parts.find(part => part.type === type).value;
    return `${value('year')}-${value('month')}-${value('day')}`;
  }
  function profileKey(server, context) {
    if (!context?.schoolId || !context?.principalId) throw new Error('The server did not identify this school and device or account.');
    return JSON.stringify([new URL(server).origin, String(context.schoolId), String(context.role || 'DEVICE'), String(context.principalId)]);
  }
  function open(name, factory = globalThis.indexedDB) {
    return new Promise((resolve, reject) => {
      if (!factory) return reject(new Error('This browser does not support the local attendance store.'));
      const request = factory.open(name, VERSION);
      let blocked = false;
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains('events')) {
          const events = db.createObjectStore('events', { keyPath: 'eventId' });
          events.createIndex('byDate', 'schoolDate');
          events.createIndex('bySync', 'syncStatus');
        }
        const eventStore = request.transaction.objectStore('events');
        if (!eventStore.indexNames.contains('byOccurredAt')) eventStore.createIndex('byOccurredAt', 'occurredAt');
        if (!eventStore.indexNames.contains('byStudentDate')) eventStore.createIndex('byStudentDate', ['studentId', 'schoolDate']);
        if (!eventStore.indexNames.contains('byTeacherDate')) eventStore.createIndex('byTeacherDate', ['teacherUserId', 'schoolDate']);
        if (!db.objectStoreNames.contains('students')) db.createObjectStore('students', { keyPath: 'studentId' });
        if (!db.objectStoreNames.contains('periods')) db.createObjectStore('periods', { keyPath: 'periodId' });
        if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'key' });
      };
      request.onerror = () => reject(request.error);
      request.onblocked = () => { blocked = true; reject(new Error('Close other attendance tabs, then reopen this page to update its local storage.')); };
      request.onsuccess = () => {
        const db = request.result;
        if (blocked) { db.close(); return; }
        db.onversionchange = () => db.close();
        resolve(db);
      };
    });
  }
  // IDB request success is not a durable save. Resolve only after the entire transaction commits.
  function transaction(db, names, mode, work) {
    return new Promise((resolve, reject) => {
      let result;
      let failure;
      let tx;
      try {
        tx = db.transaction(names, mode);
        tx.oncomplete = () => resolve(result);
        tx.onerror = () => { failure = tx.error; };
        tx.onabort = () => reject(failure || tx.error || new Error('Local storage transaction was interrupted. No success was recorded.'));
        work(tx, value => { result = value; }, error => { failure = error; tx.abort(); });
      } catch (error) {
        if (tx) { try { tx.abort(); } catch {} }
        reject(error);
      }
    });
  }
  function get(db, name, key) {
    return transaction(db, [name], 'readonly', (tx, done) => { tx.objectStore(name).get(key).onsuccess = event => done(event.target.result); });
  }
  function all(db, name) {
    return transaction(db, [name], 'readonly', (tx, done) => { tx.objectStore(name).getAll().onsuccess = event => done(event.target.result); });
  }
  function pending(db) {
    return transaction(db, ['events'], 'readonly', (tx, done) => { tx.objectStore('events').index('bySync').getAll('PENDING').onsuccess = event => done(event.target.result); });
  }
  function byStatus(db, status) {
    return transaction(db, ['events'], 'readonly', (tx, done) => { tx.objectStore('events').index('bySync').getAll(status).onsuccess = event => done(event.target.result); });
  }
  function recent(db, limit = 40) {
    return transaction(db, ['events'], 'readonly', (tx, done) => {
      const rows = [];
      tx.objectStore('events').index('byOccurredAt').openCursor(null, 'prev').onsuccess = event => {
        const cursor = event.target.result;
        if (cursor && rows.length < limit) { rows.push(cursor.value); cursor.continue(); } else done(rows);
      };
    });
  }
  function stats(db, date) {
    return transaction(db, ['events'], 'readonly', (tx, done) => {
      const store = tx.objectStore('events'), counts = { today: 0, PENDING: 0, REJECTED: 0, DUPLICATE: 0 };
      store.index('byDate').count(date).onsuccess = event => { counts.today = event.target.result; };
      for (const status of ['PENDING', 'REJECTED', 'DUPLICATE']) store.index('bySync').count(status).onsuccess = event => { counts[status] = event.target.result; };
      done(counts);
    });
  }
  function put(db, name, value) {
    return transaction(db, [name], 'readwrite', (tx, done) => { tx.objectStore(name).put(value); done(value); });
  }
  function replaceAll(db, name, values) {
    return transaction(db, [name], 'readwrite', tx => {
      const store = tx.objectStore(name);
      store.clear();
      for (const value of values) store.put(value);
    });
  }
  function enqueue(db, event) {
    return transaction(db, ['events'], 'readwrite', (tx, done, fail) => {
      const store = tx.objectStore('events');
      store.get(event.eventId).onsuccess = request => {
        const sameId = request.target.result;
        if (sameId) {
          if (!sameEvent(sameId, event)) return fail(new Error('This event ID already belongs to a different attendance record.'));
          return done({ event: sameId, added: false });
        }
        const actorIndex = event.teacherUserId ? 'byTeacherDate' : 'byStudentDate';
        const actorId = event.teacherUserId || event.studentId;
        store.index(actorIndex).getAll([actorId, event.schoolDate]).onsuccess = dayRequest => {
          const existing = dayRequest.target.result.find(item => item.syncStatus !== 'REJECTED' && attendanceKey(item) === attendanceKey(event));
          if (existing) return done({ event: existing, added: false });
          const value = { ...event, syncStatus: 'PENDING' };
          store.add(value);
          done({ event: value, added: true });
        };
      };
    });
  }
  function validateResults(events, response) {
    if (!response || !Array.isArray(response.results) || response.results.length !== events.length) throw new Error('The server did not acknowledge every attendance record. The local batch is preserved for retry.');
    const ids = new Set(events.map(event => event.eventId));
    const seen = new Set();
    for (const result of response.results) {
      if (!ids.has(result.eventId) || seen.has(result.eventId) || !TERMINAL.has(result.status)) throw new Error('The server returned an invalid attendance acknowledgement. Local records are preserved for retry.');
      seen.add(result.eventId);
    }
    return response.results;
  }
  function acknowledge(db, events, results) {
    return transaction(db, ['events'], 'readwrite', tx => {
      const store = tx.objectStore('events');
      for (const result of results) {
        const event = events.find(item => item.eventId === result.eventId);
        store.put({ ...event, syncStatus: ['ACCEPTED', 'ALREADY_SYNCED'].includes(result.status) ? 'SYNCED' : result.status, serverResult: result });
      }
    });
  }
  function synchronizer({ pending, send, save, batchSize = 200, onProgress = () => {} }) {
    let running = null;
    return function sync() {
      if (running) return running;
      running = (async () => {
        let accepted = 0, review = 0;
        for (;;) {
          const events = (await pending()).sort((a, b) => Date.parse(a.occurredAt) - Date.parse(b.occurredAt) || (a.eventType === b.eventType ? 0 : a.eventType === 'TIME_IN' ? -1 : 1)).slice(0, batchSize);
          if (!events.length) return { accepted, review };
          const results = validateResults(events, await send(events));
          await save(events, results);
          accepted += results.filter(result => ['ACCEPTED', 'ALREADY_SYNCED'].includes(result.status)).length;
          review += results.filter(result => ['DUPLICATE', 'REJECTED'].includes(result.status)).length;
          onProgress({ accepted, review });
        }
      })().finally(() => { running = null; });
      return running;
    };
  }
  function storageMessage(error) {
    if (error?.name === 'QuotaExceededError') return 'Attendance was NOT saved: this device is out of storage. Export or synchronize saved punches, free storage, and record this punch again.';
    return 'Attendance was NOT saved. ' + (error?.message || 'Local storage is unavailable. Keep a manual attendance record until storage is restored.');
  }
  function toBase64(bytes) {
    let binary = '';
    for (const value of new Uint8Array(bytes)) binary += String.fromCharCode(value);
    return btoa(binary);
  }
  function fromBase64(text) {
    return Uint8Array.from(atob(text), char => char.charCodeAt(0));
  }
  async function backupKey(passphrase, salt, cryptoApi) {
    if (typeof passphrase !== 'string' || passphrase.length < 12) throw new Error('Use a backup passphrase of at least 12 characters.');
    const key = await cryptoApi.subtle.importKey('raw', new TextEncoder().encode(passphrase), 'PBKDF2', false, ['deriveKey']);
    return cryptoApi.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: 310000, hash: 'SHA-256' }, key, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }
  async function encryptBackup(payload, passphrase, cryptoApi = globalThis.crypto) {
    if (!cryptoApi?.subtle) throw new Error('Encrypted backup requires HTTPS or localhost.');
    const salt = cryptoApi.getRandomValues(new Uint8Array(16));
    const iv = cryptoApi.getRandomValues(new Uint8Array(12));
    const key = await backupKey(passphrase, salt, cryptoApi);
    const ciphertext = await cryptoApi.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: new TextEncoder().encode('attendigo-backup-v1') }, key, new TextEncoder().encode(JSON.stringify(payload)));
    return { format: 'attendigo-backup', version: 1, salt: toBase64(salt), iv: toBase64(iv), data: toBase64(ciphertext) };
  }
  async function decryptBackup(backup, passphrase, cryptoApi = globalThis.crypto) {
    if (!cryptoApi?.subtle) throw new Error('Encrypted restore requires HTTPS or localhost.');
    if (!backup || backup.format !== 'attendigo-backup' || backup.version !== 1 || typeof backup.data !== 'string' || backup.data.length > 100000000) throw new Error('This file is not a supported AttendiGo encrypted backup.');
    try {
      const salt = fromBase64(backup.salt), iv = fromBase64(backup.iv);
      if (salt.length !== 16 || iv.length !== 12) throw new Error('Invalid encryption parameters');
      const key = await backupKey(passphrase, salt, cryptoApi);
      const plain = await cryptoApi.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: new TextEncoder().encode('attendigo-backup-v1') }, key, fromBase64(backup.data));
      return JSON.parse(new TextDecoder().decode(plain));
    } catch { throw new Error('Backup could not be decrypted. Check the passphrase and use an unmodified backup file.'); }
  }
  function validateBackup(payload, expectedProfile) {
    if (!payload || payload.version !== 1 || payload.profileKey !== expectedProfile || !Array.isArray(payload.events) || payload.events.length > 100000) throw new Error('The backup belongs to another school/account or is invalid. No records were restored.');
    const ids = new Set();
    for (const event of payload.events) {
      if (!event || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(event.eventId || '') || ids.has(event.eventId) || typeof event.studentId !== 'string' || !event.studentId.trim() || event.studentId.length > 100 || !['TIME_IN','TIME_OUT'].includes(event.eventType) || !['SCHOOL','CLASS'].includes(event.attendanceScope) || !Number.isFinite(Date.parse(event.occurredAt)) || schoolDate(new Date(event.occurredAt)) !== event.schoolDate || (event.attendanceScope === 'CLASS' && !event.periodId) || (event.attendanceScope === 'SCHOOL' && event.periodId)) throw new Error('The backup contains an invalid attendance record. No records were restored.');
      ids.add(event.eventId);
    }
    return payload.events;
  }
  function restoreEvents(db, events) {
    return transaction(db, ['events'], 'readwrite', (tx, done, fail) => {
      const store = tx.objectStore('events');
      store.getAll().onsuccess = request => {
        const existing = new Map(request.target.result.map(event => [event.eventId, event]));
        for (const event of events) {
          if (existing.has(event.eventId) && !sameEvent(existing.get(event.eventId), event)) return fail(new Error('A backup event ID conflicts with an existing record. No records were restored.'));
        }
        let added = 0;
        for (const event of events) {
          if (!existing.has(event.eventId)) { store.add({ ...event, syncStatus: 'PENDING', serverResult: undefined }); added++; }
        }
        done(added);
      };
    });
  }
  return { VERSION, attendanceKey, sameEvent, schoolDate, profileKey, open, transaction, get, all, pending, byStatus, recent, stats, put, replaceAll, enqueue, validateResults, acknowledge, synchronizer, storageMessage, encryptBackup, decryptBackup, validateBackup, restoreEvents };
});
