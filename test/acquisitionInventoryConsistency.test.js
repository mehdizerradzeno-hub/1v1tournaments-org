import test from 'node:test';
import assert from 'node:assert/strict';

import {
  getStoreWithFallback
} from '../netlify/functions/_account-utils.mjs';

test('acquisition inventory explicitly selects strong consistency', () => {
  const calls = [];
  const expected = {};

  const store = getStoreWithFallback(
    'site-acquisition-analytics', {
      consistency: 'strong',
      getStore(argument) {
        calls.push(argument);
        return expected;
      }
    }
  );

  assert.equal(store, expected);

  assert.deepEqual(calls, [{
    name: 'site-acquisition-analytics',
    consistency: 'strong'
  }]);
});

test('unrelated storage consumers preserve existing defaults', () => {
  const calls = [];

  getStoreWithFallback('player-accounts', {
    getStore(argument) {
      calls.push(argument);
      return {};
    }
  });

  assert.deepEqual(calls, ['player-accounts']);
});

test('explicit credential fallback preserves strong consistency', () => {
  const calls = [];

  getStoreWithFallback('site-acquisition-analytics', {
    consistency: 'strong',
    siteID: 'synthetic-site',
    token: 'synthetic-token',

    getStore(argument) {
      calls.push(argument);

      if (calls.length === 1) {
        throw new Error('Synthetic context unavailable');
      }

      return {};
    }
  });

  assert.deepEqual(calls, [
    {
      name: 'site-acquisition-analytics',
      consistency: 'strong'
    },
    {
      name: 'site-acquisition-analytics',
      siteID: 'synthetic-site',
      token: 'synthetic-token',
      consistency: 'strong'
    }
  ]);
});
