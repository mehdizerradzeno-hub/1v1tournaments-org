import { Buffer } from 'node:buffer';
import {
  createHmac,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';

import {
  ACQUISITION_RETENTION_MS,
} from './_acquisition-store.mjs';

import {
  isValidAcquisitionBrowserId,
} from '../../src/lib/acquisitionAnalytics.js';

function signingKey(secret) {
  if (
    typeof secret !== 'string' ||
    Buffer.byteLength(secret, 'utf8') < 32
  ) {
    throw new Error('Acquisition credential configuration unavailable.');
  }

  return secret;
}

function sign(payload, secret) {
  return createHmac('sha256', signingKey(secret))
    .update('1v1-acquisition-credential:v1:')
    .update(payload)
    .digest('base64url');
}

export function issueAcquisitionCredential({
  secret,
  now = Date.now(),
} = {}) {
  if (!Number.isSafeInteger(now) || now < 0) {
    throw new Error('Invalid acquisition credential clock.');
  }

  const claims = {
    version: 1,
    browserId: randomUUID(),
    issuedAt: now,
    expiresAt: now + ACQUISITION_RETENTION_MS,
  };

  const payload = Buffer.from(
    JSON.stringify(claims)
  ).toString('base64url');

  return {
    credential: `${payload}.${sign(payload, secret)}`,
    expiresAt: claims.expiresAt,
  };
}

export function verifyAcquisitionCredential(
  credential,
  {
    secret,
    now = Date.now(),
    allowExpired = false,
  } = {}
) {
  signingKey(secret);

  if (
    !Number.isSafeInteger(now) ||
    now < 0 ||
    typeof credential !== 'string' ||
    credential.length > 1024 ||
    !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(credential)
  ) return null;

  const [payload, suppliedSignature] = credential.split('.');

  const expected = Buffer.from(
    sign(payload, secret),
    'utf8'
  );

  const supplied = Buffer.from(
    suppliedSignature,
    'utf8'
  );

  if (
    expected.length !== supplied.length ||
    !timingSafeEqual(expected, supplied)
  ) return null;

  try {
    const claims = JSON.parse(
      Buffer.from(payload, 'base64url').toString('utf8')
    );

    if (
      claims.version !== 1 ||
      !isValidAcquisitionBrowserId(claims.browserId) ||
      !Number.isSafeInteger(claims.issuedAt) ||
      !Number.isSafeInteger(claims.expiresAt) ||
      claims.issuedAt < 0 ||
      claims.issuedAt > now ||
      (
        claims.expiresAt <= now &&
        allowExpired !== true
      ) ||
      claims.expiresAt - claims.issuedAt !==
        ACQUISITION_RETENTION_MS
    ) return null;

    return {
      browserId: claims.browserId,
      issuedAt: claims.issuedAt,
      expiresAt: claims.expiresAt,
    };

  } catch {
    return null;
  }
}
