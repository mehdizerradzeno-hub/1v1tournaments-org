import assert from 'node:assert/strict';
import test from 'node:test';

import {
  defaultOptionalAnalyticsPreference,
  getOptionalAnalyticsPreference,
  setOptionalAnalyticsPreference,
  syncOptionalAnalyticsConsent,
  syncOptionalAnalyticsWithdrawal,
} from '../netlify/functions/_optional-analytics-preferences.mjs';

function storeFixture() {
  const records = new Map();
  return {
    records,
    async get(key) { return records.get(key) || null; },
    async setJSON(key, value) { records.set(key, value); },
    async delete(key) { records.delete(key); },
  };
}

test('optional analytics is undecided by default and has no separate identity', async () => {
  const store = storeFixture();
  const preference = await getOptionalAnalyticsPreference('acct_privacy_001', { store });
  assert.deepEqual(preference, defaultOptionalAnalyticsPreference());
  assert.equal(store.records.size, 0);
});

test('withdrawal is durable and re-consent starts a new history', async () => {
  const store = storeFixture();
  const account = { id: 'acct_privacy_001', canonicalAccountId: 'acct_privacy_001' };

  await setOptionalAnalyticsPreference(account, 'granted', {
    store,
    now: '2026-12-04T15:00:00Z',
  });
  assert.equal((await getOptionalAnalyticsPreference(account, { store })).consent, 'granted');

  await setOptionalAnalyticsPreference(account, 'denied', {
    store,
    now: '2026-12-04T16:00:00Z',
  });
  assert.equal((await getOptionalAnalyticsPreference(account, { store })).consent, 'denied');

  await setOptionalAnalyticsPreference(account, 'granted', {
    store,
    now: '2026-12-04T17:00:00Z',
  });
  assert.equal((await getOptionalAnalyticsPreference(account, { store })).consent, 'granted');
  assert.doesNotMatch([...store.records.keys()].join('\n'), /acct_privacy_001/);
});

test('withdrawal sync remains fail-closed without hosted tokens', async () => {
  const result = await syncOptionalAnalyticsWithdrawal('acct_privacy_001', { environment: {} });
  assert.deepEqual(result, [
    { game: 'spades', status: 'not_configured' },
    { game: 'euchre', status: 'not_configured' },
  ]);
});

test('cross-game preference sync reports delayed failure without opening collection', async () => {
  const calls = [];
  const result = await syncOptionalAnalyticsConsent('acct_privacy_001', 'denied', {
    environment: {
      ACCOUNT_ANALYTICS_SYNC_TOKEN: 'x'.repeat(32),
      SPADES_ANALYTICS_OPT_OUT_SYNC_URL: 'https://spades.invalid/analytics-opt-out',
      EUCHRE_ANALYTICS_OPT_OUT_SYNC_URL: 'https://euchre.invalid/analytics-opt-out',
    },
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      if (url.startsWith('https://euchre.invalid/')) {
        return {
          ok: false,
          status: 503,
          async json() { return { ok: false }; },
        };
      }
      return {
        ok: true,
        status: 200,
        async json() { return { ok: true }; },
      };
    },
  });

  assert.deepEqual(result, [
    { game: 'spades', status: 'confirmed' },
    { game: 'euchre', status: 'pending', error: 'euchre optional analytics preference was not confirmed.' },
  ]);
  assert.equal(calls.length, 2);
  assert.equal(JSON.parse(calls[0].options.body).consent, 'denied');
  assert.equal(JSON.parse(calls[1].options.body).consent, 'denied');
});
