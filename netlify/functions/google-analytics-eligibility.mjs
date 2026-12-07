import {
  getStoreWithFallback,
  getSessionId,
  getAccountFromEvent,
  getAccountByEmail,
  isAccountDeleted
} from './_account-utils.mjs';

import {
  resolveAcquisitionSession,
  requestPrivacyRestricted
} from './_acquisition-session.mjs';

import {
  handleNetlifyWebRequest
} from './_netlify-web-handler.mjs';

const ALLOWED_ORIGINS = new Set([
  'https://1v1tournaments.org',
  'https://www.1v1tournaments.org'
]);

function json(statusCode, eligible = false) {
  return {
    statusCode,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'Vary': 'Cookie, Origin'
    },
    body: JSON.stringify({ eligible })
  };
}

export function createGoogleEligibilityHandler({
  environment = process.env,
  getStore = getStoreWithFallback,
  resolveAccount = getAccountFromEvent,
  readAccount = getAccountByEmail,
  checkDeleted = isAccountDeleted
} = {}) {

  return async function handler(event) {
    if (
      environment.GA4_COLLECTION_ENABLED !== '1'
    ) {
      return json(404);
    }

    if (event.httpMethod !== 'POST') {
      return json(405);
    }

    const headers = event.headers || {};

    const origin = headers.origin || '';

    const fetchSite =
      headers['sec-fetch-site'] || '';

    if (
      !ALLOWED_ORIGINS.has(origin) ||
      (fetchSite && fetchSite !== 'same-origin')
    ) {
      return json(403);
    }

    if (requestPrivacyRestricted(headers)) {
      return json(200);
    }

    try {
      const normalizedEvent = {
        ...event,
        headers: {
          cookie: headers.cookie || ''
        }
      };

      const sessionPresent =
        Boolean(getSessionId(normalizedEvent)) ||
        /(?:^|;\s*)one_v_one_player_session\s*=/.test(
          headers.cookie || ''
        );

      if (!sessionPresent) {
        const internal =
          await resolveAcquisitionSession({
            sessionPresent: false,
            environment
          });

        return json(200, internal === false);
      }

      const sessionStore = getStore(
        'player-sessions',
        { consistency: 'strong' }
      );

      const accountStore = getStore(
        'player-accounts',
        { consistency: 'strong' }
      );

      const deletionStore = getStore(
        'player-account-deletions',
        { consistency: 'strong' }
      );

      const internal =
        await resolveAcquisitionSession({
          sessionPresent: true,
          environment,

          resolveSession: () =>
            resolveAccount(normalizedEvent, {
              sessionStore,
              accountStore,
              deletionStore
            }),

          resolvePersistedAccount: account =>
            readAccount(account.email, {
              store: accountStore
            }),

          isDeleted: id =>
            checkDeleted(id, {
              store: deletionStore
            })
        });

      return json(200, internal === false);

    } catch {
      return json(503);
    }
  };
}

export function createNativeGoogleEligibility(
  options = {}
) {
  const handler =
    createGoogleEligibilityHandler(options);

  return request =>
    handleNetlifyWebRequest(request, handler);
}

export default createNativeGoogleEligibility();
