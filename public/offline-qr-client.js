/* Browser-side cryptographic issuer and verifier for bounded offline Teacher
 * Class QR grants. Teachers sign rotating short-lived tokens with their
 * non-extractable device key; Students verify both server grant and teacher
 * device signatures offline and queue PENDING-only records for server reconciliation. */
(() => {
  'use strict';
  const PREFIX = 'ATTENDIGO-OFFLINE-QR:v1:';
  const GRANT_AUD = 'attendigo:offline-class-qr-grant:v1';
  const TOKEN_AUD = 'attendigo:offline-class-qr-token:v1';
  const MAX_GRANT_MS = 12 * 60 * 60 * 1000;
  const MAX_TOKEN_TTL_MS = 5 * 60 * 1000;
  const encoder = new TextEncoder(), decoder = new TextDecoder('utf-8', { fatal: true });

  const b64u = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

  function un64u(value, max) {
    if (typeof value !== 'string' || !value.length || value.length > max || !/^[A-Za-z0-9_-]+$/.test(value)) {
      throw Error('Malformed offline QR segment');
    }
    return Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
  }

  function cleanJwk(jwk) {
    if (!jwk || jwk.kty !== 'EC' || jwk.crv !== 'P-256' || 'd' in jwk ||
        !/^[A-Za-z0-9_-]{43}$/.test(jwk.x) || !/^[A-Za-z0-9_-]{43}$/.test(jwk.y)) {
      throw Error('Invalid ECDSA public key');
    }
    return { crv: 'P-256', kty: 'EC', x: jwk.x, y: jwk.y };
  }

  async function thumbprint(jwk) {
    return b64u(await crypto.subtle.digest('SHA-256', encoder.encode(JSON.stringify(cleanJwk(jwk)))));
  }

  async function importPublic(jwk) {
    return crypto.subtle.importKey('jwk', cleanJwk(jwk), { name: 'ECDSA', namedCurve: 'P-256' }, true, ['verify']);
  }

  async function sha256b64u(text) {
    return b64u(await crypto.subtle.digest('SHA-256', encoder.encode(text)));
  }

  async function signOfflineClassQrToken({
    grantPayload, grantSignature, signBytes, ttlMs = 120000, now = Date.now()
  }) {
    if (typeof grantPayload !== 'string' || typeof grantSignature !== 'string' || typeof signBytes !== 'function') {
      throw Error('Valid preauthorized class grant and device signing handle are required.');
    }
    const clampedTtl = Math.max(30000, Math.min(MAX_TOKEN_TTL_MS, Number(ttlMs) || 120000));
    const nonce = b64u(crypto.getRandomValues(new Uint8Array(18)));
    const tokenClaims = {
      v: 1,
      aud: TOKEN_AUD,
      grantHash: await sha256b64u(grantPayload),
      nonce,
      issuedAt: now,
      expiresAt: now + clampedTtl
    };
    const tokenPayload = b64u(encoder.encode(JSON.stringify(tokenClaims)));
    const signatureBytes = await signBytes(encoder.encode(tokenPayload));
    if (!signatureBytes || signatureBytes.byteLength !== 64) {
      throw Error('Device signature unavailable for offline class QR.');
    }
    const tokenSignature = b64u(signatureBytes);
    return {
      raw: `${PREFIX}${grantPayload}.${grantSignature}.${tokenPayload}.${tokenSignature}`,
      tokenPayload,
      tokenSignature,
      claims: tokenClaims
    };
  }

  async function verifyOfflineClassQr({
    raw, trustedIssuer, expectedSchoolId, expectedGradeLevel, expectedSection,
    seenNonces, now = Date.now()
  }) {
    try {
      if (typeof raw !== 'string' || !raw.startsWith(PREFIX)) {
        return { valid: false, reason: 'Not a signed Attendigo offline class QR.' };
      }
      const parts = raw.slice(PREFIX.length).split('.');
      if (parts.length !== 4) return { valid: false, reason: 'Malformed offline class QR structure.' };
      const [grantPayload, grantSignature, tokenPayload, tokenSignature] = parts;
      const grantBytes = un64u(grantPayload, 4096);
      const grantSig = un64u(grantSignature, 86);
      const tokenBytes = un64u(tokenPayload, 2048);
      const tokenSig = un64u(tokenSignature, 86);
      if (grantSig.length !== 64 || tokenSig.length !== 64) {
        return { valid: false, reason: 'Invalid cryptographic signature length.' };
      }
      const issuerKey = await importPublic(trustedIssuer);
      const alg = { name: 'ECDSA', hash: 'SHA-256' };
      if (!await crypto.subtle.verify(alg, issuerKey, grantSig, encoder.encode(grantPayload))) {
        return { valid: false, reason: 'Offline class QR grant signature is invalid or tampered.' };
      }
      const grant = JSON.parse(decoder.decode(grantBytes));
      if (grant.v !== 1 || grant.aud !== GRANT_AUD || grant.kid !== await thumbprint(trustedIssuer) ||
          !Number.isSafeInteger(grant.startsAt) || !Number.isSafeInteger(grant.closesAt) ||
          !Number.isSafeInteger(grant.issuedAt) || !Number.isSafeInteger(grant.expiresAt) ||
          grant.expiresAt - grant.issuedAt > MAX_GRANT_MS) {
        return { valid: false, reason: 'Offline class QR grant claims are invalid.' };
      }
      if (expectedSchoolId && grant.schoolId !== String(expectedSchoolId)) {
        return { valid: false, reason: 'This QR belongs to a different school.' };
      }
      if (expectedGradeLevel != null && String(grant.gradeLevel).trim().toLowerCase() !== String(expectedGradeLevel).trim().toLowerCase()) {
        return { valid: false, reason: 'This QR is for a different grade level.' };
      }
      if (expectedSection && String(grant.section).toLowerCase() !== String(expectedSection).toLowerCase()) {
        return { valid: false, reason: 'This QR is for a different class section.' };
      }
      if (now < grant.startsAt || now >= grant.closesAt || now >= grant.expiresAt) {
        return { valid: false, reason: 'Offline class QR window is closed or expired.' };
      }
      const devicePub = await importPublic(grant.devicePublicKey);
      if (grant.device !== await thumbprint(grant.devicePublicKey)) {
        return { valid: false, reason: 'Offline class QR device binding mismatch.' };
      }
      if (!await crypto.subtle.verify(alg, devicePub, tokenSig, encoder.encode(tokenPayload))) {
        return { valid: false, reason: 'Teacher device signature on QR code is invalid.' };
      }
      const token = JSON.parse(decoder.decode(tokenBytes));
      if (token.v !== 1 || token.aud !== TOKEN_AUD ||
          token.grantHash !== await sha256b64u(grantPayload) ||
          typeof token.nonce !== 'string' || !/^[A-Za-z0-9_-]{12,64}$/.test(token.nonce) ||
          !Number.isSafeInteger(token.issuedAt) || !Number.isSafeInteger(token.expiresAt) ||
          token.expiresAt - token.issuedAt > MAX_TOKEN_TTL_MS) {
        return { valid: false, reason: 'Offline class QR token payload is malformed.' };
      }
      if (now < token.issuedAt - 60000 || now >= token.expiresAt) {
        return { valid: false, reason: 'This rotating class QR has expired. Scan the current code.' };
      }
      const replayKey = `${grant.periodId}:${grant.schoolDate}:${token.nonce}`;
      if (seenNonces && seenNonces.has(replayKey)) {
        return { valid: false, reason: 'Duplicate QR scan already captured on this device.' };
      }
      return {
        valid: true,
        replayKey,
        grant,
        token,
        grantPayload,
        grantSignature,
        tokenPayload,
        tokenSignature
      };
    } catch {
      return { valid: false, reason: 'Unable to verify offline class QR.' };
    }
  }

  const LUNCH_PREFIX = 'ATTENDIGO-OFFLINE-LUNCH-QR:v1:';
  const LUNCH_GRANT_AUD = 'attendigo:offline-lunch-qr-grant:v1';
  const LUNCH_TOKEN_AUD = 'attendigo:offline-lunch-qr-token:v1';
  const LUNCH_MAX_TOKEN_TTL_MS = 60 * 1000;
  const LUNCH_SLOTS = new Set(['AM_OUT', 'PM_IN']);
  const EARTH_RADIUS_M = 6371000;

  function manilaDateIso(nowMs = Date.now()) {
    try {
      const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit'
      }).formatToParts(new Date(nowMs));
      const y = parts.find(p => p.type === 'year')?.value;
      const m = parts.find(p => p.type === 'month')?.value;
      const d = parts.find(p => p.type === 'day')?.value;
      if (y && m && d) return `${y}-${m}-${d}`;
    } catch {}
    return new Date(nowMs + 8 * 3600000).toISOString().slice(0, 10);
  }

  function distanceMeters(a, b) {
    const rad = n => n * Math.PI / 180;
    const dLat = rad(b.latitude - a.latitude);
    const dLon = rad(b.longitude - a.longitude);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.latitude)) * Math.cos(rad(b.latitude)) * Math.sin(dLon / 2) ** 2;
    return Math.round(EARTH_RADIUS_M * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h)));
  }

  function validGeoSample(s) {
    return !!s && typeof s.latitude === 'number' && Number.isFinite(s.latitude) && s.latitude >= -90 && s.latitude <= 90 &&
      typeof s.longitude === 'number' && Number.isFinite(s.longitude) && s.longitude >= -180 && s.longitude <= 180 &&
      typeof s.accuracyMeters === 'number' && Number.isFinite(s.accuracyMeters) && s.accuracyMeters > 0 && s.accuracyMeters <= 10000 &&
      typeof s.capturedAt === 'number' && Number.isFinite(s.capturedAt);
  }

  function assessLunchLocationLocally(departmentPoint, observed, now = Date.now(), { maxAgeMs = 90000 } = {}) {
    if (!departmentPoint || typeof departmentPoint.latitude !== 'number' || typeof departmentPoint.longitude !== 'number' ||
        !Number.isInteger(departmentPoint.radiusMeters) || departmentPoint.radiusMeters < 60 || departmentPoint.radiusMeters > 250) {
      return { verified: false, reason: 'DEPARTMENT_LOCATION_NOT_CONFIGURED' };
    }
    if (!observed || typeof observed !== 'object') {
      return { verified: false, reason: 'LOCATION_NOT_AVAILABLE' };
    }
    const samples = Array.isArray(observed.samples) ? observed.samples : [observed];
    if (!samples.length || samples.length > 5 || samples.some(s => !validGeoSample(s))) {
      return { verified: false, reason: 'LOCATION_EVIDENCE_INVALID' };
    }
    const fresh = samples.filter(s => {
      const age = now - s.capturedAt;
      return age >= -10000 && age <= maxAgeMs;
    });
    if (!fresh.length) return { verified: false, reason: 'LOCATION_SAMPLE_STALE' };
    const best = [...fresh].sort((a, b) => a.accuracyMeters - b.accuracyMeters)[0];
    if (best.accuracyMeters > 100) {
      return { verified: false, reason: 'LOCATION_ACCURACY_LOW', accuracyMeters: Math.round(best.accuracyMeters), sampleCount: fresh.length };
    }
    for (const s of fresh) {
      const gap = distanceMeters(best, s);
      const maxGap = Math.max(35, Math.min(100, best.accuracyMeters + s.accuracyMeters));
      if (gap > maxGap) {
        return { verified: false, reason: 'LOCATION_SAMPLES_CONFLICT', accuracyMeters: Math.round(best.accuracyMeters), sampleCount: fresh.length };
      }
    }
    const supporting = fresh.filter(s => s !== best && s.accuracyMeters <= 70 && Math.abs(s.capturedAt - best.capturedAt) >= 500);
    const confidence = best.accuracyMeters <= 25 ? 'EXCELLENT_SINGLE'
      : best.accuracyMeters <= 70 && supporting.length ? 'STABLE_MULTIPLE' : null;
    if (!confidence) {
      return { verified: false, reason: 'LOCATION_CONFIDENCE_LOW', accuracyMeters: Math.round(best.accuracyMeters), sampleCount: fresh.length };
    }
    const dist = distanceMeters(departmentPoint, best);
    if (dist + best.accuracyMeters > departmentPoint.radiusMeters) {
      return {
        verified: false,
        reason: dist > departmentPoint.radiusMeters ? 'OUTSIDE_DEPARTMENT_AREA' : 'DEPARTMENT_BOUNDARY_UNCERTAIN',
        distanceMeters: dist,
        accuracyMeters: Math.round(best.accuracyMeters),
        sampleCount: fresh.length,
        point: best
      };
    }
    return {
      verified: true,
      reason: 'DEPARTMENT_PROXIMITY',
      distanceMeters: dist,
      accuracyMeters: Math.round(best.accuracyMeters),
      sampleCount: fresh.length,
      confidence,
      point: best
    };
  }

  function compactLocationEvidence(observed) {
    if (!observed || typeof observed !== 'object') return null;
    const samples = Array.isArray(observed.samples) && observed.samples.length ? observed.samples : [observed];
    const clean = samples.filter(validGeoSample).slice(0, 5).map(s => [
      Number(s.latitude.toFixed(6)),
      Number(s.longitude.toFixed(6)),
      Math.round(s.accuracyMeters * 10) / 10,
      Math.round(s.capturedAt)
    ]);
    if (!clean.length) return null;
    return clean.length === 1 ? clean[0] : { samples: clean };
  }

  async function signOfflineLunchQrToken({
    grantPayload, grantSignature, signBytes, slot, schoolDate, presenterLocation,
    rotationIndex = 0, ttlMs = LUNCH_MAX_TOKEN_TTL_MS, now = Date.now()
  }) {
    if (typeof grantPayload !== 'string' || typeof grantSignature !== 'string' || typeof signBytes !== 'function') {
      throw Error('Valid preauthorized Lunch QR grant and device signing handle are required.');
    }
    if (!LUNCH_SLOTS.has(slot) || !/^\d{4}-\d{2}-\d{2}$/.test(String(schoolDate || ''))) {
      throw Error('Valid Lunch QR slot and Manila school date are required.');
    }
    const clampedTtl = Math.max(15000, Math.min(LUNCH_MAX_TOKEN_TTL_MS, Number(ttlMs) || LUNCH_MAX_TOKEN_TTL_MS));
    const nonce = b64u(crypto.getRandomValues(new Uint8Array(18)));
    const compactLoc = compactLocationEvidence(presenterLocation);
    const tokenClaims = {
      v: 1,
      aud: LUNCH_TOKEN_AUD,
      gh: await sha256b64u(grantPayload),
      tx: nonce,
      sl: slot,
      dt: String(schoolDate),
      iat: Math.floor(now),
      exp: Math.floor(now) + clampedTtl,
      ri: Number.isInteger(rotationIndex) ? rotationIndex : 0,
      ...(compactLoc ? { loc: compactLoc } : {})
    };
    const tokenPayload = b64u(encoder.encode(JSON.stringify(tokenClaims)));
    const signatureBytes = await signBytes(encoder.encode(tokenPayload));
    if (!signatureBytes || signatureBytes.byteLength !== 64) {
      throw Error('Device signature unavailable for offline Lunch QR.');
    }
    const tokenSignature = b64u(signatureBytes);
    const compactBundle = `${grantPayload}.${grantSignature}.${tokenPayload}.${tokenSignature}`;
    return {
      raw: `${LUNCH_PREFIX}${compactBundle}`,
      compactBundle,
      tokenPayload,
      tokenSignature,
      claims: {
        nonce,
        slot,
        schoolDate: String(schoolDate),
        issuedAt: tokenClaims.iat,
        expiresAt: tokenClaims.exp,
        rotationIndex: tokenClaims.ri
      }
    };
  }

  function parseLunchQrRaw(raw) {
    if (typeof raw !== 'string') return null;
    const text = raw.trim();
    if (!text) return null;
    if (text.startsWith(LUNCH_PREFIX)) {
      return { kind: 'OFFLINE_SIGNED', offlineSignedRaw: text, challengeId: null, token: null };
    }
    try {
      const u = new URL(text);
      const origins = new Set([
        'https://attendigo.tech',
        'https://www.attendigo.tech',
        'https://attendigo-staging.onrender.com',
        'https://student-attendance-tracker-jmp4.onrender.com'
      ]);
      const trustedOrigin = origins.has(u.origin) || (typeof location !== 'undefined' && u.origin === location.origin);
      if (!trustedOrigin) {
        return null;
      }
      if (u.pathname !== '/staff-lunch-checkin.html' || u.username || u.password) return null;
      const params = new URLSearchParams(u.hash.slice(1));
      const challengeId = String(params.get('id') || '');
      const token = String(params.get('token') || '');
      const olq = String(params.get('olq') || '');
      const hasOnline = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(challengeId) && /^[A-Za-z0-9_-]{43}$/.test(token);
      const hasOffline = olq.split('.').length === 4 && olq.length <= 7000;
      if (!hasOnline && !hasOffline) return null;
      return {
        kind: hasOnline ? 'ONLINE_URL' : 'OFFLINE_SIGNED',
        challengeId: hasOnline ? challengeId : null,
        token: hasOnline ? token : null,
        offlineSignedRaw: hasOffline ? `${LUNCH_PREFIX}${olq}` : null
      };
    } catch {
      return null;
    }
  }

  async function verifyOfflineLunchQr({
    raw, trustedIssuer, expectedSchoolId, expectedDepartmentId, expectedSchoolDate = null,
    seenNonces, now = Date.now(), clockOffsetMs = 0
  }) {
    try {
      const text = typeof raw === 'string' ? raw.trim() : '';
      const bundle = text.startsWith(LUNCH_PREFIX) ? text.slice(LUNCH_PREFIX.length) : text;
      const parts = bundle.split('.');
      if (parts.length !== 4) return { valid: false, code: 'MALFORMED_QR', reason: 'Malformed offline Lunch QR structure.' };
      const [grantPayload, grantSignature, tokenPayload, tokenSignature] = parts;
      const grantBytes = un64u(grantPayload, 4096);
      const grantSig = un64u(grantSignature, 86);
      const tokenBytes = un64u(tokenPayload, 2560);
      const tokenSig = un64u(tokenSignature, 86);
      if (grantSig.length !== 64 || tokenSig.length !== 64) {
        return { valid: false, code: 'INVALID_SIGNATURE', reason: 'Invalid cryptographic signature length.' };
      }
      const issuerKey = await importPublic(trustedIssuer);
      const alg = { name: 'ECDSA', hash: 'SHA-256' };
      if (!await crypto.subtle.verify(alg, issuerKey, grantSig, encoder.encode(grantPayload))) {
        return { valid: false, code: 'INVALID_GRANT_SIGNATURE', reason: 'Offline Lunch QR presenter grant signature is invalid or tampered.' };
      }
      const rawGrant = JSON.parse(decoder.decode(grantBytes));
      const grant = {
        v: rawGrant.v,
        aud: rawGrant.aud,
        grantId: rawGrant.gid,
        assignmentId: rawGrant.aid,
        schoolId: rawGrant.sid,
        departmentId: rawGrant.did,
        departmentName: rawGrant.dn || '',
        presenterUserId: rawGrant.uid,
        presenterName: rawGrant.pn || '',
        slot: rawGrant.sl,
        schoolDate: rawGrant.dt,
        locationPolicyVersion: rawGrant.lpv,
        window: Array.isArray(rawGrant.win) && rawGrant.win.length === 2 ? { start: rawGrant.win[0], end: rawGrant.win[1] } : null,
        devicePublicKey: rawGrant.dk ? { kty: 'EC', crv: 'P-256', x: rawGrant.dk.x, y: rawGrant.dk.y } : null,
        device: rawGrant.dev,
        issuedAt: rawGrant.iat,
        expiresAt: rawGrant.exp,
        kid: rawGrant.kid
      };
      if (grant.v !== 1 || grant.aud !== LUNCH_GRANT_AUD || grant.kid !== await thumbprint(trustedIssuer) ||
          !LUNCH_SLOTS.has(grant.slot) || !/^\d{4}-\d{2}-\d{2}$/.test(String(grant.schoolDate || '')) ||
          !Number.isSafeInteger(grant.issuedAt) || !Number.isSafeInteger(grant.expiresAt) ||
          grant.expiresAt <= grant.issuedAt || grant.expiresAt - grant.issuedAt > MAX_GRANT_MS) {
        return { valid: false, code: 'INVALID_GRANT_CLAIMS', reason: 'Offline Lunch QR presenter grant claims are invalid.' };
      }
      if (expectedSchoolId && String(grant.schoolId) !== String(expectedSchoolId)) {
        return { valid: false, code: 'SCHOOL_MISMATCH', reason: 'This Lunch QR belongs to a different school.' };
      }
      if (expectedDepartmentId && String(grant.departmentId) !== String(expectedDepartmentId)) {
        return { valid: false, code: 'DEPARTMENT_MISMATCH', reason: 'This Lunch QR belongs to a different department.' };
      }
      const effectiveNow = Math.floor(now + (Number.isFinite(clockOffsetMs) ? clockOffsetMs : 0));
      const expectedDate = expectedSchoolDate || manilaDateIso(effectiveNow);
      if (grant.schoolDate !== expectedDate) {
        return { valid: false, code: 'DATE_MISMATCH', reason: 'This Lunch QR is for ' + grant.schoolDate + ', not today (' + expectedDate + ').' };
      }
      if (effectiveNow < grant.issuedAt - 60000 || effectiveNow >= grant.expiresAt) {
        return { valid: false, code: 'EXPIRED_PRESENTER_GRANT', reason: 'Presenter offline Lunch QR authorization has expired.' };
      }
      const devicePub = await importPublic(grant.devicePublicKey);
      if (grant.device !== await thumbprint(grant.devicePublicKey)) {
        return { valid: false, code: 'DEVICE_BINDING_MISMATCH', reason: 'Presenter device binding mismatch.' };
      }
      if (!await crypto.subtle.verify(alg, devicePub, tokenSig, encoder.encode(tokenPayload))) {
        return { valid: false, code: 'INVALID_TOKEN_SIGNATURE', reason: 'Presenter device signature on Lunch QR is invalid.' };
      }
      const rawToken = JSON.parse(decoder.decode(tokenBytes));
      const token = {
        v: rawToken.v,
        aud: rawToken.aud,
        grantHash: rawToken.gh,
        nonce: rawToken.tx,
        slot: rawToken.sl,
        schoolDate: rawToken.dt,
        issuedAt: rawToken.iat,
        expiresAt: rawToken.exp,
        rotationIndex: Number.isInteger(rawToken.ri) ? rawToken.ri : 0,
        presenterLocation: rawToken.loc || null
      };
      if (token.v !== 1 || token.aud !== LUNCH_TOKEN_AUD ||
          token.grantHash !== await sha256b64u(grantPayload) ||
          typeof token.nonce !== 'string' || !/^[A-Za-z0-9_-]{12,64}$/.test(token.nonce) ||
          token.slot !== grant.slot || token.schoolDate !== grant.schoolDate ||
          !Number.isSafeInteger(token.issuedAt) || !Number.isSafeInteger(token.expiresAt) ||
          token.expiresAt <= token.issuedAt || token.expiresAt - token.issuedAt > LUNCH_MAX_TOKEN_TTL_MS) {
        return { valid: false, code: 'INVALID_TOKEN_CLAIMS', reason: 'Offline Lunch QR token payload is malformed.' };
      }
      if (effectiveNow < token.issuedAt - 60000 || effectiveNow >= token.expiresAt + 15000) {
        return { valid: false, code: 'EXPIRED_QR_TOKEN', reason: 'This rotating Lunch QR has expired. Scan the current code.' };
      }
      const replayKey = `${grant.grantId}:${token.nonce}`;
      if (seenNonces && seenNonces.has(replayKey)) {
        return { valid: false, code: 'QR_TOKEN_REPLAYED', reason: 'This rotating Lunch QR was already scanned on this device.' };
      }
      return {
        valid: true,
        replayKey,
        grant,
        token,
        grantPayload,
        grantSignature,
        tokenPayload,
        tokenSignature,
        effectiveNow
      };
    } catch {
      return { valid: false, code: 'VERIFICATION_FAILED', reason: 'Unable to verify offline Lunch QR.' };
    }
  }

  window.AttendigoOfflineQrClient = Object.freeze({
    PREFIX,
    LUNCH_PREFIX,
    signOfflineClassQrToken,
    verifyOfflineClassQr,
    signOfflineLunchQrToken,
    verifyOfflineLunchQr,
    parseLunchQrRaw,
    assessLunchLocationLocally,
    distanceMeters,
    manilaDateIso
  });
})();
