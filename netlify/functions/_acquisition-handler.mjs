import { Buffer } from 'node:buffer';
import {
  acquisitionEnabled,
} from './_acquisition-ingestion.mjs';

import {
  processAcquisitionAction,
} from './_acquisition-service.mjs';

import {
  requestPrivacyRestricted,
} from './_acquisition-session.mjs';

import {
  ACQUISITION_POLICY_VERSION,
} from '../../src/lib/acquisitionAnalytics.js';

const ACTIONS = new Set([
  'initialize',
  'visit',
  'withdraw',
]);

function respond(statusCode, body, headers = {}) {
  return {
    statusCode,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store, private',
      'X-Content-Type-Options': 'nosniff',
      ...headers,
    },
    body: JSON.stringify(body),
  };
}

export function createAcquisitionHandler({
  getVisitorStore,
  resolveInternalStatus,
  reserveIssuance,
  environment = process.env,
  clock = () => new Date(),
  allowedOrigins = [
    'https://1v1tournaments.org',
    'https://www.1v1tournaments.org',
  ],
} = {}) {
  const origins = new Set(allowedOrigins);

  return async function handleAcquisition(event) {
    if (event.httpMethod !== 'POST') {
      return respond(405, {
        status: 'method_not_allowed',
      }, { Allow: 'POST' });
    }

    const headers = event.headers || {};

    if (
      !origins.has(headers.origin) ||
      (
        headers['sec-fetch-site'] &&
        headers['sec-fetch-site'] !== 'same-origin'
      )
    ) {
      return respond(403, {
        status: 'origin_rejected',
      });
    }

    if (
      !/^application\/json(?:\s*;|$)/i.test(
        headers['content-type'] || ''
      )
    ) {
      return respond(415, {
        status: 'unsupported_content_type',
      });
    }

    if (
      event.isBase64Encoded ||
      typeof event.body !== 'string' ||
      Buffer.byteLength(event.body, 'utf8') > 2048
    ) {
      return respond(400, {
        status: 'invalid_payload',
      });
    }

    let payload;

    try {
      payload = JSON.parse(event.body);
    } catch {
      return respond(400, {
        status: 'invalid_json',
      });
    }

    if (
      !payload ||
      typeof payload !== 'object' ||
      Array.isArray(payload) ||
      !ACTIONS.has(payload.action)
    ) {
      return respond(400, {
        status: 'invalid_action',
      });
    }

    const withdrawing = payload.action === 'withdraw';

    if (
      !withdrawing &&
      !acquisitionEnabled(environment)
    ) {
      return respond(503, {
        status: 'disabled',
      });
    }

    const privacyRestricted =
      requestPrivacyRestricted(headers);

    if (!withdrawing && (
      privacyRestricted ||
      payload.consent !== 'granted' ||
      payload.policyVersion !== ACQUISITION_POLICY_VERSION
    )) {
      return respond(200, {
        status: 'excluded',
      });
    }

    const secret =
      environment.FIRST_PARTY_ACQUISITION_SECRET;

    if (
      typeof secret !== 'string' ||
      Buffer.byteLength(secret, 'utf8') < 32
    ) {
      return respond(503, {
        status: 'unavailable',
      });
    }

    try {
      const now = clock();

      const internal = withdrawing
        ? null
        : await resolveInternalStatus(event);

      if (!withdrawing && internal !== false) {
        return respond(200, {
          status: 'excluded',
          internal: internal === true,
        });
      }

      if (payload.action === 'initialize') {
        const budget = await reserveIssuance({
          now: now.getTime(),
        });

        if (budget?.allowed !== true) {
          return respond(429, {
            status: 'rate_limited',
          }, {
            'Retry-After': String(
              budget?.retryAfterSeconds || 60
            ),
          });
        }
      }

      const result = await processAcquisitionAction({
        payload,
        store: getVisitorStore(),
        secret,
        internal,
        privacyRestricted,
        now,
      });

      const statusCode =
        result.status === 'invalid_credential'
          ? 400
          : result.status === 'inactive'
            ? 409
            : 200;

      return respond(statusCode, result);

    } catch {
      return respond(503, {
        status: 'unavailable',
      });
    }
  };
}
