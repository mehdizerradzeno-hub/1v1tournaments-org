import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createGameAuthorization,
  exchangeGameAuthorization,
} from '../netlify/functions/_shared-account-utils.mjs';

import {
  handleSharedAccountRequest,
} from '../netlify/functions/shared-account.mjs';

import {
  prepareEuchreAccountReturn,
  EUCHRE_ACCOUNT_STAGING_DESTINATION,
  EUCHRE_ACCOUNT_DESTINATION,
} from '../src/lib/euchreAccountConnect.js';

test('Hub request handler isolates production and staging Euchre codes', async () => {
  const keys = [
    'SHARED_ACCOUNT_EUCHRE_SECRET',
    'SHARED_ACCOUNT_EUCHRE_STAGING_SECRET',
  ];

  const previous = Object.fromEntries(
    keys.map(key => [key, process.env[key]]),
  );

  const production = 'fixture-production-euchre-key-aaaaaaaaaaaa';
  const staging = 'fixture-staging-euchre-key-bbbbbbbbbbbb';

  try {
    process.env.SHARED_ACCOUNT_EUCHRE_SECRET = production;
    process.env.SHARED_ACCOUNT_EUCHRE_STAGING_SECRET = staging;

    const records = new Map();

    const store = {
      async get(key) {
        return records.get(key) ?? null;
      },
      async setJSON(key, value, options = {}) {
        if (options.onlyIfNew && records.has(key)) {
          return { modified: false };
        }
        records.set(key, value);
        return { modified: true };
      },
    };

    const identity = {
      protocolVersion: '2026-08-04',
      canonicalAccountId: 'fixture-euchre-player',
      emailVerified: true,
      emailVerification: {
        protocolVersion: '2026-10-30-email-challenge-1',
        status: 'verified', method: 'email-code', verifiedAt: '2026-10-01T00:00:00.000Z',
      },
    };

    let sequence = 0;
    const now = Date.now();

    const enrolledAccounts = new Set();

    const dependencies = {
      enrollEuchreStagingAccount: async (account) => {
        enrolledAccounts.add(account.canonicalAccountId);
      },
      approvedEuchreStagingIdentityKeys: async (keys) =>
        keys.filter(key => enrolledAccounts.has(key)),
      getAccountFromEvent: async () => identity,
      sharedIdentityForAccount: async () => identity,
      resolveGameAccountIdentities: async () => [identity],
      createGameAuthorization: (account, audience, options) =>
        createGameAuthorization(account, audience, {
          ...options,
          store,
          now,
          codeFactory: () => `fixture-code-${++sequence}`,
        }),
      exchangeGameAuthorization: (code, audience, options) =>
        exchangeGameAuthorization(code, audience, {
          ...options,
          store,
          now: now + 100,
        }),
    };

    const request = (body, secret) =>
      handleSharedAccountRequest({
        httpMethod: 'POST',
        headers: secret
          ? { authorization: `Bearer ${secret}` }
          : {},
        body: JSON.stringify(body),
      }, dependencies);

    const issue = async environment => {
      const response = await request({
        action: 'issue-game-authorization',
        audience: 'euchre',
        ...(environment === 'staging' ? { environment } : {}),
      });

      assert.equal(response.statusCode, 201);
      return JSON.parse(response.body).authorization.authorizationCode;
    };

    const redeem = (code, secret) => request({
      action: 'exchange-game-authorization',
      audience: 'euchre',
      authorizationCode: code,
    }, secret);

    const productionCode = await issue('production');
    const stagingCode = await issue('staging');

    // Cross-environment attempts must fail.
    await assert.rejects(
      redeem(productionCode, staging),
      error => error.code === 'wrong_environment',
    );

    await assert.rejects(
      redeem(stagingCode, production),
      error => error.code === 'wrong_environment',
    );

    // Failed attempts must not consume either code.
    const productionResult = await redeem(productionCode, production);
    assert.equal(productionResult.statusCode, 200);

    const stagingResult = await redeem(stagingCode, staging);
    assert.equal(stagingResult.statusCode, 200);

    // Correctly redeemed codes remain one-use.
    await assert.rejects(
      redeem(stagingCode, staging),
      error => error.code === 'authorization_replayed',
    );

    // Only Euchre may request its staging environment.
    const invalid = await request({
      action: 'issue-game-authorization',
      audience: 'spades',
      environment: 'staging',
    });

    assert.equal(invalid.statusCode, 400);
  } finally {
    for (const key of keys) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  }
});

test('Euchre frontend requests staging codes only for staging destination', async () => {
  const requests = [];

  const fakeFetch = async (_url, init) => {
    requests.push(JSON.parse(init.body));

    return new Response(JSON.stringify({
      authorization: {
        authorizationCode: 'fixture-authorization-code',
        audience: 'euchre',
        protocolVersion: '2026-08-04',
        expiresAt: '2026-11-12T15:00:00.000Z',
      },
    }), { status: 200 });
  };

  await prepareEuchreAccountReturn(
    fakeFetch,
    EUCHRE_ACCOUNT_STAGING_DESTINATION,
  );

  await prepareEuchreAccountReturn(
    fakeFetch,
    EUCHRE_ACCOUNT_DESTINATION,
  );

  assert.deepEqual(requests[0], {
    action: 'issue-game-authorization',
    audience: 'euchre',
    environment: 'staging',
  });

  assert.deepEqual(requests[1], {
    action: 'issue-game-authorization',
    audience: 'euchre',
  });
});
