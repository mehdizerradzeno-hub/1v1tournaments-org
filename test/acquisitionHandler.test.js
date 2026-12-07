import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createAcquisitionHandler,
} from '../netlify/functions/_acquisition-handler.mjs';

import {
  ACQUISITION_POLICY_VERSION,
} from '../src/lib/acquisitionAnalytics.js';

function fixture(overrides = {}) {
  const records = new Map();
  let version = 0;
  let reservations = 0;
  let sessionReads = 0;

  const store = {
    async getWithMetadata(key) {
      return records.has(key)
        ? structuredClone(records.get(key))
        : null;
    },

    async setJSON(key, data, options) {
      const current = records.get(key);

      if (
        (options.onlyIfNew && current) ||
        (options.onlyIfMatch &&
          current?.etag !== options.onlyIfMatch)
      ) return { modified: false };

      records.set(key, {
        data: structuredClone(data),
        etag: String(++version),
      });

      return { modified: true };
    },
  };

  const environment = {
    FIRST_PARTY_ACQUISITION_ENABLED: '1',
    FIRST_PARTY_ACQUISITION_SECRET:
      'synthetic-handler-secret-'.repeat(3),
  };

  const handler = createAcquisitionHandler({
    environment,
    getVisitorStore: () => store,

    resolveInternalStatus: async () => {
      sessionReads++;
      return false;
    },

    reserveIssuance: async () => {
      reservations++;
      return {
        allowed: true,
        retryAfterSeconds: 60,
      };
    },

    clock: () => new Date('2026-12-06T12:00:00Z'),
    ...overrides,
  });

  const payload = {
    action: 'initialize',
    consent: 'granted',
    policyVersion: ACQUISITION_POLICY_VERSION,
    source: 'linkedin',
  };

  const event = {
    httpMethod: 'POST',
    headers: {
      origin: 'https://1v1tournaments.org',
      'content-type': 'application/json',
      'sec-fetch-site': 'same-origin',
    },
    body: JSON.stringify(payload),
  };

  async function send(changes = {}) {
    const response = await handler({
      ...event,
      ...changes,
    });

    return {
      ...response,
      data: JSON.parse(response.body),
    };
  }

  return {
    send,
    event,
    payload,
    records,
    environment,
    reservations: () => reservations,
    sessionReads: () => sessionReads,
  };
}

test('valid initialization creates one signed identity', async () => {
  const f = fixture();
  const response = await f.send();

  assert.equal(response.statusCode, 200);
  assert.equal(response.data.status, 'initialized');
  assert.ok(response.data.credential);
  assert.equal(f.records.size, 1);
  const record = [...f.records.values()][0].data;
  assert.equal(record.status, 'pending');
  assert.deepEqual(record.visitDates, []);
  assert.equal(f.reservations(), 1);
  assert.equal(response.headers['Cache-Control'],
    'no-store, private');
});

test('GET cannot access acquisition ingestion', async () => {
  const f = fixture();

  const response = await f.send({
    httpMethod: 'GET',
  });

  assert.equal(response.statusCode, 405);
  assert.equal(f.records.size, 0);
});

test('cross-origin requests are rejected', async () => {
  const f = fixture();

  const response = await f.send({
    headers: {
      ...f.event.headers,
      origin: 'https://untrusted.example',
    },
  });

  assert.equal(response.statusCode, 403);
  assert.equal(f.records.size, 0);
});

test('missing origin fails closed', async () => {
  const f = fixture();

  const response = await f.send({
    headers: {
      ...f.event.headers,
      origin: undefined,
    },
  });

  assert.equal(response.statusCode, 403);
});

test('cross-site fetch metadata is rejected', async () => {
  const f = fixture();

  const response = await f.send({
    headers: {
      ...f.event.headers,
      'sec-fetch-site': 'cross-site',
    },
  });

  assert.equal(response.statusCode, 403);
});

test('non-JSON requests are rejected', async () => {
  const f = fixture();

  const response = await f.send({
    headers: {
      ...f.event.headers,
      'content-type': 'text/plain',
    },
  });

  assert.equal(response.statusCode, 415);
});

test('malformed and oversized payloads are rejected', async () => {
  const f = fixture();

  for (const body of [
    '{',
    'x'.repeat(2049),
    'null',
    '[]',
    '{}',
  ]) {
    assert.equal(
      (await f.send({ body })).statusCode,
      400
    );
  }

  assert.equal(f.records.size, 0);
});

test('disabled collection cannot issue credentials', async () => {
  const f = fixture({
    environment: {},
  });

  const response = await f.send();

  assert.equal(response.statusCode, 503);
  assert.equal(f.records.size, 0);
});

test('privacy signals suppress collection before storage access', async () => {
  const f = fixture();

  const response = await f.send({
    headers: {
      ...f.event.headers,
      'sec-gpc': '1',
    },
  });

  assert.equal(response.data.status, 'excluded');
  assert.equal(f.sessionReads(), 0);
  assert.equal(f.reservations(), 0);
  assert.equal(f.records.size, 0);
});

test('missing consent prevents collection', async () => {
  const f = fixture();

  const response = await f.send({
    body: JSON.stringify({
      ...f.payload,
      consent: 'denied',
    }),
  });

  assert.equal(response.data.status, 'excluded');
  assert.equal(f.records.size, 0);
  assert.equal(f.reservations(), 0);
});

test('client-supplied account classification is ignored', async () => {
  const f = fixture({
    resolveInternalStatus: async () => true,
  });

  const response = await f.send({
    body: JSON.stringify({
      ...f.payload,
      internal: false,
      accountId: 'synthetic-organic',
    }),
  });

  assert.equal(response.data.status, 'excluded');
  assert.equal(response.data.internal, true);
  assert.equal(f.records.size, 0);
});

test('unresolved sessions fail closed', async () => {
  const f = fixture({
    resolveInternalStatus: async () => null,
  });

  const response = await f.send();

  assert.equal(response.data.status, 'excluded');
  assert.equal(f.records.size, 0);
});

test('issuance rate limits prevent visitor creation', async () => {
  const f = fixture({
    reserveIssuance: async () => ({
      allowed: false,
      retryAfterSeconds: 21,
    }),
  });

  const response = await f.send();

  assert.equal(response.statusCode, 429);
  assert.equal(response.headers['Retry-After'], '21');
  assert.equal(f.records.size, 0);
});

test('returning visits do not consume issuance budget', async () => {
  const f = fixture();
  const initialized = await f.send();

  const response = await f.send({
    body: JSON.stringify({
      ...f.payload,
      action: 'visit',
      credential: initialized.data.credential,
    }),
  });

  assert.equal(response.data.status, 'recorded');
  assert.equal(f.reservations(), 1);
});

test('withdrawal remains available when collection is disabled', async () => {
  const f = fixture();
  const initialized = await f.send();

  f.environment.FIRST_PARTY_ACQUISITION_ENABLED = '0';

  const response = await f.send({
    headers: {
      ...f.event.headers,
      'sec-gpc': '1',
    },
    body: JSON.stringify({
      action: 'withdraw',
      credential: initialized.data.credential,
    }),
  });

  assert.equal(response.data.status, 'withdrawn');
  assert.equal(f.reservations(), 1);

  const record = [...f.records.values()][0].data;
  assert.equal(record.visitDates, undefined);
});

test('storage failures do not expose private error details', async () => {
  const f = fixture({
    getVisitorStore() {
      throw new Error('private synthetic storage details');
    },
  });

  const response = await f.send();

  assert.equal(response.statusCode, 503);
  assert.equal(response.data.status, 'unavailable');

  assert.ok(
    !response.body.includes('private synthetic')
  );
});

test('missing signing configuration prevents collection', async () => {
  const f = fixture({
    environment: {
      FIRST_PARTY_ACQUISITION_ENABLED: '1',
    },
  });

  const response = await f.send();

  assert.equal(response.statusCode, 503);
  assert.equal(f.records.size, 0);
});
