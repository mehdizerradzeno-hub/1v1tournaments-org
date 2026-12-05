
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  authorizeFounderAnalytics,
  founderReportingEnabled,
} from '../netlify/functions/_founder-analytics-auth.mjs';

const founder = {
  id: 'founder-fixture',
  canonicalAccountId: 'founder-fixture',
  emailVerified: true,
};

function fixture(overrides = {}) {
  return {
    environment: {
      FIRST_PARTY_ANALYTICS_FOUNDER_ACCOUNT_IDS:
        'founder-fixture',
    },
    resolveSession: async () => founder,
    resolvePersistedAccount: async () => founder,
    isDeleted: async () => false,
    ...overrides,
  };
}

test('reporting defaults to disabled', () => {
  assert.equal(founderReportingEnabled({}), false);

  assert.equal(
    founderReportingEnabled({
      FIRST_PARTY_ANALYTICS_REPORTING_ENABLED: '1',
    }),
    true
  );
});

test('verified persisted founder is authorized', async () => {
  assert.deepEqual(
    await authorizeFounderAnalytics(fixture()),
    { authorized: true, statusCode: 200 }
  );
});

test('missing founder configuration fails closed', async () => {
  const result = await authorizeFounderAnalytics(
    fixture({ environment: {} })
  );

  assert.equal(result.statusCode, 503);
  assert.equal(result.authorized, false);
});

test('anonymous visitors are rejected', async () => {
  const result = await authorizeFounderAnalytics(
    fixture({
      resolveSession: async () => null,
    })
  );

  assert.equal(result.statusCode, 401);
});

test('ordinary approved tournament hosts are rejected', async () => {
  const result = await authorizeFounderAnalytics(
    fixture({
      resolveSession: async () => ({
        id: 'ordinary-host',
        canonicalAccountId: 'ordinary-host',
        hostApproved: true,
      }),
    })
  );

  assert.equal(result.statusCode, 403);
});

test('missing persisted account is rejected', async () => {
  const result = await authorizeFounderAnalytics(
    fixture({
      resolvePersistedAccount: async () => null,
    })
  );

  assert.equal(result.statusCode, 403);
});

test('canonical identity mismatch is rejected', async () => {
  const result = await authorizeFounderAnalytics(
    fixture({
      resolvePersistedAccount: async () => ({
        ...founder,
        canonicalAccountId: 'different-account',
      }),
    })
  );

  assert.equal(result.statusCode, 403);
});

test('unverified founder is rejected', async () => {
  const result = await authorizeFounderAnalytics(
    fixture({
      resolvePersistedAccount: async () => ({
        ...founder,
        emailVerified: false,
      }),
    })
  );

  assert.equal(result.statusCode, 403);
});

test('deleted founder is rejected', async () => {
  const result = await authorizeFounderAnalytics(
    fixture({
      isDeleted: async () => true,
    })
  );

  assert.equal(result.statusCode, 403);
});

test('deletion of canonical alias denies access', async () => {
  const alias = {
    ...founder,
    id: 'legacy-founder-fixture',
  };

  const result = await authorizeFounderAnalytics(
    fixture({
      resolveSession: async () => alias,
      resolvePersistedAccount: async () => alias,
      isDeleted: async id => id === 'founder-fixture',
    })
  );

  assert.equal(result.statusCode, 403);
});

test('storage failure never grants founder access', async () => {
  await assert.rejects(
    authorizeFounderAnalytics(
      fixture({
        resolvePersistedAccount: async () => {
          throw new Error('Synthetic storage failure');
        },
      })
    )
  );
});
