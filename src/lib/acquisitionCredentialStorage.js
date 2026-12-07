import {
  ACQUISITION_POLICY_VERSION,
  acquisitionCollectionAllowed,
} from './acquisitionAnalytics.js';

export const ACQUISITION_STATE_KEY =
  '1v1-acquisition-state-v2';

const MAX_AGE_MS = 90 * 24 * 60 * 60 * 1000;

function resolveStorage(storage) {
  try {
    return storage === undefined
      ? globalThis.localStorage
      : storage;
  } catch {
    return null;
  }
}

function emptyState() {
  return {
    policyVersion: ACQUISITION_POLICY_VERSION,
    consent: 'undecided',
    consentRevision: 0,
    internal: false,
    credential: null,
    pendingWithdrawal: null,
  };
}

function validCredential(record) {
  return Boolean(
    record &&
    typeof record.credential === 'string' &&
    record.credential.length <= 1024 &&
    /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(
      record.credential
    ) &&
    Number.isSafeInteger(record.expiresAt) &&
    record.expiresAt > 0
  );
}

export function readAcquisitionState(options = {}) {
  try {
    const storage = resolveStorage(options.storage);

    if (!storage) return null;

    const raw = storage.getItem(ACQUISITION_STATE_KEY);

    if (raw === null) return emptyState();

    const state = JSON.parse(raw);

    if (
      !state ||
      state.policyVersion !== ACQUISITION_POLICY_VERSION ||
      !['undecided', 'granted', 'denied'].includes(
        state.consent
      ) ||
      (
        state.consentRevision !== undefined &&
        (
          !Number.isSafeInteger(state.consentRevision) ||
          state.consentRevision < 0
        )
      ) ||
      typeof state.internal !== 'boolean' ||
      (state.credential !== null &&
        !validCredential(state.credential)) ||
      (state.pendingWithdrawal !== null &&
        !validCredential(state.pendingWithdrawal)) ||
      (state.credential && state.pendingWithdrawal)
    ) return null;

    return {
      policyVersion: ACQUISITION_POLICY_VERSION,
      consent: state.consent,
      consentRevision: state.consentRevision ?? 0,
      internal: state.internal,
      credential: state.credential,
      pendingWithdrawal: state.pendingWithdrawal,
    };

  } catch {
    return null;
  }
}

function saveState(state, options) {
  try {
    const storage = resolveStorage(options.storage);

    if (!storage) return false;

    storage.setItem(
      ACQUISITION_STATE_KEY,
      JSON.stringify(state)
    );

    return true;
  } catch {
    return false;
  }
}

export function changeAcquisitionConsent(
  consent,
  options = {}
) {
  if (!['granted', 'denied'].includes(consent)) {
    return false;
  }

  const state = readAcquisitionState(options);

  if (!state) return false;

  if (consent === 'denied') {
    state.pendingWithdrawal =
      state.pendingWithdrawal || state.credential;

    state.credential = null;
  }

  if (
    state.consentRevision >= Number.MAX_SAFE_INTEGER
  ) return false;

  state.consent = consent;
  state.consentRevision++;

  return saveState(state, options);
}

export function excludeInternalBrowser(options = {}) {
  const state = readAcquisitionState(options);

  if (!state) return false;

  state.internal = true;

  state.pendingWithdrawal =
    state.pendingWithdrawal || state.credential;

  state.credential = null;

  return saveState(state, options);
}

export function getAcquisitionCredential(options = {}) {
  const state = readAcquisitionState(options);

  if (!state) return null;

  const allowed = acquisitionCollectionAllowed({
    consent: state.consent,
    internal: state.internal || options.internal === true,
    navigatorValue: options.navigatorValue,
  });

  if (!allowed || state.pendingWithdrawal) {
    return null;
  }

  const now = options.now ?? Date.now();

  if (
    !Number.isSafeInteger(now) ||
    !state.credential ||
    state.credential.expiresAt <= now
  ) return null;

  return state.credential;
}

export function storeAcquisitionCredential(
  credential,
  options = {}
) {
  const state = readAcquisitionState(options);
  const now = options.now ?? Date.now();

  if (
    !state ||
    !Number.isSafeInteger(now) ||
    !validCredential(credential) ||
    credential.expiresAt <= now ||
    credential.expiresAt > now + MAX_AGE_MS ||
    state.pendingWithdrawal ||
    !acquisitionCollectionAllowed({
      consent: state.consent,
      internal: state.internal || options.internal === true,
      navigatorValue: options.navigatorValue,
    })
  ) return false;

  if (
    state.credential &&
    state.credential.expiresAt > now &&
    state.credential.credential !== credential.credential
  ) return false;

  state.credential = {
    credential: credential.credential,
    expiresAt: credential.expiresAt,
  };

  return saveState(state, options);
}

export function queueAcquisitionWithdrawal(options = {}) {
  const state = readAcquisitionState(options);

  if (!state) return false;

  state.pendingWithdrawal =
    state.pendingWithdrawal || state.credential;

  state.credential = null;

  return saveState(state, options);
}

export function getPendingAcquisitionWithdrawal(
  options = {}
) {
  return readAcquisitionState(options)
    ?.pendingWithdrawal || null;
}

export function acknowledgeAcquisitionWithdrawal(
  credential,
  options = {}
) {
  const state = readAcquisitionState(options);

  if (
    !state ||
    !state.pendingWithdrawal ||
    state.pendingWithdrawal.credential !== credential
  ) return false;

  state.pendingWithdrawal = null;

  return saveState(state, options);
}
