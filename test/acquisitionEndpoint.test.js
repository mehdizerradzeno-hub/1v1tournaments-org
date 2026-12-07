import assert from 'node:assert/strict';
import test from 'node:test';

import acquisitionAnalytics, {
  createNativeAcquisitionEndpoint,
} from '../netlify/functions/acquisition-analytics.mjs';

import {
  ACQUISITION_POLICY_VERSION,
} from '../src/lib/acquisitionAnalytics.js';

function fixture(overrides = {}) {
  const stores = new Map();
  const opened = [];

  function getStore(name) {
    opened.push(name);

    if (stores.has(name)) return stores.get(name);

    const records = new Map();
    let version = 0;

    const store = {
      records,

      async get(key, options) {
        assert.equal(options.consistency, 'strong');
        return records.get(key)?.data || null;
      },

      async getWithMetadata(key, options) {
        assert.equal(options.consistency, 'strong');

        return records.has(key)
          ? structuredClone(records.get(key))
          : null;
      },

      async setJSON(key, data, options) {
        const current = records.get(key);

        if (
          (options.onlyIfNew && current) ||
          (options.onlyIfMatch &&
            current?.etag !== options.onlyIfMatch)
        ) {
          return { modified: false };
        }

        records.set(key, {
          data: structuredClone(data),
          etag: String(++version),
        });

        return { modified: true };
      },

      async delete(key) {
        records.delete(key);
      },
    };

    stores.set(name, store);
    return store;
  }

  const environment = {
    FIRST_PARTY_ACQUISITION_ENABLED: '1',
    FIRST_PARTY_ACQUISITION_SECRET:
      'synthetic-native-endpoint-secret-'.repeat(2),
    FIRST_PARTY_ANALYTICS_FOUNDER_ACCOUNT_IDS:
      'acct-founder',
  };

  const endpoint = createNativeAcquisitionEndpoint({
    environment,
    getStore,
    clock: () => new Date('2026-12-06T12:00:00Z'),
    ...overrides,
  });

  const payload = {
    action: 'initialize',
    consent: 'granted',
    policyVersion: ACQUISITION_POLICY_VERSION,
    source: 'linkedin',
  };

  async function send(body = payload, headers = {}) {
    const response = await endpoint(new Request(
      'https://1v1tournaments.org/.netlify/functions/acquisition-analytics',
      {
        method: 'POST',
        headers: {
          origin: 'https://1v1tournaments.org',
          'content-type': 'application/json',
          'sec-fetch-site': 'same-origin',
          ...headers,
        },
        body: JSON.stringify(body),
      }
    ));

    return {
      status: response.status,
      headers: response.headers,
      data: await response.json(),
    };
  }

  return {
    endpoint,
    environment,
    stores,
    opened,
    payload,
    send,
  };
}

test('native endpoint exports a Web API handler', () => {
  assert.equal(typeof acquisitionAnalytics, 'function');
});

test('native anonymous initialization opens only acquisition stores', async () => {
  const f = fixture();
  const result = await f.send();

  assert.equal(result.status, 200);
  assert.equal(result.data.status, 'initialized');

  assert.deepEqual(f.opened, [
    'site-acquisition-rate-limits',
    'site-acquisition-analytics',
  ]);
});

test('disabled native endpoint performs no storage reads', async () => {
  const f = fixture({
    environment: {},
  });

  const result = await f.send();

  assert.equal(result.status, 503);
  assert.equal(f.opened.length, 0);
});

test('native endpoint rejects cross-origin requests', async () => {
  const f = fixture();

  const result = await f.send(f.payload, {
    origin: 'https://untrusted.example',
  });

  assert.equal(result.status, 403);
  assert.equal(f.opened.length, 0);
});

test('native privacy headers suppress collection', async () => {
  const f = fixture();

  const result = await f.send(f.payload, {
    'sec-gpc': '1',
  });

  assert.equal(result.data.status, 'excluded');
  assert.equal(f.opened.length, 0);
});

test('authenticated founder traffic is excluded', async () => {
  const account = {
    id: 'acct-founder',
    email: 'synthetic@example.test',
  };

  const f = fixture({
    resolveAccount: async () => account,
    readAccount: async () => account,
    checkDeleted: async () => false,
  });

  const result = await f.send(f.payload, {
    cookie: 'one_v_one_player_session=synthetic',
  });

  assert.equal(result.data.status, 'excluded');
  assert.equal(result.data.internal, true);

  assert.ok(!f.opened.includes(
    'site-acquisition-analytics'
  ));
});

test('authenticated ordinary accounts remain eligible', async () => {
  const account = {
    id: 'acct-organic',
    email: 'synthetic@example.test',
  };

  const f = fixture({
    resolveAccount: async () => account,
    readAccount: async () => account,
    checkDeleted: async () => false,
  });

  const result = await f.send(f.payload, {
    cookie: 'one_v_one_player_session=synthetic',
  });

  assert.equal(result.data.status, 'initialized');
});

test('unresolved session cookies cannot collect visits', async () => {
  const f = fixture({
    resolveAccount: async () => null,
  });

  const result = await f.send(f.payload, {
    cookie: 'one_v_one_player_session=synthetic',
  });

  assert.equal(result.data.status, 'excluded');

  assert.ok(!f.opened.includes(
    'site-acquisition-analytics'
  ));
});

test('native responses are not cacheable', async () => {
  const f = fixture();

  const result = await f.send();

  assert.equal(
    result.headers.get('cache-control'),
    'no-store, private'
  );
});

test('native withdrawal works while collection is disabled', async () => {
  const f = fixture();
  const initialized = await f.send();

  f.environment.FIRST_PARTY_ACQUISITION_ENABLED = '0';

  const withdrawn = await f.send({
    action: 'withdraw',
    credential: initialized.data.credential,
  });

  assert.equal(withdrawn.data.status, 'withdrawn');
});
