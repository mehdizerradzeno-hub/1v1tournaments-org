import assert from 'node:assert/strict';
import test from 'node:test';

import {
  SharedAccountContractError,
  addAccountAlias,
  createGameAuthorization,
  exchangeGameAuthorization,
  listAccountAliases,
  lookupCanonicalAccountByAlias,
  resolveGameAccountIdentities,
  sharedIdentityForAccount,
} from '../netlify/functions/_shared-account-utils.mjs';
import { handleSharedAccountRequest } from '../netlify/functions/shared-account.mjs';
import { matchAccessPayload } from '../netlify/functions/tournament-match-access.mjs';
import { publicSignup } from '../netlify/functions/tournament-signup.mjs';

class MemoryStore {
  constructor() {
    this.records = new Map();
  }

  async get(key) {
    return this.records.get(key) || null;
  }

  async setJSON(key, value, options = {}) {
    if (options.onlyIfNew && this.records.has(key)) return { modified: false };
    this.records.set(key, structuredClone(value));
    return { modified: true };
  }

  async list(options = {}) {
    const prefix = options.prefix || '';
    return {
      blobs: [...this.records.keys()].filter((key) => key.startsWith(prefix)).map((key) => ({ key })),
    };
  }
}

const account = {
  id: 'acct-shared-player',
  canonicalAccountId: 'acct-shared-player',
  email: 'shared@example.com',
  emailVerified: true,
  playerName: 'Shared Player',
  playerHandle: '@shared',
  usernameClaimedAt: '2026-10-11T00:00:00.000Z',
};

test('shared identity endpoint returns a stable authenticated canonical contract', async () => {
  const aliasStore = new MemoryStore();
  await addAccountAlias(account, { provider: 'spades', legacyAccountId: 'legacy-spades' }, { store: aliasStore });

  const response = await handleSharedAccountRequest({ httpMethod: 'GET' }, {
    getAccountFromEvent: async () => account,
    sharedIdentityForAccount: (value) => sharedIdentityForAccount(value, { store: aliasStore }),
  });
  const body = JSON.parse(response.body);

  assert.equal(response.statusCode, 200);
  assert.equal(body.identity.protocolVersion, '2026-08-04');
  assert.equal(body.identity.canonicalAccountId, account.id);
  assert.equal(body.identity.displayName, 'shared');
  assert.equal(body.identity.handle, 'shared');
  assert.equal(body.identity.emailVerified, account.emailVerified);
  assert.deepEqual(body.identity.aliases, [{ provider: 'spades', legacyAccountId: 'legacy-spades' }]);
  assert.equal(JSON.stringify(body.identity).includes(account.playerName), false);
});

test('shared identity blocks accounts without a claimed username instead of inventing a compatibility handle', async () => {
  const aliasStore = new MemoryStore();
  const accountWithoutHandle = {
    ...account,
    playerHandle: '',
    playerName: 'Existing Player',
    emailVerified: false,
  };
  await assert.rejects(
    sharedIdentityForAccount(accountWithoutHandle, { store: aliasStore }),
    (error) => error instanceof SharedAccountContractError && error.code === 'username_required',
  );
  await assert.rejects(
    sharedIdentityForAccount(
      { ...accountWithoutHandle, playerHandle: undefined },
      { store: aliasStore },
    ),
    (error) => error instanceof SharedAccountContractError && error.code === 'username_required',
  );
  assert.equal(accountWithoutHandle.playerHandle, '');

  await assert.rejects(
    handleSharedAccountRequest({ httpMethod: 'GET' }, {
      getAccountFromEvent: async () => accountWithoutHandle,
      sharedIdentityForAccount: (value) => sharedIdentityForAccount(value, { store: aliasStore }),
    }),
    (error) => error instanceof SharedAccountContractError && error.code === 'username_required',
  );
});

test('shared identity endpoint rejects signed-out requests', async () => {
  const response = await handleSharedAccountRequest({ httpMethod: 'GET' }, {
    getAccountFromEvent: async () => null,
  });
  assert.equal(response.statusCode, 401);
});

test('legacy aliases are idempotent and reject cross-account collisions', async () => {
  const store = new MemoryStore();
  const first = await addAccountAlias(account, { provider: 'euchre', legacyAccountId: 'legacy-euchre' }, { store });
  const duplicate = await addAccountAlias(account, { provider: 'euchre', legacyAccountId: 'legacy-euchre' }, { store });

  assert.equal(first.created, true);
  assert.equal(duplicate.created, false);
  assert.equal(await lookupCanonicalAccountByAlias('euchre', 'legacy-euchre', { store }), account.id);

  await assert.rejects(
    addAccountAlias(
      { ...account, id: 'acct-other', canonicalAccountId: 'acct-other' },
      { provider: 'euchre', legacyAccountId: 'legacy-euchre' },
      { store },
    ),
    (error) => error instanceof SharedAccountContractError && error.code === 'alias_collision',
  );
});

test('Spades alias repair preserves aliases and is returned by issue and exchange', async () => {
  const aliasStore = new MemoryStore();
  const authorizationStore = new MemoryStore();
  const spadesAlias = { provider: 'spades', legacyAccountId: 'verified-v11-account' };

  await addAccountAlias(
    account,
    { provider: 'euchre', legacyAccountId: 'existing-euchre-account' },
    { store: aliasStore },
  );

  const attached = await addAccountAlias(account, spadesAlias, { store: aliasStore });
  const replayed = await addAccountAlias(account, spadesAlias, { store: aliasStore });

  assert.equal(attached.created, true);
  assert.equal(replayed.created, false);
  assert.deepEqual(await listAccountAliases(account.canonicalAccountId, { store: aliasStore }), [
    { provider: 'euchre', legacyAccountId: 'existing-euchre-account' },
    spadesAlias,
  ]);

  await assert.rejects(
    addAccountAlias(
      { ...account, id: 'acct-collision', canonicalAccountId: 'acct-collision' },
      spadesAlias,
      { store: aliasStore },
    ),
    (error) => error instanceof SharedAccountContractError && error.code === 'alias_collision',
  );

  assert.deepEqual(await listAccountAliases(account.canonicalAccountId, { store: aliasStore }), [
    { provider: 'euchre', legacyAccountId: 'existing-euchre-account' },
    spadesAlias,
  ]);

  const identity = await sharedIdentityForAccount(account, { store: aliasStore });
  const issued = await createGameAuthorization(identity, 'spades', {
    store: authorizationStore,
    now: 1_000,
    codeFactory: () => 'spades-alias-repair-code',
  });
  const exchanged = await exchangeGameAuthorization(issued.authorizationCode, 'spades', {
    store: authorizationStore,
    now: 2_000,
  });

  assert.deepEqual(exchanged.aliases, [
    { provider: 'euchre', legacyAccountId: 'existing-euchre-account' },
    spadesAlias,
  ]);
});

test('one-time game authorization validates audience, expiration, and replay', async () => {
  const store = new MemoryStore();
  const identity = await sharedIdentityForAccount(account, { store: new MemoryStore() });
  const issued = await createGameAuthorization(identity, 'spades', {
    store,
    now: 1_000,
    codeFactory: () => 'single-use-code',
  });

  await assert.rejects(
    exchangeGameAuthorization(issued.authorizationCode, 'euchre', { store, now: 2_000 }),
    (error) => error.code === 'wrong_audience',
  );

  const exchanged = await exchangeGameAuthorization(issued.authorizationCode, 'spades', { store, now: 2_000 });
  assert.equal(exchanged.canonicalAccountId, account.id);
  assert.equal(exchanged.displayName, exchanged.handle);
  assert.equal(exchanged.displayName, 'shared');

  await assert.rejects(
    exchangeGameAuthorization(issued.authorizationCode, 'spades', { store, now: 2_100 }),
    (error) => error.code === 'authorization_replayed',
  );

  const expired = await createGameAuthorization(identity, 'spades', {
    store,
    now: 5_000,
    ttlMs: 1_000,
    codeFactory: () => 'expired-code',
  });
  await assert.rejects(
    exchangeGameAuthorization(expired.authorizationCode, 'spades', { store, now: 6_001 }),
    (error) => error.code === 'authorization_expired',
  );
});

test('Gin is a supported isolated game audience for one-time authorizations', async () => {
  const store = new MemoryStore();
  const identity = await sharedIdentityForAccount(account, { store: new MemoryStore() });
  const issued = await createGameAuthorization(identity, 'gin', {
    store,
    now: 1_000,
    codeFactory: () => 'gin-single-use-code',
  });

  assert.equal(issued.audience, 'gin');
  const exchanged = await exchangeGameAuthorization(issued.authorizationCode, 'gin', { store, now: 2_000 });
  assert.equal(exchanged.canonicalAccountId, account.id);
});

test('authenticated game identity lookup resolves canonical and legacy rating keys without name matching', async () => {
  const accountStore = new MemoryStore();
  const aliasStore = new MemoryStore();
  const similarAccount = {
    ...account,
    id: 'acct-similar-player',
    canonicalAccountId: 'acct-similar-player',
    email: 'similar@example.com',
    playerName: 'Shared Player',
    playerHandle: '@shared2',
  };
  accountStore.records.set('account-one.json', structuredClone(account));
  accountStore.records.set('account-two.json', structuredClone(similarAccount));
  await addAccountAlias(
    account,
    { provider: 'spades', legacyAccountId: 'legacy-spades' },
    { store: aliasStore },
  );

  const identities = await resolveGameAccountIdentities(
    ['legacy-spades', similarAccount.canonicalAccountId],
    'spades',
    { accountStore, aliasStore },
  );

  assert.deepEqual(
    identities.map((identity) => [identity.canonicalAccountId, identity.handle]),
    [
      [account.canonicalAccountId, 'shared'],
      [similarAccount.canonicalAccountId, 'shared2'],
    ],
  );
  assert.ok(identities.every((identity) => identity.displayName === identity.handle));
  assert.equal(identities[0].aliases[0].legacyAccountId, 'legacy-spades');
});

test('game identity lookup endpoint is server-authenticated and returns only public identity fields', async () => {
  const calls = [];
  const response = await handleSharedAccountRequest({
    httpMethod: 'POST',
    headers: { authorization: 'Bearer server-secret' },
    body: JSON.stringify({
      action: 'resolve-game-identities',
      audience: 'spades',
      identityKeys: ['acct-shared-player'],
    }),
  }, {
    validateGameAuthorizationCaller: (_event, audience) => audience,
    resolveGameAccountIdentities: async (identityKeys, audience) => {
      calls.push({ identityKeys, audience });
      return [await sharedIdentityForAccount(account, { store: new MemoryStore() })];
    },
  });
  const body = JSON.parse(response.body);

  assert.equal(response.statusCode, 200);
  assert.deepEqual(calls, [{ identityKeys: ['acct-shared-player'], audience: 'spades' }]);
  assert.equal(body.identities[0].handle, 'shared');
  assert.equal(JSON.stringify(body).includes(account.email), false);
});

test('tournament signup and match access payloads expose canonical identity with legacy IDs', () => {
  const signup = publicSignup({
    id: 'signup-1',
    accountId: 'legacy-account',
    accountCanonicalId: 'canonical-account',
    tournamentSlug: 'test-tournament',
    playerName: 'Player',
    status: 'registered',
  });
  assert.equal(signup.accountId, 'legacy-account');
  assert.equal(signup.canonicalAccountId, 'canonical-account');

  const payload = matchAccessPayload({
    bracket: { tournamentSlug: 'test-tournament', status: 'published' },
    round: { index: 1, title: 'Round 1' },
    match: {
      id: 'test-tournament-r1-m1',
      label: 'Match 1',
      status: 'ready',
      roomUrl: 'https://1v1spades.com/match/test-tournament-r1-m1',
      players: [
        { id: 'signup-1', accountId: 'legacy-account', canonicalAccountId: 'canonical-account', name: 'Player' },
        { id: 'signup-2', accountId: 'legacy-two', canonicalAccountId: 'canonical-two', name: 'Opponent' },
      ],
    },
    seatIndex: 0,
    ticketRecord: {
      accountId: 'legacy-account',
      canonicalAccountId: 'canonical-account',
      expiresAt: '2026-08-06T12:00:00.000Z',
    },
  });

  assert.equal(payload.player.canonicalAccountId, 'canonical-account');
  assert.equal(payload.protocolVersion, '2026-08-04');
  assert.equal(payload.identity.accountId, 'legacy-account');
  assert.equal(payload.identity.canonicalAccountId, 'canonical-account');
  assert.notEqual(payload.player.id, payload.identity.canonicalAccountId);
});
