import {
  validGoogleMeasurementId
} from './googleAnalyticsTracker.js';

const DENIED_CONSENT = Object.freeze({
  analytics_storage: 'denied',
  ad_storage: 'denied',
  ad_user_data: 'denied',
  ad_personalization: 'denied'
});

const COOKIE_SETTINGS = Object.freeze({
  cookie_prefix: 'hubga',
  cookie_domain: '1v1tournaments.org',
  cookie_path: '/',
  cookie_flags: 'Secure;SameSite=Lax',
  cookie_expires: 90 * 24 * 60 * 60,
  cookie_update: false
});

export function createGoogleTagTransport({
  measurementId,
  windowValue = globalThis.window,
  documentValue = globalThis.document,
  loadTimeoutMs = 10000
} = {}) {

  const valid =
    validGoogleMeasurementId(measurementId);

  const disableKey =
    `ga-disable-${measurementId}`;

  let ready = false;
  let configured = false;
  let enabled = false;
  let loading = null;
  let ownedTag = null;

  function disable() {
    enabled = false;

    if (valid && windowValue) {
      windowValue[disableKey] = true;
    }
  }

  disable();

  function command(...args) {
    windowValue.gtag(...args);
  }

  function safeMetadata(metadata) {
    return {
      page_location: metadata.page_location,
      page_title: metadata.page_title,
      page_referrer: metadata.page_referrer,
      acquisition_source: metadata.acquisition_source,
      ...(metadata.campaign_source
        ? { campaign_source: metadata.campaign_source }
        : {}),
      ...(metadata.campaign_medium
        ? { campaign_medium: metadata.campaign_medium }
        : {})
    };
  }

  async function prepare() {
    if (
      !valid ||
      !windowValue ||
      !documentValue?.head
    ) {
      return false;
    }

    if (ready) return true;
    if (loading) return loading;

    // Do not adopt another analytics implementation.
    if (
      !ownedTag &&
      (
        windowValue.gtag ||
        windowValue.dataLayer ||
        documentValue.querySelector(
          'script[src*="googletagmanager.com"]'
        )
      )
    ) {
      return false;
    }

    loading = new Promise(resolve => {
      let settled = false;
      let timer;

      function finish(success) {
        if (settled) return;

        settled = true;
        clearTimeout(timer);

        ready = success;

        if (!success) {
          disable();
          ownedTag?.remove();
        }

        resolve(success);
      }

      try {
        disable();

        windowValue.dataLayer = [];

        windowValue.gtag = function () {
          windowValue.dataLayer.push(arguments);
        };

        command(
          'consent',
          'default',
          { ...DENIED_CONSENT }
        );

        // Queue global configuration before Google's
        // remote library can initialize its destinations.
        command('set', {
          ...COOKIE_SETTINGS,
          send_page_view: false,
          allow_google_signals: false,
          allow_ad_personalization_signals: false
        });

        ownedTag =
          documentValue.createElement('script');

        ownedTag.async = true;

        ownedTag.referrerPolicy = 'no-referrer';

        ownedTag.src =
          'https://www.googletagmanager.com/gtag/js?id=' +
          encodeURIComponent(measurementId);

        ownedTag.onload = () => finish(true);
        ownedTag.onerror = () => finish(false);

        timer = setTimeout(
          () => finish(false),
          loadTimeoutMs
        );

        documentValue.head.appendChild(ownedTag);

      } catch {
        finish(false);
      }
    });

    // A failed initialization remains closed until
    // the next full page load.
    return loading;
  }

  function enable(metadata) {
    if (!ready || !valid || !metadata) {
      disable();
      return false;
    }

    try {
      const fields = safeMetadata(metadata);

      if (!configured) {
        command('js', new Date());

        command('set', fields);

        command(
          'consent',
          'update',
          {
            ...DENIED_CONSENT,
            analytics_storage: 'granted'
          }
        );

        windowValue[disableKey] = false;

        command('config', measurementId, {
          ...fields,
          send_page_view: false,
          allow_google_signals: false,
          allow_ad_personalization_signals: false,
          allow_enhanced_conversions: false,
          ...COOKIE_SETTINGS
        });

        configured = true;

      } else {
        command('set', fields);

        windowValue[disableKey] = false;

        // Update the destination's route metadata,
        // without triggering an automatic page view.
        command('config', measurementId, {
          ...fields,
          ...COOKIE_SETTINGS,
          update: true,
          send_page_view: false,
          allow_google_signals: false,
          allow_ad_personalization_signals: false
        });
      }

      enabled = true;

      return true;

    } catch {
      disable();
      return false;
    }
  }

  function pageView(metadata) {
    if (
      !enabled ||
      !configured ||
      windowValue[disableKey] !== false
    ) {
      return false;
    }

    try {
      command('event', 'page_view', {
        ...safeMetadata(metadata),
        send_to: measurementId
      });

      return true;

    } catch {
      disable();
      return false;
    }
  }

  return {
    prepare,
    enable,
    disable,
    pageView
  };
}
