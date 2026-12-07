import {
  getStoreWithFallback,
  getSessionId,
  getAccountFromEvent,
  getAccountByEmail,
  isAccountDeleted,
} from './_account-utils.mjs';

import {
  handleNetlifyWebRequest,
} from './_netlify-web-handler.mjs';

import {
  createAcquisitionHandler,
} from './_acquisition-handler.mjs';

import {
  resolveAcquisitionSession,
} from './_acquisition-session.mjs';

import {
  ACQUISITION_STORE_NAME,
} from './_acquisition-store.mjs';

import {
  ACQUISITION_RATE_STORE,
  reserveAcquisitionIssuance,
} from './_acquisition-rate-limit.mjs';

function strongReader(store) {
  return {
    get(key, options = {}) {
      return store.get(key, {
        ...options,
        consistency: 'strong',
      });
    },

    delete(key) {
      return store.delete(key);
    },
  };
}

export function createNativeAcquisitionEndpoint({
  environment = process.env,
  getStore = getStoreWithFallback,
  resolveAccount = getAccountFromEvent,
  readAccount = getAccountByEmail,
  checkDeleted = isAccountDeleted,
  clock = () => new Date(),
} = {}) {
  const handler = createAcquisitionHandler({
    environment,
    clock,

    getVisitorStore: () =>
      getStore(ACQUISITION_STORE_NAME),

    reserveIssuance: ({ now }) =>
      reserveAcquisitionIssuance({
        store: getStore(ACQUISITION_RATE_STORE),
        now,
      }),

    async resolveInternalStatus(event) {
      const sessionPresent =
        Boolean(getSessionId(event)) ||
        /(?:^|;\s*)one_v_one_player_session\s*=/.test(
          event.headers.cookie || ''
        );

      if (!sessionPresent) {
        return resolveAcquisitionSession({
          sessionPresent: false,
          environment,
        });
      }

      const sessionStore = strongReader(
        getStore('player-sessions')
      );

      const accountStore = strongReader(
        getStore('player-accounts')
      );

      const deletionStore = strongReader(
        getStore('player-account-deletions')
      );

      return resolveAcquisitionSession({
        sessionPresent,
        environment,

        resolveSession: () =>
          resolveAccount({
            ...event,
            headers: {
              cookie: event.headers.cookie || '',
            },
          }, {
            sessionStore,
            accountStore,
            deletionStore,
          }),

        resolvePersistedAccount: session =>
          readAccount(session.email, {
            store: accountStore,
          }),

        isDeleted: id =>
          checkDeleted(id, {
            store: deletionStore,
          }),
      });
    },
  });

  return async function acquisitionAnalytics(request) {
    return handleNetlifyWebRequest(request, handler);
  };
}

export default createNativeAcquisitionEndpoint();
