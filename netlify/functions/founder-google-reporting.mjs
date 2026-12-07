import {
  handleNetlifyWebRequest,
} from './_netlify-web-handler.mjs';

import {
  getAccountFromEvent,
  getAccountByEmail,
  getStoreWithFallback,
  isAccountDeleted,
} from './_account-utils.mjs';

import {
  authorizeFounderAnalytics,
  founderReportingEnabled,
} from './_founder-analytics-auth.mjs';

import {
  GOOGLE_REPORTING_STORE,
  readGoogleReportingSnapshot,
} from './_google-reporting-snapshot.mjs';

function json(statusCode, body) {
  return {
    statusCode,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'Vary': 'Cookie',
    },
    body: JSON.stringify(body),
  };
}

function strongReader(store) {
  return {
    get(key, options = {}) {
      return store.get(key, {
        ...options,
        consistency: 'strong',
      });
    },
  };
}

export function createFounderGoogleReportingHandler({
  environment = process.env,
  resolveAccount = getAccountFromEvent,
  readAccount = getAccountByEmail,
  checkDeleted = isAccountDeleted,
  getStore = getStoreWithFallback,
  readSnapshot = readGoogleReportingSnapshot,
  clock = () => new Date(),
} = {}) {
  return async function handler(event) {
    if (
      !founderReportingEnabled(environment) ||
      environment.GOOGLE_REPORTING_ENABLED !== '1'
    ) {
      return json(404, { error: 'Not found.' });
    }

    if (event.httpMethod !== 'GET') {
      return json(405, {
        error: 'Method not allowed.',
      });
    }

    const fetchSite = String(
      event.headers?.['sec-fetch-site'] ||
      event.headers?.['Sec-Fetch-Site'] ||
      ''
    ).toLowerCase();

    if (
      fetchSite &&
      fetchSite !== 'same-origin' &&
      fetchSite !== 'none'
    ) {
      return json(403, {
        error: 'Access denied.',
      });
    }

    if (
      Object.keys(
        event.queryStringParameters || {}
      ).length
    ) {
      return json(400, {
        error: 'Unexpected query parameters.',
      });
    }

    try {
      const access = await authorizeFounderAnalytics({
        environment,

        resolveSession: () =>
          resolveAccount(event),

        resolvePersistedAccount: account =>
          readAccount(account.email, {
            store: strongReader(
              getStore('player-accounts', {
                consistency: 'strong',
              })
            ),
          }),

        isDeleted: id =>
          checkDeleted(id, {
            store: strongReader(
              getStore('player-account-deletions', {
                consistency: 'strong',
              })
            ),
          }),
      });

      if (!access.authorized) {
        return json(access.statusCode, {
          error: 'Founder reporting access unavailable.',
        });
      }

      const result = await readSnapshot({
        store: getStore(GOOGLE_REPORTING_STORE, {
          consistency: 'strong',
        }),
        now: clock(),
      });

      return json(200, {
        ok: true,
        status: result.status,
        receivedAt: result.receivedAt ?? null,
        report: result.report,
      });
    } catch {
      console.warn('Founder Google report unavailable');

      return json(503, {
        error: 'Google reporting temporarily unavailable.',
      });
    }
  };
}

const handler =
  createFounderGoogleReportingHandler();

export default function netlifyHandler(request) {
  return handleNetlifyWebRequest(request, handler);
}
