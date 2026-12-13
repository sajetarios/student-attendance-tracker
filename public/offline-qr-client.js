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
      const normGrade = v => String(v ?? '').trim().toLowerCase().replace(/^grade\s*/i, '');
      const normSection = v => String(v ?? '').trim().toLowerCase().replace(/[\s._-]+/g, '');
      if (expectedGradeLevel != null && normGrade(grant.gradeLevel) !== normGrade(expectedGradeLevel)) {
        return { valid: false, reason: 'This QR is for a different grade level.' };
      }
      if (expectedSection && normSection(grant.section) !== normSection(expectedSection)) {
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

  window.AttendigoOfflineQrClient = Object.freeze({
    PREFIX,
    signOfflineClassQrToken,
    verifyOfflineClassQr
  });
})();
