import test from 'node:test';
import assert from 'node:assert/strict';

import {
  GOOGLE_CONSENT_KEY,
  readGoogleConsent,
  writeGoogleConsent,
  googleConsentAllowed
} from '../src/lib/googleAnalyticsConsent.js';

function memoryStorage() {
  const values = new Map();

  return {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key)
  };
}

test('Google consent defaults to undecided', () => {
  const storage = memoryStorage();

  assert.equal(
    readGoogleConsent({ storage }),
    'undecided'
  );

  assert.equal(
    googleConsentAllowed({ storage }),
    false
  );
});

test('first-party consent does not grant Google consent', () => {
  const storage = memoryStorage();

  storage.setItem(
    '1v1-acquisition-state-v2',
    JSON.stringify({ consent: 'granted' })
  );

  assert.equal(
    googleConsentAllowed({ storage }),
    false
  );
});

test('Google consent is independently persisted', () => {
  const storage = memoryStorage();

  assert.equal(
    writeGoogleConsent('granted', { storage }),
    true
  );

  assert.equal(
    googleConsentAllowed({ storage }),
    true
  );
});

test('Google withdrawal prevents collection', () => {
  const storage = memoryStorage();

  writeGoogleConsent('granted', { storage });
  writeGoogleConsent('denied', { storage });

  assert.equal(
    readGoogleConsent({ storage }),
    'denied'
  );

  assert.equal(
    googleConsentAllowed({ storage }),
    false
  );
});

test('GPC and DNT override existing consent', () => {
  const storage = memoryStorage();

  writeGoogleConsent('granted', { storage });

  for (const navigatorValue of [
    { globalPrivacyControl: true },
    { doNotTrack: '1' },
    { doNotTrack: 'yes' }
  ]) {
    assert.equal(
      googleConsentAllowed({
        storage,
        navigatorValue
      }),
      false
    );

    assert.equal(
      writeGoogleConsent('granted', {
        storage,
        navigatorValue
      }),
      false
    );
  }
});

test('known internal browsers cannot authorize collection', () => {
  const storage = memoryStorage();

  writeGoogleConsent('granted', { storage });

  assert.equal(
    googleConsentAllowed({
      storage,
      internal: true
    }),
    false
  );
});

test('invalid and obsolete consent fails closed', () => {
  const storage = memoryStorage();

  for (const value of [
    'invalid json',
    JSON.stringify({
      policyVersion: 'old',
      consent: 'granted'
    })
  ]) {
    storage.setItem(GOOGLE_CONSENT_KEY, value);

    assert.equal(
      googleConsentAllowed({ storage }),
      false
    );
  }
});

test('unavailable storage fails closed', () => {
  assert.equal(
    googleConsentAllowed({ storage: null }),
    false
  );

  assert.equal(
    writeGoogleConsent('granted', {
      storage: null
    }),
    false
  );
});
