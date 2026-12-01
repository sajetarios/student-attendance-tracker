'use strict';
// Bounded, server-signed offline Teacher Lunch QR presenter grants and
// device-signed rotating token verification. Never distributes server signing
// private keys and never substitutes for authoritative server DTR, OB, leave,
// schedule, or revocation reconciliation upon synchronization.
const { createPrivateKey, createPublicKey, createHash, randomUUID, sign, verify } = require('node:crypto');
const { LUNCH_SLOTS } = require('./staff-lunch-challenge');
const { readWindows } = require('./staff-lunch-windows');

const MAX_LUNCH_GRANT_MS = 12 * 60 * 60 * 1000;
const MAX_LUNCH_TOKEN_TTL_MS = 60 * 1000;
const DEFAULT_ROTATION_MS = 30 * 1000;
const MAX_SYNC_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_FUTURE_SKEW_MS = 120 * 1000;
const CAPTURE_TOLERANCE_EARLY_MS = 60 * 1000;
const CAPTURE_TOLERANCE_LATE_MS = 90 * 1000;
const CAPTURE_TIGHT_EARLY_MS = 15 * 1000;
const CAPTURE_TIGHT_LATE_MS = 20 * 1000;

const LUNCH_GRANT_AUD = 'attendigo:offline-lunch-qr-grant:v1';
const LUNCH_TOKEN_AUD = 'attendigo:offline-lunch-qr-token:v1';
const LUNCH_CLAIM_AUD = 'attendigo:offline-lunch-claim:v1';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const NONCE_RE = /^[A-Za-z0-9_-]{12,64}$/;
const SIG_RE = /^[A-Za-z0-9_-]{86}$/;
const B64U_RE = /^[A-Za-z0-9_-]+$/;

class OfflineLunchQrGrantError extends Error {
  constructor(status, message, code = null) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function manilaDateFromMs(epochMs) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(new Date(epochMs));
  const map = Object.fromEntries(parts.map(p => [p.type, p.value]));
  return `${map.year}-${map.month}-${map.day}`;
}

function endOfManilaDayMs(schoolDate) {
  return Date.parse(String(schoolDate) + 'T23:59:59+08:00');
}

function signingKey(encoded) {
  try {
    if (typeof encoded !== 'string' || !encoded || encoded.length > 4096) throw Error();
    const key = createPrivateKey({ key: Buffer.from(encoded, 'base64'), format: 'der', type: 'pkcs8' });
    if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') throw Error();
    return key;
  } catch {
    throw new OfflineLunchQrGrantError(503, 'Offline Lunch QR signing is not configured.', 'OFFLINE_SIGNING_UNCONFIGURED');
  }
}

function parsePublicJwk(jwk) {
  try {
    if (!jwk || jwk.kty !== 'EC' || jwk.crv !== 'P-256' || 'd' in jwk ||
        !/^[A-Za-z0-9_-]{43}$/.test(jwk.x) || !/^[A-Za-z0-9_-]{43}$/.test(jwk.y)) {
      throw Error();
    }
    const clean = { crv: 'P-256', kty: 'EC', x: jwk.x, y: jwk.y };
    const key = createPublicKey({ key: clean, format: 'jwk' });
    return { key, jwk: clean };
  } catch {
    throw new OfflineLunchQrGrantError(400, 'A valid P-256 device public key is required.', 'INVALID_DEVICE_KEY');
  }
}

function thumbprint(jwk) {
  const { crv, kty, x, y } = jwk;
  return createHash('sha256').update(JSON.stringify({ crv, kty, x, y })).digest('base64url');
}

function computeLocationPolicyVersion(point) {
  if (!point || typeof point !== 'object') return null;
  const lat = Number(point.latitude);
  const lng = Number(point.longitude);
  const rad = Number(point.radiusMeters);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || !Number.isFinite(rad)) return null;
  const canonical = JSON.stringify({
    lat: Number(lat.toFixed(6)),
    lng: Number(lng.toFixed(6)),
    rad: Math.round(rad),
    campusId: point.campusId ? String(point.campusId) : null
  });
  return createHash('sha256').update(canonical).digest('hex').slice(0, 24);
}

function compactLocationFromToken(loc) {
  if (!loc || typeof loc !== 'object') return null;
  if (Array.isArray(loc)) {
    const [latitude, longitude, accuracyMeters, capturedAt] = loc;
    if (![latitude, longitude, accuracyMeters, capturedAt].every(n => typeof n === 'number' && Number.isFinite(n))) {
      return null;
    }
    return { latitude, longitude, accuracyMeters, capturedAt };
  }
  if (Array.isArray(loc.samples)) {
    const samples = loc.samples.map(s => Array.isArray(s)
      ? { latitude: s[0], longitude: s[1], accuracyMeters: s[2], capturedAt: s[3] }
      : s);
    return {
      latitude: loc.latitude ?? samples[0]?.latitude,
      longitude: loc.longitude ?? samples[0]?.longitude,
      accuracyMeters: loc.accuracyMeters ?? samples[0]?.accuracyMeters,
      capturedAt: loc.capturedAt ?? samples[0]?.capturedAt,
      samples
    };
  }
  if ([loc.latitude, loc.longitude, loc.accuracyMeters, loc.capturedAt].every(n => typeof n === 'number' && Number.isFinite(n))) {
    return {
      latitude: loc.latitude,
      longitude: loc.longitude,
      accuracyMeters: loc.accuracyMeters,
      capturedAt: loc.capturedAt
    };
  }
  return null;
}

function issueOfflineLunchQrGrant({
  grantId = randomUUID(),
  assignmentId,
  schoolId,
  departmentId,
  departmentName = '',
  presenterUserId,
  presenterName = '',
  schoolDate,
  slot,
  locationPolicyVersion,
  windows = null,
  sessionExpiresAt = null,
  devicePublicKey,
  privateKey,
  now = Date.now()
}) {
  if (!UUID_RE.test(String(grantId || '')) || !UUID_RE.test(String(assignmentId || '')) ||
      !UUID_RE.test(String(schoolId || '')) || !UUID_RE.test(String(departmentId || '')) ||
      !UUID_RE.test(String(presenterUserId || '')) || !DATE_RE.test(String(schoolDate || '')) ||
      !LUNCH_SLOTS.includes(slot) || typeof locationPolicyVersion !== 'string' ||
      locationPolicyVersion.length < 8 || !Number.isSafeInteger(now)) {
    throw new OfflineLunchQrGrantError(400, 'Invalid presenter assignment or policy scope for offline Lunch QR grant.', 'INVALID_GRANT_SCOPE');
  }
  const cleanWindows = windows == null ? null : readWindows(windows);
  if (windows != null && cleanWindows === undefined) {
    throw new OfflineLunchQrGrantError(400, 'Invalid department operating windows for offline Lunch QR grant.', 'INVALID_WINDOWS');
  }
  const dayEndMs = endOfManilaDayMs(schoolDate);
  const sessionEndMs = sessionExpiresAt ? (typeof sessionExpiresAt === 'number' ? sessionExpiresAt : Date.parse(sessionExpiresAt)) : Infinity;
  const expiresAt = Math.min(now + MAX_LUNCH_GRANT_MS, dayEndMs, Number.isFinite(sessionEndMs) ? sessionEndMs : Infinity);
  if (!Number.isFinite(expiresAt) || expiresAt <= now) {
    throw new OfflineLunchQrGrantError(409, 'Offline Lunch QR grant window has already ended for today.', 'GRANT_WINDOW_ENDED');
  }

  const issuer = signingKey(privateKey);
  const issuerJwk = createPublicKey(issuer).export({ format: 'jwk' });
  const issuerClean = { crv: issuerJwk.crv, kty: issuerJwk.kty, x: issuerJwk.x, y: issuerJwk.y };
  const device = parsePublicJwk(devicePublicKey);
  const deviceThumb = thumbprint(device.jwk);

  // Compact claim keys keep the resulting dual-signed QR concise and crisp for mobile cameras.
  const claims = {
    v: 1,
    aud: LUNCH_GRANT_AUD,
    gid: String(grantId),
    aid: String(assignmentId),
    sid: String(schoolId),
    did: String(departmentId),
    uid: String(presenterUserId),
    sl: slot,
    dt: String(schoolDate),
    lpv: String(locationPolicyVersion).slice(0, 32),
    dk: { x: device.jwk.x, y: device.jwk.y },
    dev: deviceThumb,
    iat: now,
    exp: Math.floor(expiresAt),
    kid: thumbprint(issuerClean)
  };
  if (cleanWindows && cleanWindows[slot]) {
    claims.win = [cleanWindows[slot].start, cleanWindows[slot].end];
  }
  if (departmentName) claims.dn = String(departmentName).slice(0, 64);
  if (presenterName) claims.pn = String(presenterName).slice(0, 64);

  const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
  const signature = sign('sha256', Buffer.from(payload), { key: issuer, dsaEncoding: 'ieee-p1363' }).toString('base64url');
  return {
    payload,
    signature,
    issuerPublicKey: issuerClean,
    deviceThumbprint: deviceThumb,
    claims: normalizeGrantClaims(claims)
  };
}

function normalizeGrantClaims(raw) {
  return {
    v: raw.v,
    aud: raw.aud,
    grantId: raw.gid,
    assignmentId: raw.aid,
    schoolId: raw.sid,
    departmentId: raw.did,
    departmentName: raw.dn || '',
    presenterUserId: raw.uid,
    presenterName: raw.pn || '',
    slot: raw.sl,
    schoolDate: raw.dt,
    locationPolicyVersion: raw.lpv,
    window: Array.isArray(raw.win) && raw.win.length === 2 ? { start: raw.win[0], end: raw.win[1] } : null,
    devicePublicKey: raw.dk ? { kty: 'EC', crv: 'P-256', x: raw.dk.x, y: raw.dk.y } : null,
    device: raw.dev,
    issuedAt: raw.iat,
    expiresAt: raw.exp,
    kid: raw.kid
  };
}

function verifyOfflineLunchQrToken({
  grantPayload,
  grantSignature,
  tokenPayload,
  tokenSignature,
  trustedIssuer,
  expectedSchoolId,
  expectedDepartmentId = null,
  capturedAtDevice = null,
  now = Date.now(),
  allowDelayedSync = false
}) {
  try {
    if (typeof grantPayload !== 'string' || grantPayload.length > 4096 || !B64U_RE.test(grantPayload) ||
        !SIG_RE.test(String(grantSignature || '')) ||
        typeof tokenPayload !== 'string' || tokenPayload.length > 2560 || !B64U_RE.test(tokenPayload) ||
        !SIG_RE.test(String(tokenSignature || '')) ||
        !Number.isSafeInteger(now)) {
      return { valid: false, code: 'MALFORMED_QR', reason: 'Offline Lunch QR structure or signature is malformed.' };
    }
    const issuer = parsePublicJwk(trustedIssuer);
    if (!verify('sha256', Buffer.from(grantPayload), { key: issuer.key, dsaEncoding: 'ieee-p1363' },
      Buffer.from(grantSignature, 'base64url'))) {
      return { valid: false, code: 'INVALID_GRANT_SIGNATURE', reason: 'Offline Lunch QR presenter grant signature is invalid or tampered.' };
    }
    const rawGrant = JSON.parse(Buffer.from(grantPayload, 'base64url').toString('utf8'));
    const grant = normalizeGrantClaims(rawGrant);
    if (grant.v !== 1 || grant.aud !== LUNCH_GRANT_AUD || grant.kid !== thumbprint(issuer.jwk) ||
        !UUID_RE.test(String(grant.grantId || '')) || !UUID_RE.test(String(grant.assignmentId || '')) ||
        !UUID_RE.test(String(grant.schoolId || '')) || !UUID_RE.test(String(grant.departmentId || '')) ||
        !UUID_RE.test(String(grant.presenterUserId || '')) || !LUNCH_SLOTS.includes(grant.slot) ||
        !DATE_RE.test(String(grant.schoolDate || '')) || typeof grant.locationPolicyVersion !== 'string' ||
        grant.locationPolicyVersion.length < 8 ||
        !Number.isSafeInteger(grant.issuedAt) || !Number.isSafeInteger(grant.expiresAt) ||
        grant.expiresAt <= grant.issuedAt || grant.expiresAt - grant.issuedAt > MAX_LUNCH_GRANT_MS) {
      return { valid: false, code: 'INVALID_GRANT_CLAIMS', reason: 'Offline Lunch QR presenter grant claims are invalid.' };
    }
    if (expectedSchoolId && grant.schoolId !== String(expectedSchoolId)) {
      return { valid: false, code: 'SCHOOL_MISMATCH', reason: 'This Lunch QR belongs to a different school.' };
    }
    if (expectedDepartmentId && grant.departmentId !== String(expectedDepartmentId)) {
      return { valid: false, code: 'DEPARTMENT_MISMATCH', reason: 'Use your own department Lunch QR or Gatekeeper scanning.' };
    }

    const device = parsePublicJwk(grant.devicePublicKey);
    if (grant.device !== thumbprint(device.jwk)) {
      return { valid: false, code: 'DEVICE_BINDING_MISMATCH', reason: 'Presenter device key binding mismatch.' };
    }
    if (!verify('sha256', Buffer.from(tokenPayload), { key: device.key, dsaEncoding: 'ieee-p1363' },
      Buffer.from(tokenSignature, 'base64url'))) {
      return { valid: false, code: 'INVALID_TOKEN_SIGNATURE', reason: 'Presenter device signature on Lunch QR is invalid or tampered.' };
    }

    const rawToken = JSON.parse(Buffer.from(tokenPayload, 'base64url').toString('utf8'));
    const expectedGrantHash = createHash('sha256').update(grantPayload).digest('base64url');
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
      presenterLocation: compactLocationFromToken(rawToken.loc)
    };
    if (token.v !== 1 || token.aud !== LUNCH_TOKEN_AUD ||
        token.grantHash !== expectedGrantHash ||
        typeof token.nonce !== 'string' || !NONCE_RE.test(token.nonce) ||
        token.slot !== grant.slot || token.schoolDate !== grant.schoolDate ||
        !Number.isSafeInteger(token.issuedAt) || !Number.isSafeInteger(token.expiresAt) ||
        token.expiresAt <= token.issuedAt ||
        token.expiresAt - token.issuedAt > MAX_LUNCH_TOKEN_TTL_MS) {
      return { valid: false, code: 'INVALID_TOKEN_CLAIMS', reason: 'Offline Lunch QR token payload is malformed or exceeds validity bounds.' };
    }

    // Token must have been issued within the presenter's grant window and matching Manila date.
    if (token.issuedAt < grant.issuedAt - 60000 || token.issuedAt >= grant.expiresAt) {
      return { valid: false, code: 'EXPIRED_PRESENTER_GRANT', reason: 'Lunch QR was generated outside the presenter authorization window.' };
    }
    if (manilaDateFromMs(token.issuedAt) !== grant.schoolDate) {
      return { valid: false, code: 'DATE_CLOCK_MISMATCH', reason: 'Lunch QR timestamp does not match the authorized Manila school date.' };
    }
    if (token.issuedAt > now + MAX_FUTURE_SKEW_MS) {
      return { valid: false, code: 'FUTURE_TIMESTAMP_REJECTED', reason: 'Lunch QR timestamp is ahead of server time. Check presenter device clock.' };
    }

    let clockDriftReview = false;
    let captureMs = token.issuedAt;
    if (capturedAtDevice != null) {
      const parsedCapture = typeof capturedAtDevice === 'number' ? capturedAtDevice : Date.parse(capturedAtDevice);
      if (!Number.isFinite(parsedCapture)) {
        return { valid: false, code: 'INVALID_CAPTURE_TIME', reason: 'Invalid attendance capture timestamp.' };
      }
      captureMs = Math.floor(parsedCapture);
      if (captureMs > now + MAX_FUTURE_SKEW_MS) {
        return { valid: false, code: 'FUTURE_CAPTURE_TIME', reason: 'Attendance capture time is ahead of server time.' };
      }
      // Reject screenshots of expired QR codes or severely manipulated claimant clocks.
      if (captureMs < token.issuedAt - CAPTURE_TOLERANCE_EARLY_MS ||
          captureMs > token.expiresAt + CAPTURE_TOLERANCE_LATE_MS) {
        return {
          valid: false,
          code: captureMs > token.expiresAt + CAPTURE_TOLERANCE_LATE_MS ? 'EXPIRED_QR_TOKEN' : 'CLOCK_MANIPULATION_DETECTED',
          reason: captureMs > token.expiresAt + CAPTURE_TOLERANCE_LATE_MS
            ? 'This Lunch QR had already expired when scanned. Scan the current rotating QR.'
            : 'Device clock mismatch detected between presenter QR and scanner capture time.'
        };
      }
      if (captureMs < token.issuedAt - CAPTURE_TIGHT_EARLY_MS ||
          captureMs > token.expiresAt + CAPTURE_TIGHT_LATE_MS) {
        clockDriftReview = true;
      }
    }

    if (!allowDelayedSync) {
      if (now < grant.issuedAt - 60000 || now >= grant.expiresAt) {
        return { valid: false, code: 'EXPIRED_PRESENTER_GRANT', reason: 'Presenter offline authorization has expired.' };
      }
      if (now < token.issuedAt - CAPTURE_TOLERANCE_EARLY_MS || now >= token.expiresAt) {
        return { valid: false, code: 'EXPIRED_QR_TOKEN', reason: 'This rotating Lunch QR has expired. Scan the current code.' };
      }
    } else if (now - token.issuedAt > MAX_SYNC_AGE_MS) {
      return { valid: false, code: 'SYNC_WINDOW_EXPIRED', reason: 'Offline Lunch QR capture is older than 7 days. Use the Missing Scan review workflow.' };
    }

    return {
      valid: true,
      grant,
      token,
      captureMs,
      clockDriftReview
    };
  } catch {
    return { valid: false, code: 'VERIFICATION_FAILED', reason: 'Unable to verify offline Lunch QR cryptographic proof.' };
  }
}

function verifyLunchClaimantProof({
  claimantProof,
  operationId,
  grantPayload,
  tokenPayload,
  capturedAtDevice,
  auth,
  trustedIssuer
}) {
  if (!claimantProof) return { provided: false, valid: true };
  try {
    const { verifyOfflineLease } = require('./offline-authorization-lease');
    if (!claimantProof.lease || !claimantProof.devicePublicKey || !SIG_RE.test(String(claimantProof.signature || ''))) {
      return { provided: true, valid: false, reason: 'Malformed claimant device proof.' };
    }
    const captureMs = typeof capturedAtDevice === 'number' ? capturedAtDevice : Date.parse(capturedAtDevice);
    if (!Number.isFinite(captureMs)) return { provided: true, valid: false, reason: 'Invalid capture time for device proof.' };
    const rawLease = JSON.parse(Buffer.from(claimantProof.lease.payload, 'base64url').toString('utf8'));
    const expected = {
      role: auth.role,
      schoolId: String(auth.schoolId),
      accountId: String(auth.userId),
      departmentId: auth.departmentId == null ? null : String(auth.departmentId),
      epoch: rawLease.epoch
    };
    const verifiedLease = verifyOfflineLease({
      lease: claimantProof.lease,
      trustedIssuer,
      expected,
      devicePublicKey: claimantProof.devicePublicKey,
      now: Math.floor(captureMs),
      lastObservedAt: Math.floor(captureMs)
    });
    if (!verifiedLease) {
      return { provided: true, valid: false, reason: 'Claimant offline lease is invalid, expired, or belongs to a different account/device.' };
    }
    const pub = parsePublicJwk(claimantProof.devicePublicKey);
    const bytes = Buffer.from(JSON.stringify([
      LUNCH_CLAIM_AUD,
      String(operationId),
      String(grantPayload),
      String(tokenPayload),
      String(capturedAtDevice)
    ]));
    const ok = verify('sha256', bytes, { key: pub.key, dsaEncoding: 'ieee-p1363' }, Buffer.from(claimantProof.signature, 'base64url'));
    return ok ? { provided: true, valid: true, claims: verifiedLease } : { provided: true, valid: false, reason: 'Claimant device signature verification failed.' };
  } catch {
    return { provided: true, valid: false, reason: 'Unable to verify claimant device proof.' };
  }
}

function minuteOfHHMM(hhmm) {
  if (typeof hhmm !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(hhmm)) return null;
  return Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
}

function evaluateLunchChronology(existingSlots = {}, slot, captureHHMM) {
  const at = minuteOfHHMM(captureHHMM);
  if (at === null || !LUNCH_SLOTS.includes(slot)) {
    return { ok: false, reason: 'INVALID_CHRONOLOGY_INPUT' };
  }
  const amIn = minuteOfHHMM(existingSlots.AM_IN);
  const amOut = minuteOfHHMM(existingSlots.AM_OUT);
  const pmIn = minuteOfHHMM(existingSlots.PM_IN);
  const pmOut = minuteOfHHMM(existingSlots.PM_OUT);

  if (slot === 'AM_OUT') {
    if (amIn !== null && at <= amIn) return { ok: false, reason: 'AM_OUT_BEFORE_AM_IN' };
    if (pmIn !== null && at > pmIn) return { ok: false, reason: 'AM_OUT_AFTER_PM_IN' };
    if (pmOut !== null && at >= pmOut) return { ok: false, reason: 'AM_OUT_AFTER_PM_OUT' };
  } else if (slot === 'PM_IN') {
    if (amIn !== null && at <= amIn) return { ok: false, reason: 'PM_IN_BEFORE_AM_IN' };
    if (amOut !== null && at < amOut) return { ok: false, reason: 'PM_IN_BEFORE_AM_OUT' };
    if (pmOut !== null && at >= pmOut) return { ok: false, reason: 'PM_IN_AFTER_PM_OUT' };
  }
  return { ok: true, reason: null };
}

module.exports = {
  issueOfflineLunchQrGrant,
  verifyOfflineLunchQrToken,
  verifyLunchClaimantProof,
  computeLocationPolicyVersion,
  evaluateLunchChronology,
  manilaDateFromMs,
  OfflineLunchQrGrantError,
  MAX_LUNCH_GRANT_MS,
  MAX_LUNCH_TOKEN_TTL_MS,
  DEFAULT_ROTATION_MS,
  MAX_SYNC_AGE_MS,
  LUNCH_GRANT_AUD,
  LUNCH_TOKEN_AUD,
  LUNCH_CLAIM_AUD
};
