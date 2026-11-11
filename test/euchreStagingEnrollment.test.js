import assert from 'node:assert/strict';
import test from 'node:test';

import {
  enrollEuchreStagingAccount,
  approvedEuchreStagingIdentityKeys,
} from '../netlify/functions/_shared-account-utils.mjs';

import {
  handleSharedAccountRequest,
} from '../netlify/functions/shared-account.mjs';

function memoryStore() {
  const records = new Map();

  return {
    async get(key) {
      return records.get(key) ?? null;
    },
    async setJSON(key, value) {
      records.set(key, value);
    },
  };
}

const alice = {
  protocolVersion: '2026-08-04',
  canonicalAccountId: 'acct-staging-alice',
  emailVerified: true,
  emailVerification: {
    protocolVersion: '2026-10-30-email-challenge-1', status: 'verified',
    method: 'email-code', verifiedAt: '2026-10-01T00:00:00.000Z',
  },
};

const bob = {
  protocolVersion: '2026-08-04',
  canonicalAccountId: 'acct-production-bob',
};

test('Enrollment storage accepts only enrolled canonical accounts', async () => {
  const store = memoryStore();

  assert.deepEqual(
    await approvedEuchreStagingIdentityKeys(
      [alice.canonicalAccountId],
      { store },
    ),
    [],
  );

  await enrollEuchreStagingAccount(alice, { store });

  assert.deepEqual(
    await approvedEuchreStagingIdentityKeys(
      [alice.canonicalAccountId, bob.canonicalAccountId],
      { store },
    ),
    [alice.canonicalAccountId],
  );

  assert.deepEqual(
    await approvedEuchreStagingIdentityKeys(
      ['legacy-alias-alice'],
      { store },
    ),
    [],
  );
});

test('Hub restricts staging lookup without restricting production', async () => {
  const enrollmentStore = memoryStore();
  const accounts = new Map([
    [alice.canonicalAccountId, alice],
    [bob.canonicalAccountId, bob],
  ]);

  const dependencies = {
    validateGameAuthorizationCaller: (event, audience, options = {}) => {
      const environment =
        event.headers.authorization === 'Bearer fixture-staging'
          ? 'staging'
          : 'production';

      return options.withEnvironment
        ? { audience, environment }
        : audience;
    },

    exchangeGameAuthorization: async () => alice,

    enrollEuchreStagingAccount: (identity) =>
      enrollEuchreStagingAccount(identity, {
        store: enrollmentStore,
      }),

    approvedEuchreStagingIdentityKeys: (keys) =>
      approvedEuchreStagingIdentityKeys(keys, {
        store: enrollmentStore,
      }),

    resolveGameAccountIdentities: async (keys) =>
      keys.map(key => accounts.get(key)).filter(Boolean),
  };

  const request = (action, environment, additional = {}) =>
    handleSharedAccountRequest({
      httpMethod: 'POST',
      headers: {
        authorization: `Bearer fixture-${environment}`,
      },
      body: JSON.stringify({
        action,
        audience: 'euchre',
        ...additional,
      }),
    }, dependencies);

  const lookup = async (environment, keys) => {
    const result = await request(
      'resolve-game-identities',
      environment,
      { identityKeys: keys },
    );

    assert.equal(result.statusCode, 200);
    return JSON.parse(result.body).identities
      .map(identity => identity.canonicalAccountId);
  };

  const both = [
    alice.canonicalAccountId,
    bob.canonicalAccountId,
  ];

  // Before enrollment, staging cannot resolve either account.
  assert.deepEqual(await lookup('staging', both), []);

  // Production retains its existing authorized lookup behavior.
  assert.deepEqual(await lookup('production', both), both);

  // A successful staging authorization enrolls Alice.
  const exchange = await request(
    'exchange-game-authorization',
    'staging',
    { authorizationCode: 'fixture-staging-code' },
  );

  assert.equal(exchange.statusCode, 200);

  // Staging can now resolve Alice, but not Bob.
  assert.deepEqual(
    await lookup('staging', both),
    [alice.canonicalAccountId],
  );

  // The authoritative account source still controls deletion.
  accounts.delete(alice.canonicalAccountId);

  assert.deepEqual(await lookup('staging', both), []);
});

test('Enrollment storage failure prevents a successful exchange response', async () => {
  await assert.rejects(
    handleSharedAccountRequest({
      httpMethod: 'POST',
      headers: {},
      body: JSON.stringify({
        action: 'exchange-game-authorization',
        audience: 'euchre',
        authorizationCode: 'fixture-code',
      }),
    }, {
      validateGameAuthorizationCaller: () => ({
        audience: 'euchre',
        environment: 'staging',
      }),
      exchangeGameAuthorization: async () => alice,
      resolveGameAccountIdentities: async () => [alice],
      enrollEuchreStagingAccount: async () => {
        throw new Error('storage unavailable');
      },
    }),
    /storage unavailable/,
  );
});
