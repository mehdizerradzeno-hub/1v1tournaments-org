import {
  ACQUISITION_POLICY_VERSION,
  acquisitionCollectionAllowed,
  classifyAcquisitionSource,
} from './acquisitionAnalytics.js';

import {
  readAcquisitionState,
  changeAcquisitionConsent,
  getAcquisitionCredential,
  storeAcquisitionCredential,
  queueAcquisitionWithdrawal,
  getPendingAcquisitionWithdrawal,
  acknowledgeAcquisitionWithdrawal,
  excludeInternalBrowser,
} from './acquisitionCredentialStorage.js';

const ENDPOINT =
  '/.netlify/functions/acquisition-analytics';

const ALLOWED_ORIGINS = new Set([
  'https://1v1tournaments.org',
  'https://www.1v1tournaments.org',
]);

export function createAcquisitionClient({
  storage,
  fetchValue = globalThis.fetch,
  navigatorValue = globalThis.navigator,
  locationValue = globalThis.location,
  documentValue = globalThis.document,
  clock = Date.now,
  lockManager = globalThis.navigator?.locks,
  requestTimeoutMs = 10000,
} = {}) {
  let inFlight = null;

  function options() {
    return {
      storage,
      navigatorValue,
      now: clock(),
    };
  }

  async function request(payload) {
    if (
      !ALLOWED_ORIGINS.has(locationValue?.origin) ||
      typeof fetchValue !== 'function'
    ) {
      return { status: 'unavailable' };
    }

    const controller = new AbortController();

    const timeout = setTimeout(
      () => controller.abort(),
      requestTimeoutMs
    );

    try {
      const response = await fetchValue(ENDPOINT, {
        signal: controller.signal,
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
      });

      const data = await response.json();

      if (
        !data ||
        typeof data !== 'object' ||
        Array.isArray(data) ||
        typeof data.status !== 'string'
      ) {
        return { status: 'unavailable' };
      }

      if (!response.ok) {
        const allowedFailures = new Set([
          'invalid_credential',
          'inactive',
          'rate_limited',
          'disabled',
          'unavailable',
        ]);

        return {
          status: allowedFailures.has(data.status)
            ? data.status
            : 'unavailable',
        };
      }

      const expected = {
        initialize: ['initialized', 'excluded', 'disabled'],
        visit: ['recorded', 'excluded', 'disabled'],
        withdraw: [
          'withdrawn',
          'credential_expired',
        ],
      };

      if (
        !expected[payload.action]?.includes(data.status)
      ) {
        return { status: 'unavailable' };
      }

      if (data.status === 'initialized') {
        if (
          typeof data.credential !== 'string' ||
          data.credential.length > 1024 ||
          !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(
            data.credential
          ) ||
          !Number.isSafeInteger(data.expiresAt) ||
          data.expiresAt <= clock()
        ) {
          return { status: 'unavailable' };
        }

        return {
          status: 'initialized',
          credential: data.credential,
          expiresAt: data.expiresAt,
        };
      }

      return {
        status: data.status,
        ...(data.status === 'excluded'
          ? { internal: data.internal === true }
          : {}),
      };

    } catch {
      return { status: 'unavailable' };
    } finally {
      clearTimeout(timeout);
    }
  }

  async function deliverWithdrawal() {
    const pending =
      getPendingAcquisitionWithdrawal(options());

    if (!pending) {
      return { status: 'no_pending_withdrawal' };
    }

    const result = await request({
      action: 'withdraw',
      credential: pending.credential,
    });

    if (
      result.status === 'withdrawn' ||
      result.status === 'credential_expired'
    ) {
      const saved = acknowledgeAcquisitionWithdrawal(
        pending.credential,
        options()
      );

      return {
        status: saved
          ? result.status
          : 'storage_unavailable',
      };
    }

    return { status: 'withdrawal_pending' };
  }

  async function runVisit() {
    let state = readAcquisitionState(options());

    if (!state) {
      return { status: 'storage_unavailable' };
    }

    const allowed = acquisitionCollectionAllowed({
      consent: state.consent,
      internal: state.internal,
      navigatorValue,
    });

    if (!allowed && state.credential) {
      if (!queueAcquisitionWithdrawal(options())) {
        return { status: 'storage_unavailable' };
      }
    }

    if (getPendingAcquisitionWithdrawal(options())) {
      const result = await deliverWithdrawal();

      if (
        result.status !== 'withdrawn' &&
        result.status !== 'credential_expired'
      ) {
        return result;
      }
    }

    state = readAcquisitionState(options());

    if (!state || !acquisitionCollectionAllowed({
      consent: state.consent,
      internal: state.internal,
      navigatorValue,
    })) {
      return { status: 'excluded' };
    }

    const consentRevision = state.consentRevision;

    const existing =
      getAcquisitionCredential(options());

    const payload = {
      action: existing ? 'visit' : 'initialize',
      consent: 'granted',
      policyVersion: ACQUISITION_POLICY_VERSION,
      source: classifyAcquisitionSource({
        locationUrl: locationValue?.href || '',
        referrer: documentValue?.referrer || '',
      }),
      ...(existing
        ? { credential: existing.credential }
        : {}),
    };

    let result = await request(payload);

    if (
      !existing &&
      result.status === 'initialized'
    ) {
      const credential = {
        credential: result.credential,
        expiresAt: result.expiresAt,
      };

      const current = readAcquisitionState(options());

      if (
        !current ||
        current.consentRevision !== consentRevision ||
        !storeAcquisitionCredential(
          credential, options()
        )
      ) {
        // An unconfirmed reservation is never counted.
        await request({
          action: 'withdraw',
          credential: credential.credential,
        });

        return {
          status: 'initialization_cancelled',
        };
      }

      const confirmed =
        getAcquisitionCredential(options());

      if (
        !confirmed ||
        confirmed.credential !== credential.credential
      ) {
        return { status: 'excluded' };
      }

      result = await request({
        ...payload,
        action: 'visit',
        credential: confirmed.credential,
      });
    }

    if (
      result.status === 'excluded' &&
      result.internal === true
    ) {
      if (!excludeInternalBrowser(options())) {
        return { status: 'storage_unavailable' };
      }

      await deliverWithdrawal();

      return { status: 'internal_excluded' };
    }

    return { status: result.status || 'unavailable' };
  }

  async function coordinated(operation) {
    if (typeof lockManager?.request !== 'function') {
      return { status: 'coordination_unavailable' };
    }

    try {
      return await lockManager.request(
        '1v1-acquisition-lifecycle-v2',
        { mode: 'exclusive' },
        operation
      );
    } catch {
      return { status: 'coordination_unavailable' };
    }
  }

  function trackVisit() {
    if (inFlight) return inFlight;

    inFlight = coordinated(runVisit).finally(() => {
      inFlight = null;
    });

    return inFlight;
  }

  async function coordinatedWithdrawal() {
    const result = await coordinated(deliverWithdrawal);

    if (result.status === 'coordination_unavailable') {
      // Withdrawal is idempotent and never creates
      // an active visitor identity.
      return deliverWithdrawal();
    }

    return result;
  }

  async function updateConsent(consent) {
    if (
      consent !== 'granted' &&
      consent !== 'denied'
    ) {
      return { status: 'invalid_consent' };
    }

    if (consent === 'denied') {
      // Stop future collection immediately, before
      // waiting for network or browser coordination.
      if (!changeAcquisitionConsent(
        'denied', options()
      )) {
        return { status: 'storage_unavailable' };
      }

      const result = await coordinatedWithdrawal();

      return {
        status: 'consent_denied',
        withdrawal: result.status,
      };
    }

    const requestedState =
      readAcquisitionState(options());

    if (!requestedState) {
      return { status: 'storage_unavailable' };
    }

    const requestedRevision =
      requestedState.consentRevision;

    return coordinated(async () => {
      const state = readAcquisitionState(options());

      if (!state) {
        return { status: 'storage_unavailable' };
      }

      if (
        state.consentRevision !== requestedRevision
      ) {
        return { status: 'consent_superseded' };
      }

      if (state.internal) {
        return { status: 'internal_excluded' };
      }

      if (!acquisitionCollectionAllowed({
        consent: 'granted',
        navigatorValue,
        internal: state.internal,
      })) {
        return { status: 'privacy_restricted' };
      }

      if (!changeAcquisitionConsent(
        'granted', options()
      )) {
        return { status: 'storage_unavailable' };
      }

      const grantedRevision =
        readAcquisitionState(options())
          ?.consentRevision;

      const result = await runVisit();

      const current = readAcquisitionState(options());

      if (
        !current ||
        current.consent !== 'granted' ||
        current.consentRevision !== grantedRevision
      ) {
        return { status: 'consent_superseded' };
      }

      return {
        status: 'consent_granted',
        collection: result.status,
      };
    });
  }

  return {
    trackVisit,
    updateConsent,
    deliverWithdrawal: coordinatedWithdrawal,
  };
}
