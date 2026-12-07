import {
  acquisitionCollectionAllowed
} from './acquisitionAnalytics.js';

export const GOOGLE_CONSENT_KEY =
  '1v1-google-analytics-consent-v1';

export const GOOGLE_CONSENT_POLICY_VERSION =
  '2026-12-07';

export const GOOGLE_CONSENT_CHANGED =
  'one-v-one-google-analytics-consent-changed';

function storageFor(options) {
  return options.storage === undefined
    ? globalThis.localStorage
    : options.storage;
}

export function readGoogleConsent(options = {}) {
  try {
    const storage = storageFor(options);

    if (!storage) return 'undecided';

    const record = JSON.parse(
      storage.getItem(GOOGLE_CONSENT_KEY) || 'null'
    );

    if (
      record?.policyVersion !==
        GOOGLE_CONSENT_POLICY_VERSION ||
      !['granted', 'denied'].includes(record?.consent)
    ) {
      return 'undecided';
    }

    return record.consent;

  } catch {
    return 'undecided';
  }
}

export function googlePrivacyAllowed({
  navigatorValue = globalThis.navigator,
  internal = false
} = {}) {
  return acquisitionCollectionAllowed({
    consent: 'granted',
    navigatorValue,
    internal
  });
}

export function writeGoogleConsent(
  consent,
  options = {}
) {
  if (!['granted', 'denied'].includes(consent)) {
    return false;
  }

  if (
    consent === 'granted' &&
    !googlePrivacyAllowed(options)
  ) {
    return false;
  }

  try {
    const storage = storageFor(options);

    if (!storage) return false;

    storage.setItem(
      GOOGLE_CONSENT_KEY,
      JSON.stringify({
        policyVersion:
          GOOGLE_CONSENT_POLICY_VERSION,
        consent
      })
    );

    return true;

  } catch {
    return false;
  }
}

export function googleConsentAllowed(options = {}) {
  return (
    readGoogleConsent(options) === 'granted' &&
    googlePrivacyAllowed(options)
  );
}
