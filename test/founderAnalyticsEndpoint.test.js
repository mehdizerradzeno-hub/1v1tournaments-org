
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createFounderAnalyticsHandler,
} from '../netlify/functions/founder-player-analytics.mjs';

import {
  accountKey,
} from '../netlify/functions/_account-utils.mjs';

const founder = {
  id: 'fixture-founder',
  canonicalAccountId: 'fixture-founder',
  email: 'founder@example.invalid',
  emailVerified: true,
  createdAt: '2026-11-01T12:00:00Z',
};

const player = {
  id: 'fixture-player',
  canonicalAccountId: 'fixture-player',
  email: 'player@example.invalid',
  emailVerified: true,
  createdAt: '2026-11-02T12:00:00Z',
};

const event = {
  httpMethod: 'GET',
  headers: {},
};

function fixture(overrides = {}) {
  const calls = [];

  const accounts = new Map([
    [accountKey(founder.email), founder],
    [accountKey(player.email), player],
  ]);

  const handler = createFounderAnalyticsHandler({
    environment: {
      FIRST_PARTY_ANALYTICS_REPORTING_ENABLED: '1',

      FIRST_PARTY_ANALYTICS_FOUNDER_ACCOUNT_IDS:
        founder.id,

      FIRST_PARTY_ANALYTICS_DEVELOPER_ACCOUNT_IDS:
        founder.id,
    },

    resolveAccount: async () => founder,

    getStore(name) {
      calls.push(name);

      if (name === 'player-accounts') {
        return {
          async *list(options) {
            assert.equal(options.paginate, true);

            calls.push('inventory');

            for (const key of accounts.keys()) {
              yield { blobs: [{ key }] };
            }
          },

          async get(key, options) {
            assert.equal(options.consistency, 'strong');

            return accounts.get(key) || null;
          },
        };
      }

      if (name === 'player-account-deletions') {
        return {
          async get(key, options) {
            assert.equal(options.consistency, 'strong');

            return null;
          },
        };
      }

      assert.fail('Unexpected storage access');
    },

    async readActivity() {
      calls.push('activity');

      return {
        status: 'unavailable',
        spades: null,
        euchre: null,
        combined: null,
      };
    },

    ...overrides,
  });

  return { handler, calls };
}

test('disabled endpoint does not access storage', async () => {
  const f = fixture({ environment: {} });

  const response = await f.handler(event);

  assert.equal(response.statusCode, 404);
  assert.deepEqual(f.calls, []);
});

test('endpoint rejects unsupported methods', async () => {
  const f = fixture();

  const response = await f.handler({
    ...event,
    httpMethod: 'POST',
  });

  assert.equal(response.statusCode, 405);
  assert.deepEqual(f.calls, []);
});

test('endpoint rejects cross-site requests', async () => {
  const f = fixture();

  const response = await f.handler({
    ...event,
    headers: { 'sec-fetch-site': 'cross-site' },
  });

  assert.equal(response.statusCode, 403);
  assert.deepEqual(f.calls, []);
});

test('anonymous requests cannot read the account inventory', async () => {
  const f = fixture({
    resolveAccount: async () => null,
  });

  const response = await f.handler(event);

  assert.equal(response.statusCode, 401);
  assert.deepEqual(f.calls, []);
});

test('host approval and bearer token do not grant founder access', async () => {
  const f = fixture({
    resolveAccount: async () => ({
      ...player,
      hostApproved: true,
    }),
  });

  const response = await f.handler({
    ...event,
    headers: {
      authorization: 'Bearer synthetic-admin-token',
    },
  });

  assert.equal(response.statusCode, 403);
  assert.deepEqual(f.calls, []);
});

test('authorized endpoint returns only aggregate metrics', async () => {
  const f = fixture();

  const response = await f.handler(event);
  const body = JSON.parse(response.body);

  assert.equal(response.statusCode, 200);

  assert.equal(
    response.headers['Cache-Control'],
    'private, no-store'
  );

  assert.equal(body.ok, true);
  assert.equal(body.registration.currentRegisteredAccounts, 2);
  assert.equal(body.registration.currentAccountsOutsideKnownInternalLists, 1);

  assert.equal(body.playerActivity.combined, null);
  assert.equal(body.playerActivity.status, 'unavailable');

  assert.ok(f.calls.includes('inventory'));
  assert.ok(f.calls.includes('activity'));

  assert.doesNotMatch(
    response.body,
    /fixture-founder|fixture-player|example\.invalid/
  );
});

test('storage failure returns a sanitized unavailable response', async () => {
  const f = fixture({
    getStore() {
      throw new Error('Synthetic private credential');
    },
  });

  const response = await f.handler(event);

  assert.equal(response.statusCode, 503);

  assert.doesNotMatch(
    response.body,
    /Synthetic private credential/
  );
});


test('native founder entry point preserves storage context', async () => {
  const { readFileSync } = await import('node:fs');
  const { default: netlifyHandler } = await import(
    '../netlify/functions/founder-player-analytics.mjs'
  );

  const source = readFileSync(
    new URL(
      '../netlify/functions/founder-player-analytics.mjs',
      import.meta.url
    ),
    'utf8'
  );

  assert.equal(typeof netlifyHandler, 'function');

  assert.match(
    source,
    /export default function netlifyHandler/
  );

  assert.doesNotMatch(
    source,
    /export (?:async )?function handler\b|export const handler\b|connectLambda/
  );

  assert.match(
    source,
    /handleNetlifyWebRequest\(request, handleFounderAnalyticsRequest\)/
  );

  assert.match(source, /consistency: 'strong'/);

  const previous =
    process.env.FIRST_PARTY_ANALYTICS_REPORTING_ENABLED;

  try {
    process.env.FIRST_PARTY_ANALYTICS_REPORTING_ENABLED = '1';

    const response = await netlifyHandler(
      new Request(
        'https://synthetic.invalid/.netlify/functions/founder-player-analytics',
        {
          method: 'GET',
          headers: {
            'sec-fetch-site': 'cross-site',
            blobs: 'untrusted-client-context',
          },
        }
      )
    );

    assert.equal(response.status, 403);
    assert.equal(
      response.headers.get('Cache-Control'),
      'private, no-store'
    );

    assert.deepEqual(await response.json(), {
      error: 'Access denied.',
    });
  } finally {
    if (previous === undefined) {
      delete process.env.FIRST_PARTY_ANALYTICS_REPORTING_ENABLED;
    } else {
      process.env.FIRST_PARTY_ANALYTICS_REPORTING_ENABLED = previous;
    }
  }
});


test('founder capability avoids inventory and activity reads', async () => {
  const f = fixture();

  const response = await f.handler({
    ...event,
    queryStringParameters: { access: '1' },
  });

  assert.equal(response.statusCode, 200);
  assert.deepEqual(JSON.parse(response.body), {
    authorized: true,
  });
  assert.equal(response.headers['Cache-Control'], 'private, no-store');
  assert.ok(!f.calls.includes('inventory'));
  assert.ok(!f.calls.includes('activity'));
});

test('founder capability rejects signed-out and ordinary host sessions', async () => {
  for (const account of [null, { ...player, hostApproved: true }]) {
    const f = fixture({
      resolveAccount: async () => account,
    });

    const response = await f.handler({
      ...event,
      queryStringParameters: { access: '1' },
    });

    assert.equal(response.statusCode, account ? 403 : 401);
    assert.notEqual(JSON.parse(response.body).authorized, true);
    assert.deepEqual(f.calls, []);
  }
});

test('founder capability fails closed on storage failure', async () => {
  const f = fixture({
    getStore() {
      throw new Error('Synthetic private storage failure');
    },
  });

  const response = await f.handler({
    ...event,
    queryStringParameters: { access: '1' },
  });

  assert.equal(response.statusCode, 503);
  assert.notEqual(JSON.parse(response.body).authorized, true);
  assert.doesNotMatch(response.body, /Synthetic private/);
});

test('founder capability respects the reporting disable switch', async () => {
  const f = fixture({ environment: {} });

  const response = await f.handler({
    ...event,
    queryStringParameters: { access: '1' },
  });

  assert.equal(response.statusCode, 404);
  assert.deepEqual(f.calls, []);
});
