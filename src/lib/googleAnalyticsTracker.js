import {
  googleConsentAllowed
} from './googleAnalyticsConsent.js';

import {
  readAcquisitionState
} from './acquisitionCredentialStorage.js';

import {
  googlePageMetadata
} from './googleAnalyticsRoutes.js';

const ELIGIBILITY_ENDPOINT =
  '/.netlify/functions/google-analytics-eligibility';

export function validGoogleMeasurementId(value) {
  return typeof value === 'string' &&
    /^G-[A-Z0-9]{8,16}$/.test(value);
}

export function readGoogleTrackingContext({
  enabled = false,
  measurementId = '',
  storage,
  navigatorValue = globalThis.navigator,
  locationValue = globalThis.location,
  documentValue = globalThis.document
} = {}) {

  const metadata = googlePageMetadata({
    locationUrl: locationValue?.href || '',
    referrer: documentValue?.referrer || ''
  });

  const internal =
    readAcquisitionState({ storage })?.internal === true;

  return {
    metadata,
    allowed: Boolean(
      enabled === true &&
      validGoogleMeasurementId(measurementId) &&
      metadata &&
      googleConsentAllowed({
        storage,
        navigatorValue,
        internal
      })
    )
  };
}

export async function checkGoogleEligibility({
  fetchValue = globalThis.fetch,
  timeoutMs = 5000
} = {}) {

  if (typeof fetchValue !== 'function') {
    return false;
  }

  const controller = new AbortController();

  const timeout = setTimeout(
    () => controller.abort(),
    timeoutMs
  );

  try {
    const response = await fetchValue(
      ELIGIBILITY_ENDPOINT,
      {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
        signal: controller.signal
      }
    );

    if (!response.ok) return false;

    const result = await response.json();

    return result?.eligible === true;

  } catch {
    return false;

  } finally {
    clearTimeout(timeout);
  }
}

export function createGooglePageTracker({
  readContext,
  checkEligibility = checkGoogleEligibility,
  transport
}) {

  let generation = 0;
  let currentRoute = null;
  let lastSentRoute = null;

  function stop() {
    generation++;
    transport.disable();
  }

  async function synchronize() {
    const requestGeneration = ++generation;

    // Pause immediately while checking current consent,
    // route safety and account eligibility.
    transport.disable();

    let initial;

    try {
      initial = readContext();
    } catch {
      return 'unavailable';
    }

    const route = initial?.metadata?.route || null;

    if (route !== currentRoute) {
      currentRoute = route;
      lastSentRoute = null;
    }

    if (!initial?.allowed || !route) {
      return 'blocked';
    }

    try {
      const eligible = await checkEligibility();

      if (requestGeneration !== generation) {
        return 'superseded';
      }

      let current = readContext();

      if (
        !eligible ||
        !current?.allowed ||
        current.metadata?.route !== route
      ) {
        transport.disable();
        return 'excluded';
      }

      if (typeof transport.prepare === 'function') {
        const prepared = await transport.prepare();

        if (requestGeneration !== generation) {
          return 'superseded';
        }

        current = readContext();

        if (
          !prepared ||
          !current?.allowed ||
          current.metadata?.route !== route
        ) {
          transport.disable();
          return 'unavailable';
        }
      }

      if (transport.enable(current.metadata) !== true) {
        transport.disable();
        return 'unavailable';
      }

      if (lastSentRoute === route) {
        return 'deduplicated';
      }

      if (transport.pageView(current.metadata) !== true) {
        transport.disable();
        return 'unavailable';
      }

      lastSentRoute = route;

      return 'recorded';

    } catch {
      if (requestGeneration === generation) {
        transport.disable();
      }

      return 'unavailable';
    }
  }

  return {
    synchronize,
    stop
  };
}
