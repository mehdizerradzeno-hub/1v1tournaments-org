import {
  getStoreWithFallback,
} from './_account-utils.mjs';

import {
  ACQUISITION_STORE_NAME,
} from './_acquisition-store.mjs';

import {
  cleanupExpiredAcquisition,
} from './_acquisition-cleanup.mjs';

import {
  ACQUISITION_RATE_STORE,
} from './_acquisition-rate-limit.mjs';

import {
  cleanupExpiredIssuanceCounters,
} from './_acquisition-rate-cleanup.mjs';

export function createAcquisitionRetentionHandler({
  environment = process.env,
  getStore = getStoreWithFallback,
  cleanup = cleanupExpiredAcquisition,
  cleanupRates = cleanupExpiredIssuanceCounters,
  clock = () => new Date(),
} = {}) {
  return async function handler() {
    if (
      environment.FIRST_PARTY_ACQUISITION_CLEANUP_ENABLED
        !== '1'
    ) {
      return Response.json({
        status: 'disabled',
      });
    }

    const now = clock();

    async function execute(name, operation) {
      try {
        const result = await operation({
          store: getStore(name, {
            consistency: 'strong',
          }),
          now,
        });

        const summary = {
          scanned: result.scanned,
          deleted: result.deleted,
          retained: result.retained,
          invalid: result.invalid,
          complete: result.complete,
        };

        return {
          status:
            summary.complete === true &&
            summary.invalid === 0
              ? 'completed'
              : 'attention_required',
          ...summary,
        };
      } catch {
        return {
          status: 'unavailable',
        };
      }
    }

    const visitors = await execute(
      ACQUISITION_STORE_NAME,
      cleanup
    );

    const issuanceCounters = await execute(
      ACQUISITION_RATE_STORE,
      cleanupRates
    );

    const complete =
      visitors.status === 'completed' &&
      issuanceCounters.status === 'completed';

    const unavailable =
      visitors.status === 'unavailable' ||
      issuanceCounters.status === 'unavailable';

    const summary = {
      status: complete
        ? 'completed'
        : unavailable
          ? 'unavailable'
          : 'attention_required',
      visitors,
      issuanceCounters,
    };

    console.info(
      'Acquisition retention cleanup',
      summary
    );

    return Response.json(summary, {
      status: complete ? 200 : 503,
      headers: {
        'Cache-Control': 'private, no-store',
      },
    });
  };
}

export const config = {
  schedule: '@daily',
};

export default createAcquisitionRetentionHandler();
