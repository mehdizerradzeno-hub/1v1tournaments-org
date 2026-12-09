import { Buffer } from 'node:buffer';
import { createHmac } from 'node:crypto';

import {
  ACQUISITION_POLICY_VERSION,
  ACQUISITION_SOURCES,
  isValidAcquisitionBrowserId,
} from '../../src/lib/acquisitionAnalytics.js';

const SOURCES = new Set(ACQUISITION_SOURCES);

export function acquisitionEnabled(
  environment = process.env
) {
  return environment.FIRST_PARTY_ACQUISITION_ENABLED === '1';
}

export function normalizeAcquisitionVisit(payload) {
  if (
    payload?.action !== 'visit' ||
    payload?.consent !== 'granted' ||
    payload?.policyVersion !== ACQUISITION_POLICY_VERSION ||
    !isValidAcquisitionBrowserId(payload?.browserId)
  ) {
    return null;
  }

  return {
    browserId: payload.browserId.toLowerCase(),
    source: SOURCES.has(payload.source)
      ? payload.source
      : 'direct_unknown',
  };
}

export function deriveVisitorKey(browserId, secret) {
  if (!isValidAcquisitionBrowserId(browserId)) {
    throw new Error('Invalid browser identifier.');
  }

  if (
    typeof secret !== 'string' ||
    Buffer.byteLength(secret, 'utf8') < 32
  ) {
    throw new Error('Acquisition signing configuration unavailable.');
  }

  return createHmac('sha256', secret)
    .update('1v1-acquisition:v1:')
    .update(browserId.toLowerCase())
    .digest('hex');
}

export function createAcquisitionVisit({
  normalizedVisit,
  visitorKey,
  firstSeen,
  internal,
  now = new Date(),
} = {}) {
  if (
    !normalizedVisit ||
    !SOURCES.has(normalizedVisit.source) ||
    !/^[a-f0-9]{64}$/.test(visitorKey || '') ||
    internal !== false ||
    !(now instanceof Date) ||
    !Number.isFinite(now.getTime())
  ) {
    return null;
  }

  const visitDate = now.toISOString().slice(0, 10);
  const observedFirstSeen = firstSeen ?? visitDate;

  if (
    typeof observedFirstSeen !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(observedFirstSeen) ||
    observedFirstSeen > visitDate
  ) {
    return null;
  }

  const parsed = new Date(
    observedFirstSeen + 'T00:00:00.000Z'
  );

  if (
    !Number.isFinite(parsed.getTime()) ||
    parsed.toISOString().slice(0, 10) !== observedFirstSeen
  ) {
    return null;
  }

  return {
    version: 1,
    visitorKey,
    consent: 'granted',
    internal: false,
    firstSeen: observedFirstSeen,
    visitDate,
    source: normalizedVisit.source,
  };
}
