import {
  ACQUISITION_POLICY_VERSION,
  acquisitionCollectionAllowed,
  createAcquisitionBrowserId,
  isValidAcquisitionBrowserId,
} from './acquisitionAnalytics.js';

export const ACQUISITION_CONSENT_KEY =
  '1v1-acquisition-consent-v1';

export const ACQUISITION_BROWSER_KEY =
  '1v1-acquisition-browser-v1';

export const ACQUISITION_MAX_AGE_MS =
  90 * 24 * 60 * 60 * 1000;

function resolveStorage(storage) {
  try {
    return storage === undefined
      ? globalThis.localStorage
      : storage;
  } catch {
    return null;
  }
}

export function readAcquisitionConsent(options = {}) {
  try {
    const storage = resolveStorage(options.storage);
    const record = JSON.parse(
      storage?.getItem(ACQUISITION_CONSENT_KEY) || 'null'
    );

    if (
      record?.policyVersion !== ACQUISITION_POLICY_VERSION ||
      !['granted', 'denied'].includes(record?.consent)
    ) {
      return 'undecided';
    }

    return record.consent;
  } catch {
    return 'undecided';
  }
}

export function setAcquisitionConsent(consent, options = {}) {
  if (!['granted', 'denied'].includes(consent)) {
    return false;
  }

  try {
    const storage = resolveStorage(options.storage);
    if (!storage) return false;

    if (consent === 'denied') {
      storage.removeItem(ACQUISITION_BROWSER_KEY);
    }

    storage.setItem(
      ACQUISITION_CONSENT_KEY,
      JSON.stringify({
        policyVersion: ACQUISITION_POLICY_VERSION,
        consent,
      })
    );

    return true;
  } catch {
    return false;
  }
}

export function getAcquisitionBrowser(options = {}) {
  const storage = resolveStorage(options.storage);
  if (!storage) return null;

  const consent = readAcquisitionConsent({ storage });

  if (!acquisitionCollectionAllowed({
    consent,
    navigatorValue: options.navigatorValue,
    internal: options.internal,
  })) {
    try {
      storage.removeItem(ACQUISITION_BROWSER_KEY);
    } catch {}

    return null;
  }

  const now = options.now ?? Date.now();

  if (!Number.isFinite(now) || now < 0) return null;

  try {
    const current = JSON.parse(
      storage.getItem(ACQUISITION_BROWSER_KEY) || 'null'
    );

    if (
      isValidAcquisitionBrowserId(current?.id) &&
      Number.isFinite(current?.createdAt) &&
      current.createdAt <= now &&
      now - current.createdAt < ACQUISITION_MAX_AGE_MS
    ) {
      return current;
    }

    const id = createAcquisitionBrowserId(
      options.cryptoValue
    );

    if (!isValidAcquisitionBrowserId(id)) return null;

    const next = {
      id,
      createdAt: now,
    };

    storage.setItem(
      ACQUISITION_BROWSER_KEY,
      JSON.stringify(next)
    );

    return next;

  } catch {
    return null;
  }
}
