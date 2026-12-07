import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createGoogleReportingIngestHandler,
} from '../netlify/functions/google-reporting-ingest.mjs';

import {
  createFounderGoogleReportingHandler,
} from '../netlify/functions/founder-google-reporting.mjs';

import {
  GOOGLE_REPORTING_STORE,
  REPORTING_SITES,
  reportingPeriod,
} from '../netlify/functions/_google-reporting-snapshot.mjs';

const NOW = new Date('2026-12-07T12:12:00Z');

const URL =
  'https://1v1tournaments.org/.netlify/functions/google-reporting-ingest';

function snapshot() {
  return {
    version: 1,
    ...reportingPeriod(NOW),
    sites: Object.fromEntries(
      REPORTING_SITES.map(site => [
        site,
        {
          ga4: {
            timezone: 'America/New_York',
            limited: false,
            totals: null,
            daily: [],
          },
          search: {
            totals: null,
            daily: [],
          },
        },
      ])
    ),
  };
}

function uploadFixture(overrides = {}) {
  const control = {
    verified: 0,
    stores: 0,
    writes: 0,
    result: 'accepted',
    authorized: true,
    expired: false,
    fail: false,
  };

  const handler = createGoogleReportingIngestHandler({
    environment: {
      GOOGLE_REPORTING_ENABLED: '1',
      GOOGLE_REPORTING_UPLOAD_ENABLED: '1',
    },

    clock: () => NOW,

    verifyIdentity: async authorization => {
      control.verified++;

      if (
        !control.authorized ||
        authorization !== 'Bearer synthetic-test'
      ) {
        throw new Error('Invalid identity');
      }

      return {
        runNumber: 1,
        runAttempt: 1,
        runId: 12345,
        commit: 'a'.repeat(40),
        tokenDigest: 'b'.repeat(64),
        expiresAt:
          Math.floor(NOW.getTime() / 1000) +
          (control.expired ? -1 : 300),
      };
    },

    getStore(name, options) {
      control.stores++;
      assert.equal(name, GOOGLE_REPORTING_STORE);
      assert.equal(options.consistency, 'strong');
      return {};
    },

    async saveSnapshot({ snapshot: report }) {
      control.writes++;

      if (control.fail) {
        throw new Error('Synthetic failure');
      }

      assert.deepEqual(report, snapshot());

      return { status: control.result };
    },

    ...overrides,
  });

  async function send(options = {}) {
    const {
      url = URL,
      method = 'POST',
      headers = {
        authorization: 'Bearer synthetic-test',
        'content-type': 'application/json',
      },
      body = JSON.stringify(snapshot()),
    } = options;

    const request = new Request(url, {
      method,
      headers,
      ...(
        ['GET', 'HEAD'].includes(method)
          ? {}
          : { body }
      ),
    });

    return handler(request);
  }

  return { control, send };
}

test('upload defaults to disabled', async () => {
  const f = uploadFixture({ environment: {} });

  assert.equal((await f.send()).status, 404);
  assert.equal(f.control.verified, 0);
  assert.equal(f.control.stores, 0);
});

test('upload switch independently disables writes', async () => {
  const f = uploadFixture({
    environment: {
      GOOGLE_REPORTING_ENABLED: '1',
    },
  });

  assert.equal((await f.send()).status, 404);
  assert.equal(f.control.writes, 0);
});

test('authorized upload accepts aggregate report only', async () => {
  const f = uploadFixture();
  const response = await f.send();

  assert.equal(response.status, 200);

  assert.deepEqual(await response.json(), {
    ok: true,
    status: 'accepted',
  });

  assert.equal(f.control.writes, 1);
  assert.equal(
    response.headers.get('cache-control'),
    'private, no-store'
  );
});

test('unsigned upload cannot access storage', async () => {
  const f = uploadFixture();

  const response = await f.send({
    headers: {
      'content-type': 'application/json',
    },
  });

  assert.equal(response.status, 401);
  assert.equal(f.control.stores, 0);
});

test('expired identity cannot write', async () => {
  const f = uploadFixture();
  f.control.expired = true;

  assert.equal((await f.send()).status, 401);
  assert.equal(f.control.writes, 0);
});

test('upload rejects GET', async () => {
  const f = uploadFixture();

  assert.equal(
    (await f.send({ method: 'GET' })).status,
    405
  );

  assert.equal(f.control.verified, 0);
});

test('upload rejects alternate host and query parameters', async () => {
  const f = uploadFixture();

  for (const url of [
    URL.replace('1v1tournaments.org', 'example.invalid'),
    URL + '?unexpected=1',
  ]) {
    assert.equal(
      (await f.send({ url })).status,
      403
    );
  }

  assert.equal(f.control.writes, 0);
});

test('upload rejects browser Origin header', async () => {
  const f = uploadFixture();

  assert.equal((await f.send({
    headers: {
      authorization: 'Bearer synthetic-test',
      'content-type': 'application/json',
      origin: 'https://example.invalid',
    },
  })).status, 403);

  assert.equal(f.control.writes, 0);
});

test('upload rejects unsupported content type', async () => {
  const f = uploadFixture();

  assert.equal((await f.send({
    headers: {
      'content-type': 'text/plain',
    },
  })).status, 415);
});

test('upload rejects malformed JSON and invalid schema', async () => {
  const f = uploadFixture();

  for (const body of ['{', '{}', 'null']) {
    assert.equal(
      (await f.send({ body })).status,
      400
    );
  }

  assert.equal(f.control.stores, 0);
});

test('upload rejects oversized body', async () => {
  const f = uploadFixture();

  assert.equal((await f.send({
    body: 'x'.repeat(65537),
  })).status, 400);

  assert.equal(f.control.writes, 0);
});

test('upload rejects replay and stale snapshot', async () => {
  const f = uploadFixture();

  for (const result of ['replay', 'stale', 'conflict']) {
    f.control.result = result;

    assert.equal((await f.send()).status, 409);
  }
});

test('storage failure returns generic error', async () => {
  const f = uploadFixture();
  f.control.fail = true;

  const response = await f.send();

  assert.equal(response.status, 503);

  assert.equal(
    (await response.text()).includes('Synthetic'),
    false
  );
});

function readerFixture(overrides = {}) {
  const founder = {
    id: 'synthetic-founder',
    canonicalAccountId: 'synthetic-founder',
    email: 'founder@example.invalid',
    emailVerified: true,
  };

  const control = {
    session: founder,
    persisted: founder,
    deleted: false,
    reads: 0,
    fail: false,
    status: 'ready',
  };

  const handler = createFounderGoogleReportingHandler({
    environment: {
      GOOGLE_REPORTING_ENABLED: '1',
      FIRST_PARTY_ANALYTICS_REPORTING_ENABLED: '1',
      FIRST_PARTY_ANALYTICS_FOUNDER_ACCOUNT_IDS:
        founder.id,
    },

    resolveAccount: async () => control.session,
    readAccount: async () => control.persisted,
    checkDeleted: async () => control.deleted,
    clock: () => NOW,

    getStore(name, options) {
      assert.equal(options.consistency, 'strong');
      return {};
    },

    async readSnapshot() {
      control.reads++;

      if (control.fail) {
        throw new Error('Private storage error');
      }

      return {
        status: control.status,
        report: control.status === 'missing'
          ? null
          : snapshot(),
      };
    },

    ...overrides,
  });

  async function send(event = {}) {
    const response = await handler({
      httpMethod: 'GET',
      headers: {
        'sec-fetch-site': 'same-origin',
      },
      queryStringParameters: {},
      ...event,
    });

    return {
      ...response,
      data: JSON.parse(response.body),
    };
  }

  return { control, founder, send };
}

test('founder read endpoint defaults to disabled', async () => {
  const f = readerFixture({ environment: {} });

  assert.equal((await f.send()).statusCode, 404);
  assert.equal(f.control.reads, 0);
});

test('authorized founder receives private report', async () => {
  const f = readerFixture();
  const response = await f.send();

  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.data.report, snapshot());

  assert.equal(
    response.headers['Cache-Control'],
    'private, no-store'
  );
});

test('signed-out visitor cannot read report', async () => {
  const f = readerFixture();
  f.control.session = null;

  assert.equal((await f.send()).statusCode, 401);
  assert.equal(f.control.reads, 0);
});

test('ordinary account cannot read report', async () => {
  const f = readerFixture();

  f.control.session = {
    id: 'ordinary-account',
  };

  assert.equal((await f.send()).statusCode, 403);
  assert.equal(f.control.reads, 0);
});

test('unverified, deleted or mismatched founder is denied', async () => {
  const f = readerFixture();

  f.control.persisted = {
    ...f.founder,
    emailVerified: false,
  };

  assert.equal((await f.send()).statusCode, 403);

  f.control.persisted = {
    ...f.founder,
    id: 'different-account',
  };

  assert.equal((await f.send()).statusCode, 403);

  f.control.persisted = f.founder;
  f.control.deleted = true;

  assert.equal((await f.send()).statusCode, 403);
  assert.equal(f.control.reads, 0);
});

test('cross-origin report retrieval is denied', async () => {
  const f = readerFixture();

  assert.equal((await f.send({
    headers: {
      'sec-fetch-site': 'cross-site',
    },
  })).statusCode, 403);

  assert.equal(f.control.reads, 0);
});

test('founder endpoint is read-only', async () => {
  const f = readerFixture();

  assert.equal((await f.send({
    httpMethod: 'POST',
  })).statusCode, 405);

  assert.equal(f.control.reads, 0);
});

test('unexpected report query is denied', async () => {
  const f = readerFixture();

  assert.equal((await f.send({
    queryStringParameters: {
      days: '90',
    },
  })).statusCode, 400);

  assert.equal(f.control.reads, 0);
});

test('missing report remains null', async () => {
  const f = readerFixture();
  f.control.status = 'missing';

  const response = await f.send();

  assert.equal(response.statusCode, 200);
  assert.equal(response.data.status, 'missing');
  assert.equal(response.data.report, null);
});

test('stale report remains explicitly marked stale', async () => {
  const f = readerFixture();
  f.control.status = 'stale';

  assert.equal(
    (await f.send()).data.status,
    'stale'
  );
});

test('failed read does not expose private errors', async () => {
  const f = readerFixture();
  f.control.fail = true;

  const response = await f.send();

  assert.equal(response.statusCode, 503);
  assert.equal(response.body.includes('Private'), false);
});
