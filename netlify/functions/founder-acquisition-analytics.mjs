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
  ACQUISITION_STORE_NAME,
} from './_acquisition-store.mjs';

import {
  readAcquisitionReport,
} from './_acquisition-reader.mjs';

import {
  acquisitionEnabled,
} from './_acquisition-ingestion.mjs';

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

export function createFounderAcquisitionHandler({
  environment = process.env,
  resolveAccount = getAccountFromEvent,
  readAccount = getAccountByEmail,
  checkDeleted = isAccountDeleted,
  getStore = getStoreWithFallback,
  readReport = readAcquisitionReport,
  clock = () => new Date(),
} = {}) {
  return async function handler(event) {
    if (!founderReportingEnabled(environment)) {
      return json(404, {
        error: 'Not found.',
      });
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

    try {
      const access = await authorizeFounderAnalytics({
        environment,

        resolveSession: () =>
          resolveAccount(event),

        resolvePersistedAccount: account =>
          readAccount(account.email, {
            store: strongReader(
              getStore('player-accounts')
            ),
          }),

        isDeleted: id =>
          checkDeleted(id, {
            store: strongReader(
              getStore('player-account-deletions')
            ),
          }),
      });

      if (!access.authorized) {
        return json(access.statusCode, {
          error: 'Founder analytics access unavailable.',
        });
      }

      const rawDays =
        event.queryStringParameters?.days ?? '30';

      if (
        typeof rawDays !== 'string' ||
        !/^\d{1,2}$/.test(rawDays)
      ) {
        return json(400, {
          error: 'Invalid reporting period.',
        });
      }

      const days = Number(rawDays);

      if (
        !Number.isInteger(days) ||
        days < 1 ||
        days > 90
      ) {
        return json(400, {
          error: 'Invalid reporting period.',
        });
      }

      const collectionEnabled =
        acquisitionEnabled(environment);

      const summary = await readReport({
        store: getStore(ACQUISITION_STORE_NAME, {
          consistency: 'strong',
        }),
        days,
        now: clock(),
      });

      return json(200, {
        ok: true,
        collectionEnabled,
        measurement: {
          unit: 'consenting_browser',
          timezone: 'UTC',
          retentionDays: 90,
          historicalBackfill: false,
          attribution: 'first_touch',
          accountConversionAvailable: false,
          firstGameConversionAvailable: false,
        },
        summary,
      });

    } catch {
      console.warn(
        'Founder acquisition report unavailable'
      );

      return json(503, {
        error: 'Acquisition analytics temporarily unavailable.',
      });
    }
  };
}

const handler = createFounderAcquisitionHandler();

export default function netlifyHandler(request) {
  return handleNetlifyWebRequest(request, handler);
}
