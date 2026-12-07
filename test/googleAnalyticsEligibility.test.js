import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createGoogleEligibilityHandler,
  createNativeGoogleEligibility
} from '../netlify/functions/google-analytics-eligibility.mjs';

const environment = {
  GA4_COLLECTION_ENABLED: '1',
  FIRST_PARTY_ANALYTICS_FOUNDER_ACCOUNT_IDS:
    'founder',
  FIRST_PARTY_ANALYTICS_DEVELOPER_ACCOUNT_IDS:
    'developer',
  FIRST_PARTY_ANALYTICS_QA_ACCOUNT_IDS:
    'qa'
};

const event = {
  httpMethod: 'POST',
  headers: {
    origin: 'https://1v1tournaments.org',
    'sec-fetch-site': 'same-origin'
  }
};

function setup({
  account = null,
  persisted = account,
  deleted = false,
  env = environment,
  failStorage = false
} = {}) {
  const stores = [];

  const handler = createGoogleEligibilityHandler({
    environment: env,

    getStore(name, options) {
      if (failStorage) {
        throw new Error('Synthetic storage failure');
      }

      assert.equal(
        options.consistency,
        'strong'
      );

      stores.push(name);
      return {};
    },

    resolveAccount: async () => account,
    readAccount: async () => persisted,
    checkDeleted: async () => deleted
  });

  return { handler, stores };
}

function signedInEvent() {
  return {
    ...event,
    headers: {
      ...event.headers,
      cookie:
        'one_v_one_player_session=synthetic-session'
    }
  };
}

function account(id) {
  return {
    id,
    canonicalAccountId: id,
    email: `${id}@example.invalid`
  };
}

test('endpoint is disabled by default', async () => {
  const { handler, stores } = setup({ env: {} });

  const response = await handler(event);

  assert.equal(response.statusCode, 404);
  assert.deepEqual(stores, []);
});

test('anonymous visitors need no account storage', async () => {
  const { handler, stores } = setup();

  const response = await handler(event);

  assert.equal(response.statusCode, 200);

  assert.deepEqual(
    JSON.parse(response.body),
    { eligible: true }
  );

  assert.deepEqual(stores, []);
});

test('missing founder configuration fails closed', async () => {
  const { handler } = setup({
    env: { GA4_COLLECTION_ENABLED: '1' }
  });

  assert.deepEqual(
    JSON.parse((await handler(event)).body),
    { eligible: false }
  );
});

test('cross-origin requests are rejected', async () => {
  const { handler } = setup();

  const response = await handler({
    ...event,
    headers: {
      origin: 'https://example.invalid',
      'sec-fetch-site': 'cross-site'
    }
  });

  assert.equal(response.statusCode, 403);
});

test('privacy headers suppress eligibility', async () => {
  const { handler, stores } = setup();

  for (const privacy of [
    { 'sec-gpc': '1' },
    { dnt: '1' }
  ]) {
    const response = await handler({
      ...event,
      headers: {
        ...event.headers,
        ...privacy
      }
    });

    assert.deepEqual(
      JSON.parse(response.body),
      { eligible: false }
    );
  }

  assert.deepEqual(stores, []);
});

test('ordinary persisted account is eligible', async () => {
  const { handler, stores } = setup({
    account: account('ordinary')
  });

  const response = await handler(
    signedInEvent()
  );

  assert.deepEqual(
    JSON.parse(response.body),
    { eligible: true }
  );

  assert.deepEqual(stores, [
    'player-sessions',
    'player-accounts',
    'player-account-deletions'
  ]);
});

test('founder developer and QA accounts are excluded', async () => {
  for (const id of [
    'founder',
    'developer',
    'qa'
  ]) {
    const { handler } = setup({
      account: account(id)
    });

    const response = await handler(
      signedInEvent()
    );

    assert.deepEqual(
      JSON.parse(response.body),
      { eligible: false }
    );
  }
});

test('unresolved sessions are excluded', async () => {
  const { handler } = setup();

  const response = await handler(
    signedInEvent()
  );

  assert.deepEqual(
    JSON.parse(response.body),
    { eligible: false }
  );
});

test('deleted accounts are excluded', async () => {
  const { handler } = setup({
    account: account('ordinary'),
    deleted: true
  });

  assert.deepEqual(
    JSON.parse(
      (await handler(signedInEvent())).body
    ),
    { eligible: false }
  );
});

test('mismatched persisted identity is excluded', async () => {
  const { handler } = setup({
    account: account('ordinary'),
    persisted: account('different')
  });

  assert.deepEqual(
    JSON.parse(
      (await handler(signedInEvent())).body
    ),
    { eligible: false }
  );
});

test('storage failures do not authorize tracking', async () => {
  const { handler } = setup({
    failStorage: true
  });

  const response = await handler(
    signedInEvent()
  );

  assert.equal(response.statusCode, 503);

  assert.deepEqual(
    JSON.parse(response.body),
    { eligible: false }
  );
});

test('native endpoint returns private boolean response', async () => {
  const handler = createNativeGoogleEligibility({
    environment
  });

  const response = await handler(
    new Request(
      'https://1v1tournaments.org/.netlify/functions/google-analytics-eligibility',
      {
        method: 'POST',
        headers: event.headers
      }
    )
  );

  assert.equal(response.status, 200);

  assert.match(
    response.headers.get('cache-control'),
    /no-store/
  );

  assert.deepEqual(
    await response.json(),
    { eligible: true }
  );
});
