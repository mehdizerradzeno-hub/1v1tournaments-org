import {
  GOOGLE_CONSENT_KEY,
  GOOGLE_CONSENT_CHANGED,
  readGoogleConsent,
  writeGoogleConsent,
  googlePrivacyAllowed
} from './googleAnalyticsConsent.js';

import {
  ACQUISITION_STATE_KEY,
  readAcquisitionState
} from './acquisitionCredentialStorage.js';

import {
  createGooglePageTracker,
  readGoogleTrackingContext,
  validGoogleMeasurementId
} from './googleAnalyticsTracker.js';

import {
  createGoogleTagTransport
} from './googleAnalyticsTransport.js';

const ACCOUNT_CHANGED =
  'one-v-one-tournaments-player-account-changed';

const measurementId =
  process.env.EXPO_PUBLIC_GA4_MEASUREMENT_ID || '';

const enabled =
  process.env.EXPO_PUBLIC_GA4_ENABLED === '1' &&
  validGoogleMeasurementId(measurementId);

let tracker = null;
let tagStarted = false;
let reloadRequired = false;
let lifecycleReady = false;

export function googleAnalyticsAvailable() {
  return enabled && [
    'https://1v1tournaments.org',
    'https://www.1v1tournaments.org'
  ].includes(globalThis.location?.origin);
}

export function clearHubGoogleCookies({
  documentValue = globalThis.document,
  hostname = globalThis.location?.hostname
} = {}) {
  if (
    !documentValue ||
    ![
      '1v1tournaments.org',
      'www.1v1tournaments.org'
    ].includes(hostname)
  ) return;

  try {
    const names = documentValue.cookie
      .split(';')
      .map(cookie =>
        cookie.trim().split('=')[0]
      )
      .filter(name =>
        /^hubga_ga(?:_[A-Z0-9]+)?$/i.test(name)
      );

    for (const name of names) {
      const expired =
        `${name}=; Max-Age=0; Path=/; Secure`;

      documentValue.cookie = expired;

      documentValue.cookie =
        expired + '; Domain=' + hostname;

      documentValue.cookie =
        expired + '; Domain=1v1tournaments.org';
    }

  } catch {
    // Browser storage restrictions must not
    // prevent measurement from being disabled.
  }
}

function getTracker() {
  if (tracker) return tracker;

  const transport = createGoogleTagTransport({
    measurementId
  });

  const originalPrepare = transport.prepare;

  transport.prepare = async () => {
    tagStarted = true;
    return originalPrepare();
  };

  tracker = createGooglePageTracker({
    transport,

    readContext: () =>
      readGoogleTrackingContext({
        enabled:
          googleAnalyticsAvailable() &&
          lifecycleReady &&
          !reloadRequired &&
          readAcquisitionState() !== null,

        measurementId
      })
  });

  return tracker;
}

export function suspendGoogleAnalytics() {
  tracker?.stop();

  if (
    typeof globalThis.window !== 'undefined' &&
    validGoogleMeasurementId(measurementId)
  ) {
    globalThis.window[
      `ga-disable-${measurementId}`
    ] = true;
  }
}

function revokeGoogleAnalytics() {
  suspendGoogleAnalytics();

  if (tagStarted) {
    reloadRequired = true;
  }

  clearHubGoogleCookies();
}

export async function synchronizeGoogleAnalytics() {
  if (!googleAnalyticsAvailable()) {
    suspendGoogleAnalytics();
    return 'disabled';
  }

  const internal =
    readAcquisitionState()?.internal === true;

  if (
    readGoogleConsent() !== 'granted' ||
    !googlePrivacyAllowed({ internal })
  ) {
    revokeGoogleAnalytics();
    return 'blocked';
  }

  if (!lifecycleReady || reloadRequired) {
    suspendGoogleAnalytics();
    return 'blocked';
  }

  const result = await getTracker().synchronize();

  if (result === 'excluded') {
    revokeGoogleAnalytics();
  }

  return result;
}

export function setGooglePreference(consent) {
  if (!['granted', 'denied'].includes(consent)) {
    return { saved: false, reloadRequired };
  }

  suspendGoogleAnalytics();

  if (consent === 'denied') {
    revokeGoogleAnalytics();
  }

  const internal =
    readAcquisitionState()?.internal === true;

  const saved = writeGoogleConsent(
    consent,
    { internal }
  );

  if (!saved && consent === 'denied') {
    reloadRequired = true;
  }

  globalThis.dispatchEvent?.(
    new Event(GOOGLE_CONSENT_CHANGED)
  );

  return { saved, reloadRequired };
}

export function installGoogleLifecycle() {
  if (!googleAnalyticsAvailable()) {
    return () => {};
  }

  const windowValue = globalThis.window;
  const documentValue = globalThis.document;
  const historyValue = windowValue.history;

  let active = true;

  function refresh() {
    if (!active) return;

    suspendGoogleAnalytics();

    if (
      documentValue.visibilityState !== 'hidden'
    ) {
      void synchronizeGoogleAnalytics();
    }
  }

  function storageChanged(event) {
    const key = event.key;

    if (
      key === null ||
      key === GOOGLE_CONSENT_KEY ||
      key === ACQUISITION_STATE_KEY ||
      /account|session|auth/i.test(key || '')
    ) {
      if (
        readGoogleConsent() !== 'granted'
      ) {
        revokeGoogleAnalytics();
      }

      refresh();
    }
  }

  function visibilityChanged() {
    if (documentValue.visibilityState === 'hidden') {
      suspendGoogleAnalytics();
    } else {
      refresh();
    }
  }

  const originalPush = historyValue.pushState;
  const originalReplace = historyValue.replaceState;

  function wrapHistory(original) {
    return function (...args) {
      suspendGoogleAnalytics();

      try {
        return original.apply(this, args);
      } finally {
        Promise.resolve().then(refresh);
      }
    };
  }

  const guardedPush = wrapHistory(originalPush);
  const guardedReplace = wrapHistory(originalReplace);

  try {
    historyValue.pushState = guardedPush;
    historyValue.replaceState = guardedReplace;

    lifecycleReady =
      historyValue.pushState === guardedPush &&
      historyValue.replaceState === guardedReplace;

  } catch {
    lifecycleReady = false;
  }

  windowValue.addEventListener(
    'storage', storageChanged
  );

  windowValue.addEventListener(
    GOOGLE_CONSENT_CHANGED, refresh
  );

  windowValue.addEventListener(
    ACCOUNT_CHANGED, refresh
  );

  windowValue.addEventListener(
    'popstate', refresh, true
  );

  windowValue.addEventListener(
    'hashchange', refresh
  );

  windowValue.addEventListener(
    'focus', refresh
  );

  windowValue.addEventListener(
    'pageshow', refresh
  );

  windowValue.addEventListener(
    'pagehide', suspendGoogleAnalytics
  );

  documentValue.addEventListener(
    'visibilitychange', visibilityChanged
  );

  return () => {
    active = false;
    lifecycleReady = false;

    suspendGoogleAnalytics();

    windowValue.removeEventListener(
      'storage', storageChanged
    );

    windowValue.removeEventListener(
      GOOGLE_CONSENT_CHANGED, refresh
    );

    windowValue.removeEventListener(
      ACCOUNT_CHANGED, refresh
    );

    windowValue.removeEventListener(
      'popstate', refresh, true
    );

    windowValue.removeEventListener(
      'hashchange', refresh
    );

    windowValue.removeEventListener(
      'focus', refresh
    );

    windowValue.removeEventListener(
      'pageshow', refresh
    );

    windowValue.removeEventListener(
      'pagehide', suspendGoogleAnalytics
    );

    documentValue.removeEventListener(
      'visibilitychange', visibilityChanged
    );

    if (historyValue.pushState === guardedPush) {
      historyValue.pushState = originalPush;
    }

    if (historyValue.replaceState === guardedReplace) {
      historyValue.replaceState = originalReplace;
    }
  };
}
