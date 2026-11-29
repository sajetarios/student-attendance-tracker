'use strict';
// Bounded, server-signed offline Teacher Class QR grants and device-signed
// rotating token verification. Never substitutes for authoritative server
// enrollment, suspension, or finalized-register checks upon synchronization.
const { createPrivateKey, createPublicKey, createHash, sign, verify } = require('node:crypto');
const MAX_GRANT_MS = 12 * 60 * 60 * 1000;
const MAX_TOKEN_TTL_MS = 5 * 60 * 1000;
const GRANT_AUD = 'attendigo:offline-class-qr-grant:v1';
const TOKEN_AUD = 'attendigo:offline-class-qr-token:v1';

class OfflineQrGrantError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function signingKey(encoded) {
  try {
    if (typeof encoded !== 'string' || !encoded || encoded.length > 4096) throw Error();
    const key = createPrivateKey({ key: Buffer.from(encoded, 'base64'), format: 'der', type: 'pkcs8' });
    if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') throw Error();
    return key;
  } catch {
    throw new OfflineQrGrantError(503, 'Offline QR grant signing is not configured.');
  }
}

function parsePublicJwk(jwk) {
  try {
    if (!jwk || jwk.kty !== 'EC' || jwk.crv !== 'P-256' || 'd' in jwk ||
        !/^[A-Za-z0-9_-]{43}$/.test(jwk.x) || !/^[A-Za-z0-9_-]{43}$/.test(jwk.y)) throw Error();
    const clean = { crv: 'P-256', kty: 'EC', x: jwk.x, y: jwk.y };
    const key = createPublicKey({ key: clean, format: 'jwk' });
    return { key, jwk: clean };
  } catch {
    throw new OfflineQrGrantError(400, 'A valid P-256 device public key is required.');
  }
}

function thumbprint(jwk) {
  const { crv, kty, x, y } = jwk;
  return createHash('sha256').update(JSON.stringify({ crv, kty, x, y })).digest('base64url');
}

function issueOfflineClassQrGrant({
  schoolId, periodId, schoolDate, teacherUserId, gradeLevel, section,
  subjectName, startsAt, closesAt, devicePublicKey, privateKey, now = Date.now()
}) {
  const startMs = typeof startsAt === 'number' ? startsAt : Date.parse(startsAt);
  const closeMs = typeof closesAt === 'number' ? closesAt : Date.parse(closesAt);
  if (!schoolId || !periodId || !/^\d{4}-\d{2}-\d{2}$/.test(String(schoolDate || '')) ||
      !teacherUserId || !section || !subjectName ||
      !Number.isSafeInteger(now) || !Number.isFinite(startMs) || !Number.isFinite(closeMs) ||
      closeMs <= startMs || closeMs <= now) {
    throw new OfflineQrGrantError(400, 'Invalid scheduled class window for offline QR grant.');
  }
  const issuer = signingKey(privateKey);
  const issuerJwk = createPublicKey(issuer).export({ format: 'jwk' });
  const issuerClean = { crv: issuerJwk.crv, kty: issuerJwk.kty, x: issuerJwk.x, y: issuerJwk.y };
  const device = parsePublicJwk(devicePublicKey);
  const expiresAt = Math.min(closeMs, now + MAX_GRANT_MS);
  const claims = {
    v: 1,
    aud: GRANT_AUD,
    schoolId: String(schoolId),
    periodId: String(periodId),
    schoolDate: String(schoolDate),
    teacherUserId: String(teacherUserId),
    gradeLevel: String(gradeLevel),
    section: String(section),
    subjectName: String(subjectName).slice(0, 120),
    startsAt: startMs,
    closesAt: closeMs,
    devicePublicKey: device.jwk,
    device: thumbprint(device.jwk),
    issuedAt: now,
    expiresAt,
    kid: thumbprint(issuerClean)
  };
  const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
  const signature = sign('sha256', Buffer.from(payload), { key: issuer, dsaEncoding: 'ieee-p1363' }).toString('base64url');
  return { payload, signature, issuerPublicKey: issuerClean, claims };
}

function verifyOfflineClassQrToken({
  grantPayload, grantSignature, tokenPayload, tokenSignature,
  trustedIssuer, expectedSchoolId, now = Date.now(), allowPostWindowGraceMs = 0
}) {
  try {
    if (typeof grantPayload !== 'string' || grantPayload.length > 4096 || !/^[A-Za-z0-9_-]+$/.test(grantPayload) ||
        !/^[A-Za-z0-9_-]{86}$/.test(String(grantSignature || '')) ||
        typeof tokenPayload !== 'string' || tokenPayload.length > 2048 || !/^[A-Za-z0-9_-]+$/.test(tokenPayload) ||
        !/^[A-Za-z0-9_-]{86}$/.test(String(tokenSignature || '')) ||
        !Number.isSafeInteger(now)) {
      return null;
    }
    const issuer = parsePublicJwk(trustedIssuer);
    if (!verify('sha256', Buffer.from(grantPayload), { key: issuer.key, dsaEncoding: 'ieee-p1363' },
      Buffer.from(grantSignature, 'base64url'))) {
      return null;
    }
    const grant = JSON.parse(Buffer.from(grantPayload, 'base64url').toString('utf8'));
    if (grant.v !== 1 || grant.aud !== GRANT_AUD || grant.kid !== thumbprint(issuer.jwk) ||
        !grant.schoolId || !grant.periodId || !/^\d{4}-\d{2}-\d{2}$/.test(grant.schoolDate || '') ||
        !grant.teacherUserId || !grant.section || !grant.subjectName ||
        !Number.isSafeInteger(grant.startsAt) || !Number.isSafeInteger(grant.closesAt) ||
        !Number.isSafeInteger(grant.issuedAt) || !Number.isSafeInteger(grant.expiresAt) ||
        grant.closesAt <= grant.startsAt || grant.expiresAt <= grant.issuedAt ||
        grant.expiresAt - grant.issuedAt > MAX_GRANT_MS) {
      return null;
    }
    if (expectedSchoolId && grant.schoolId !== String(expectedSchoolId)) return null;
    const device = parsePublicJwk(grant.devicePublicKey);
    if (grant.device !== thumbprint(device.jwk)) return null;
    if (!verify('sha256', Buffer.from(tokenPayload), { key: device.key, dsaEncoding: 'ieee-p1363' },
      Buffer.from(tokenSignature, 'base64url'))) {
      return null;
    }
    const token = JSON.parse(Buffer.from(tokenPayload, 'base64url').toString('utf8'));
    if (token.v !== 1 || token.aud !== TOKEN_AUD ||
        token.grantHash !== createHash('sha256').update(grantPayload).digest('base64url') ||
        typeof token.nonce !== 'string' || !/^[A-Za-z0-9_-]{12,64}$/.test(token.nonce) ||
        !Number.isSafeInteger(token.issuedAt) || !Number.isSafeInteger(token.expiresAt) ||
        token.expiresAt <= token.issuedAt || token.expiresAt - token.issuedAt > MAX_TOKEN_TTL_MS ||
        token.issuedAt < grant.startsAt - 60000 || token.issuedAt >= grant.closesAt) {
      return null;
    }
    // Live offline scan checks now against token window; server sync may accept
    // an offline-captured token within the bounded class-day synchronization grace
    // while strictly enforcing grant/token cryptographic validity and schedule rules.
    if (allowPostWindowGraceMs === 0) {
      if (now < grant.startsAt || now >= grant.closesAt || now >= grant.expiresAt ||
          now < token.issuedAt - 60000 || now >= token.expiresAt) {
        return null;
      }
    } else if (now > grant.closesAt + allowPostWindowGraceMs || token.issuedAt > now + 120000) {
      return null;
    }
    return { grant, token };
  } catch {
    return null;
  }
}

module.exports = {
  issueOfflineClassQrGrant,
  verifyOfflineClassQrToken,
  OfflineQrGrantError,
  MAX_GRANT_MS,
  MAX_TOKEN_TTL_MS,
  GRANT_AUD,
  TOKEN_AUD
};
