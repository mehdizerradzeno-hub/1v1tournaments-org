
import { handleNetlifyWebRequest } from './_netlify-web-handler.mjs';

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

    let stage = 'storage_context';
    try {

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

      stage = 'founder_authorization';
      const access = await authorizeFounderAnalytics({
        environment,
        resolveSession: () => {
          stage = 'resolve_session';
          return resolveAccount(event);
        },

        resolvePersistedAccount: account => {
          stage = 'persisted_account_strong_read';
          return getAccountByEmail(account.email, {
            store: strongReader(accountStore()),
          });
        },

        isDeleted: id => {
          stage = 'deletion_marker_strong_read';
          return deleted(id);
        },
      });

      if (!access.authorized) {
        return json(access.statusCode, {
          error: 'Founder analytics access unavailable.',
        });
      }

      if (event.queryStringParameters?.access === '1') {
        return json(200, { authorized: true });
      }

      stage = 'registration_inventory';
      const registration = await readPlayerRegistrationAnalytics({
        environment,
        pages: inventoryPages(accountStore()),

        readAccount: key => accountStore().get(key, {
          type: 'json',
          consistency: 'strong',
        }),

        isDeleted: deleted,
      });

      stage = 'game_activity';
      return json(200, {
        ok: true,
        registration,
        playerActivity: await readActivity({ environment }),
      });

    } catch (error) {
      const knownReasons = new Map([
        ['Account pagination unavailable', 'pagination_unavailable'],
        ['Account pagination limit exceeded', 'pagination_limit'],
        ['Account inventory incomplete', 'inventory_incomplete'],
        ['Invalid account inventory record', 'invalid_account_record'],
        ['Invalid account inventory page', 'invalid_inventory_page'],
        ['Invalid account inventory key', 'invalid_inventory_key'],
        ['Account inventory limit exceeded', 'inventory_limit'],
        ['Invalid reporting date', 'invalid_date'],
      ]);

      const message = String(error?.message || '');
      const errorClass = String(
        error?.constructor?.name || error?.name || ''
      );

      const safeClasses = new Set([
        'BlobsConsistencyError',
        'BlobsInternalError',
        'MissingBlobsEnvironmentError',
        'InvalidBlobsRegionError',
        'TypeError',
        'SyntaxError',
        'ReferenceError',
        'AbortError',
      ]);

      let reason = knownReasons.get(message);

      if (!reason) {
        if (
          errorClass === 'BlobsConsistencyError' ||
          /strong consistency|uncachedEdgeURL/i.test(message)
        ) {
          reason = 'strong_consistency_failure';
        } else if (
          errorClass === 'MissingBlobsEnvironmentError'
        ) {
          reason = 'missing_storage_environment';
        } else if (
          /unauthorized|forbidden|401|403/i.test(message)
        ) {
          reason = 'storage_access_rejected';
        } else if (
          /fetch failed|network|timeout/i.test(message)
        ) {
          reason = 'storage_network_failure';
        } else {
          reason = 'unclassified';
        }
      }

      console.warn('Founder analytics report unavailable', {
        stage,
        reason,
        errorClass: safeClasses.has(errorClass)
          ? errorClass
          : 'other',
      });

      return json(503, {
        error: 'Founder analytics temporarily unavailable.',
      });
    }
  };
}

const handleFounderAnalyticsRequest = createFounderAnalyticsHandler();

export default function netlifyHandler(request) {
  return handleNetlifyWebRequest(request, handleFounderAnalyticsRequest);
}
