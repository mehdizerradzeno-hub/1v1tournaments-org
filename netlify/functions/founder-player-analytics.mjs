
import { connectLambda } from '@netlify/blobs';

import {
  readConfiguredPlayerActivity,
} from './_player-analytics-database.mjs';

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
  readPlayerRegistrationAnalytics,
} from './_player-registration-analytics.mjs';

function json(statusCode, body) {
  return {
    statusCode,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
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

async function* inventoryPages(store) {
  const pages = store.list({ paginate: true });

  if (typeof pages?.[Symbol.asyncIterator] !== 'function') {
    throw new Error('Account pagination unavailable');
  }

  let count = 0;

  for await (const page of pages) {
    count++;

    if (count > 100) {
      throw new Error('Account pagination limit exceeded');
    }

    yield page;
  }
}

export function createFounderAnalyticsHandler({
  environment = process.env,
  resolveAccount = getAccountFromEvent,
  getStore = getStoreWithFallback,
  readActivity = readConfiguredPlayerActivity,
} = {}) {
  return async function handler(event) {
    if (!founderReportingEnabled(environment)) {
      return json(404, { error: 'Not found.' });
    }

    if (event.httpMethod !== 'GET') {
      return json(405, { error: 'Method not allowed.' });
    }

    const fetchSite = String(
      event.headers?.['sec-fetch-site'] ||
      event.headers?.['Sec-Fetch-Site'] ||
      ''
    ).toLowerCase();

    if (fetchSite === 'cross-site') {
      return json(403, { error: 'Access denied.' });
    }

    try {
      if (event.blobs) connectLambda(event);

      let accounts;
      let deletions;

      function accountStore() {
        accounts ??= getStore('player-accounts');
        return accounts;
      }

      function deletionStore() {
        deletions ??= getStore(
          'player-account-deletions'
        );
        return deletions;
      }

      const deleted = id => isAccountDeleted(id, {
        store: strongReader(deletionStore()),
      });

      const access = await authorizeFounderAnalytics({
        environment,
        resolveSession: () => resolveAccount(event),

        resolvePersistedAccount: account =>
          getAccountByEmail(account.email, {
            store: strongReader(accountStore()),
          }),

        isDeleted: deleted,
      });

      if (!access.authorized) {
        return json(access.statusCode, {
          error: 'Founder analytics access unavailable.',
        });
      }

      const registration = await readPlayerRegistrationAnalytics({
        environment,
        pages: inventoryPages(accountStore()),

        readAccount: key => accountStore().get(key, {
          type: 'json',
          consistency: 'strong',
        }),

        isDeleted: deleted,
      });

      return json(200, {
        ok: true,
        registration,
        playerActivity: await readActivity({ environment }),
      });

    } catch {
      console.warn('Founder analytics report unavailable');

      return json(503, {
        error: 'Founder analytics temporarily unavailable.',
      });
    }
  };
}

export const handler = createFounderAnalyticsHandler();
