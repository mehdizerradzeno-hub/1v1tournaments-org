import {
  issueAcquisitionCredential,
  verifyAcquisitionCredential,
} from './_acquisition-credential.mjs';

import {
  deriveVisitorKey,
} from './_acquisition-ingestion.mjs';

import {
  reserveAcquisitionVisitor,
  recordAcquisitionVisit,
  withdrawAcquisitionVisitor,
} from './_acquisition-store.mjs';

import {
  ACQUISITION_POLICY_VERSION,
  ACQUISITION_SOURCES,
} from '../../src/lib/acquisitionAnalytics.js';

const SOURCES = new Set(ACQUISITION_SOURCES);

export async function processAcquisitionAction({
  payload,
  store,
  secret,
  internal,
  privacyRestricted = false,
  now = new Date(),
} = {}) {
  const timestamp = now.getTime();

  if (!Number.isSafeInteger(timestamp)) {
    throw new Error('Invalid acquisition clock.');
  }

  if (payload?.action === 'withdraw') {
    const claims = verifyAcquisitionCredential(
      payload.credential,
      {
        secret,
        now: timestamp,
        allowExpired: true,
      }
    );

    if (!claims) {
      return { status: 'invalid_credential' };
    }

    if (claims.expiresAt <= timestamp) {
      return {
        status: 'credential_expired',
      };
    }

    await withdrawAcquisitionVisitor(store, {
      visitorKey: deriveVisitorKey(
        claims.browserId, secret
      ),
      now,
      credentialExpiresAt: claims.expiresAt,
    });

    return { status: 'withdrawn' };
  }

  if (
    payload?.consent !== 'granted' ||
    payload?.policyVersion !== ACQUISITION_POLICY_VERSION ||
    internal !== false ||
    privacyRestricted
  ) {
    return { status: 'excluded' };
  }

  const source = SOURCES.has(payload.source)
    ? payload.source
    : 'direct_unknown';

  if (payload.action === 'initialize') {
    const issued = issueAcquisitionCredential({
      secret,
      now: timestamp,
    });

    const claims = verifyAcquisitionCredential(
      issued.credential,
      { secret, now: timestamp }
    );

    const reservation = await reserveAcquisitionVisitor(
      store,
      {
        visitorKey: deriveVisitorKey(
          claims.browserId, secret
        ),
        source,
        issuedAt: claims.issuedAt,
        expiresAt: claims.expiresAt,
        now,
      }
    );

    if (
      !reservation.modified ||
      reservation.record?.status !== 'pending'
    ) {
      throw new Error('Visitor reservation unavailable.');
    }

    return {
      status: 'initialized',
      credential: issued.credential,
      expiresAt: issued.expiresAt,
    };
  }

  if (payload.action !== 'visit') {
    return { status: 'unsupported' };
  }

  const claims = verifyAcquisitionCredential(
    payload.credential,
    { secret, now: timestamp }
  );

  if (!claims) {
    return { status: 'invalid_credential' };
  }

  const result = await recordAcquisitionVisit(store, {
    visitorKey: deriveVisitorKey(
      claims.browserId, secret
    ),
    source,
    internal: false,
    now,
    requireExisting: true,
    credentialExpiresAt: claims.expiresAt,
  });

  if (
    !result.record ||
    result.record.status !== 'active' ||
    result.record.expiresAt <= timestamp ||
    result.record.expiresAt !== claims.expiresAt
  ) {
    return { status: 'inactive' };
  }

  return { status: 'recorded' };
}
