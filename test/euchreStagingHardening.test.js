import assert from 'node:assert/strict';
import test from 'node:test';
import { getStore } from '@netlify/blobs';

import {
  EMAIL_VERIFICATION_PROTOCOL_VERSION,
  emailVerificationEvidenceForAccount,
} from '../netlify/functions/_email-verification.mjs';
import { markAccountDeleted } from '../netlify/functions/_account-utils.mjs';
import { sharedAccountStore } from '../netlify/functions/_shared-account-store.mjs';
import {
  SHARED_IDENTITY_PROTOCOL_VERSION,
  addAccountAlias,
  approvedEuchreStagingIdentityKeys,
  createGameAuthorization,
  enrollEuchreStagingAccount,
  euchreStagingIdentity,
  exchangeGameAuthorization,
  resolveGameAccountIdentities,
} from '../netlify/functions/_shared-account-utils.mjs';
import { handleSharedAccountRequest } from '../netlify/functions/shared-account.mjs';

// Match the installed SDK: conditional conflicts resolve with modified:false.
// No fixture in this file uses real account records or a network transport.
function memoryStore() {
  const records = new Map();
  return {
    records,
    async get(key) {
      return structuredClone(records.get(key) ?? null);
    },
    async setJSON(key, value, options = {}) {
      if (options.onlyIfNew && records.has(key)) return { modified: false };
      records.set(key, structuredClone(value));
      return { modified: true, etag: 'synthetic-etag' };
    },
    async list({ prefix = '' } = {}) {
      return {
        blobs: [...records.keys()]
          .filter(key => key.startsWith(prefix))
          .map(key => ({ key })),
      };
    },
    async delete(key) {
      records.delete(key);
    },
  };
}

const verifiedAt = new Date(Date.now() - 60_000).toISOString();
const identity = {
  protocolVersion: SHARED_IDENTITY_PROTOCOL_VERSION,
  canonicalAccountId: 'fixture-staging-alice',
  displayName: 'fixture_alice',
  handle: 'fixture_alice',
  emailVerified: true,
  emailVerification: {
    protocolVersion: EMAIL_VERIFICATION_PROTOCOL_VERSION,
    status: 'verified',
    method: 'email-code',
    verifiedAt,
  },
  aliases: [{ provider: 'spades', legacyAccountId: 'fixture-production-alias' }],
};

function rawAccount(canonicalAccountId, handle) {
  const account = {
    id: canonicalAccountId,
    canonicalAccountId,
    email: `${handle}@example.test`,
    playerHandle: handle,
    usernameClaimedAt: verifiedAt,
    emailVerified: true,
    createdAt: new Date(Date.now() - 120_000).toISOString(),
  };
  account.emailVerification = emailVerificationEvidenceForAccount(account, verifiedAt);
  return account;
}

function issue(store, code = 'fixture-staging-code', overrides = {}) {
  return createGameAuthorization(identity, 'euchre', {
    store,
    environment: 'staging',
    codeFactory: () => code,
    ...overrides,
  });
}

function exchange(store, code = 'fixture-staging-code') {
  return exchangeGameAuthorization(code, 'euchre', { store, environment: 'staging' });
}

function storedAuthorization(store) {
  return [...store.records.entries()].find(([key]) => key.startsWith('codes/'))[1];
}

const hasCode = expected => error => error.code === expected;

function request(action, extra = {}) {
  return {
    httpMethod: 'POST',
    headers: {},
    body: JSON.stringify({ action, audience: 'euchre', ...extra }),
  };
}

const stagingCaller = () => ({ audience: 'euchre', environment: 'staging' });

test('SDK-style conditional conflicts stop sequential and concurrent authorization replays', async () => {
  const store = memoryStore();
  await issue(store);
  assert.equal((await exchange(store)).canonicalAccountId, identity.canonicalAccountId);
  await assert.rejects(exchange(store), hasCode('authorization_replayed'));

  const concurrent = memoryStore();
  await issue(concurrent);
  const attempts = await Promise.allSettled(
    Array.from({ length: 12 }, () => exchange(concurrent)),
  );
  assert.equal(attempts.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(attempts.filter(result => result.status === 'rejected').length, 11);
  for (const result of attempts.filter(result => result.status === 'rejected')) {
    assert.equal(result.reason.code, 'authorization_replayed');
  }
});

test('code collisions cannot return an existing authorization to a different account', async () => {
  const store = memoryStore();
  await issue(store);
  await assert.rejects(
    createGameAuthorization({ ...identity, canonicalAccountId: 'fixture-bob' }, 'euchre', {
      store,
      environment: 'staging',
      codeFactory: () => 'fixture-staging-code',
    }),
    hasCode('authorization_collision'),
  );
  assert.equal((await exchange(store)).canonicalAccountId, identity.canonicalAccountId);
});

test('alias races cannot report another account reservation as a successful link', async () => {
  const store = memoryStore();
  const alice = rawAccount('fixture-alice', 'fixture_alice');
  const bob = rawAccount('fixture-bob', 'fixture_bob');
  const results = await Promise.allSettled([
    addAccountAlias(alice, { provider: 'euchre', legacyAccountId: 'fixture-shared-alias' }, { store }),
    addAccountAlias(bob, { provider: 'euchre', legacyAccountId: 'fixture-shared-alias' }, { store }),
  ]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(results.find(result => result.status === 'rejected').reason.code, 'alias_collision');
});

test('corrupt expiry and identity protocol records cannot be exchanged or consumed', async () => {
  for (const corrupt of [
    record => { record.expiresAt = 'invalid'; },
    record => { record.expiresAt = null; },
    record => { record.protocolVersion = 'unsupported'; },
    record => { record.identity.protocolVersion = 'unsupported'; },
    record => { record.identity.canonicalAccountId = ''; },
  ]) {
    const store = memoryStore();
    await issue(store);
    corrupt(storedAuthorization(store));
    await assert.rejects(exchange(store));
    assert.equal([...store.records.keys()].some(key => key.startsWith('claims/')), false);
  }
});

test('staging rejects unverified and legacy proof while production keeps its existing contract', async () => {
  const invalid = [
    { ...identity, emailVerified: false },
    { ...identity, emailVerification: undefined },
    { ...identity, emailVerification: { ...identity.emailVerification, status: 'legacy_unknown' } },
    { ...identity, emailVerification: { ...identity.emailVerification, protocolVersion: 'unsupported' } },
    { ...identity, emailVerification: { ...identity.emailVerification, method: 'automatic' } },
    { ...identity, emailVerification: { ...identity.emailVerification, verifiedAt: 'invalid' } },
    { ...identity, emailVerification: { ...identity.emailVerification, verifiedAt: '2999-01-01T00:00:00.000Z' } },
  ];
  for (const value of invalid) {
    const store = memoryStore();
    await assert.rejects(
      createGameAuthorization(value, 'euchre', { store, environment: 'staging' }),
      hasCode('staging_verification_required'),
    );
    await assert.rejects(
      enrollEuchreStagingAccount(value, { store }),
      hasCode('staging_verification_required'),
    );
    assert.equal(store.records.size, 0);

    const production = await createGameAuthorization(value, 'euchre', {
      store, codeFactory: () => 'fixture-production-code',
    });
    assert.equal((await exchangeGameAuthorization(production.authorizationCode, 'euchre', { store }))
      .canonicalAccountId, identity.canonicalAccountId);
  }
});

test('preexisting unverified staging snapshots cannot bypass the new verification gate', async () => {
  const store = memoryStore();
  await issue(store);
  storedAuthorization(store).identity.emailVerified = false;
  await assert.rejects(exchange(store), hasCode('staging_verification_required'));
  assert.equal([...store.records.keys()].some(key => key.startsWith('claims/')), false);
});

test('staging projections omit every game alias and accidental private identity fields', async () => {
  const privateIdentity = {
    ...identity,
    email: 'fixture-private@example.test',
    passwordHash: 'fixture-private-password-hash',
    emailVerification: {
      ...identity.emailVerification,
      emailKey: 'fixture-private-email-key',
      canonicalAccountId: identity.canonicalAccountId,
    },
  };
  const projected = euchreStagingIdentity(privateIdentity);
  assert.deepEqual(projected.aliases, []);
  for (const privateValue of ['fixture-production-alias', privateIdentity.email,
    privateIdentity.passwordHash, 'fixture-private-email-key']) {
    assert.equal(JSON.stringify(projected).includes(privateValue), false);
  }
  const store = memoryStore();
  const issued = await createGameAuthorization(privateIdentity, 'euchre', {
    store, environment: 'staging', codeFactory: () => 'fixture-private-code',
  });
  assert.deepEqual(storedAuthorization(store).identity, projected);
  assert.deepEqual(await exchange(store, issued.authorizationCode), projected);
});

test('approved canonical lookups cannot follow aliases into unenrolled accounts', async () => {
  const enrollmentStore = memoryStore();
  const aliasStore = memoryStore();
  const accountStore = memoryStore();
  const deletionStore = memoryStore();
  const alice = rawAccount(identity.canonicalAccountId, 'fixture_alice');
  const bob = rawAccount('fixture-unenrolled-bob', 'fixture_bob');
  await accountStore.setJSON('alice.json', alice);
  await accountStore.setJSON('bob.json', bob);
  await enrollEuchreStagingAccount(identity, { store: enrollmentStore });
  await addAccountAlias(bob, { provider: 'euchre', legacyAccountId: alice.id }, { store: aliasStore });
  const approved = await approvedEuchreStagingIdentityKeys([alice.id, bob.id], { store: enrollmentStore });
  assert.deepEqual(approved, [alice.id]);
  const resolved = await resolveGameAccountIdentities(approved, 'euchre', {
    canonicalOnly: true, accountStore, aliasStore, deletionStore,
  });
  assert.deepEqual(resolved.map(value => value.canonicalAccountId), [alice.id]);
  assert.deepEqual(resolved[0].aliases, []);
  // The existing production alias contract remains available.
  const production = await resolveGameAccountIdentities([alice.id], 'euchre', { accountStore, aliasStore });
  assert.deepEqual(production.map(value => value.canonicalAccountId), [bob.id]);

  // A tombstoned account must not return merely because an old account record remains.
  await markAccountDeleted(alice.id, { store: deletionStore });
  assert.deepEqual(await resolveGameAccountIdentities(approved, 'euchre', {
    canonicalOnly: true, accountStore, aliasStore, deletionStore,
  }), []);
});

test('staging exchange rechecks current identity and keeps rejected codes spent', async () => {
  for (const current of [[], [{ ...identity, emailVerified: false }]]) {
    const store = memoryStore();
    await issue(store);
    let enrollmentCalls = 0;
    const dependencies = {
      validateGameAuthorizationCaller: stagingCaller,
      exchangeGameAuthorization: code => exchange(store, code),
      resolveGameAccountIdentities: async () => current,
      enrollEuchreStagingAccount: async () => { enrollmentCalls += 1; },
    };
    const event = request('exchange-game-authorization', { authorizationCode: 'fixture-staging-code' });
    await assert.rejects(handleSharedAccountRequest(event, dependencies), hasCode('staging_verification_required'));
    assert.equal(enrollmentCalls, 0);
    await assert.rejects(handleSharedAccountRequest(event, dependencies), hasCode('authorization_replayed'));
  }
});

test('failed enrollment never authenticates the caller or makes the consumed code reusable', async () => {
  const store = memoryStore();
  await issue(store);
  const dependencies = {
    validateGameAuthorizationCaller: stagingCaller,
    exchangeGameAuthorization: code => exchange(store, code),
    resolveGameAccountIdentities: async () => [identity],
    enrollEuchreStagingAccount: async () => { throw new Error('fixture enrollment unavailable'); },
  };
  const event = request('exchange-game-authorization', { authorizationCode: 'fixture-staging-code' });
  await assert.rejects(handleSharedAccountRequest(event, dependencies), /fixture enrollment unavailable/);
  await assert.rejects(handleSharedAccountRequest(event, dependencies), hasCode('authorization_replayed'));
});

test('successful staging exchange returns the current public identity without private aliases', async () => {
  const store = memoryStore();
  await issue(store);
  let enrolled;
  const current = { ...identity, handle: 'fixture_renamed', displayName: 'fixture_renamed', email: 'private@example.test' };
  const response = await handleSharedAccountRequest(
    request('exchange-game-authorization', { authorizationCode: 'fixture-staging-code' }),
    {
      validateGameAuthorizationCaller: stagingCaller,
      exchangeGameAuthorization: code => exchange(store, code),
      resolveGameAccountIdentities: async () => [current],
      enrollEuchreStagingAccount: async value => { enrolled = value; },
    },
  );
  assert.equal(response.statusCode, 200);
  assert.equal(response.headers['Cache-Control'], 'no-store');
  const result = JSON.parse(response.body).identity;
  assert.equal(result.handle, current.handle);
  assert.deepEqual(result, enrolled);
  assert.deepEqual(result.aliases, []);
  assert.equal(response.body.includes('private@example.test'), false);
});

test('enrollment lookup failures fail closed before resolving any account', async () => {
  let resolutionCalls = 0;
  await assert.rejects(handleSharedAccountRequest(
    request('resolve-game-identities', { identityKeys: [identity.canonicalAccountId] }),
    {
      validateGameAuthorizationCaller: stagingCaller,
      approvedEuchreStagingIdentityKeys: keys => approvedEuchreStagingIdentityKeys(keys, {
        store: { async get() { throw new Error('fixture lookup unavailable'); } },
      }),
      resolveGameAccountIdentities: async () => { resolutionCalls += 1; return [identity]; },
    },
  ), /fixture lookup unavailable/);
  assert.equal(resolutionCalls, 0);
});

test('staging lookup rejects malformed or oversized batches and deduplicates valid keys', async () => {
  const store = memoryStore();
  for (const malformed of [null, {}, 'fixture-key', [null], [''], ['   '], [42], ['x'.repeat(129)]]) {
    await assert.rejects(approvedEuchreStagingIdentityKeys(malformed, { store }), hasCode('invalid_identity_lookup'));
  }
  await assert.rejects(approvedEuchreStagingIdentityKeys(
    Array.from({ length: 101 }, (_, index) => `fixture-account-${index}`), { store },
  ), hasCode('identity_lookup_limit'));
  assert.deepEqual(await approvedEuchreStagingIdentityKeys([], { store }), []);
  assert.deepEqual(await approvedEuchreStagingIdentityKeys(
    Array.from({ length: 100 }, (_, index) => `fixture-account-${index}`), { store },
  ), []);
  await enrollEuchreStagingAccount(identity, { store });
  assert.deepEqual(await approvedEuchreStagingIdentityKeys([
    identity.canonicalAccountId, ` ${identity.canonicalAccountId} `,
  ], { store }), [identity.canonicalAccountId]);
});

test('explicit environment mismatches reject genuine synthetic game credentials before storage access', async () => {
  const keys = ['SHARED_ACCOUNT_EUCHRE_SECRET', 'SHARED_ACCOUNT_EUCHRE_STAGING_SECRET'];
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  const production = 'fixture-production-euchre-secret-aaaaaaaaaaaa';
  const staging = 'fixture-staging-euchre-secret-bbbbbbbbbbbb';
  try {
    process.env.SHARED_ACCOUNT_EUCHRE_SECRET = production;
    process.env.SHARED_ACCOUNT_EUCHRE_STAGING_SECRET = staging;
    for (const [credential, environment] of [[production, 'staging'], [staging, 'production']]) {
      for (const action of ['exchange-game-authorization', 'resolve-game-identities']) {
        let downstreamCalls = 0;
        const unexpected = async () => { downstreamCalls += 1; throw new Error('unexpected storage access'); };
        const event = request(action, {
          environment,
          authorizationCode: 'fixture-unconsumed-code',
          identityKeys: [identity.canonicalAccountId],
        });
        event.headers.authorization = `Bearer ${credential}`;
        await assert.rejects(handleSharedAccountRequest(event, {
          exchangeGameAuthorization: unexpected,
          approvedEuchreStagingIdentityKeys: unexpected,
          resolveGameAccountIdentities: unexpected,
          enrollEuchreStagingAccount: unexpected,
        }), hasCode('wrong_environment'));
        assert.equal(downstreamCalls, 0);
      }
    }
  } finally {
    for (const key of keys) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  }
});

test('legacy Euchre codes without an environment remain production-only and survive wrong-environment attempts', async () => {
  const store = memoryStore();
  const issued = await createGameAuthorization(identity, 'euchre', {
    store, codeFactory: () => 'fixture-legacy-production-code',
  });
  delete storedAuthorization(store).environment;
  await assert.rejects(exchange(store, issued.authorizationCode), hasCode('wrong_environment'));
  assert.equal([...store.records.keys()].some(key => key.startsWith('claims/')), false);
  const result = await exchangeGameAuthorization(issued.authorizationCode, 'euchre', { store });
  assert.equal(result.canonicalAccountId, identity.canonicalAccountId);
  await assert.rejects(exchangeGameAuthorization(issued.authorizationCode, 'euchre', { store }),
    hasCode('authorization_replayed'));
});

test('non-object and malformed request bodies fail before any account or authorization access', async () => {
  for (const body of ['null', '[]', '"payload"', '42', 'false', '{']) {
    let downstreamCalls = 0;
    const unexpected = async () => { downstreamCalls += 1; throw new Error('unexpected access'); };
    const response = await handleSharedAccountRequest({ httpMethod: 'POST', body }, {
      getAccountFromEvent: unexpected,
      createGameAuthorization: unexpected,
      exchangeGameAuthorization: unexpected,
      resolveGameAccountIdentities: unexpected,
    });
    assert.equal(response.statusCode, 400);
    assert.equal(downstreamCalls, 0);
  }
});

function offlineSDKStore(conditionalStatus) {
  const record = {
    protocolVersion: SHARED_IDENTITY_PROTOCOL_VERSION,
    audience: 'euchre',
    environment: 'staging',
    identity,
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  };
  const fakeFetch = async (input, init) => {
    assert.equal(new URL(input).origin, 'https://blobs.example.invalid');
    if (init.method.toUpperCase() === 'GET') {
      return new Response(JSON.stringify(record), { status: 200 });
    }
    return new Response('', { status: conditionalStatus });
  };
  return sharedAccountStore('fixture-auth-store', {
    getStore: options => getStore({
      ...options,
      siteID: 'fixture-site',
      token: 'fixture-token',
      edgeURL: 'https://blobs.example.invalid',
    }),
    fetch: fakeFetch,
  });
}

test('real SDK conditional HTTP 403 and 500 responses cannot falsely authorize an exchange', async () => {
  for (const status of [403, 500]) {
    await assert.rejects(exchange(offlineSDKStore(status)), hasCode('authorization_storage_unavailable'));
  }
});

test('real SDK conditional HTTP 412 remains a replay rejection', async () => {
  await assert.rejects(exchange(offlineSDKStore(412)), hasCode('authorization_replayed'));
});
