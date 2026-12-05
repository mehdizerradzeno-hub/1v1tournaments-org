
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
  assert.equal(body.registration.currentOrganicAccounts, 1);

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
