import assert from 'node:assert/strict';
import test from 'node:test';

import handler, {
  createFounderAcquisitionHandler,
} from '../netlify/functions/founder-acquisition-analytics.mjs';

function fixture(overrides = {}) {
  const stores = [];
  const reports = [];

  const founder = {
    id: 'synthetic-founder',
    canonicalAccountId: 'synthetic-founder',
    email: 'founder@example.invalid',
    emailVerified: true,
  };

  const environment = {
    FIRST_PARTY_ANALYTICS_REPORTING_ENABLED: '1',
    FIRST_PARTY_ANALYTICS_FOUNDER_ACCOUNT_IDS:
      founder.id,
    FIRST_PARTY_ACQUISITION_ENABLED: '1',
  };

  const report = {
    period: {
      startDate: '2026-11-07',
      endDate: '2026-12-06',
    },
    totals: {
      uniqueBrowsers: 3,
      newBrowsers: 2,
      returningBrowsers: 1,
      repeatVisitBrowsers: 1,
    },
    sources: [{
      source: 'linkedin',
      uniqueBrowsers: 3,
    }],
    daily: [],
  };

  const control = {
    session: founder,
    persisted: founder,
    deleted: false,
    unavailable: false,
  };

  const endpoint = createFounderAcquisitionHandler({
    environment,

    resolveAccount: async () =>
      control.session,

    readAccount: async (email, { store }) => {
      await store.get('synthetic-account', {
        type: 'json',
      });

      return control.persisted;
    },

    checkDeleted: async (id, { store }) => {
      await store.get('synthetic-deletion');

      return control.deleted;
    },

    getStore(name) {
      stores.push(name);

      return {
        async get(key, options) {
          assert.equal(
            options.consistency,
            'strong'
          );

          return null;
        },
      };
    },

    async readReport(options) {
      reports.push(options);

      if (control.unavailable) {
        throw new Error(
          'private synthetic storage details'
        );
      }

      return report;
    },

    clock: () =>
      new Date('2026-12-06T12:00:00Z'),

    ...overrides,
  });

  async function send(overrides = {}) {
    const result = await endpoint({
      httpMethod: 'GET',
      headers: {
        'sec-fetch-site': 'same-origin',
      },
      queryStringParameters: {
        days: '30',
      },
      ...overrides,
    });

    return {
      ...result,
      data: JSON.parse(result.body),
    };
  }

  return {
    founder,
    environment,
    control,
    stores,
    reports,
    report,
    send,
  };
}

test('acquisition report uses a native Web API entry point', () => {
  assert.equal(typeof handler, 'function');
});

test('authorized founders receive aggregate acquisition data', async () => {
  const f = fixture();
  const response = await f.send();

  assert.equal(response.statusCode, 200);
  assert.equal(response.data.ok, true);
  assert.deepEqual(response.data.summary, f.report);
  assert.equal(f.reports.length, 1);
  assert.equal(f.reports[0].days, 30);
});

test('signed-out visitors cannot access acquisition reports', async () => {
  const f = fixture();

  f.control.session = null;

  const response = await f.send();

  assert.equal(response.statusCode, 401);
  assert.equal(f.reports.length, 0);
  assert.equal(f.stores.length, 0);
});

test('ordinary accounts cannot access acquisition reports', async () => {
  const f = fixture();

  f.control.session = {
    ...f.founder,
    id: 'ordinary-account',
    canonicalAccountId: 'ordinary-account',
  };

  const response = await f.send();

  assert.equal(response.statusCode, 403);
  assert.equal(f.reports.length, 0);
  assert.equal(f.stores.length, 0);
});

test('deleted founder identities cannot access acquisition reports', async () => {
  const f = fixture();
  f.control.deleted = true;

  const response = await f.send();

  assert.equal(response.statusCode, 403);
  assert.equal(f.reports.length, 0);
});

test('persisted account identity must match the session', async () => {
  const f = fixture();

  f.control.persisted = {
    ...f.founder,
    id: 'different-account',
  };

  const response = await f.send();

  assert.equal(response.statusCode, 403);
  assert.equal(f.reports.length, 0);
});

test('founder email verification remains mandatory', async () => {
  const f = fixture();

  f.control.persisted = {
    ...f.founder,
    emailVerified: false,
  };

  const response = await f.send();

  assert.equal(response.statusCode, 403);
  assert.equal(f.reports.length, 0);
});

test('disabled founder reporting performs no storage reads', async () => {
  const f = fixture();

  f.environment
    .FIRST_PARTY_ANALYTICS_REPORTING_ENABLED = '0';

  const response = await f.send();

  assert.equal(response.statusCode, 404);
  assert.equal(f.stores.length, 0);
});

test('cross-origin requests cannot retrieve founder reports', async () => {
  const f = fixture();

  for (const site of ['cross-site', 'same-site']) {
    const response = await f.send({
      headers: {
        'sec-fetch-site': site,
      },
    });

    assert.equal(response.statusCode, 403);
  }

  assert.equal(f.stores.length, 0);
});

test('reporting does not support write requests', async () => {
  const f = fixture();

  const response = await f.send({
    httpMethod: 'POST',
  });

  assert.equal(response.statusCode, 405);
  assert.equal(f.stores.length, 0);
});

test('invalid reporting periods cannot trigger inventory scans', async () => {
  const f = fixture();

  for (const days of [
    '0', '91', 'abc', '1.5', '-1', '1000'
  ]) {
    const response = await f.send({
      queryStringParameters: { days },
    });

    assert.equal(response.statusCode, 400);
  }

  assert.equal(f.reports.length, 0);
});

test('founders can request the full 90-day measurement period', async () => {
  const f = fixture();

  const response = await f.send({
    queryStringParameters: {
      days: '90',
    },
  });

  assert.equal(response.statusCode, 200);
  assert.equal(f.reports[0].days, 90);
});

test('disabled collection does not conceal historical acquisition data', async () => {
  const f = fixture();

  f.environment
    .FIRST_PARTY_ACQUISITION_ENABLED = '0';

  const response = await f.send();

  assert.equal(response.statusCode, 200);
  assert.equal(response.data.collectionEnabled, false);
  assert.deepEqual(response.data.summary, f.report);
});

test('founder reports are private and noncacheable', async () => {
  const f = fixture();
  const response = await f.send();

  assert.equal(
    response.headers['Cache-Control'],
    'private, no-store'
  );

  assert.equal(response.headers.Vary, 'Cookie');
});

test('measurement metadata does not overstate collection coverage', async () => {
  const f = fixture();
  const response = await f.send();

  const metadata = response.data.measurement;

  assert.equal(metadata.unit, 'consenting_browser');
  assert.equal(metadata.timezone, 'UTC');
  assert.equal(metadata.retentionDays, 90);
  assert.equal(metadata.historicalBackfill, false);
  assert.equal(metadata.accountConversionAvailable, false);
  assert.equal(metadata.firstGameConversionAvailable, false);
});

test('report failures cannot fabricate zero visitor counts', async () => {
  const f = fixture();
  f.control.unavailable = true;

  const response = await f.send();

  assert.equal(response.statusCode, 503);
  assert.equal(response.data.summary, undefined);

  assert.ok(!response.body.includes(
    'private synthetic storage details'
  ));
});
