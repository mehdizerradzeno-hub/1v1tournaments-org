import test from 'node:test';
import assert from 'node:assert/strict';

import {
  clearHubGoogleCookies
} from '../src/lib/googleAnalyticsRuntime.js';

function fakeDocument(cookies) {
  const writes = [];

  return {
    writes,

    get cookie() {
      return cookies;
    },

    set cookie(value) {
      writes.push(value);
    }
  };
}

test('withdrawal removes only hub Google cookies', () => {
  const documentValue = fakeDocument(
    'hubga_ga=private; ' +
    'hubga_ga_LEDYVE5RVG=private; ' +
    '_ga=unrelated; ' +
    'one_v_one_player_session=preserved'
  );

  clearHubGoogleCookies({
    documentValue,
    hostname: '1v1tournaments.org'
  });

  assert.equal(documentValue.writes.length, 6);

  for (const value of documentValue.writes) {
    assert.match(value, /^hubga_ga/);
    assert.match(value, /Max-Age=0/);
    assert.doesNotMatch(value, /session|private/);
  }
});

test('cookie cleanup ignores unrelated domains', () => {
  const documentValue =
    fakeDocument('hubga_ga=value');

  clearHubGoogleCookies({
    documentValue,
    hostname: 'example.invalid'
  });

  assert.deepEqual(documentValue.writes, []);
});

test('cookie cleanup tolerates restricted storage', () => {
  assert.doesNotThrow(() =>
    clearHubGoogleCookies({
      hostname: '1v1tournaments.org',

      documentValue: {
        get cookie() {
          throw new Error('Storage restricted');
        }
      }
    })
  );
});
