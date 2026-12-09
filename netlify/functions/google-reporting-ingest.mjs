import { Buffer } from 'node:buffer';
import {
  getStoreWithFallback,
} from './_account-utils.mjs';

import {
  verifyGoogleReportingIdentity,
} from './_google-reporting-oidc.mjs';

import {
  GOOGLE_REPORTING_STORE,
  validateGoogleReportingSnapshot,
  saveGoogleReportingSnapshot,
} from './_google-reporting-snapshot.mjs';

const ORIGIN = 'https://1v1tournaments.org';
const MAX_BODY_BYTES = 65536;

function json(status, body) {
  return Response.json(body, {
    status,
    headers: {
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

async function readBoundedJSON(request) {
  const length = request.headers.get('content-length');

  if (
    length !== null &&
    (
      !/^\d+$/.test(length) ||
      Number(length) > MAX_BODY_BYTES
    )
  ) throw new Error('Invalid body size.');

  if (!request.body) {
    throw new Error('Missing request body.');
  }

  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();

      if (done) break;

      size += value.byteLength;

      if (size > MAX_BODY_BYTES) {
        await reader.cancel();
        throw new Error('Request body too large.');
      }

      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }

  const text = new TextDecoder('utf-8', {
    fatal: true,
  }).decode(Buffer.concat(chunks));

  return JSON.parse(text);
}

export function createGoogleReportingIngestHandler({
  environment = process.env,
  verifyIdentity = verifyGoogleReportingIdentity,
  getStore = getStoreWithFallback,
  saveSnapshot = saveGoogleReportingSnapshot,
  clock = () => new Date(),
} = {}) {
  return async function handler(request) {
    if (
      environment.GOOGLE_REPORTING_ENABLED !== '1' ||
      environment.GOOGLE_REPORTING_UPLOAD_ENABLED !== '1'
    ) {
      return json(404, { error: 'Not found.' });
    }

    if (request.method !== 'POST') {
      return json(405, {
        error: 'Method not allowed.',
      });
    }

    const url = new URL(request.url);

    if (
      url.origin !== ORIGIN ||
      url.pathname !==
        '/.netlify/functions/google-reporting-ingest' ||
      url.search ||
      request.headers.has('origin')
    ) {
      return json(403, {
        error: 'Access denied.',
      });
    }

    const contentType =
      request.headers.get('content-type') || '';

    const encoding =
      request.headers.get('content-encoding');

    if (
      !/^application\/json(?:\s*;\s*charset=utf-8)?$/i
        .test(contentType) ||
      (encoding && encoding !== 'identity')
    ) {
      return json(415, {
        error: 'Unsupported content type.',
      });
    }

    let identity;

    try {
      identity = await verifyIdentity(
        request.headers.get('authorization'),
        {
          now: Math.floor(clock().getTime() / 1000),
        }
      );
    } catch {
      return json(401, {
        error: 'Invalid reporting identity.',
      });
    }

    let snapshot;

    try {
      snapshot = validateGoogleReportingSnapshot(
        await readBoundedJSON(request),
        clock()
      );
    } catch {
      return json(400, {
        error: 'Invalid reporting snapshot.',
      });
    }

    const now = clock();

    if (
      !Number.isSafeInteger(identity.expiresAt) ||
      identity.expiresAt <=
        Math.floor(now.getTime() / 1000)
    ) {
      return json(401, {
        error: 'Reporting identity expired.',
      });
    }

    try {
      const result = await saveSnapshot({
        store: getStore(GOOGLE_REPORTING_STORE, {
          consistency: 'strong',
        }),
        identity,
        snapshot,
        now,
      });

      if (result.status !== 'accepted') {
        return json(409, {
          error: 'Snapshot already superseded or received.',
        });
      }

      return json(200, {
        ok: true,
        status: 'accepted',
      });
    } catch {
      console.warn('Google reporting upload unavailable');

      return json(503, {
        error: 'Reporting storage unavailable.',
      });
    }
  };
}

export default createGoogleReportingIngestHandler();
